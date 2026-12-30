import {Fragment, Slice} from "prosemirror-model";
import {Plugin, PluginKey, Selection, TextSelection} from "prosemirror-state";
import {Decoration, DecorationSet} from "prosemirror-view";
import {markdownPreservesDocument, parseMarkdown, serializeMarkdown} from "../markdown.mjs";
import {clampNesting, nestingTransactionAllowed} from "../nesting.mjs";
import {dispatchBlockChange} from "../blocks.mjs";
import {mountPromptPanel} from "./prompt-panel.mjs";
import {contextMessages} from "./context.mjs";
import {
    createHistoryStore, ephemeralScope, historyScope, isEphemeralScope, migrateHistory,
    purgeLegacyHistory, tabSessionStorage,
} from "./history.mjs";
import {isSheetView} from "../mobile.mjs";

const resultKey = new PluginKey("ai-edit-result");

export function aiResultHighlight() {
    return new Plugin({
        key: resultKey,
        state: {
            init: () => null,
            apply(tr, previous) {
                const next = tr.getMeta(resultKey);
                return next === undefined ? mapSelectionTarget(previous, tr) :
                    next && {...next, doc: tr.doc};
            },
        },
        props: {
            decorations(state) {
                const result = resultKey.getState(state);
                if (!result) return null;
                const attrs = {class: "ai-edit-result"};
                const $from = state.doc.resolve(result.from), $to = state.doc.resolve(result.to);
                if ($from.depth !== $to.depth || !$from.sameParent($to) || $from.textOffset || $to.textOffset) {
                    return DecorationSet.create(state.doc, [Decoration.inline(result.from, result.to, attrs)]);
                }
                if ($from.parent.inlineContent) {
                    return DecorationSet.create(state.doc, [Decoration.inline(result.from, result.to, attrs)]);
                }
                const blocks = [];
                let at = result.from;
                for (let i = $from.index(); i < $to.index(); i++) {
                    const end = at + $from.parent.child(i).nodeSize;
                    blocks.push(Decoration.node(at, end, attrs));
                    at = end;
                }
                return DecorationSet.create(state.doc, blocks);
            },
        },
    });
}

export function selectionTarget({doc, selection}) {
    if (!(selection instanceof TextSelection) || selection.empty) return null;
    const {from, to, $from, $to} = selection;
    if (!$from.parent.inlineContent || !$to.parent.inlineContent) return null;
    let supported = true;
    doc.nodesBetween(from, to, node => {
        if (node.isAtom && !node.isText &&
            !["soft_break", "hard_break"].includes(node.type.name)) supported = false;
        return supported;
    });
    if (!supported || !doc.textBetween(from, to, "\n\n", "\n").trim()) return null;
    const schema = doc.type.schema;
    const block = $from.sameParent($to) && !$from.parent.type.spec.code &&
        ($from.parentOffset !== 0 || $to.parentOffset !== $to.parent.content.size)
        ? Fragment.from(schema.nodes.paragraph.create(null, $from.parent.content.cut($from.parentOffset, $to.parentOffset)))
        : doc.slice(from, to, true).content;
    return {from, to, text: serializeMarkdown(doc.copy(block)), doc};
}

export function mapSelectionTarget(target, tr) {
    if (!target || !tr.docChanged) return target;
    if (target.doc !== tr.before) return null;
    let {from, to, doc} = target;
    for (let i = 0; i < tr.steps.length; i++) {
        const map = tr.mapping.maps[i];
        let touched = false;
        map.forEach((start, end) => { if (start < to && end > from) touched = true; });
        if (touched) return null;
        const next = tr.docs[i + 1] ?? tr.doc;
        const start = map.map(from, 1);
        const end = map.map(to, -1);
        if (start >= end || !doc.slice(from, to, true).eq(next.slice(start, end, true))) return null;
        from = start;
        to = end;
        doc = next;
    }
    return {...target, from, to, doc};
}

