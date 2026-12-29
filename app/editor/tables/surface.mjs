/* Shared table surface for the Markletto Table v0.5 editor and read renderer. */
import {button, icon, make} from "./controls.mjs";
import {cellValue, fills, inline, rowCount} from "./model.mjs";

export function wrapContext(block, context, texts = []) {
    let node = block;
    for (let i = context.length - 1; i >= 0; i--) {
        const kind = context[i];
        const text = texts[i] || {};
        const before = typeof text.before === "string" ? text.before : "";
        const after = typeof text.after === "string" ? text.after : "";
        if (kind === "quote") {
            const quote = make("blockquote");
            if (before) quote.append(make("p", "", before));
            quote.append(node);
            if (after) quote.append(make("p", "", after));
            node = quote;
        } else {
            const list = make(kind);
            const item = make("li");
            if (before) item.append(make("p", "", before));
            item.append(node);
            list.append(item);
            if (after) list.append(make("li", "", after));
            node = list;
        }
    }
    return node;
}

export function tableSurface(doc, table, {
    read = false, images = {}, active = null, onAdd, onRestore, onScroll,
} = {}) {
    const block = make("div", "table-block");
    block.dataset.id = table.id;
    if (table.deleted) {
        if (read) return null;
        const slot = make("div", "empty-slot");
        slot.innerHTML = button("restore", "Add table", "plus", "Add table");
        slot.querySelector("button").onclick = () => onRestore?.(table.id);
        block.append(slot);
        return block;
    }
    const scroll = make("div", "table-scroll");
    scroll.setAttribute("role", "region");
    scroll.setAttribute("aria-label", "Scrollable table");
    scroll.tabIndex = read ? 0 : -1;
    const tableEl = make("table");
    tableEl.dataset.id = table.id;
    tableEl.setAttribute("aria-label", "Article table");
    tableEl.style.minWidth = (table.head.length === 4 ? 340 : table.head.length * 136) + "px";
    const head = tableEl.createTHead();
    const body = table.rows.length ? tableEl.createTBody() : null;
    [table.head, ...table.rows].forEach((row, rowIndex) => {
        const tr = (rowIndex ? body : head).insertRow();
        row.forEach((value, column) => {
            const el = make(rowIndex ? "td" : "th");
            el.dataset.r = rowIndex;
            el.dataset.c = column;
            if (rowIndex === 0) {
                el.scope = "col";
                if (table.head.length === 4) el.style.width = [34, 19, 27, 20][column] + "%";
            }
            el.style.textAlign = table.align[column] || "left";
            const color = fills(doc, table)[rowIndex][column];
            el.dataset.fill = color;
            if (color) el.style.setProperty("--fill", "var(--mkt-fill-" + color + ")");
            if (!read) {
                el.tabIndex = (active?.id === table.id && active.r === rowIndex && active.c === column) ||
                    ((!active || active.id !== table.id) && rowIndex === 0 && column === 0) ? 0 : -1;
                el.setAttribute("aria-label",
                    (rowIndex === 0 ? "Header" : "Row " + rowIndex) + ", column " + (column + 1));
            }
            const content = make("div", "cell-content");
            content.innerHTML = inline(value, images);
            el.append(content);
            tr.append(el);
        });
    });
    scroll.append(tableEl);
    scroll.addEventListener("scroll", () => onScroll?.(), {passive: true});
    block.append(scroll);
    if (!read) {
        for (const [axis, label, cls] of [["row", "Add row", "add-row"], ["col", "Add column", "add-col"]]) {
            const btn = make("button", "add " + cls);
            btn.type = "button";
            btn.setAttribute("aria-label", label);
            btn.title = label;
            btn.innerHTML = icon("plus");
            btn.onclick = () => onAdd?.(table.id, axis);
            block.append(btn);
        }
    }
    return block;
}

export function paint(article, doc, options) {
    article.replaceChildren();
    doc.tables.forEach(table => {
        if (table.intro) article.append(make("p", "", table.intro));
        const block = tableSurface(doc, table, options);
        if (block) article.append(wrapContext(block, table.context, table.contextText));
    });
}
