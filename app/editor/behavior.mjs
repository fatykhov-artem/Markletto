import {Fragment, Slice} from "prosemirror-model";
import {EditorState, Plugin, Selection, TextSelection} from "prosemirror-state";
import {baseKeymap, chainCommands, createParagraphNear, liftEmptyBlock, newlineInCode, splitBlock} from "prosemirror-commands";
import {closeHistory} from "prosemirror-history";
import {keymap} from "prosemirror-keymap";
import {liftListItem, sinkListItem, splitListItem} from "prosemirror-schema-list";
import {parseMarkdown, schema} from "./markdown.mjs";
import {normalizeCodeLanguage, paramsForLanguage} from "./code-block.mjs";
import {continuationPlugin} from "./continuation.mjs";
import {dividerGuardPlugin} from "./divider-guard.mjs";
import {deleteImageBlock} from "./images.mjs";
import {isMacPlatform, isPlainPasteShortcut} from "./shortcuts.mjs";
import {createHistoryPlugin, historyShortcutPlugin, historyTrackerPlugin} from "./undo-history.mjs";
import {
    MAX_NESTING_DEPTH, clampNesting, nestingDepthAt, nestingGuardPlugin,
    nestingTransactionAllowed, selectionNestingDepth,
} from "./nesting.mjs";

const {paragraph, heading, blockquote, bullet_list, ordered_list, list_item, horizontal_rule, hard_break} = schema.nodes;
const MAX_SOURCE = 200_000;

function finishFormatting(view, tr) {
    view.dispatch(closeHistory(tr));
    // Neither subsequent typing nor undo of it should merge into this conversion.
    view.dispatch(closeHistory(view.state.tr));
}

