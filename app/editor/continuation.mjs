import {isHistoryTransaction} from "prosemirror-history";
import {Plugin, PluginKey, TextSelection} from "prosemirror-state";
import {schema} from "./markdown.mjs";
import {APPENDED_INTERNAL_META} from "./undo-history.mjs";

export const continuationKey = new PluginKey("continuation");
const {paragraph} = schema.nodes;

export const isEmptyParagraph = node => node?.type === paragraph && node.childCount === 0;

function onlyEmptyParagraphs(doc) {
    if (doc.childCount < 2) return false;
    for (let index = 0; index < doc.childCount; index += 1) {
        if (!isEmptyParagraph(doc.child(index))) return false;
    }
    return true;
}

function trailingEmptyCount(doc) {
    let count = 0;
    for (let index = doc.childCount - 1; index >= 0 && isEmptyParagraph(doc.child(index)); index -= 1) {
        count += 1;
    }
    return count;
}

// Keeps one service paragraph at the end for continuing input and collapses an
// emptied document back to that single placeholder block. Appending joins the
// triggering history event so Undo restores the previous tail; emptying the
// former tail block drops the extra tail instead of duplicating it.
export function continuationPlugin() {
    return new Plugin({
        key: continuationKey,
        appendTransaction(transactions, oldState, newState) {
            if (!transactions.some(transaction => transaction.docChanged)) return null;
            const {doc} = newState;
            if (onlyEmptyParagraphs(doc)) {
                // Keep the original first paragraph so history positions inside
                // it stay valid; only drop the extra empty blocks.
                const tr = newState.tr.delete(doc.firstChild.nodeSize, doc.content.size);
                tr.setSelection(TextSelection.create(tr.doc, 1));
                tr.setMeta("addToHistory", false);
                tr.setMeta(APPENDED_INTERNAL_META, true);
                return tr;
            }
            if (isEmptyParagraph(doc.lastChild)) {
                const oldDoc = oldState.doc;
                if (!transactions.some(isHistoryTransaction) &&
                    doc.childCount <= oldDoc.childCount &&
                    trailingEmptyCount(doc) > trailingEmptyCount(oldDoc) &&
                    isEmptyParagraph(oldDoc.lastChild)) {
                    // Keep the cleanup in the triggering history event so Undo
                    // restores the former document and Redo stays idempotent.
                    return newState.tr.delete(doc.content.size - doc.lastChild.nodeSize, doc.content.size)
                        .setMeta(APPENDED_INTERNAL_META, true);
                }
                return null;
            }
            return newState.tr.insert(doc.content.size, paragraph.create())
                .setMeta(APPENDED_INTERNAL_META, true);
        },
    });
}
