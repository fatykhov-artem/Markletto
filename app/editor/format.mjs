import {Fragment} from "prosemirror-model";
import {TextSelection} from "prosemirror-state";
import {redo, redoDepth, undo, undoDepth} from "prosemirror-history";
import {liftListItem} from "prosemirror-schema-list";
import {dispatchBlockChange, moveBlock, removeBlock} from "./blocks.mjs";
import {resetDividerGuard} from "./divider-guard.mjs";
import {markdownIt, markdownPreservesDocument, parseMarkdown, safeLink, serializeMarkdown} from "./markdown.mjs";
import {isMobileView, MOBILE_UI_QUERY} from "./mobile.mjs";

const formats = new Set(["strong", "em", "strike", "underline", "link", "code"]);
const blockStyles = new Map([
    ["paragraph", null], ["h1", 1], ["h2", 2], ["h3", 3], ["h4", 4],
]);

export function normalizeLinkUrl(value) {
    if (typeof value !== "string") return null;
    const url = value.trim();
    if (!url) return null;
    const href = safeLink(url);
    if (!href || href.startsWith("//")) return null;
    const normalized = markdownIt.normalizeLink(href);
    if (!safeLink(normalized) || !markdownIt.validateLink(normalized)) return null;
    return normalized;
}

export function openExternalLink(popover, adapter, options = {}) {
    return popover?.__marklettoLinkController?.openExternal(adapter, options) === true;
}

export function closeExternalLink(popover, adapter) {
    return popover?.__marklettoLinkController?.closeExternal(adapter) === true;
}

export function middleTruncate(value, maxWidth, measure) {
    const text = String(value ?? "");
    const characters = Array.from(text);
    if (!characters.length || measure(text) <= maxWidth) return text;
    const ellipsis = "...";
    const suffix = characters.slice(-4).join("");
    let best = 0;
    for (let index = 0; index <= Math.max(0, characters.length - 4); index++) {
        const candidate = index === 0 ? `${ellipsis}${suffix}` :
            `${characters.slice(0, index).join("")}${ellipsis}${suffix}`;
        if (measure(candidate) > maxWidth) break;
        best = index;
    }
    const prefix = best ? characters.slice(0, best).join("") : "";
    return `${prefix}${ellipsis}${suffix}`;
}

function selectedText(state, selection = state.selection) {
    const parts = [];
    if (!(selection instanceof TextSelection) || selection.empty) return parts;
    const {from, to} = selection;
    state.doc.nodesBetween(from, to, (node, at, parent) => {
        if (node.isAtom && !node.isText) return false;
        if (node.isText && !parent.type.spec.code) {
            parts.push({node, from: Math.max(from, at), to: Math.min(to, at + node.nodeSize)});
        }
    });
    return parts;
}

function hasFormat(parts, mark) {
    return parts.length > 0 && parts.every(({node}) => mark.isInSet(node.marks));
}

function canonicalInline(block) {
    const parts = [];
    block.forEach(node => {
        if (!node.isText) {
            parts.push(node);
            return;
        }
        const marks = node.marks.filter(mark => mark.type.name !== "literal");
        for (const piece of node.text.match(/\s+|\S+/gu)) {
            // CommonMark can place whitespace outside emphasis without changing
            // the text or the marks on any visible characters.
            parts.push(node.type.schema.text(piece, /\S/u.test(piece) ? marks : []));
        }
    });
    return Fragment.fromArray(parts);
}

function canPersist(tr, parts) {
    const positions = new Set(parts.map(({from}) => tr.doc.resolve(from).before()));
    for (const at of positions) {
        const block = tr.doc.nodeAt(at);
        const root = tr.doc.type.create(null, block);
        const reopened = parseMarkdown(serializeMarkdown(root));
        if (reopened.childCount !== 1 || reopened.firstChild.type !== block.type ||
            !canonicalInline(reopened.firstChild).eq(canonicalInline(block))) return false;
    }
    return true;
}

function emptySelectionMarks(state, selection = state.selection) {
    if (!(selection instanceof TextSelection) || !selection.empty) return null;
    if (selection.$from.parent.type.spec.code) return null;
    return state.storedMarks ?? selection.$from.marks();
}

export function activeFormat(state, kind) {
    if (!formats.has(kind)) return false;
    const type = state.schema.marks[kind];
    const parts = selectedText(state);
    if (parts.length) return hasFormat(parts, type);
    if (kind === "link") return false;
    const marks = emptySelectionMarks(state);
    return !!marks && !!type.isInSet(marks);
}

function blockStyleSelection(state, selection = state.selection) {
    const {from, to, empty} = selection;
    const {doc} = state;
    const {paragraph, heading, code_block} = state.schema.nodes;
    const blocks = [];
    let blocked = false;
    const serviceTail = (node, parent, index) => parent === doc && index === doc.childCount - 1 &&
        node.type === paragraph && node.childCount === 0;
    if (empty) {
        const $from = selection.$from;
        const node = $from.parent;
        if (node.type === code_block) return {blocks, blocked: true};
        if (node.type === paragraph || node.type === heading) {
            const depth = $from.depth;
            const parent = $from.node(depth - 1);
            const index = $from.index(depth - 1);
            if (!serviceTail(node, parent, index)) {
                blocks.push({at: $from.before(depth), node, parent, index});
            }
        }
        return {blocks, blocked};
    }
    function visit(node, nodePos, parent, index) {
        const nodeEnd = nodePos + node.nodeSize;
        if (!(from < nodeEnd && to > nodePos)) return;
        if (node.type === code_block) {
            blocked = true;
            return;
        }
        if (node.type === paragraph || node.type === heading) {
            if (!serviceTail(node, parent, index)) blocks.push({at: nodePos, node, parent, index});
            return;
        }
        node.forEach((child, offset, childIndex) => {
            visit(child, nodePos + 1 + offset, node, childIndex);
        });
    }
    doc.forEach((node, offset, index) => visit(node, offset, doc, index));
    return {blocks, blocked};
}

function blockStyleTarget(state, style) {
    if (!blockStyles.has(style)) return null;
    const level = blockStyles.get(style);
    return {
        type: level === null ? state.schema.nodes.paragraph : state.schema.nodes.heading,
        attrs: level === null ? null : {level},
    };
}

function isTargetBlock(node, target) {
    return node.type === target.type && (target.attrs === null || node.attrs.level === target.attrs.level);
}

export function selectionMatchesBlockStyle(state, style, selection = state.selection) {
    const target = blockStyleTarget(state, style);
    if (!target) return false;
    const {blocks, blocked} = blockStyleSelection(state, selection);
    return !blocked && blocks.length > 0 && blocks.every(({node}) => isTargetBlock(node, target));
}

export function activeBlockStyle(state, selection = state.selection) {
    const node = blockStyleSelection(state, selection).blocks[0]?.node;
    if (node?.type === state.schema.nodes.heading) {
        const level = node.attrs.level;
        return level >= 1 && level <= 6 ? `h${level}` : "paragraph";
    }
    return "paragraph";
}

export function blockStyleDisabled(state, style, selection = state.selection) {
    if (!blockStyles.has(style)) return true;
    if (selectionMatchesBlockStyle(state, style, selection)) return false;
    return applyBlockStyle(state, style, selection) === null;
}