function blockShortcut($cursor) {
    const node = $cursor.parent;
    if (node.type !== paragraph || $cursor.parentOffset !== node.content.size) return null;
    if (node.childCount > 1 || !node.firstChild?.isText || node.firstChild.marks.length) return null;
    const text = node.textContent;
    const headings = /^(#{1,6}) $/.exec(text);
    const order = /^(\d{1,9})[.)] $/.exec(text);
    const fence = /^(`{3,}|~{3,})([A-Za-z0-9+#._-]*)\s$/.exec(text);
    let replacement, cursorOffset;
    const blockParent = $cursor.node(-1);
    const blockIndex = $cursor.index(-1);
    const nextBlock = blockParent.maybeChild(blockIndex + 1);
    if (fence) {
        replacement = schema.nodes.code_block.create({
            params: paramsForLanguage(normalizeCodeLanguage(fence[2])),
        });
        cursorOffset = 1;
    } else if (headings) {
        replacement = heading.create({level: headings[1].length});
        cursorOffset = 1;
    } else if (text === "> ") {
        if (nestingDepthAt($cursor) >= MAX_NESTING_DEPTH) return null;
        replacement = blockquote.create(null, paragraph.create());
        cursorOffset = 2;
    } else if (order || /^[-+*] $/.test(text)) {
        if (nestingDepthAt($cursor) >= MAX_NESTING_DEPTH) return null;
        const type = order ? ordered_list : bullet_list;
        const attrs = order ? {order: Number(order[1]), tight: true} : {tight: true};
        replacement = type.create(attrs, list_item.create(null, paragraph.create()));
        cursorOffset = 3;
    } else if (/^(?:---|--- |[*]{3} |_{3} )$/.test(text)) {
        const reuseNext = nextBlock?.type === paragraph && nextBlock.childCount === 0;
        replacement = Fragment.fromArray(reuseNext
            ? [horizontal_rule.create()]
            : [horizontal_rule.create(), paragraph.create()]);
        cursorOffset = 2;
    } else {
        return null;
    }
    const from = $cursor.before();
    const index = $cursor.index(-1);
    const content = Fragment.from(replacement);
    if (!$cursor.node(-1).canReplace(index, index + 1, content)) return null;
    return state => {
        const tr = state.tr.replaceWith(from, $cursor.after(), content);
        return tr.setSelection(TextSelection.create(tr.doc, from + cursorOffset));
    };
}

function fenceEnterShortcut($cursor) {
    const node = $cursor.parent;
    if (node.type !== paragraph || $cursor.parentOffset !== node.content.size) return null;
    if (node.childCount > 1 || !node.firstChild?.isText || node.firstChild.marks.length) return null;
    const fence = /^(`{3,}|~{3,})([A-Za-z0-9+#._-]*)$/.exec(node.textContent);
    if (!fence) return null;
    const from = $cursor.before();
    const index = $cursor.index(-1);
    const block = schema.nodes.code_block.create({
        params: paramsForLanguage(normalizeCodeLanguage(fence[2])),
    });
    const content = Fragment.from(block);
    if (!$cursor.node(-1).canReplace(index, index + 1, content)) return null;
    return state => {
        const tr = state.tr.replaceWith(from, $cursor.after(), content);
        return tr.setSelection(TextSelection.create(tr.doc, from + 1));
    };
}

function inlineShortcut($cursor, typed) {
    const {node, offset} = $cursor.parent.childBefore($cursor.parentOffset);
    if (!node?.isText || node.marks.some(mark => ["code", "literal"].includes(mark.type.name))) return null;
    const end = $cursor.pos;
    const before = node.text.slice(0, $cursor.parentOffset - offset);
    const escape = /(^|[^\\])((?:\\\\)*)\\([!-/:-@[-`{-~])$/.exec(before);
    if (escape && typed.endsWith(escape[3])) {
        return state => {
            const literal = schema.marks.literal.create();
            const tr = state.tr.replaceWith(end - 2, end, schema.text(escape[3], literal.addToSet(node.marks)));
            return tr.setSelection(TextSelection.create(tr.doc, end - 1)).setStoredMarks(node.marks);
        };
    }
    if (!/[*_~`)]$/.test(typed)) return null;
    const text = before.slice(-2000);
    const candidates = text.matchAll(/(?:\[{1}|`+|[*_~]+)/g);
    // Candidate discovery is bounded; Markdown-it, not the regexp, decides the syntax.
    let count = 0;
    for (const match of candidates) {
        if (++count > 32) break;
        const start = match.index;
        if (start > 0 && !/[\s([{>"'.,:;!?/]/.test(text[start - 1]) && match[0] !== "`") continue;
        const raw = text.slice(start);
        const parsed = parseMarkdown(raw);
        const result = parsed.firstChild;
        if (parsed.childCount !== 1 || result.type !== paragraph || !result.childCount) continue;
        // The entire suffix must be a single formatting span, not a match in older text.
        const whole = result.firstChild.marks.find(mark => {
            for (let i = 0; i < result.childCount; i++) {
                if (!mark.isInSet(result.child(i).marks)) return false;
            }
            return true;
        });
        if (!whole) continue;
        const from = end - raw.length;
        const content = Fragment.fromArray(
            Array.from({length: result.childCount}, (_, i) => {
                const child = result.child(i);
                return child.mark(node.marks.reduce((set, mark) => mark.addToSet(set), child.marks));
            }),
        );
        return state => {
            const tr = state.tr.replaceWith(from, end, content);
            return tr.setSelection(TextSelection.create(tr.doc, from + content.size)).setStoredMarks(node.marks);
        };
    }
    return null;
}

export function typeMarkdown(view, from, to, typed, defaultInput) {
    if (view.composing || view.state.doc.resolve(from).parent.type.spec.code) return false;
    const literal = defaultInput();
    const $cursor = literal.selection.$from;
    if (!$cursor.parent.isTextblock || !$cursor.depth) return false;
    const transform = blockShortcut($cursor) || inlineShortcut($cursor, typed);
    if (!transform) return false;
    view.dispatch(literal);
    finishFormatting(view, transform(view.state));
    return true;
}

function plainContent(text) {
    const parts = [];
    text.split("\n").forEach((line, index) => {
        if (index) parts.push(hard_break.create());
        if (line) parts.push(schema.text(line));
    });
    return Fragment.fromArray(parts);
}

function plainDocument(doc) {
    let plain = true;
    doc.forEach(block => {
        if (block.type !== paragraph) {
            plain = false;
            return;
        }
        block.descendants(node => {
            if (node.isText) {
                if (node.marks.length) plain = false;
            } else if (!["soft_break", "hard_break"].includes(node.type.name)) {
                plain = false;
            }
        });
    });
    return plain;
}

export function pasteMarkdown(view, input, options = {}) {
    if (!input || input.length > MAX_SOURCE) return false;
    const {state} = view;
    const text = input.replace(/\r\n?/g, "\n").replace(/\u0000/g, "\uFFFD");
    if (state.selection.$from.parent.type.spec.code) {
        view.dispatch(closeHistory(state.tr.insertText(text)));
        view.dispatch(closeHistory(view.state.tr));
        return true;
    }
    if (options?.plain === true) {
        const literalSlice = new Slice(Fragment.from(paragraph.create(null, plainContent(text))), 1, 1);
        view.dispatch(closeHistory(state.tr.replaceSelection(literalSlice)));
        view.dispatch(closeHistory(view.state.tr));
        return true;
    }
    const plain = plainContent(text);
    const plainSlice = new Slice(Fragment.from(paragraph.create(null, plain)), 1, 1);
    const literal = state.tr.replaceSelection(plainSlice);
    if (!text.trim()) {
        view.dispatch(closeHistory(literal));
        view.dispatch(closeHistory(view.state.tr));
        return true;
    }
    const parsed = parseMarkdown(text);
    const wasPlain = plainDocument(parsed);
    // Clamp against the actual result: replacing a selection may remove its
    // outer containers, so a context estimate alone would flatten valid levels.
    let converted = parsed;
    let desired = null;
    for (let baseDepth = 0; baseDepth <= MAX_NESTING_DEPTH; baseDepth++) {
        converted = clampNesting(parsed, {baseDepth});
        const formattedSlice = converted.childCount === 1 && converted.firstChild.type === paragraph
            ? new Slice(converted.content, 1, 1)
            : new Slice(converted.content, 0, 0);
        const candidate = state.tr.replaceSelection(formattedSlice);
        desired = candidate;
        if (nestingTransactionAllowed(state.doc, candidate.doc) || baseDepth === MAX_NESTING_DEPTH) break;
    }
    if (desired.doc.lastChild.isAtom && !desired.doc.lastChild.isTextblock) {
        desired.insert(desired.doc.content.size, paragraph.create());
        desired.setSelection(TextSelection.atEnd(desired.doc));
    }
    const serviceTail = node => node?.type === paragraph && node.childCount === 0;
    if (wasPlain) {
        // Plain text has no Markdown conversion step; paste it atomically so
        // one Undo removes the whole inserted text, including line breaks.
        if (serviceTail(state.doc.lastChild) && !serviceTail(desired.doc.lastChild)) {
            desired.insert(desired.doc.content.size, paragraph.create());
        }
        view.dispatch(closeHistory(desired));
        view.dispatch(closeHistory(view.state.tr));
        return true;
    }
    view.dispatch(closeHistory(literal));
    if (serviceTail(view.state.doc.lastChild) && !serviceTail(desired.doc.lastChild)) {
        desired.insert(desired.doc.content.size, paragraph.create());
    }
    if (!view.state.doc.eq(desired.doc)) {
        // The two alternatives were built against the same selection. Replace their
        // minimal differing range using the engine's diff, including block boundaries.
        const start = view.state.doc.content.findDiffStart(desired.doc.content);
        let {a, b} = view.state.doc.content.findDiffEnd(desired.doc.content);
        const overlap = start - Math.min(a, b);
        if (overlap > 0) { a += overlap; b += overlap; }
        let tr = view.state.tr.replace(start, a, desired.doc.slice(start, b));
        if (!tr.doc.eq(desired.doc)) {
            tr = view.state.tr.replaceWith(0, view.state.doc.content.size, desired.doc.content);
        }
        tr.setSelection(Selection.fromJSON(tr.doc, desired.selection.toJSON()));
        finishFormatting(view, tr);
    } else {
        // Markdown that normalises to the same document is still one operation.
        view.dispatch(closeHistory(view.state.tr));
    }
    return true;
}

const breakLine = (state, dispatch) => {
    if (!state.selection.$from.parent.isTextblock) return false;
    if (dispatch) dispatch(state.tr.replaceSelectionWith(hard_break.create(), false).scrollIntoView());
    return true;
};

export const fenceEnter = (state, dispatch, view) => {
    if (!state.selection.empty || state.selection.$from.parent.type !== paragraph) return false;
    const transform = fenceEnterShortcut(state.selection.$from);
    if (!transform) return false;
    if (!dispatch) return true;
    const conversion = closeHistory(transform(state).scrollIntoView());
    dispatch(conversion);
    // Keep the conversion separate from both the typed fence and later typing,
    // matching the two-step history used by the other Markdown shortcuts.
    dispatch(closeHistory(view ? view.state.tr : state.tr));
    return true;
};

export function clipboardImageFiles(clipboardData) {
    if (!clipboardData) return [];
    const files = [];
    for (const item of Array.from(clipboardData.items || [])) {
        if (item?.kind !== "file" || !String(item.type || "").startsWith("image/")) continue;
        const file = typeof item.getAsFile === "function" ? item.getAsFile() : null;
        if (file) files.push(file);
    }
    if (files.length) return files;
    for (const file of Array.from(clipboardData.files || [])) {
        if (String(file?.type || "").startsWith("image/")) files.push(file);
    }
    return files;
}

function createMarkdownInput(options = {}) {
    let plainPastePending = false;
    let plainPasteTimer = null;
    const resetPlainPaste = () => {
        plainPastePending = false;
        if (plainPasteTimer !== null) {
            clearTimeout(plainPasteTimer);
            plainPasteTimer = null;
        }
    };
    return new Plugin({
        props: {
            handleTextInput: typeMarkdown,
            handleDOMEvents: {
                keydown(view, event) {
                    if (event.defaultPrevented || event.isComposing) return false;
                    const win = view.dom?.ownerDocument?.defaultView;
                    if (!isPlainPasteShortcut(event, {mac: isMacPlatform(win)})) return false;
                    plainPastePending = true;
                    if (plainPasteTimer !== null) clearTimeout(plainPasteTimer);
                    plainPasteTimer = setTimeout(resetPlainPaste, 1500);
                    plainPasteTimer?.unref?.();
                    return false;
                },
                paste(view, event) {
                    if (view.composing) return false;
                    const plainPaste = plainPastePending || event.shiftKey === true;
                    const images = plainPaste ? [] : clipboardImageFiles(event.clipboardData);
                    if (images.length && typeof options.insertImages === "function" &&
                        options.insertImages(view, images)) {
                        resetPlainPaste();
                        event.preventDefault();
                        return true;
                    }
                    event.preventDefault();
                    resetPlainPaste();
                    pasteMarkdown(view, event.clipboardData?.getData("text/plain"), {plain: plainPaste});
                    return true;
                },
                drop(_view, event) {
                    event.preventDefault();
                    return true;
                },
            },
            handleClick(_view, _pos, event) {
                if (!event.target.closest?.("a")) return false;
                event.preventDefault();
                return true;
            },
        },
    });
}

export function createEditorState(doc, options = {}) {
    return EditorState.create({doc, plugins: [
        historyShortcutPlugin(),
        createHistoryPlugin(),
        continuationPlugin(),
        historyTrackerPlugin(),
        nestingGuardPlugin(),
        dividerGuardPlugin(),
        createMarkdownInput(options),
        keymap({
            Backspace: deleteImageBlock, Delete: deleteImageBlock,
            Enter: chainCommands(fenceEnter, newlineInCode, createParagraphNear, splitListItem(list_item), liftEmptyBlock, splitBlock),
            "Shift-Enter": chainCommands(newlineInCode, breakLine),
            Tab: withinNestingLimit(list_item),
            "Shift-Tab": liftListItem(list_item),
        }),
        keymap(baseKeymap),
    ]});
}

function selectionInsideListItem(selection) {
    const {$from} = selection;
    for (let level = 1; level <= $from.depth; level++) {
        if ($from.node(level).type === list_item) return true;
    }
    return false;
}

function withinNestingLimit(itemType) {
    const sink = sinkListItem(itemType);
    return (state, dispatch, view) => {
        let candidate = null;
        const applicable = sink(state, tr => { candidate = tr; }, view);
        if (applicable && candidate) {
            if (!nestingTransactionAllowed(state.doc, candidate.doc)) return true;
            if (!dispatch) return true;
            dispatch(candidate);
            return true;
        }
        // Consume Tab while a list item is already at the limit, even when no
        // preceding sibling exists. Keep focus in the editor for that item.
        return selectionNestingDepth(state) >= MAX_NESTING_DEPTH &&
            selectionInsideListItem(state.selection);
    };
}
