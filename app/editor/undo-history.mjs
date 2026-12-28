import {AddMarkStep, RemoveMarkStep} from "prosemirror-transform";
import {Plugin, PluginKey} from "prosemirror-state";
import {closeHistory, history, isHistoryTransaction, redo, undo, undoDepth, redoDepth} from "prosemirror-history";

export const HISTORY_DEPTH = 100;
export const HISTORY_GROUP_DELAY = 500;
export const DEFER_HISTORY_CLOSE = "marklettoDeferHistoryClose";
export const IMAGE_HISTORY_META = "marklettoImageHistory";
export const IMAGE_CAPTION_META = "marklettoImageCaption";
export const APPENDED_INTERNAL_META = "marklettoAppendedInternal";

const trackerKey = new PluginKey("markletto-history-tracker");
const editMetaKey = new PluginKey("markletto-history-edit");

export function createHistoryPlugin() {
    // ProseMirror's history implements the 500 ms typing groups, the 100-event
    // cap, selection restoration and the redo stack semantics required here.
    return history({depth: HISTORY_DEPTH, newGroupDelay: HISTORY_GROUP_DELAY});
}

export function historyBoundary(state) {
    // An unfinished image upload keeps the placeholder event open even when
    // selection/service operations happen in the meantime.
    if (trackerKey.getState(state)?.pendingImage) return state.tr;
    return closeHistory(state.tr).setMeta(editMetaKey, {boundary: true});
}

export {undoDepth, redoDepth};

// Layout-independent history shortcut detection. KeyboardEvent.key is already
// localised on Russian layouts, so physical key codes and Cyrillic letters are
// both accepted. Mobile systems use the beforeinput historyUndo/historyRedo
// path instead.
export function historyShortcut(event) {
    if (!event || event.isComposing) return null;
    if (event.altKey || (!event.ctrlKey && !event.metaKey)) return null;
    const code = event.code;
    const key = typeof event.key === "string" ? event.key.toLowerCase() : "";
    const keyCode = event.keyCode || event.which;
    const isZ = code === "KeyZ" || key === "z" || key === "я" || keyCode === 90;
    const isY = code === "KeyY" || key === "y" || key === "н" || keyCode === 89;
    if (isZ) return event.shiftKey ? "redo" : "undo";
    if (isY && !event.shiftKey) return "redo";
    return null;
}

function sameAttrs(left, right) {
    if (left === right) return true;
    if (!left || !right || typeof left !== "object" || typeof right !== "object") return false;
    const leftKeys = Object.keys(left);
    const rightKeys = Object.keys(right);
    if (leftKeys.length !== rightKeys.length) return false;
    return leftKeys.every(key => {
        if (!Object.hasOwn(right, key)) return false;
        const a = left[key], b = right[key];
        if (a === b) return true;
        if (a && b && typeof a === "object" && typeof b === "object") {
            return JSON.stringify(a) === JSON.stringify(b);
        }
        return false;
    });
}

function sameMarks(left, right) {
    if (left.length !== right.length) return false;
    return left.every((mark, index) => mark.eq(right[index]));
}

function sameSkeleton(left, right) {
    if (left.type !== right.type || !sameAttrs(left.attrs, right.attrs) ||
        !sameMarks(left.marks, right.marks)) return false;
    if (left.isTextblock) return true;
    if (left.childCount !== right.childCount) return false;
    for (let index = 0; index < left.childCount; index += 1) {
        if (!sameSkeleton(left.child(index), right.child(index))) return false;
    }
    return true;
}

export function classifyTransaction(state, tr) {
    if (!tr.docChanged) return "noop";
    const before = tr.docs[0] || state.doc;
    if (!sameSkeleton(before, tr.doc)) return "structural";
    let inserted = false, removed = false, replaced = false, marked = false;
    for (const step of tr.steps) {
        if (step instanceof AddMarkStep || step instanceof RemoveMarkStep) {
            marked = true;
            continue;
        }
        if (typeof step.slice?.size === "number") {
            const sliceSize = step.slice.size;
            const range = step.to - step.from;
            if (range > 0 && sliceSize > 0) replaced = true;
            else if (sliceSize > 0) inserted = true;
            else if (range > 1) replaced = true;
            else if (range > 0) removed = true;
            continue;
        }
        return "other";
    }
    if (replaced) return "replace";
    if (marked && !inserted && !removed) return "format";
    if (inserted && removed) return "replace";
    if (inserted) return "insert";
    if (removed) return "delete";
    if (marked) return "format";
    return "other";
}

function placeholderIds(doc) {
    const ids = new Set();
    doc.descendants(node => {
        if (node.type.name === "image_placeholder") ids.add(node.attrs.id);
    });
    return ids;
}

