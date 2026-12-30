import {Fragment} from "prosemirror-model";
import {Plugin, PluginKey} from "prosemirror-state";
import {isHistoryTransaction} from "prosemirror-history";

// Top-level quotes and lists are depth 1. A list item belongs to its list and
// is not counted as another level; nested containers share one counter.
export const MAX_NESTING_DEPTH = 10;
const CONTAINERS = new Set(["blockquote", "bullet_list", "ordered_list"]);

export function isNestingContainer(node) {
    return CONTAINERS.has(node?.type?.name);
}

export function maxNestingDepth(node, depth = 0) {
    const own = depth + (isNestingContainer(node) ? 1 : 0);
    let maximum = own;
    node.forEach(child => {
        maximum = Math.max(maximum, maxNestingDepth(child, own));
    });
    return maximum;
}

export function nestingDepthAt($pos) {
    let depth = 0;
    for (let level = 1; level <= $pos.depth; level++) {
        if (isNestingContainer($pos.node(level))) depth++;
    }
    return depth;
}

export function selectionNestingDepth(state, selection = state.selection) {
    let maximum = Math.max(nestingDepthAt(selection.$from), nestingDepthAt(selection.$to));
    if (selection.empty) return maximum;
    const {from, to} = selection;
    function visit(parent, start, depth) {
        parent.forEach((child, offset) => {
            const childStart = start + offset;
            const childEnd = childStart + child.nodeSize;
            if (childEnd <= from || childStart >= to) return;
            const next = depth + (isNestingContainer(child) ? 1 : 0);
            maximum = Math.max(maximum, next);
            visit(child, childStart + 1, next);
        });
    }
    visit(state.doc, 0, 0);
    return maximum;
}

function clampChildren(parent, depth, limit) {
    const children = [];
    let changed = false;
    parent.forEach(child => {
        const clamped = clampBlock(child, depth, limit);
        if (clamped.length !== 1 || clamped[0] !== child) changed = true;
        children.push(...clamped);
    });
    return changed ? Fragment.fromArray(children) : parent.content;
}

function clampBlock(node, depth, limit) {
    if (!isNestingContainer(node)) {
        if (node.isLeaf || node.isAtom || !node.content.childCount) return [node];
        const content = clampChildren(node, depth, limit);
        return [content === node.content ? node : node.copy(content)];
    }
    const next = depth + 1;
    if (next > limit) {
        // Remove the excess wrapper while keeping every block and inline mark.
        const blocks = [];
        if (node.type.name === "blockquote") {
            node.forEach(child => blocks.push(...clampBlock(child, depth, limit)));
        } else {
            node.forEach(item => item.forEach(child =>
                blocks.push(...clampBlock(child, depth, limit))));
        }
        return blocks;
    }
    if (node.type.name === "blockquote") {
        const content = clampChildren(node, next, limit);
        return [content === node.content ? node : node.copy(content)];
    }
    const items = [];
    node.forEach(item => {
        const content = clampChildren(item, next, limit);
        items.push(content === item.content ? item : item.copy(content));
    });
    const loose = node.attrs.tight !== false && items.some(item => {
        let paragraphs = 0;
        item.forEach(child => { if (child.type.name === "paragraph") paragraphs++; });
        return paragraphs > 1;
    });
    const content = Fragment.fromArray(items);
    return [loose ? node.type.create({...node.attrs, tight: false}, content, node.marks)
        : node.copy(content)];
}

// Used only for inserted/parsed content. Opening an existing document keeps
// its stored structure, even when a legacy document is deeper than the limit.
export function clampNesting(doc, {maxDepth = MAX_NESTING_DEPTH, baseDepth = 0} = {}) {
    const content = clampChildren(doc, baseDepth, maxDepth);
    return content === doc.content ? doc : doc.copy(content);
}

function overLimitContainerCount(node, depth = 0) {
    const own = depth + (isNestingContainer(node) ? 1 : 0);
    let count = own > MAX_NESTING_DEPTH ? 1 : 0;
    node.forEach(child => {
        count += overLimitContainerCount(child, own);
    });
    return count;
}

export function nestingTransactionAllowed(fromDoc, toDoc) {
    return overLimitContainerCount(toDoc) <= overLimitContainerCount(fromDoc);
}

const guardKey = new PluginKey("markletto-nesting-guard");

// Catch structural routes that do not pass through one of the explicit
// commands. Existing over-limit documents remain editable and undoable;
// transactions may keep or reduce the number of over-limit containers, but
// cannot add another one even in a separate shallow branch.
export function nestingGuardPlugin() {
    return new Plugin({
        key: guardKey,
        filterTransaction(tr, state) {
            if (!tr.docChanged || isHistoryTransaction(tr)) return true;
            return nestingTransactionAllowed(state.doc, tr.doc);
        },
    });
}
