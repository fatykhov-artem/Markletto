import {Fragment} from "prosemirror-model";
import {NodeSelection, Selection, TextSelection} from "prosemirror-state";
import {closeHistory} from "prosemirror-history";
import {schema} from "./markdown.mjs";
import {createTableNode} from "./table-data.mjs";
import {DEFER_HISTORY_CLOSE, IMAGE_HISTORY_META} from "./undo-history.mjs";

const {paragraph, heading, blockquote, bullet_list, ordered_list, list_item,
    horizontal_rule, image_placeholder, code_block} = schema.nodes;
let nextImageSlot = 0;

const createBlock = {
    text: () => paragraph.create(),
    ...Object.fromEntries([1, 2, 3, 4].map(level => [`heading-${level}`, () => heading.create({level})])),
    image: () => image_placeholder.create({id: String(++nextImageSlot)}),
    code: () => code_block.create(),
    quote: () => blockquote.create(null, paragraph.create()),
    "bullet-list": () => bullet_list.create({tight: true}, list_item.create(null, paragraph.create())),
    "numbered-list": () => ordered_list.create({tight: true}, list_item.create(null, paragraph.create())),
    divider: () => horizontal_rule.create(),
    table: () => createTableNode(2, 1),
};

export function createImagePlaceholder() {
    return createBlock.image();
}

function isEmpty(node) {
    if (node.isTextblock) return node.content.size === 0;
    if (node.type === image_placeholder) return true;
    return [blockquote, bullet_list, ordered_list, list_item].includes(node.type) &&
        node.childCount === 1 && isEmpty(node.firstChild);
}

function selectBlock(tr, at) {
    const $at = tr.doc.resolve(at);
    const node = $at.nodeAfter;
    const selection = node.isAtom
        ? NodeSelection.create(tr.doc, at)
        : Selection.findFrom($at, 1, true) || Selection.near($at);
    return tr.setSelection(selection);
}

function selectAfterDivider(tr, afterPos) {
    let nextTr = tr;
    let selection = null;
    try {
        selection = Selection.findFrom(nextTr.doc.resolve(afterPos), 1, true);
    } catch { /* The divider may be the last block. */ }
    if (!selection) {
        const last = nextTr.doc.lastChild;
        if (!(last?.type === paragraph && isEmpty(last))) {
            nextTr = nextTr.insert(nextTr.doc.content.size, paragraph.create());
        }
        selection = TextSelection.create(nextTr.doc, nextTr.doc.content.size - 1);
    }
    return nextTr.setSelection(selection);
}

function selectInserted(tr, at, kind, node) {
    if (kind === "divider" || node.type === horizontal_rule) {
        return selectAfterDivider(tr, at + node.nodeSize);
    }
    return selectBlock(tr, at);
}

export function insertBlock(state, index, kind) {
    if (!Object.hasOwn(createBlock, kind) || !Number.isInteger(index) || index < 0 || index >= state.doc.childCount) return null;
    const at = state.doc.resolve(0).posAtIndex(index);
    const current = state.doc.child(index);
    const end = at + current.nodeSize;
    const block = createBlock[kind]();
    const start = isEmpty(current) ? at : end;
    const nextNode = index + 1 < state.doc.childCount ? state.doc.child(index + 1) : null;
    const needsParagraph = kind === "table"
        ? !(nextNode && nextNode.type === paragraph)
        : block.isAtom && end === state.doc.content.size;
    const content = needsParagraph
        ? Fragment.fromArray([block, paragraph.create()])
        : block;
    const tr = selectInserted(state.tr.replaceWith(start, end, content), start, kind, block).scrollIntoView();
    if (kind === "image") tr.setMeta(DEFER_HISTORY_CLOSE, true);
    return tr;
}

export function appendBlock(state, kind) {
    if (!Object.hasOwn(createBlock, kind)) return null;
    const {doc} = state;
    const last = doc.lastChild;
    if (last.type === paragraph && isEmpty(last)) return insertBlock(state, doc.childCount - 1, kind);
    const at = doc.content.size;
    const block = createBlock[kind]();
    const content = block.isAtom ? Fragment.fromArray([block, paragraph.create()]) : block;
    const tr = selectInserted(state.tr.insert(at, content), at, kind, block).scrollIntoView();
    if (kind === "image") tr.setMeta(DEFER_HISTORY_CLOSE, true);
    return tr;
}

export function removeBlock(state, index) {
    const {doc} = state;
    if (!Number.isInteger(index) || index < 0 || index >= doc.childCount) return null;
    const at = doc.resolve(0).posAtIndex(index);
    const end = at + doc.child(index).nodeSize;
    const tr = doc.childCount === 1
        ? state.tr.replaceWith(at, end, paragraph.create())
        : state.tr.delete(at, end);
    const near = Math.min(at, tr.doc.content.size);
    return tr.setSelection(Selection.near(tr.doc.resolve(near), index < doc.childCount - 1 ? 1 : -1)).scrollIntoView();
}

export function moveBlock(state, fromIndex, slot) {
    const {doc} = state;
    if (!Number.isInteger(fromIndex) || !Number.isInteger(slot) ||
        fromIndex < 0 || fromIndex >= doc.childCount || slot < 0 || slot > doc.childCount ||
        slot === fromIndex || slot === fromIndex + 1) return null;
    const from = Math.min(fromIndex, slot);
    const to = Math.max(fromIndex + 1, slot);
    const $root = doc.resolve(0);
    const at = $root.posAtIndex(from);
    const moved = doc.child(fromIndex);
    const blocks = [];
    for (let i = from; i < to; i++) if (i !== fromIndex) blocks.push(doc.child(i));
    if (slot < fromIndex) blocks.unshift(moved);
    else blocks.push(moved);
    const end = $root.posAtIndex(to);
    const movedAt = slot < fromIndex ? at : end - moved.nodeSize;
    const tr = state.tr.replaceWith(at, end, Fragment.fromArray(blocks));
    if (moved.type === horizontal_rule) return selectAfterDivider(tr, movedAt + moved.nodeSize);
    return selectBlock(tr, movedAt);
}

export function dispatchBlockChange(view, tr) {
    if (!tr) return;
    if (!tr.docChanged) {
        view.dispatch(tr);
        return;
    }
    if (tr.getMeta(IMAGE_HISTORY_META)) {
        // Image upload completion merges into the pending placeholder event.
        view.dispatch(tr);
        return;
    }
    if (tr.getMeta(DEFER_HISTORY_CLOSE)) {
        // Keep the image placeholder event open until the upload completes
        // (or is cancelled), while separating it from earlier typing.
        view.dispatch(closeHistory(tr));
        return;
    }
    view.dispatch(closeHistory(tr));
    view.dispatch(closeHistory(view.state.tr));
}