function inlineReplacement(state, target, parsed, output) {
    const {doc, schema} = state;
    let inherited;
    doc.nodesBetween(target.from, target.to, node => {
        if (node.isText) inherited = inherited === undefined ? node.marks.filter(mark => mark.type.name !== "literal") :
            inherited.filter(mark => mark.isInSet(node.marks));
    });
    if (inherited?.some(mark => mark.type === schema.marks.code)) {
        if (output.includes("\n") || parsed.childCount !== 1 || parsed.firstChild.type !== schema.nodes.paragraph ||
            parsed.firstChild.childCount !== 1 || !parsed.firstChild.firstChild.isText) return null;
        const node = parsed.firstChild.firstChild;
        if (node.marks.some(mark => mark.type !== schema.marks.code)) return null;
        return Fragment.from(schema.text(node.text, inherited));
    }
    const nodes = [];
    for (let i = 0; i < parsed.childCount; i++) {
        const block = parsed.child(i);
        if (block.type !== schema.nodes.paragraph) return null;
        if (i) nodes.push(schema.nodes.hard_break.create());
        block.forEach(node => nodes.push(node));
    }
    return Fragment.fromArray(nodes);
}

const codeSyntax = /[{}\[\]<>;=`]|=>|\b(?:const|let|var|function|def|class|import|return|print|console)\b/i;
const wordPattern = /\p{L}[\p{L}\p{M}'’-]*/gu;

function looksLikeProse(text) {
    const value = text.trim();
    return value.length >= 24 && /[.!?…,]/.test(value) && !codeSyntax.test(value) &&
        (value.match(wordPattern) || []).length >= 4;
}

function hasBareMarkdown(source) {
    const parsed = parseMarkdown(source);
    let formatted = false;
    let prose = false;
    parsed.forEach(node => {
        if (["heading", "bullet_list", "ordered_list", "blockquote", "table", "horizontal_rule"]
            .includes(node.type.name)) formatted = true;
        if (node.type.name === "paragraph" && looksLikeProse(node.textContent)) prose = true;
    });
    parsed.descendants(node => {
        if (node.isText && node.marks.some(mark =>
            ["strong", "em", "strike", "link"].includes(mark.type.name))) formatted = true;
    });
    return formatted && prose;
}

// Some models wrap their whole Markdown answer in a fenced code block.
// An explicit Markdown/MD fence is always unwrapped; a bare fence is unwrapped
// only when it has Markdown formatting and a prose paragraph, so generated code
// (comments, template literals, YAML-like lists) stays a code block.
function unwrapMarkdownFence(output) {
    if (typeof output !== "string") return output;
    const lines = output.split(/\r?\n/);
    let start = 0;
    let end = lines.length - 1;
    while (start <= end && !lines[start].trim()) start++;
    while (end >= start && !lines[end].trim()) end--;
    if (end <= start) return output;
    const open = /^( {0,3})(`{3,}|~{3,})[ \t]*([^`]*)$/.exec(lines[start]);
    if (!open) return output;
    const info = open[3].trim().toLowerCase();
    if (info && !["markdown", "md"].includes(info)) return output;
    const fence = open[2];
    const close = new RegExp(`^ {0,3}${fence[0]}{${fence.length},}[ \\t]*$`);
    const closed = close.test(lines[end]);
    if (!closed && !info) return output;
    for (let i = start + 1; i < (closed ? end : end + 1); i++) {
        if (close.test(lines[i])) return output;
    }
    const inner = lines.slice(start + 1, closed ? end : end + 1).join("\n");
    if (info) return inner;
    return hasBareMarkdown(inner) ? inner : output;
}

function parseResult(output) {
    if (typeof output !== "string" || !output.trim()) return null;
    const parsed = clampNesting(parseMarkdown(output));
    let hasMedia = false;
    parsed.descendants(node => {
        if (node.type.name === "image") hasMedia = true;
    });
    return hasMedia || !parsed.content.size ? null : parsed;
}

function checkedReplace(state, from, to, slice) {
    const {doc} = state;
    try {
        const exact = doc.replace(from, to, slice);
        const end = from + slice.size;
        if (!doc.slice(0, from, true).eq(exact.slice(0, from, true)) ||
            !doc.slice(to, doc.content.size, true).eq(exact.slice(end, exact.content.size, true))) return null;
        const tr = state.tr.replace(from, to, slice);
        const [step] = tr.steps;
        return tr.doc.eq(exact) && markdownPreservesDocument(tr.doc) &&
            nestingTransactionAllowed(state.doc, tr.doc) &&
            tr.steps.length === 1 && step.from === from && step.to === to && step.slice?.eq(slice) ? tr : null;
    } catch { return null; }
}

export function insertGenerated(state, at, output) {
    const parsed = parseResult(unwrapMarkdownFence(output));
    if (!parsed) return null;
    let position = at;
    const last = state.doc.lastChild;
    if (position === state.doc.content.size && last?.type === state.schema.nodes.paragraph &&
        last.childCount === 0) {
        // Keep the service paragraph after generated blocks instead of turning
        // it into a visible blank block before them.
        position -= last.nodeSize;
    }
    if (state.doc.resolve(position).depth !== 0) return null;
    return checkedReplace(state, position, position, new Slice(parsed.content, 0, 0));
}

const isListNode = (schema, node) => node.type === schema.nodes.bullet_list || node.type === schema.nodes.ordered_list;

function blockSlice(schema, parent, parsed) {
    if (isListNode(schema, parent)) {
        if (parsed.childCount === 1 && isListNode(schema, parsed.firstChild)) {
            return new Slice(parsed.firstChild.content, 0, 0);
        }
        const items = [];
        let fits = true;
        parsed.forEach(block => {
            if (block.type === schema.nodes.list_item) items.push(block);
            else if (block.type === schema.nodes.paragraph) items.push(schema.nodes.list_item.create(null, block));
            else fits = false;
        });
        if (fits && items.length) return new Slice(Fragment.fromArray(items), 0, 0);
    }
    return new Slice(parsed.content, 0, 0);
}

function coversNodeText($from, $to, depth) {
    if (depth < 1 || $from.depth < depth || $to.depth < depth) return false;
    if ($from.node(depth - 1) !== $to.node(depth - 1)) return false;
    if ($from.parentOffset !== 0 || $to.parentOffset !== $to.parent.content.size) return false;
    for (let level = depth; level < $from.depth; level++) {
        if ($from.index(level) !== 0) return false;
    }
    for (let level = depth; level < $to.depth; level++) {
        if ($to.index(level) !== $to.node(level).childCount - 1) return false;
    }
    return true;
}

export function rewriteSelection(state, target, output) {
    const {doc} = state;
    if (!target || target.doc !== doc || typeof output !== "string" || !output.trim()) return null;
    const {from, to} = target;
    if (output === target.text) return state.tr;
    if ([...output.trim()].length === 1) {
        return checkedReplace(state, from, to, new Slice(Fragment.from(state.schema.text(output.trim())), 0, 0));
    }
    let parsed = parseResult(output);
    if (!parsed) return null;
    const $from = doc.resolve(from), $to = doc.resolve(to);
    if ($from.sameParent($to) && $from.depth >= 2 &&
        $from.node($from.depth - 1).type === state.schema.nodes.list_item &&
        coversNodeText($from, $to, $from.depth) &&
        parsed.childCount === 1 && isListNode(state.schema, parsed.firstChild) &&
        parsed.firstChild.childCount === 1 && parsed.firstChild.firstChild.type === state.schema.nodes.list_item &&
        parsed.firstChild.firstChild.childCount === 1 &&
        parsed.firstChild.firstChild.firstChild.type === state.schema.nodes.paragraph &&
        parsed.firstChild.firstChild.firstChild.content.size > 0) {
        // Models often echo the list marker for a selected list item's text.
        // Apply that answer to the item text instead of nesting a new list.
        parsed = state.schema.nodes.doc.create(null, parsed.firstChild.firstChild.firstChild);
    }
    // Replace full blocks from the deepest fitting container first, so a list
    // item or paragraph keeps its surrounding list/quote structure whenever
    // the response fits there. Structural answers fall back to an ancestor
    // only when the whole selected block is covered and the schema allows it.
    const inlineSingleParagraph = $from.sameParent($to) && parsed.childCount === 1 &&
        parsed.firstChild.type === state.schema.nodes.paragraph;
    let onlyParagraphs = parsed.childCount > 0;
    parsed.forEach(node => { if (node.type !== state.schema.nodes.paragraph) onlyParagraphs = false; });
    for (let depth = Math.min($from.depth, $to.depth); depth >= 1; depth--) {
        if (!coversNodeText($from, $to, depth)) continue;
        // Keep a single selected block's container intact for inline answers:
        // paragraph-only Markdown is joined inside that block by inlineReplacement.
        if (depth < $from.depth && $from.sameParent($to) && onlyParagraphs) continue;
        if (depth === $from.depth && inlineSingleParagraph) continue;
        const parent = $from.node(depth - 1);
        if (depth < $from.depth && !$from.sameParent($to) &&
            $from.node(depth) !== $to.node(depth) && !isListNode(state.schema, parent)) continue;
        // A list answer replaces the list items instead of nesting a new list
        // inside the selected item; this must behave the same for the last item.
        if (parent.type === state.schema.nodes.list_item && parsed.childCount === 1 &&
            isListNode(state.schema, parsed.firstChild)) continue;
        const tr = checkedReplace(state, $from.before(depth), $to.after(depth),
            blockSlice(state.schema, parent, parsed));
        if (tr) return tr;
    }
    const slices = [];
    const fitsEdge = (block, parent) => block.type === state.schema.nodes.paragraph || block.sameMarkup(parent);
    if (!$from.sameParent($to) && $from.depth === $to.depth && parsed.childCount > 1 &&
        fitsEdge(parsed.firstChild, $from.parent) && fitsEdge(parsed.lastChild, $to.parent)) {
        const blocks = [];
        parsed.forEach((block, _, i) => blocks.push(i === 0 ? $from.parent.copy(block.content) :
            i === parsed.childCount - 1 ? $to.parent.copy(block.content) : block));
        slices.push(new Slice(Fragment.fromArray(blocks), 1, 1));
    }
    const inline = $from.sameParent($to) && $from.parent.type.spec.code ?
        Fragment.from(state.schema.text(parsed.firstChild.type.spec.code ? parsed.firstChild.textContent : output)) :
        inlineReplacement(state, target, parsed, output.trim());
    if (inline?.size) slices.push(new Slice(inline, 0, 0));
    for (const slice of slices) {
        const tr = checkedReplace(state, from, to, slice);
        if (tr) return tr;
    }
    return null;
}

export function contextMessage({ready, hasTarget, budget, message}) {
    if (!ready && hasTarget) return "Load a local model to continue.";
    return contextMessages[budget?.issue] ?? message;
}

function insertionPoint(doc, position) {
    const $position = doc.resolve(position);
    let at = $position.depth > 0 ? $position.after(1) : position;
    at = Math.max(0, Math.min(at, doc.content.size));
    if (doc.resolve(at).depth !== 0) at = doc.content.size;
    return at;
}

// Keep the next request anchored to the applied result: inline replacements
// stay editable as a selection, block replacements and generated blocks become
// the next insertion point after the result.
export function resultTarget(doc, from, end) {
    if (Number.isInteger(from) && Number.isInteger(end) && end > from &&
        from >= 0 && end <= doc.content.size) {
        try {
            const $from = doc.resolve(from), $to = doc.resolve(end);
            if ($from.parent.inlineContent && $to.parent.inlineContent) {
                const selection = TextSelection.create(doc, from, end);
                const next = selectionTarget({doc, selection});
                if (next) return {...next, mode: "edit"};
            }
            if ($from.parent === $to.parent && isListNode(doc.type.schema, $from.parent)) {
                let start = null, finish = null;
                doc.nodesBetween(from, end, (node, pos) => {
                    if (!node.isText) return;
                    if (start === null) start = pos;
                    finish = pos + node.text.length;
                });
                if (start !== null && finish > start) {
                    const selection = TextSelection.create(doc, start, finish);
                    const next = selectionTarget({doc, selection});
                    if (next) return {...next, mode: "edit"};
                }
            }
        } catch { /* Block-level ranges become a generation anchor below. */ }
    }
    const position = Number.isInteger(end) ? Math.max(0, Math.min(end, doc.content.size)) : doc.content.size;
    return {mode: "generate", at: insertionPoint(doc, position), doc};
}

function invalidTargetMessage(mode) {
    return mode === "edit" ? "The selected text changed. Close this panel and select it again." :
        "The insertion point changed. Close this panel and choose a block again.";
}

export function mountSelectionEdit(view, toolbar, panel, service) {
    const page = toolbar.ownerDocument;
    const win = page.defaultView;
    const button = toolbar.querySelector("[data-ai-edit]");
    const generate = page.querySelector("[data-ai-generate]");
    const form = page.getElementById("draft-editor");
    const titleField = page.getElementById("draft-title");
    try { purgeLegacyHistory(win?.localStorage); } catch { /* Storage restrictions must not affect the editor. */ }
    const storage = tabSessionStorage(win);
    const initialScope = historyScope(form);
    let persistentHistory = !isEphemeralScope(initialScope);
    let scope = persistentHistory ? initialScope : ephemeralScope("new");
    let store = createHistoryStore(storage, scope, {persistent: persistentHistory});
    let historyMessages = store.load();
    let target = null, pending = null, running = false, stopping = false, message = "", messageError = false;
    let generation = 0, activeGeneration = 0;
    let budget = null, budgetVersion = 0, timer, measuring = false;
    const prompt = mountPromptPanel(panel, {
        service, onSubmit: submit, onStop: stop, onClose: close, onInput: measure,
        onClear: clearHistory, onRemoveContext: removeContext,
    });
    prompt.setHistory(historyMessages);

    function syncScope() {
        const rawScope = historyScope(form);
        if (isEphemeralScope(rawScope)) {
            if (!persistentHistory) return;
            persistentHistory = false;
            scope = ephemeralScope("new");
            store = createHistoryStore(storage, scope, {persistent: false});
            historyMessages = store.load();
            prompt.setHistory(historyMessages);
            return;
        }
        if (persistentHistory && rawScope === scope) return;
        historyMessages = migrateHistory(storage, scope, rawScope, historyMessages);
        scope = rawScope;
        persistentHistory = true;
        store = createHistoryStore(storage, scope, {persistent: true});
        prompt.setHistory(historyMessages);
    }

    function insertGenerateTarget() {
        if (target?.mode !== "edit") return;
        target = {mode: "generate", at: insertionPoint(target.doc, target.from), doc: target.doc};
        pending = null;
        button.setAttribute("aria-expanded", "false");
    }

    function removeContext() {
        if (running) return;
        insertGenerateTarget();
        message = "";
        messageError = false;
        measure();
        update();
    }

    function clearHistory() {
        historyMessages = store.clear();
        prompt.setHistory(historyMessages);
        const cleared = store.lastSaved;
        message = cleared ? "" : "Could not clear the saved conversation in this browser.";
        messageError = !cleared;
        measure();
        update();
    }

    function showPrompt(nextTarget, {focus = true, scroll = true} = {}) {
        target = nextTarget;
        pending = null;
        message = "";
        messageError = false;
        button.setAttribute("aria-expanded", nextTarget.mode === "edit" ? "true" : "false");
        prompt.open(nextTarget.mode, nextTarget.mode === "edit" ? nextTarget.text : "", {focus, scroll});
        measure();
    }

    function updatePromptTarget(nextTarget) {
        if (!nextTarget || running) return;
        target = nextTarget;
        pending = null;
        message = "";
        messageError = false;
        button.setAttribute("aria-expanded", nextTarget.mode === "edit" ? "true" : "false");
        // Reuse the open panel: keep its draft, history, model and height while
        // replacing the selected context and the edit range.
        prompt.setContext(nextTarget.mode === "edit" ? nextTarget.text : "");
        measure();
    }

    function topTarget() {
        const selection = selectionTarget(view.state);
        if (selection) {
            selection.mode = "edit";
            return selection;
        }
        const {doc, selection: current} = view.state;
        return {mode: "generate", at: insertionPoint(doc, current.from), doc};
    }

    function openGeneralPanel() {
        if (!panel.hidden) {
            if (!running) {
                const selection = selectionTarget(view.state);
                if (selection) {
                    selection.mode = "edit";
                    updatePromptTarget(selection);
                }
            }
            prompt.focus();
            return;
        }
        target = topTarget();
        pending = null;
        message = "";
        messageError = false;
        budget = null;
        measuring = false;
        button.setAttribute("aria-expanded", target.mode === "edit" ? "true" : "false");
        prompt.open(target.mode, target.mode === "edit" ? target.text : "");
        measure();
        update();
    }

    function toggleGeneralPanel() {
        if (!panel.hidden) {
            close();
            return;
        }
        openGeneralPanel();
    }

    function requestAction(nextTarget) {
        if (!nextTarget || running) return;
        if (service.state.ready) {
            pending = null;
            showPrompt(nextTarget);
            return;
        }
        pending = {target: nextTarget};
        target = null;
        message = "";
        messageError = false;
        prompt.open(nextTarget.mode, nextTarget.mode === "edit" ? nextTarget.text : "");
        update();
    }

    function operation(instruction) {
        syncScope();
        const history = historyMessages.map(({role, text}) => ({role, text}));
        const title = titleField?.value?.trim() || "";
        return target.mode === "generate" ? {mode: "generate", instruction, history, title} :
            {mode: "edit", instruction, selection: target.text, history, title};
    }

    function recordExchange(instruction, output, editing, inserted, contextText = target?.text) {
        const user = {role: "user", text: instruction.trim() || instruction};
        if (editing && contextText) user.context = contextText;
        historyMessages = store.append([
            user,
            {role: "assistant", text: String(output ?? ""), inserted},
        ]);
        prompt.setHistory(historyMessages);
        return store.lastSaved;
    }

    function measure(instruction = prompt.value) {
        const version = ++budgetVersion;
        win.clearTimeout(timer);
        measuring = !!target && service.state.ready && !running;
        if (!measuring) budget = null;
        if (measuring) {
            const input = operation(instruction);
            timer = win.setTimeout(async () => {
                if (version !== budgetVersion) return;
                try {
                    const result = await service.budget(input);
                    if (version === budgetVersion) budget = result;
                } catch {
                    if (version === budgetVersion && service.state.ready) {
                        budget = null;
                        message = "Could not calculate the model’s context budget. Try again.";
                        messageError = true;
                    }
                } finally {
                    if (version === budgetVersion) { measuring = false; update(); }
                }
            }, instruction ? 80 : 0);
        }
        update();
    }

    function update() {
        button.disabled = running || !selectionTarget(view.state);
        if (generate) generate.disabled = running;
        const ready = service.state.ready;
        const canSubmit = ready && !running && !measuring &&
            !!target && !!budget && !budget.issue;
        const messageText = running ? "" :
            contextMessage({ready, hasTarget: !!target, budget, message});
        prompt.render({
            ready, canSubmit, running, budget,
            message: messageText,
            error: messageError || !!budget?.issue,
        });
    }

    function close(forceRestore = false) {
        const mobile = isSheetView(win);
        const restore = forceRestore === true || panel.contains(page.activeElement) || mobile;
        const cancel = running;
        ++generation;
        target = null;
        pending = null;
        message = "";
        messageError = false;
        prompt.close();
        button.setAttribute("aria-expanded", "false");
        if (restore) {
            // On touch layouts the document selection is already restored in
            // ProseMirror state; focusing the editor would summon the keyboard.
            if (mobile) {
                if (page.activeElement && page.activeElement !== page.body) page.activeElement.blur?.();
            } else {
                view.focus();
            }
        }
        if (cancel) void service.cancel?.();
        measure();
    }

    function stop() {
        if (!running || stopping) return;
        const request = activeGeneration;
        stopping = true;
        let result;
        try { result = service.cancel?.(); } catch { result = false; }
        const release = () => {
            if (activeGeneration === request && running) {
                stopping = false;
                update();
            }
        };
        if (result && typeof result.then === "function") {
            result.then(ok => { if (!ok) release(); }, release);
        } else if (!result) release();
    }

    async function submit(instruction) {
        if (running || !target || !service.state.ready || !budget || budget.issue || measuring) return;
        const request = ++generation;
        activeGeneration = request;
        running = true;
        stopping = false;
        message = "";
        messageError = false;
        const requestMode = target.mode;
        const requestContext = requestMode === "edit" ? target.text : null;
        const input = operation(instruction);
        prompt.setValue("");
        update();
        try {
            const output = await service.generateOperation(input);
            if (request !== generation || stopping) return;
            const editing = requestMode === "edit";
            const current = target;
            if (!current || current.mode !== requestMode || current.doc !== view.state.doc) {
                recordExchange(instruction, output, editing, false, requestContext);
                message = invalidTargetMessage(requestMode);
                messageError = true;
                return;
            }
            const tr = editing ? rewriteSelection(view.state, current, output) :
                insertGenerated(view.state, current.at, output);
            if (!tr) {
                recordExchange(instruction, output, editing, false, requestContext);
                message = "The response does not fit here. Change the prompt and try again.";
                messageError = true;
                return;
            }
            const historySaved = recordExchange(instruction, output, editing, true, requestContext);
            let from = editing ? current.from : current.at;
            let end = editing ? current.to : current.at;
            tr.mapping.maps[0]?.forEach((_oldStart, _oldEnd, start, stopPos) => { from = start; end = stopPos; });
            const {selection} = view.state;
            const panelFocused = panel.contains(page.activeElement) || isSheetView(win);
            if (panelFocused && (!editing || (selection.from === current.from && selection.to === current.to))) {
                tr.setSelection(Selection.near(tr.doc.resolve(end), -1));
            }
            if (end > from) tr.setMeta(resultKey, {from, to: end});
            dispatchBlockChange(view, tr);
            if (request !== generation) return;
            target = resultTarget(view.state.doc, from, end);
            message = historySaved ? "" : "This conversation could not be saved in this browser.";
            messageError = false;
            prompt.setContext(target.mode === "edit" ? target.text : "");
            button.setAttribute("aria-expanded", target.mode === "edit" ? "true" : "false");
        } catch (error) {
            if (request === generation) {
                if (error?.code === "cancelled") {
                    message = contextMessages.cancelled;
                    messageError = false;
                } else {
                    message = contextMessages[error?.code] ??
                        (service.state.ready ? "Generation failed. Try again." :
                            "Generation failed. Reload the model, then try again.");
                    messageError = true;
                }
                if (!prompt.value.trim() && instruction) prompt.setValue(instruction);
            }
        } finally {
            if (activeGeneration === request) {
                activeGeneration = 0;
                running = false;
                stopping = false;
                if (request === generation || (!panel.hidden && target)) measure();
                update();
            }
        }
    }

    button.addEventListener("click", () => {
        if (running || button.disabled) return;
        const next = selectionTarget(view.state);
        if (!next) return;
        next.mode = "edit";
        if (!panel.hidden) {
            updatePromptTarget(next);
            return;
        }
        requestAction(next);
    });
    page.addEventListener("click", event => {
        if (resultKey.getState(view.state) && !event.target.closest?.(".ai-edit-result")) {
            view.dispatch(view.state.tr.setMeta(resultKey, null));
        }
    });
    let modelKey;
    const unsubscribeService = service.subscribe(state => {
        const key = state.ready ? state.active : null;
        if (modelKey !== key) {
            modelKey = key;
            if (target && !running) { message = ""; messageError = false; }
            if (state.ready && pending && !running) {
                const action = pending;
                pending = null;
                // Finishing a pending model load opens the ready chat without
                // pulling the caret out of the article or scrolling the page.
                showPrompt(action.target, {focus: false, scroll: false});
                return;
            }
            measure();
        } else update();
    });
    const onTransaction = tr => {
        if (pending && tr?.docChanged) {
            let nextTarget = pending.target;
            if (nextTarget.mode === "edit") nextTarget = mapSelectionTarget(nextTarget, tr);
            else {
                const at = tr.mapping.mapResult(nextTarget.at, -1);
                nextTarget = at.deleted || tr.doc.resolve(at.pos).depth ? null :
                    {...nextTarget, at: at.pos, doc: tr.doc};
            }
            pending = nextTarget ? {target: nextTarget} : null;
        }
        if (target && tr?.docChanged) {
            const editing = target.mode === "edit";
            if (editing) target = mapSelectionTarget(target, tr);
            else {
                const at = tr.mapping.mapResult(target.at, -1);
                target = at.deleted || tr.doc.resolve(at.pos).depth ? null : {...target, at: at.pos, doc: tr.doc};
            }
            if (!target) {
                message = invalidTargetMessage(editing ? "edit" : "generate");
                messageError = true;
                measure();
            }
        }
        update();
    };
    if (service) {
        service.openPanel = openGeneralPanel;
        service.togglePanel = toggleGeneralPanel;
    }
    form?.addEventListener?.("markletto-ai-scope-change", syncScope);
    win?.addEventListener?.("popstate", syncScope);
    win?.addEventListener?.("storage", event => {
        if (!persistentHistory || !store.key) return;
        if (event?.key !== null && event?.key !== store.key) return;
        historyMessages = store.load();
        prompt.setHistory(historyMessages);
    });
    return {
        update: onTransaction,
        openPanel: openGeneralPanel,
        togglePanel: toggleGeneralPanel,
        openGenerate(at) {
            if (running) return;
            const next = {mode: "generate", at, doc: view.state.doc};
            if (!panel.hidden) {
                updatePromptTarget(next);
                return;
            }
            requestAction(next);
        },
        destroy() {
            prompt.destroy();
            try { unsubscribeService?.(); } catch { /* The service may already be gone. */ }
        },
    };
}