export function prepareHistoryTransaction(state, tr) {
    const existing = tr.getMeta(editMetaKey);
    if (existing) return {tr, closeAfter: !!existing.closeAfter};
    if (isHistoryTransaction(tr) || tr.getMeta("addToHistory") === false ||
        tr.getMeta("appendedTransaction") || tr.getMeta(APPENDED_INTERNAL_META)) {
        return {tr, closeAfter: false};
    }
    if (!tr.docChanged) return {tr, closeAfter: false};
    if (tr.getMeta("composition") != null) {
        tr.setMeta(editMetaKey, {kind: "composition", closeAfter: false});
        return {tr, closeAfter: false};
    }
    const tracker = trackerKey.getState(state);
    const imageMeta = tr.getMeta(IMAGE_HISTORY_META);
    const pending = tracker?.pendingImage;
    if (imageMeta && pending?.ids?.includes(imageMeta.id)) {
        // Merge the async upload result into the placeholder insertion event.
        // Setting the same transaction time bypasses the 500 ms group delay,
        // while history still verifies that the two changes are adjacent.
        // One paste can insert several placeholders: their completions share
        // the insertion time and only the last one closes the history group.
        tr.setTime(pending.time);
        const closeAfter = pending.ids.length === 1;
        tr.setMeta(editMetaKey, {kind: "image-complete", closeAfter});
        return {tr, closeAfter};
    }
    const captionMeta = tr.getMeta(IMAGE_CAPTION_META);
    if (captionMeta) {
        const direction = typeof captionMeta === "object" ? captionMeta.direction : "replace";
        const kind = `image-caption-${direction}`;
        const previousKind = tracker?.kind ?? null;
        const replace = direction === "replace";
        if (replace || (previousKind !== null && previousKind !== kind)) closeHistory(tr);
        tr.setMeta(editMetaKey, {kind, closeAfter: replace});
        return {tr, closeAfter: replace};
    }
    const defer = tr.getMeta(DEFER_HISTORY_CLOSE) === true;
    const kind = defer ? "image-placeholder" : classifyTransaction(state, tr);
    const previousKind = tracker?.kind ?? null;
    let closeBefore = false;
    if (kind === "insert") closeBefore = previousKind !== null && previousKind !== "insert";
    else if (kind === "delete") closeBefore = previousKind !== null && previousKind !== "delete";
    else if (["structural", "format", "replace", "other", "image-placeholder"].includes(kind)) {
        closeBefore = true;
    }
    if (closeBefore) closeHistory(tr);
    const closeAfter = !defer && ["structural", "format", "replace", "other"].includes(kind);
    tr.setMeta(editMetaKey, {kind, closeAfter});
    return {tr, closeAfter};
}

function historyPluginFor(state) {
    return state.config.plugins.find(candidate =>
        candidate.spec?.config?.newGroupDelay === HISTORY_GROUP_DELAY &&
        candidate.spec?.config?.depth === HISTORY_DEPTH);
}

function historyRewriteTransaction(state, {boundary = false} = {}) {
    const plugin = historyPluginFor(state);
    if (!plugin) return null;
    const historyState = state[plugin.key];
    if (!historyState) return null;
    const done = trimBranch(historyState.done, HISTORY_DEPTH);
    const undone = trimBranch(historyState.undone, HISTORY_DEPTH);
    const trimmed = done !== historyState.done || undone !== historyState.undone;
    if (!trimmed && !boundary) return null;
    const copy = Object.create(Object.getPrototypeOf(historyState));
    Object.assign(copy, historyState, {done, undone});
    if (boundary) {
        copy.prevRanges = null;
        copy.prevTime = 0;
        copy.prevComposition = -1;
    }
    const tr = state.tr.setMeta(plugin.key, {historyState: copy});
    tr.setMeta(editMetaKey, {rewrite: true, boundary});
    return tr;
}