export function applyBlockStyle(state, style, selection = state.selection) {
    const target = blockStyleTarget(state, style);
    if (!target) return null;
    const {blocks, blocked} = blockStyleSelection(state, selection);
    if (blocked || !blocks.length) return null;
    const tr = state.tr;
    let changed = false;
    for (const {at, node, parent, index} of blocks) {
        if (isTargetBlock(node, target)) continue;
        if (!parent.canReplaceWith(index, index + 1, target.type)) return null;
        tr.setNodeMarkup(at, target.type, target.attrs);
        changed = true;
    }
    if (!changed || !markdownPreservesDocument(tr.doc)) return null;
    if (selection !== state.selection && selection instanceof TextSelection) {
        try { tr.setSelection(TextSelection.create(tr.doc, selection.from, selection.to)); }
        catch { /* Keep the mapped selection if positions are no longer valid. */ }
    }
    return tr;
}

function topLevelSelection(state) {
    const {doc, selection} = state;
    const blocks = [];
    if (selection.empty) {
        const $from = selection.$from;
        if ($from.depth === 0) {
            if (selection.node?.isBlock && selection.from < doc.content.size) {
                const index = doc.resolve(selection.from).index(0);
                const node = doc.child(index);
                const at = doc.resolve(0).posAtIndex(index);
                blocks.push({at, node, parent: doc, index});
            }
        } else {
            const index = $from.index(0);
            const node = doc.child(index);
            const at = doc.resolve(0).posAtIndex(index);
            blocks.push({at, node, parent: doc, index});
        }
    } else {
        doc.forEach((node, offset, index) => {
            if (selection.from < offset + node.nodeSize && selection.to > offset) {
                blocks.push({at: offset, node, parent: doc, index});
            }
        });
    }
    while (blocks.length > 1) {
        const last = blocks[blocks.length - 1];
        if (last.parent === doc && last.index === doc.childCount - 1 &&
            last.node.type === state.schema.nodes.paragraph && last.node.childCount === 0) blocks.pop();
        else break;
    }
    return blocks;
}

function mapBlockSelection(tr, selection, blocks, newStarts) {
    if (!(selection instanceof TextSelection)) {
        const index = blocks.findIndex(({at, node}) =>
            selection.from >= at && selection.to <= at + node.nodeSize);
        if (index < 0) return;
        try {
            tr.setSelection(TextSelection.create(tr.doc, newStarts[index]));
        } catch { /* Keep the mapped selection if the target is a block boundary. */ }
        return;
    }
    const mapPos = pos => {
        for (let i = 0; i < blocks.length; i++) {
            const {at, node} = blocks[i];
            if (pos < at || pos > at + node.nodeSize) continue;
            const offset = Math.max(0, Math.min(node.content.size, pos - (at + 1)));
            return newStarts[i] + offset;
        }
        return null;
    };
    const anchor = mapPos(selection.anchor);
    const head = mapPos(selection.head);
    if (anchor === null || head === null) return;
    try {
        tr.setSelection(TextSelection.create(tr.doc, anchor, head));
    } catch { /* Keep the mapped selection if the target positions are block boundaries. */ }
}

function parseLines(schema, text) {
    const parts = [];
    text.split("\n").forEach((line, index) => {
        if (index) parts.push(schema.nodes.hard_break.create());
        if (line) parts.push(schema.text(line));
    });
    return Fragment.fromArray(parts);
}

function listAncestor(selection, types) {
    const {$from, $to} = selection;
    for (let depth = $from.depth; depth >= 1; depth--) {
        const node = $from.node(depth);
        if (!types.includes(node.type)) continue;
        if ($to.depth >= depth && $to.node(depth) === node) return {depth, node};
        return null;
    }
    return null;
}

export function applyListStyle(state, kind) {
    const {schema, selection} = state;
    const {bullet_list, ordered_list, paragraph, heading, list_item} = schema.nodes;
    const ordered = kind === "ordered";
    if (!ordered && kind !== "bullet") return null;
    const listType = ordered ? ordered_list : bullet_list;
    const otherList = ordered ? bullet_list : ordered_list;
    const attrs = ordered ? {order: 1, tight: true} : {tight: true};

    const ancestor = listAncestor(selection, [bullet_list, ordered_list]);
    if (ancestor) {
        let lifted = null;
        if (ancestor.node.type === listType) {
            liftListItem(list_item)(state, tr => { lifted = tr; });
            return lifted && markdownPreservesDocument(lifted.doc) ? lifted : null;
        }
        const tr = state.tr.setNodeMarkup(
            selection.$from.before(ancestor.depth), listType,
            {order: 1, tight: ancestor.node.attrs.tight ?? true},
        );
        return tr.docChanged && markdownPreservesDocument(tr.doc) ? tr : null;
    }

    const blocks = topLevelSelection(state);
    if (!blocks.length) return null;
    if (blocks.every(({node}) => node.type === listType || node.type === otherList)) {
        if (blocks.every(({node}) => node.type === listType)) {
            const tr = state.tr;
            for (const {at, node} of [...blocks].reverse()) {
                const children = [];
                node.forEach(item => item.forEach(child => children.push(child)));
                tr.replaceWith(at, at + node.nodeSize, Fragment.fromArray(children));
            }
            return tr.docChanged && markdownPreservesDocument(tr.doc) ? tr : null;
        }
        const tr = state.tr;
        for (const {at, node} of blocks) {
            if (node.type !== listType) {
                tr.setNodeMarkup(at, listType, {order: 1, tight: node.attrs.tight ?? true});
            }
        }
        return tr.docChanged && markdownPreservesDocument(tr.doc) ? tr : null;
    }
    if (!blocks.every(({node}) => node.type === paragraph || node.type === heading)) return null;
    const items = blocks.map(({node}) => list_item.create(null, paragraph.create(null, node.content)));
    const emptyItems = blocks.every(({node}) => node.childCount === 0);
    const listAttrs = emptyItems ? {...attrs, tight: false} : attrs;
    const list = listType.create(listAttrs, items);
    const start = blocks[0].at;
    const last = blocks[blocks.length - 1];
    const end = last.at + last.node.nodeSize;
    const newStarts = [];
    let cursor = start + 3;
    for (const {node} of blocks) {
        newStarts.push(cursor);
        cursor += node.content.size + 4;
    }
    const tr = state.tr.replaceWith(start, end, list);
    mapBlockSelection(tr, state.selection, blocks, newStarts);
    return tr.docChanged && markdownPreservesDocument(tr.doc) ? tr : null;
}

export function applyCodeBlock(state) {
    const {schema} = state;
    const {code_block, paragraph, heading, hard_break, soft_break} = schema.nodes;
    const blocks = topLevelSelection(state);
    if (!blocks.length) return null;
    if (blocks.every(({node}) => node.type === code_block)) {
        const replacements = blocks.map(({node}) =>
            paragraph.create(null, node.textContent ? parseLines(schema, node.textContent) : null));
        const newStarts = [];
        let cursor = blocks[0].at;
        for (const replacement of replacements) {
            newStarts.push(cursor + 1);
            cursor += replacement.nodeSize;
        }
        const tr = state.tr;
        for (let i = blocks.length - 1; i >= 0; i--) {
            const {at, node} = blocks[i];
            tr.replaceWith(at, at + node.nodeSize, replacements[i]);
        }
        mapBlockSelection(tr, state.selection, blocks, newStarts);
        return tr.docChanged && markdownPreservesDocument(tr.doc) ? tr : null;
    }
    if (!blocks.every(({node}) => node.type === paragraph || node.type === heading)) return null;
    let unsupported = false;
    for (const {node} of blocks) {
        node.descendants(child => {
            if (!child.isText && child.isAtom && child.type !== hard_break && child.type !== soft_break) {
                unsupported = true;
            }
        });
    }
    if (unsupported) return null;
    const replacements = blocks.map(({node}) => {
        const text = node.textBetween(0, node.content.size, "\n", child =>
            child.type === hard_break || child.type === soft_break ? "\n" : "");
        const content = text ? schema.text(text) : null;
        return code_block.create({params: "", collapse: true}, content);
    });
    const newStarts = [];
    let cursor = blocks[0].at;
    for (const replacement of replacements) {
        newStarts.push(cursor + 1);
        cursor += replacement.nodeSize;
    }
    const tr = state.tr;
    for (let i = blocks.length - 1; i >= 0; i--) {
        const {at, node} = blocks[i];
        tr.replaceWith(at, at + node.nodeSize, replacements[i]);
    }
    mapBlockSelection(tr, state.selection, blocks, newStarts);
    return tr.docChanged && markdownPreservesDocument(tr.doc) ? tr : null;
}

