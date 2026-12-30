import {redo, undo} from "prosemirror-history";
import {Selection} from "prosemirror-state";
import {parseInlineContent, schema, serializeCellInline} from "./markdown.mjs";
import {normalizeFills, tableDataFromNode, tableNodeFromData} from "./table-data.mjs";
import {createEditor} from "./tables/editor.mjs";

const TABLE_ID = "table";

function currentTheme(view) {
    const page = view.dom?.ownerDocument;
    const root = page?.querySelector?.(".mk-ui[data-theme]") || page?.body;
    return root?.dataset?.theme === "light" ? "light" : "dark";
}

function canonicalCell(value) {
    const cell = schema.nodes.table_cell.create(null, parseInlineContent(value));
    return serializeCellInline(cell);
}

function canonicalKitTable(doc) {
    const table = doc.tables[0];
    if (!table) return null;
    const settings = doc.table_settings?.[table.id]?.fills;
    return {
        head: table.head.map(canonicalCell),
        rows: table.rows.map(row => row.map(canonicalCell)),
        align: table.align.map(value => ["left", "center", "right"].includes(value) ? value : ""),
        fills: normalizeFills(settings, 1 + table.rows.length, table.head.length),
    };
}

function canonicalNodeTable(node) {
    const data = tableDataFromNode(node);
    return {
        head: data.head,
        rows: data.rows,
        align: data.align,
        fills: data.fills,
    };
}

export function tableDeletionTransaction(state, pos) {
    const node = state.doc.nodeAt(pos);
    if (!node || node.type !== schema.nodes.table) return null;
    const $pos = state.doc.resolve(pos);
    const only = $pos.parent.childCount === 1;
    const tr = only
        ? state.tr.replaceWith(pos, pos + node.nodeSize, schema.nodes.paragraph.create())
        : state.tr.delete(pos, pos + node.nodeSize);
    const target = Math.min(only ? pos + 1 : pos, tr.doc.content.size);
    try {
        tr.setSelection(Selection.near(tr.doc.resolve(target)));
    } catch { /* Selection is pure convenience after deletion. */ }
    return tr;
}

class TableNodeView {
    constructor(node, view, getPos, mountInlineImage) {
        this.node = node;
        this.pmView = view;
        this.getPos = getPos;
        this.destroyed = false;
        this.emitting = false;
        this.pendingDestroy = false;
        const page = view.dom.ownerDocument;
        this.dom = page.createElement("div");
        this.dom.className = "table-node";
        this.dom.contentEditable = "false";
        this.dom.dataset.tableNode = "";
        this.dom.setAttribute("aria-label", "Table");
        const dock = page.getElementById?.("bottom-navigation") || null;
        this.editor = createEditor(this.dom, {
            document: this.kitDocument(node),
            theme: currentTheme(view),
            externalHistory: true,
            mountInlineImage,
            dockElement: dock,
            onUndo: () => undo(view.state, view.dispatch),
            onRedo: () => redo(view.state, view.dispatch),
            onChange: next => this.handleChange(next),
            onSelectionChange: null,
        });
        const Observer = page.defaultView?.MutationObserver || globalThis.MutationObserver;
        if (Observer && page.body) {
            this.themeObserver = new Observer(() => {
                if (!this.destroyed) this.editor?.setTheme(currentTheme(view));
            });
            this.themeObserver.observe(page.body, {attributes: true, attributeFilter: ["data-theme"]});
        }
    }

    kitDocument(node) {
        const data = tableDataFromNode(node);
        return {
            tables: [{
                id: TABLE_ID,
                head: data.head,
                rows: data.rows,
                align: data.align,
            }],
            table_settings: {[TABLE_ID]: {fills: data.fills}},
        };
    }

    matchesEditor(node) {
        if (!this.editor) return true;
        const current = canonicalKitTable(this.editor.peekDocument());
        const next = canonicalNodeTable(node);
        return JSON.stringify(current) === JSON.stringify(next);
    }

    handleChange(next) {
        if (this.destroyed) return;
        const table = next?.tables?.[0];
        if (!table) return;
        if (table.deleted) {
            this.deleteTable();
            return;
        }
        const pos = this.getPos();
        if (typeof pos !== "number") return;
        const current = this.pmView.state.doc.nodeAt(pos);
        if (!current || current.type !== schema.nodes.table) return;
        const nextNode = tableNodeFromData({
            ...table,
            fills: next.table_settings?.[table.id]?.fills,
        });
        if (current.eq(nextNode)) return;
        const tr = this.pmView.state.tr.replaceWith(pos, pos + current.nodeSize, nextNode);
        this.dispatchEmitting(tr);
    }

    deleteTable() {
        const pos = this.getPos();
        if (typeof pos !== "number") return;
        const tr = tableDeletionTransaction(this.pmView.state, pos);
        if (!tr) return;
        this.dispatchEmitting(tr);
        try { this.pmView.focus?.(); } catch { /* Focus is best-effort after removal. */ }
    }

    dispatchEmitting(tr) {
        this.emitting = true;
        try {
            this.pmView.dispatch(tr);
        } finally {
            this.emitting = false;
            if (this.pendingDestroy) this.destroyNow();
        }
    }

    update(node) {
        if (node.type !== this.node.type) return false;
        this.node = node;
        if (this.editor && !this.matchesEditor(node)) {
            const page = this.dom.ownerDocument;
            const active = page?.activeElement;
            const focusedCell = active && this.dom.contains(active)
                ? active.closest?.("td[data-r],th[data-r]") : null;
            const coords = focusedCell ? [focusedCell.dataset.r, focusedCell.dataset.c] : null;
            this.editor.setDocument(this.kitDocument(node));
            if (coords) {
                const cell = this.dom.querySelector(
                    `[data-r="${coords[0]}"][data-c="${coords[1]}"]`) || this.dom.querySelector("td,th");
                cell?.focus?.({preventScroll: true});
            }
        }
        return true;
    }

    stopEvent() {
        return true;
    }

    ignoreMutation() {
        return true;
    }

    destroy() {
        if (this.emitting) {
            this.pendingDestroy = true;
            return;
        }
        this.destroyNow();
    }

    destroyNow() {
        if (this.destroyed) return;
        this.destroyed = true;
        this.themeObserver?.disconnect?.();
        this.themeObserver = null;
        this.editor?.destroy?.();
        this.editor = null;
    }
}

export function createTableNodeView(mountInlineImage) {
    return (node, view, getPos) => new TableNodeView(node, view, getPos, mountInlineImage);
}