export function historyTrackerPlugin() {
    return new Plugin({
        key: trackerKey,
        state: {
            init: () => ({kind: null, pendingImage: null}),
            apply(tr, previous, oldState, newState) {
                const info = tr.getMeta(editMetaKey);
                if (isHistoryTransaction(tr)) {
                    if (info?.rewrite) {
                        return info.boundary ? {...previous, kind: null} : previous;
                    }
                    return {kind: null, pendingImage: null};
                }
                if (tr.getMeta("appendedTransaction")) {
                    if (info?.boundary) return {...previous, kind: null};
                    return previous;
                }
                if (tr.getMeta("addToHistory") === false) return previous;
                if (tr.steps.length === 0) {
                    if (info?.boundary) return {...previous, kind: null};
                    if (tr.selectionSet || info?.kind === "select") {
                        return {...previous, kind: null};
                    }
                    return previous;
                }
                if (!tr.docChanged) return previous;
                const imageMeta = tr.getMeta(IMAGE_HISTORY_META);
                const pending = previous.pendingImage;
                if (imageMeta && pending?.ids?.includes(imageMeta.id)) {
                    const ids = pending.ids.filter(id => id !== imageMeta.id);
                    return {kind: "image-complete", pendingImage: ids.length ? {ids, time: pending.time} : null};
                }
                if (info?.kind === "image-complete") {
                    return {kind: "image-complete", pendingImage: null};
                }
                const defer = tr.getMeta(DEFER_HISTORY_CLOSE) === true;
                const kind = info?.kind || (defer ? "image-placeholder" : classifyTransaction(oldState, tr));
                let pendingImage = null;
                if (defer || kind === "image-placeholder") {
                    const before = placeholderIds(oldState.doc);
                    const after = placeholderIds(newState.doc);
                    const added = [...after].filter(id => !before.has(id));
                    if (added.length > 0) pendingImage = {ids: added, time: tr.time};
                }
                return {kind, pendingImage};
            },
        },
        filterTransaction(tr, state) {
            if (!tr.getMeta(editMetaKey) && !tr.getMeta(APPENDED_INTERNAL_META)) {
                prepareHistoryTransaction(state, tr);
            }
            return true;
        },
        appendTransaction(transactions, oldState, newState) {
            const closeAfter = transactions.some(tr =>
                tr.getMeta(editMetaKey)?.closeAfter && !tr.getMeta("appendedTransaction"));
            if (closeAfter) return historyRewriteTransaction(newState, {boundary: true});
            if (!trackerKey.getState(newState)?.pendingImage) {
                const selectionTransaction = transactions.some(tr =>
                    tr.selectionSet && !tr.docChanged && !isHistoryTransaction(tr) &&
                    tr.getMeta("addToHistory") !== false && tr.getMeta("composition") == null &&
                    !tr.getMeta(APPENDED_INTERNAL_META));
                if (selectionTransaction && !oldState.selection.eq(newState.selection)) {
                    // Selection movement ends the current typing group without
                    // adding a history event or clearing the redo stack.
                    const rewrite = historyRewriteTransaction(newState, {boundary: true});
                    if (rewrite) return rewrite;
                }
            }
            return historyRewriteTransaction(newState, {boundary: false});
        },
    });
}

function trimBranch(branch, depth) {
    if (!branch || branch.eventCount <= depth) return branch;
    let remove = branch.eventCount - depth;
    let cutPoint = branch.items.length;
    branch.items.forEach((item, index) => {
        if (item.selection && remove-- === 0) {
            cutPoint = index;
            return false;
        }
    });
    if (cutPoint >= branch.items.length) return branch;
    const trimmed = Object.create(Object.getPrototypeOf(branch));
    trimmed.items = branch.items.slice(cutPoint);
    trimmed.eventCount = depth;
    return trimmed;
}

export function applyHistoryTransaction(state, tr) {
    // Grouping, boundaries and the exact 100-event cap are implemented in the
    // tracker plugin's filterTransaction/appendTransaction, so plain
    // EditorState.apply calls and the EditorView dispatch path behave alike.
    return state.apply(tr);
}

function editableFieldTarget(view, target) {
    if (!target || target === view.dom) return false;
    const field = target.closest?.("input, textarea");
    if (field) {
        const type = String(field.type || "").toLowerCase();
        if (!["checkbox", "radio", "button", "submit", "reset", "file"].includes(type)) return true;
    }
    const editable = target.closest?.("[contenteditable='true']");
    return !!editable && editable !== view.dom && !editable.classList?.contains("cm-content");
}

export function historyShortcutPlugin() {
    const run = (view, action) => {
        if (action === "undo") undo(view.state, view.dispatch);
        else redo(view.state, view.dispatch);
    };
    return new Plugin({
        props: {
            handleKeyDown(view, event) {
                if (event.defaultPrevented || editableFieldTarget(view, event.target)) return false;
                const action = historyShortcut(event);
                if (!action) return false;
                event.preventDefault();
                run(view, action);
                // Always consume the shortcut inside the editor so the native
                // contenteditable history cannot act on a second stack.
                return true;
            },
            handleDOMEvents: {
                beforeinput(view, event) {
                    if (!view.editable) return false;
                    const type = event.inputType;
                    if (type !== "historyUndo" && type !== "historyRedo") return false;
                    if (view.composing) return false;
                    event.preventDefault();
                    run(view, type === "historyUndo" ? "undo" : "redo");
                    return true;
                },
                cut(view) {
                    // Cut deletes through the browser; keep it a separate event
                    // and close the group again once the deletion is applied.
                    view.dispatch(historyBoundary(view.state));
                    const win = view.dom.ownerDocument?.defaultView;
                    win?.setTimeout?.(() => {
                        if (!view.isDestroyed) view.dispatch(historyBoundary(view.state));
                    }, 0);
                    return false;
                },
            },
        },
    });
}