export function applyFormat(state, kind, url, range = state.selection) {
    if (!formats.has(kind)) return null;
    const parts = selectedText(state, range);
    const type = state.schema.marks[kind];
    if (!parts.length) {
        if (kind === "link") return null;
        const current = emptySelectionMarks(state, range);
        if (!current) return null;
        const marks = type.isInSet(current)
            ? type.removeFromSet(current)
            : type.create().addToSet(current);
        return state.tr.setStoredMarks(marks);
    }
    let mark;
    if (kind === "link" && url !== "") {
        const normalized = normalizeLinkUrl(url);
        if (!normalized) return null;
        mark = type.create({href: normalized});
    } else if (kind !== "link" && !hasFormat(parts, type)) {
        mark = type.create();
    }
    const tr = state.tr;
    for (const {from, to} of parts) {
        if (mark) tr.addMark(from, to, mark);
        else tr.removeMark(from, to, type);
    }
    return tr.docChanged && canPersist(tr, parts) ? tr : null;
}

export function mountFormatting(view, toolbar, promptPanel) {
    const page = toolbar.ownerDocument;
    const win = page.defaultView;
    const buttons = [...toolbar.querySelectorAll("[data-mark]")];
    const linkButton = toolbar.querySelector('[data-mark="link"]');
    const linkPopover = page.getElementById("editor-link");
    const linkForm = linkPopover?.querySelector("[data-link-form]");
    const linkView = linkPopover?.querySelector("[data-link-view]");
    const input = linkPopover?.querySelector("[data-link-input]");
    const applyLink = linkPopover?.querySelector("[data-apply-link]");
    const confirmIcon = linkPopover?.querySelector("[data-link-confirm-icon]");
    const removeLink = linkPopover?.querySelector("[data-remove-link]");
    const cancelLink = linkPopover?.querySelector("[data-cancel-link]");
    const destination = linkPopover?.querySelector("[data-link-destination]");
    const openLink = linkPopover?.querySelector("[data-open-link]");
    const copyLink = linkPopover?.querySelector("[data-copy-link]");
    const copyIcon = linkPopover?.querySelector("[data-copy-link-icon]");
    const editLink = linkPopover?.querySelector("[data-edit-link]");
    const unlinkLink = linkPopover?.querySelector("[data-unlink-link]");
    const promptBackdrop = page.querySelector("[data-prompt-backdrop]");
    const typeTrigger = toolbar.querySelector(".type-trigger");
    const typeLabel = toolbar.querySelector("[data-type-label]");
    const typeIcon = toolbar.querySelector("[data-type-icon]");
    const typeMenu = page.getElementById?.("editor-block-type-menu") ||
        toolbar.querySelector("#editor-block-type-menu");
    const typeOptions = [...(typeMenu?.querySelectorAll("[data-block-style]") || [])];
    const moreButton = toolbar.querySelector("[data-format-more]");
    const moreMenu = page.getElementById?.("editor-more-menu") || toolbar.querySelector("#editor-more-menu");
    const moreActions = [...(moreMenu?.querySelectorAll("[data-toolbar-action]") || [])];
    const mobile = () => isMobileView(win);
    const tableTarget = target => !!target?.closest?.(".table-node, .mk-table-ui");
    const measureCanvas = page.createElement("canvas");
    let dismissed = null;
    let selecting = false;
    let linkTarget = null;
    let copyResetTimer = null;
    let typeMenuOpen = false;
    let keyboardTypeOpen = false;
    let typeTarget = null;
    let typePendingTarget = null;
    let moreMenuOpen = false;
    let moreTarget = null;
    let mobileEditorActive = false;

    function setLinkOpen(open) {
        const root = page.documentElement;
        if (!root?.dataset) return;
        if (open) root.dataset.linkOpen = "true";
        else delete root.dataset.linkOpen;
    }

    function topLevelIndex(state) {
        const active = page.activeElement;
        const tableNode = active?.closest?.(".table-node");
        if (tableNode && view.dom.contains(tableNode)) {
            let top = tableNode;
            while (top.parentElement && top.parentElement !== view.dom) top = top.parentElement;
            const index = [...view.dom.children].indexOf(top);
            if (index >= 0 && index < state.doc.childCount) return index;
        }
        const {doc, selection} = state;
        let found = 0;
        doc.forEach((node, offset, index) => {
            if (selection.from >= offset && selection.from <= offset + node.nodeSize) found = index;
        });
        return found;
    }

    function isServiceTail(doc, index) {
        if (index !== doc.childCount - 1) return false;
        const node = doc.child(index);
        return node.type === doc.type.schema.nodes.paragraph && node.childCount === 0;
    }

    function toolbarBlockKind() {
        const active = page.activeElement;
        if (active?.closest?.(".code-block-editor, .cm-content")) return "code";
        const {selection} = view.state;
        if (selection.node) {
            const name = selection.node.type.name;
            if (name === "image_placeholder" || name === "image") return "image";
            if (name === "horizontal_rule") return "divider";
            if (name === "code_block") return "code";
        }
        const node = selection.$from.parent;
        if (node?.type?.spec?.code || node?.type?.name === "code_block") return "code";
        if (node?.type?.name === "horizontal_rule") return "divider";
        if (node?.type?.name === "image_placeholder" || node?.type?.name === "image") return "image";
        return "text";
    }

    function syncMoreActions() {
        if (!moreMenu) return;
        const {doc} = view.state;
        const index = moreMenuOpen && moreTarget?.doc === doc ? moreTarget.index : topLevelIndex(view.state);
        const contentCount = doc.childCount - (isServiceTail(doc, doc.childCount - 1) ? 1 : 0);
        const tail = isServiceTail(doc, index);
        const emptyDocument = doc.childCount === 1 && isServiceTail(doc, 0);
        for (const button of moreActions) {
            const action = button.dataset.toolbarAction;
            let disabled = false;
            if (action === "undo") disabled = undoDepth(view.state) === 0;
            else if (action === "redo") disabled = redoDepth(view.state) === 0;
            else if (action === "move-up") disabled = tail || index <= 0;
            else if (action === "move-down") disabled = tail || index >= contentCount - 1;
            else if (action === "delete") disabled = emptyDocument || (tail && contentCount === 0);
            button.disabled = disabled;
        }
    }

    function place() {
        if (mobile()) {
            toolbar.style.removeProperty("left");
            toolbar.style.removeProperty("top");
            linkPopover?.style.removeProperty("left");
            linkPopover?.style.removeProperty("top");
            if (typeMenuOpen) placeTypeMenu();
            if (moreMenuOpen) placeMoreMenu();
            if (linkTarget) placeLinkPopover();
            return;
        }
        if (linkTarget) placeLinkPopover();
        const {from, to} = view.state.selection;
        const start = view.coordsAtPos(from, 1);
        const end = view.coordsAtPos(to, -1);
        const {clientWidth: width, clientHeight: height} = page.documentElement;
        if (end.bottom < 0 || start.top > height) {
            if (!linkTarget) {
                closeTypeMenu();
                toolbar.hidden = true;
            }
            return;
        }
        const x = (start.left + end.left) / 2 - toolbar.offsetWidth / 2;
        const above = start.top - toolbar.offsetHeight - 8;
        const y = above >= 8 ? above : Math.min(start.bottom + 8, end.bottom + 8);
        toolbar.style.left = `${Math.max(8, Math.min(x, width - toolbar.offsetWidth - 8))}px`;
        toolbar.style.top = `${Math.max(8, Math.min(y, height - toolbar.offsetHeight - 8))}px`;
        if (typeMenuOpen) placeTypeMenu();
    }

    function placeLinkPopover() {
        if (!linkPopover || !linkTarget || linkPopover.hidden) return;
        if (mobile()) {
            linkPopover.style.removeProperty("left");
            linkPopover.style.removeProperty("top");
            return;
        }
        const {clientWidth: width, clientHeight: height} = page.documentElement;
        let x;
        let y;
        if (linkTarget.external) {
            const rect = linkTarget.adapter?.anchorRect?.() || {left: 0, right: 0, top: 0, bottom: 0};
            const left = rect.left ?? 0;
            const right = rect.right ?? left;
            const top = rect.top ?? 0;
            const bottom = rect.bottom ?? top;
            x = (left + right) / 2 - linkPopover.offsetWidth / 2;
            const above = top - linkPopover.offsetHeight - 8;
            y = above >= 8 ? above : Math.min(bottom + 8, height - linkPopover.offsetHeight - 8);
        } else {
            const {from, to} = linkTarget.selection;
            const start = view.coordsAtPos(from, 1);
            const end = view.coordsAtPos(to, -1);
            x = (start.left + end.left) / 2 - linkPopover.offsetWidth / 2;
            const above = start.top - linkPopover.offsetHeight - 8;
            y = above >= 8 ? above : Math.min(start.bottom + 8, end.bottom + 8);
        }
        linkPopover.style.left = `${Math.max(8, Math.min(x, width - linkPopover.offsetWidth - 8))}px`;
        linkPopover.style.top = `${Math.max(8, Math.min(y, height - linkPopover.offsetHeight - 8))}px`;
    }

    function linkAtPosition(pos, expectedHref = null) {
        const {doc, schema} = view.state;
        const linkType = schema.marks.link;
        const size = doc.content.size;
        const clamped = Math.max(0, Math.min(pos, size));
        const candidates = [];
        for (const candidate of [clamped, clamped - 1, clamped + 1]) {
            if (candidate < 0 || candidate > size) continue;
            const $candidate = doc.resolve(candidate);
            for (const marks of [$candidate.marks?.() || [], $candidate.nodeAfter?.marks || [],
                $candidate.nodeBefore?.marks || []]) {
                const mark = linkType.isInSet(marks);
                if (mark?.attrs?.href && !candidates.includes(mark.attrs.href)) {
                    candidates.push(mark.attrs.href);
                }
            }
        }
        const href = expectedHref && candidates.includes(expectedHref) ? expectedHref : candidates[0] || null;
        if (!href) return null;
        const $pos = doc.resolve(clamped);
        let depth = $pos.depth;
        while (depth > 0 && !$pos.node(depth).isTextblock) depth--;
        if (depth <= 0) return null;
        const block = $pos.node(depth);
        const blockStart = $pos.before(depth) + 1;
        const segments = [];
        block.forEach((child, offset) => {
            if (!child.isText) return;
            const mark = linkType.isInSet(child.marks);
            if (!mark || mark.attrs.href !== href) return;
            const start = blockStart + offset;
            const end = start + child.nodeSize;
            const last = segments[segments.length - 1];
            if (last && last.to === start) last.to = end;
            else segments.push({from: start, to: end});
        });
        const hit = segments.find(segment => clamped >= segment.from && clamped <= segment.to);
        return hit ? {href, ...hit} : null;
    }

    function resetCopyButton() {
        if (copyResetTimer !== null) {
            win.clearTimeout(copyResetTimer);
            copyResetTimer = null;
        }
        copyIcon?.setAttribute("href", "#i-copy");
        if (copyLink) {
            copyLink.title = "Copy link";
            copyLink.setAttribute("aria-label", "Copy link");
        }
    }

    function measureBlockWidth() {
        if (!destination) return 0;
        return destination.getBoundingClientRect().width || destination.clientWidth;
    }

    function updateLinkDisplay() {
        if (!linkTarget || linkTarget.mode !== "view" || !destination) return;
        const href = linkTarget.href;
        destination.removeAttribute?.("href");
        openLink?.setAttribute("href", href);
        destination.title = href;
        const style = win.getComputedStyle(destination);
        let measure = text => Array.from(text).length * 7.5;
        try {
            const context = measureCanvas.getContext("2d");
            if (context) {
                context.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
                measure = text => context.measureText(text).width;
            }
        } catch { /* Fallback to character width estimate. */ }
        const available = measureBlockWidth();
        destination.textContent = available > 0 ? middleTruncate(href, available, measure) : href;
    }

    function updateConfirmState() {
        const normalized = normalizeLinkUrl(input?.value || "");
        if (applyLink) applyLink.disabled = !normalized;
        return normalized;
    }

    function syncBlockType(selection = view.state.selection) {
        const style = activeBlockStyle(view.state, selection);
        const option = typeOptions.find(item => item.dataset.blockStyle === style);
        if (option) {
            if (typeLabel) typeLabel.textContent = option.dataset.label;
            if (typeIcon) typeIcon.setAttribute("href", `#${option.dataset.icon}`);
        } else if (/^h[1-6]$/u.test(style)) {
            if (typeLabel) typeLabel.textContent = `Heading ${style.slice(1)}`;
            if (typeIcon) typeIcon.setAttribute("href", "#i-heading-4");
        }
        for (const item of typeOptions) {
            item.setAttribute("aria-checked", String(item.dataset.blockStyle === style));
            item.disabled = blockStyleDisabled(view.state, item.dataset.blockStyle, selection);
        }
    }

    function captureTypeTarget() {
        return {doc: view.state.doc, selection: view.state.selection};
    }

    function typeTargetIsValid(target) {
        if (!target?.selection) return false;
        const {doc} = view.state;
        if (target.doc !== doc) return false;
        const {from, to} = target.selection;
        if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < from ||
            to > doc.content.size) return false;
        try {
            doc.resolve(from);
            doc.resolve(to);
        } catch {
            return false;
        }
        return true;
    }

    function placeTypeMenu() {
        if (!typeMenuOpen || !typeMenu || !typeTrigger) return;
        for (const property of ["left", "top", "right", "bottom", "position", "width", "max-width", "max-height"]) {
            typeMenu.style.removeProperty(property);
        }
        const visual = win.visualViewport;
        const viewport = {
            left: visual?.offsetLeft ?? 0,
            top: visual?.offsetTop ?? 0,
            width: visual?.width ?? page.documentElement.clientWidth,
            height: visual?.height ?? page.documentElement.clientHeight,
        };
        const margin = 8;
        const gap = 10;
        const mobileMode = mobile();
        const availableWidth = Math.max(0, viewport.width - 2 * margin);
        typeMenu.style.position = "fixed";
        typeMenu.style.maxWidth = `${availableWidth}px`;
        const width = Math.min(mobileMode ? 193 : 188, availableWidth);
        typeMenu.style.width = `${width}px`;
        const trigger = typeTrigger.getBoundingClientRect();
        const naturalHeight = typeMenu.scrollHeight;
        const spaceBelow = Math.max(0, viewport.top + viewport.height - margin - (trigger.bottom + gap));
        const spaceAbove = Math.max(0, trigger.top - gap - (viewport.top + margin));
        const placeTop = spaceAbove >= naturalHeight || spaceAbove > spaceBelow;
        const available = Math.max(0, Math.floor(placeTop ? spaceAbove : spaceBelow));
        typeMenu.style.maxHeight = `${available}px`;
        const height = Math.min(naturalHeight, available);
        const leftLimit = viewport.left + margin;
        const rightLimit = viewport.left + viewport.width - margin;
        let left;
        if (mobileMode) {
            left = Math.max(leftLimit, Math.min(trigger.left, rightLimit - width));
        } else {
            left = trigger.left;
            if (trigger.left + width > rightLimit) {
                left = trigger.right - width >= leftLimit ? trigger.right - width : rightLimit - width;
            }
            left = Math.max(leftLimit, Math.min(left, rightLimit - width));
        }
        const top = placeTop
            ? Math.max(viewport.top + margin, trigger.top - gap - height)
            : Math.min(viewport.top + viewport.height - margin - height, trigger.bottom + gap);
        typeMenu.style.left = `${left}px`;
        typeMenu.style.top = `${top}px`;
    }

    function closeTypeMenu(restoreFocus = false) {
        if (!typeMenu) return;
        typeMenuOpen = false;
        typeTarget = null;
        typePendingTarget = null;
        typeMenu.hidden = true;
        for (const property of ["left", "top", "right", "bottom", "position", "width", "max-width", "max-height"]) {
            typeMenu.style.removeProperty(property);
        }
        typeTrigger?.setAttribute("aria-expanded", "false");
        if (restoreFocus) typeTrigger?.focus({preventScroll: true});
    }

    function placeMoreMenu() {
        if (!moreMenuOpen || !moreMenu || !moreButton) return;
        const visual = win.visualViewport;
        const viewport = {
            left: visual?.offsetLeft ?? 0,
            top: visual?.offsetTop ?? 0,
            width: visual?.width ?? page.documentElement.clientWidth,
            height: visual?.height ?? page.documentElement.clientHeight,
        };
        const margin = 8;
        const gap = 8;
        const trigger = moreButton.getBoundingClientRect();
        const width = Math.min(204, Math.max(0, viewport.width - 2 * margin));
        const naturalHeight = moreMenu.scrollHeight || 240;
        const spaceAbove = Math.max(0, trigger.top - gap - (viewport.top + margin));
        const spaceBelow = Math.max(0, viewport.top + viewport.height - margin - (trigger.bottom + gap));
        const placeTop = spaceAbove >= naturalHeight || spaceAbove > spaceBelow;
        const available = Math.max(0, Math.floor(placeTop ? spaceAbove : spaceBelow));
        const leftLimit = viewport.left + margin;
        const rightLimit = viewport.left + viewport.width - margin;
        const left = Math.max(leftLimit, Math.min(trigger.right - width, rightLimit - width));
        const height = Math.min(naturalHeight, available);
        const top = placeTop
            ? Math.max(viewport.top + margin, trigger.top - gap - height)
            : Math.min(viewport.top + viewport.height - margin - height, trigger.bottom + gap);
        moreMenu.style.width = `${width}px`;
        moreMenu.style.maxHeight = `${available}px`;
        moreMenu.style.left = `${left}px`;
        moreMenu.style.top = `${top}px`;
    }

    function closeMoreMenu(restoreFocus = false) {
        if (!moreMenu) return;
        moreMenuOpen = false;
        moreTarget = null;
        moreMenu.hidden = true;
        moreButton?.setAttribute("aria-expanded", "false");
        if (restoreFocus) moreButton?.focus({preventScroll: true});
    }

    function openMoreMenu(focusFirst = false) {
        if (!moreMenu || !moreButton) return;
        resetDividerGuard(view);
        closeTypeMenu();
        closeLink();
        moreTarget = {doc: view.state.doc, index: topLevelIndex(view.state)};
        moreMenu.hidden = false;
        moreMenuOpen = true;
        moreButton.setAttribute("aria-expanded", "true");
        syncMoreActions();
        placeMoreMenu();
        if (focusFirst) {
            const first = moreActions.find(button => !button.disabled);
            (first || moreButton).focus({preventScroll: true});
        }
    }

    function runToolbarAction(action) {
        const targetIndex = moreTarget?.doc === view.state.doc ? moreTarget.index : topLevelIndex(view.state);
        resetDividerGuard(view);
        closeTypeMenu();
        closeMoreMenu();
        const {state, dispatch} = view;
        if (action === "undo") {
            undo(state, dispatch);
        } else if (action === "redo") {
            redo(state, dispatch);
        } else {
            let tr = null;
            if (action === "move-up") tr = moveBlock(state, targetIndex, targetIndex - 1);
            else if (action === "move-down") tr = moveBlock(state, targetIndex, targetIndex + 2);
            else if (action === "delete") tr = removeBlock(state, targetIndex);
            if (tr) dispatchBlockChange(view, tr);
        }
        view.focus?.();
        update();
        return true;
    }

    function openTypeMenu(focusCurrent = false, target = null) {
        if (!typeMenu || !typeTrigger) return;
        resetDividerGuard(view);
        closeMoreMenu();
        closeLink();
        typeTarget = target || captureTypeTarget();
        typePendingTarget = null;
        typeMenu.hidden = false;
        typeMenuOpen = true;
        typeTrigger.setAttribute("aria-expanded", "true");
        syncBlockType(typeTarget.selection);
        placeTypeMenu();
        if (focusCurrent) {
            const current = typeOptions.find(item => item.getAttribute("aria-checked") === "true") || typeOptions[0];
            current?.focus({preventScroll: true});
        }
    }

    function focusKeepsTypeMenu(target) {
        if (!target) return true;
        if (typeMenu?.contains(target) || target === typeTrigger) return true;
        if (!mobile()) return false;
        return target === page.body || target === page.documentElement ||
            toolbar.contains(target) || view.dom?.contains?.(target);
    }

    function closeLink() {
        const external = linkTarget?.external ? linkTarget.adapter : null;
        linkTarget = null;
        setLinkOpen(false);
        if (linkPopover?.contains(page.activeElement)) page.activeElement.blur?.();
        if (linkPopover) {
            linkPopover.hidden = true;
            linkPopover.removeAttribute("data-mode");
            linkPopover.style.removeProperty("left");
            linkPopover.style.removeProperty("top");
        }
        linkButton?.setAttribute("aria-expanded", "false");
        input?.removeAttribute("aria-invalid");
        if (input) input.value = "";
        resetCopyButton();
        external?.onClose?.();
    }

    function showLink(mode, focus = true) {
        if (!linkPopover || !linkTarget) return;
        linkTarget.mode = mode;
        closeTypeMenu();
        closeMoreMenu();
        toolbar.hidden = true;
        linkPopover.hidden = false;
        if (linkTarget.external) linkTarget.adapter?.onShow?.(mode);
        if (mobile()) setLinkOpen(true);
        linkPopover.dataset.mode = mode;
        linkButton.setAttribute("aria-expanded", "true");
        const editing = mode === "add" || mode === "edit";
        if (linkForm) linkForm.hidden = !editing;
        if (linkView) linkView.hidden = editing;
        if (removeLink) removeLink.hidden = mode !== "edit";
        if (confirmIcon) confirmIcon.setAttribute("href", mode === "edit" || mobile() ? "#i-check" : "#i-arrow-up-right");
        if (editing) {
            if (input) {
                input.placeholder = mobile() ? "https://" : "Paste a link...";
                input.value = mode === "edit" ? linkTarget.href : "";
                input.removeAttribute("aria-invalid");
            }
            updateConfirmState();
            if (focus && input) {
                input.focus({preventScroll: true});
                if (mode === "edit") input.select();
                else input.setSelectionRange?.(0, 0);
            }
        } else {
            resetCopyButton();
            updateLinkDisplay();
            if (focus) openLink?.focus({preventScroll: true});
        }
        place();
        if (mode === "view") {
            updateLinkDisplay();
            win.requestAnimationFrame?.(() => {
                if (linkTarget?.mode === "view" && !linkPopover.hidden) {
                    placeLinkPopover();
                    updateLinkDisplay();
                }
            });
            page.fonts?.ready?.then?.(() => {
                if (linkTarget?.mode === "view" && !linkPopover.hidden) updateLinkDisplay();
            });
        }
    }

    function update(tr) {
        const mobileMode = mobile();
        const tableFocus = tableTarget(page.activeElement);
        const tableSelected = view.state.selection?.node?.type?.name === "table";
        const tableActive = tableFocus || tableSelected ||
            !!page.querySelector?.(".table-node [data-selected], .table-toolbar:not([hidden])");
        if (!mobileMode) mobileEditorActive = false;
        if (mobileMode && tableActive) mobileEditorActive = false;
        if (mobileMode && !tableActive && tr && (tr.docChanged || tr.selectionSet) &&
            (view.hasFocus?.() || view.dom.contains(page.activeElement))) {
            mobileEditorActive = true;
        }
        if (typeMenuOpen && tr?.docChanged) closeTypeMenu();
        if (moreMenuOpen && tr?.docChanged) closeMoreMenu(false);
        const {doc, selection} = view.state;
        if (linkTarget && !linkTarget.external) {
            const target = tr?.docChanged && doc === tr.doc ? linkTarget.selection.map(doc, tr.mapping) :
                linkTarget.selection;
            const selectionMatches = linkTarget.mode !== "add" || target.eq(selection);
            if (!selectionMatches || (linkTarget.doc !== doc &&
                (!tr?.docChanged || !target.content().eq(linkTarget.content)))) {
                const restore = linkPopover?.contains(page.activeElement);
                closeLink();
                if (restore) view.focus();
            } else {
                linkTarget.selection = target;
                linkTarget.doc = doc;
            }
        }
        if (dismissed && !dismissed.eq(selection)) {
            dismissed = null;
        }
        const parts = selectedText(view.state);
        const active = page.activeElement;
        const toolbarFocus = toolbar.contains(active);
        const ownsFocus = toolbarFocus || typeMenu?.contains(active) || moreMenu?.contains(active) ||
            promptPanel?.contains(active) || linkPopover?.contains(active);
        const outsideField = active && !view.dom.contains(active) && !ownsFocus &&
            active.matches?.("input, textarea, select");
        const editorActive = !tableActive &&
            (!!view.hasFocus?.() || (!!active && view.dom.contains(active)));
        const aiOpen = !!promptPanel && !promptPanel.hidden;
        const codeSettingsOpen = mobileMode && !!page.querySelector?.(".code-settings:not([hidden])");
        const overlayOpen = !!page.querySelector?.("dialog[open], .block-picker:not([hidden])") ||
            codeSettingsOpen;
        const modalBlocked = mobileMode && (aiOpen || overlayOpen);
        const mobileVisible = mobileMode && !tableActive &&
            !outsideField && !aiOpen && !overlayOpen &&
            (editorActive || parts.length > 0 || toolbarFocus || mobileEditorActive);
        const visible = !tableActive && !linkTarget && !dismissed && !modalBlocked &&
            (mobileMode ? mobileVisible :
                !selecting && (parts.length > 0 || mobileVisible) &&
                (!!view.hasFocus?.() || ownsFocus || mobileVisible));
        toolbar.hidden = !visible;
        if (toolbar.hidden) {
            closeTypeMenu();
            closeMoreMenu();
            if (linkTarget) {
                if (linkTarget.mode === "view") updateLinkDisplay();
                placeLinkPopover();
                return;
            }
            closeLink();
            return;
        }
        syncBlockType(typeMenuOpen && typeTarget ? typeTarget.selection : view.state.selection);
        toolbar.dataset.blockKind = toolbarBlockKind();
        for (const button of buttons) {
            const kind = button.dataset.mark;
            button.setAttribute("aria-pressed", String(activeFormat(view.state, kind)));
            button.disabled = kind !== "link" && !applyFormat(view.state, kind);
        }
        syncMoreActions();
        place();
    }

    function dismiss(restore) {
        resetDividerGuard(view);
        dismissed = view.state.selection;
        closeTypeMenu();
        closeMoreMenu();
        closeLink();
        toolbar.hidden = true;
        if (restore) view.focus();
    }

    function commitLink(value) {
        if (!linkTarget) return;
        const normalized = normalizeLinkUrl(value);
        if (!normalized) {
            input?.setAttribute("aria-invalid", "true");
            input?.focus();
            return;
        }
        if (linkTarget.external) {
            const target = linkTarget;
            if (target.adapter?.applyLink?.(normalized) === false) {
                closeLink();
                update();
                return;
            }
            target.href = normalized;
            target.mode = "view";
            showLink("view", false);
            update();
            return;
        }
        const target = linkTarget;
        const range = target.selection;
        const previousHref = target.href;
        const tr = applyFormat(view.state, "link", normalized, range);
        if (!tr && normalized !== previousHref) {
            input?.setAttribute("aria-invalid", "true");
            input?.focus();
            return;
        }
        const mappedFrom = tr ? tr.mapping.map(range.from) : range.from;
        const mappedTo = tr ? tr.mapping.map(range.to) : range.to;
        if (tr) {
            try { tr.setSelection(TextSelection.create(tr.doc, mappedFrom, mappedTo)); }
            catch { /* Keep the document change even if the selection cannot be restored. */ }
        }
        closeLink();
        if (tr) dispatchBlockChange(view, tr);
        view.focus();
        const state = view.state;
        const to = Math.max(0, Math.min(mappedTo, state.doc.content.size));
        const from = Math.max(0, Math.min(mappedFrom, to));
        let selection = null;
        try {
            selection = TextSelection.create(state.doc, from, to);
        } catch { /* Keep the popover closed if the target disappeared. */ }
        if (!selection) {
            update();
            return;
        }
        linkTarget = {
            doc: state.doc, selection, href: normalized,
            content: selection.content(), mode: "view",
        };
        showLink("view", false);
        update();
    }

    function removeCurrentLink() {
        if (!linkTarget) return;
        if (linkTarget.external) {
            const target = linkTarget;
            if (target.adapter?.removeLink?.() !== false) {
                closeLink();
                update();
                return;
            }
            closeLink();
            update();
            return;
        }
        const range = linkTarget.selection;
        const tr = applyFormat(view.state, "link", "", range);
        if (tr) {
            const from = tr.mapping.map(range.from);
            const to = tr.mapping.map(range.to);
            try { tr.setSelection(TextSelection.create(tr.doc, from, to)); }
            catch { /* Keep the unlink even if the selection cannot be restored. */ }
        }
        closeLink();
        view.focus();
        if (tr) dispatchBlockChange(view, tr);
        update();
    }

    function editCurrentLink() {
        if (!linkTarget) return;
        showLink("edit", true);
    }

    async function writeClipboard(value) {
        try {
            if (win.navigator?.clipboard?.writeText) {
                await win.navigator.clipboard.writeText(value);
                return true;
            }
        } catch { /* Fall back to the legacy copy command. */ }
        const area = page.createElement("textarea");
        area.value = value;
        area.setAttribute("readonly", "");
        area.style.position = "fixed";
        area.style.opacity = "0";
        page.body.append(area);
        area.select();
        let copied = false;
        try { copied = !!page.execCommand?.("copy"); } catch { /* Clipboard is unavailable. */ }
        area.remove();
        return copied;
    }

    async function copyCurrentLink() {
        if (!linkTarget?.href) return;
        const href = linkTarget.href;
        const copied = await writeClipboard(href);
        if (!linkTarget || linkTarget.href !== href) return;
        if (copyResetTimer !== null) win.clearTimeout(copyResetTimer);
        if (copied) {
            copyIcon?.setAttribute("href", "#i-check");
            if (copyLink) {
                copyLink.title = "Copied";
                copyLink.setAttribute("aria-label", "Copied");
            }
        } else if (copyLink) {
            copyLink.title = "Copy failed";
        }
        copyResetTimer = win.setTimeout(() => resetCopyButton(), 1200);
    }

    function runMark(kind) {
        resetDividerGuard(view);
        closeTypeMenu();
        const tr = applyFormat(view.state, kind);
        dispatchBlockChange(view, tr);
        update();
        return !!tr;
    }

    function runBlockStyle(style) {
        resetDividerGuard(view);
        closeTypeMenu();
        const tr = applyBlockStyle(view.state, style);
        dispatchBlockChange(view, tr);
        update();
        return !!tr;
    }

    function runList(kind) {
        resetDividerGuard(view);
        closeTypeMenu();
        const tr = applyListStyle(view.state, kind);
        dispatchBlockChange(view, tr);
        update();
        return !!tr;
    }

    function runCodeBlock() {
        resetDividerGuard(view);
        closeTypeMenu();
        const tr = applyCodeBlock(view.state);
        dispatchBlockChange(view, tr);
        if (tr) view.focus?.();
        update();
        return !!tr;
    }

    function toggleLink() {
        resetDividerGuard(view);
        if (linkTarget) {
            closeLink();
            view.focus();
            update();
            return true;
        }
        const parts = selectedText(view.state);
        if (!parts.length) return false;
        dismissed = null;
        closeTypeMenu();
        update();
        if (toolbar.hidden) return false;
        const {doc, selection, schema} = view.state;
        const links = parts.map(({node}) => schema.marks.link.isInSet(node.marks)?.attrs.href);
        const href = links.every(url => url === links[0]) ? links[0] || "" : "";
        linkTarget = {
            doc, selection, href,
            content: selection.content(), mode: href ? "view" : "add",
        };
        showLink(href ? "view" : "add", true);
        update();
        return true;
    }

    let linkPointerStart = null;
    view.dom.addEventListener("pointerdown", event => {
        linkPointerStart = {x: event.clientX, y: event.clientY};
    });
    view.dom.addEventListener("click", event => {
        if (event.button !== 0 || event.detail > 1) return;
        if (linkPointerStart && (Math.abs(event.clientX - linkPointerStart.x) > 4 ||
            Math.abs(event.clientY - linkPointerStart.y) > 4)) return;
        const clickTarget = event.target?.closest ? event.target : event.target?.parentElement;
        const anchor = clickTarget?.closest?.("a");
        if (!anchor || !view.dom.contains(anchor)) return;
        const coords = view.posAtCoords?.({left: event.clientX, top: event.clientY});
        if (!coords) return;
        const link = linkAtPosition(coords.pos, anchor.getAttribute("href"));
        if (!link) return;
        event.preventDefault();
        const doc = view.state.doc;
        let selection = null;
        try {
            selection = TextSelection.create(doc, link.from, link.to);
        } catch { /* Ignore clicks on invalid link boundaries. */ }
        if (!selection) return;
        dismissed = null;
        linkTarget = {
            doc, selection, href: link.href,
            content: selection.content(), mode: "view",
        };
        showLink("view", true);
        update();
    });

    toolbar.addEventListener("mousedown", event => {
        if (event.target.closest("button")) event.preventDefault();
    });
    toolbar.addEventListener("pointerdown", event => {
        if (event.target.closest?.("button, .type-trigger")) event.preventDefault?.();
    });
    moreMenu?.addEventListener("mousedown", event => {
        if (event.target.closest?.("button")) event.preventDefault?.();
    });
    moreMenu?.addEventListener("pointerdown", event => {
        if (event.target.closest?.("button")) event.preventDefault?.();
    });
    moreMenu?.addEventListener("click", event => {
        if (!moreMenuOpen) return;
        const choice = event.target.closest?.("[data-toolbar-action]");
        if (!choice || choice.disabled) return;
        runToolbarAction(choice.dataset.toolbarAction);
    });
    moreMenu?.addEventListener("keydown", event => {
        if (!moreMenuOpen || !["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
        event.preventDefault();
        const enabled = moreActions.filter(button => !button.disabled);
        if (!enabled.length) return;
        const index = enabled.indexOf(page.activeElement);
        let next = index;
        if (event.key === "ArrowDown") next = (index + 1 + enabled.length) % enabled.length;
        else if (event.key === "ArrowUp") next = (index - 1 + enabled.length) % enabled.length;
        else if (event.key === "Home") next = 0;
        else if (event.key === "End") next = enabled.length - 1;
        enabled[next]?.focus({preventScroll: true});
    });
    typeTrigger?.addEventListener("pointerdown", () => {
        if (toolbar.hidden) return;
        typePendingTarget = captureTypeTarget();
    });
    typeTrigger?.addEventListener("keydown", event => {
        if (event.key === "Enter" || event.key === " ") keyboardTypeOpen = true;
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            openTypeMenu(true);
        }
    });
    typeTrigger?.addEventListener("blur", () => { keyboardTypeOpen = false; });
    typeMenu?.addEventListener("mousedown", event => {
        if (event.target.closest?.("button")) event.preventDefault?.();
    });
    typeMenu?.addEventListener("pointerdown", event => {
        if (event.target.closest?.("button")) event.preventDefault?.();
    });
    typeMenu?.addEventListener("click", event => {
        if (!typeMenuOpen) return;
        const choice = event.target.closest?.("[data-block-style]");
        if (!choice || choice.disabled) return;
        const style = choice.dataset.blockStyle;
        const target = typeTarget;
        const valid = typeTargetIsValid(target);
        closeTypeMenu();
        if (!valid) {
            update();
            return;
        }
        const tr = applyBlockStyle(view.state, style, target.selection);
        if (tr) dispatchBlockChange(view, tr);
        view.focus?.();
        update();
    });
    typeMenu?.addEventListener("keydown", event => {
        if (!typeMenuOpen || !["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
        event.preventDefault();
        const index = typeOptions.indexOf(page.activeElement);
        let next = index;
        if (event.key === "ArrowDown") next = (index + 1 + typeOptions.length) % typeOptions.length;
        else if (event.key === "ArrowUp") next = (index - 1 + typeOptions.length) % typeOptions.length;
        else if (event.key === "Home") next = 0;
        else if (event.key === "End") next = typeOptions.length - 1;
        typeOptions[next]?.focus({preventScroll: true});
    });
    toolbar.addEventListener("click", event => {
        if (toolbar.hidden) return;
        const actionChoice = event.target.closest?.("[data-toolbar-action]");
        if (actionChoice) {
            if (!actionChoice.disabled) runToolbarAction(actionChoice.dataset.toolbarAction);
            return;
        }
        if (event.target.closest?.("[data-format-more]")) {
            const fromKeyboard = event.detail === 0;
            if (moreMenuOpen) closeMoreMenu();
            else openMoreMenu(fromKeyboard);
            return;
        }
        if (event.target.closest(".type-trigger")) {
            const fromKeyboard = keyboardTypeOpen || event.detail === 0;
            keyboardTypeOpen = false;
            closeMoreMenu();
            if (typeMenuOpen) {
                closeTypeMenu();
                return;
            }
            const pending = !fromKeyboard && typeTargetIsValid(typePendingTarget) ? typePendingTarget : null;
            openTypeMenu(fromKeyboard, pending || captureTypeTarget());
            return;
        }
        closeTypeMenu();
        closeMoreMenu();
        const kind = event.target.closest("[data-mark]")?.dataset.mark;
        if (!kind) return;
        if (kind === "link") {
            toggleLink();
        } else {
            closeLink();
            view.focus();
            runMark(kind, false);
        }
    });
    applyLink?.addEventListener("click", () => {
        if (updateConfirmState()) commitLink(input.value);
    });
    cancelLink?.addEventListener("click", () => {
        if (!linkTarget) return;
        const external = !!linkTarget.external;
        closeLink();
        if (!external) view.focus?.();
        update();
    });
    removeLink?.addEventListener("click", removeCurrentLink);
    unlinkLink?.addEventListener("click", removeCurrentLink);
    editLink?.addEventListener("click", editCurrentLink);
    copyLink?.addEventListener("click", copyCurrentLink);
    input?.addEventListener("input", () => {
        input.removeAttribute("aria-invalid");
        updateConfirmState();
    });
    input?.addEventListener("keydown", event => {
        if (event.key !== "Enter") return;
        event.preventDefault();
        if (updateConfirmState()) commitLink(input.value);
    });
    page.addEventListener("pointerdown", event => {
        if (toolbar.contains(event.target)) return;
        if (event.target?.closest?.(".block-picker, .editor-modal-backdrop, .type-menu, .format-more-menu")) return;
        if (linkPopover?.contains(event.target)) {
            closeTypeMenu();
            closeMoreMenu();
            return;
        }
        if (promptPanel?.contains(event.target) || event.target === promptBackdrop) {
            closeTypeMenu();
            closeMoreMenu();
            if (linkTarget) {
                closeLink();
                update();
            }
            return;
        }
        if (linkTarget) {
            closeLink();
            update();
        }
        if (mobile()) {
            if (moreMenuOpen) closeMoreMenu(false);
            if (view.dom.contains(event.target)) {
                if (tableTarget(event.target)) {
                    mobileEditorActive = false;
                } else {
                    mobileEditorActive = true;
                    dismissed = null;
                }
            }
            closeTypeMenu();
            // Mobile visibility follows the editor activity state instead of
            // transient pointer/focus events from native selection handles.
            return;
        }
        if (!toolbar.hidden) dismiss(false);
        selecting = view.dom.contains(event.target);
        if (selecting) {
            dismissed = null;
            toolbar.hidden = true;
        }
    }, true);
    for (const kind of ["pointerup", "pointercancel"]) {
        page.addEventListener(kind, () => {
            if (selecting) {
                selecting = false;
                requestAnimationFrame(update);
            }
        }, true);
    }
    page.addEventListener("keydown", event => {
        if (event.defaultPrevented || event.key !== "Escape") return;
        // Code-block settings own Escape and Tab while open.
        if (page.querySelector?.(".code-settings:not([hidden])")) return;
        // Let CodeMirror handle Escape inside the code editor (leave code block).
        if (event.target?.closest?.(".cm-content, .cm-editor") ||
            page.activeElement?.closest?.(".cm-content, .cm-editor")) return;
        if (typeMenuOpen) {
            event.preventDefault();
            event.stopPropagation();
            const restore = typeMenu.contains(page.activeElement) || typeTrigger === page.activeElement;
            closeTypeMenu(restore);
            update();
            return;
        }
        if (moreMenuOpen) {
            event.preventDefault();
            event.stopPropagation();
            const restore = moreMenu?.contains(page.activeElement) || moreButton === page.activeElement;
            closeMoreMenu(restore);
            update();
            return;
        }
        if (linkTarget) {
            event.preventDefault();
            event.stopPropagation();
            const external = !!linkTarget.external;
            closeLink();
            if (!external) view.focus();
            update();
            return;
        }
        if (toolbar.hidden || (promptPanel && !promptPanel.hidden)) return;
        event.preventDefault();
        event.stopPropagation();
        dismiss(true);
    }, true);
    page.addEventListener("focusin", event => {
        if (typeMenuOpen && !focusKeepsTypeMenu(event.target)) {
            closeTypeMenu();
        }
        if (moreMenuOpen && !moreMenu?.contains(event.target) && event.target !== moreButton) {
            closeMoreMenu();
        }
        if (mobile()) {
            if (view.dom.contains(event.target)) {
                if (tableTarget(event.target)) {
                    mobileEditorActive = false;
                } else {
                    mobileEditorActive = true;
                    dismissed = null;
                }
            } else if (!toolbar.contains(event.target) &&
                event.target?.matches?.("input, textarea, select, [contenteditable='true'], [contenteditable='']")) {
                mobileEditorActive = false;
            }
        } else if (view.dom.contains(event.target) && !tableTarget(event.target)) {
            dismissed = null;
        }
        update();
    });
    view.dom.addEventListener("focusout", () => queueMicrotask(update));
    toolbar.addEventListener("focusout", () => queueMicrotask(() => {
        if (typeMenuOpen) {
            const active = page.activeElement;
            if (!focusKeepsTypeMenu(active)) closeTypeMenu();
        }
        if (moreMenuOpen) {
            const active = page.activeElement;
            if (!moreMenu?.contains(active) && moreButton !== active) closeMoreMenu();
        }
        update();
    }));
    promptPanel?.addEventListener("focusout", () => queueMicrotask(update));
    const reposition = () => {
        if (typeMenuOpen) placeTypeMenu();
        if (moreMenuOpen) placeMoreMenu();
    };
    win.addEventListener("resize", () => { reposition(); update(); });
    win.addEventListener("scroll", () => { reposition(); update(); }, {passive: true});
    win.visualViewport?.addEventListener?.("resize", () => { reposition(); update(); });
    win.visualViewport?.addEventListener?.("scroll", () => { reposition(); update(); });
    const media = win.matchMedia(MOBILE_UI_QUERY);
    media.addEventListener?.("change", () => {
        reposition();
        update();
    });
    if (linkPopover && linkTarget === null) {
        linkPopover.__marklettoLinkController = {
            openExternal(adapter, {mode = "add", href = ""} = {}) {
                if (!linkPopover || !adapter) return false;
                if (linkTarget) closeLink();
                closeTypeMenu();
                closeMoreMenu();
                linkTarget = {external: true, adapter, href: href || "", mode};
                showLink(mode, true);
                update();
                return true;
            },
            closeExternal(adapter) {
                if (!linkTarget?.external) return false;
                if (adapter && linkTarget.adapter !== adapter) return false;
                closeLink();
                update();
                return true;
            },
        };
    }
    return {
        update,
        mark: runMark,
        style: runBlockStyle,
        list: runList,
        codeBlock: runCodeBlock,
        link: toggleLink,
    };
}
