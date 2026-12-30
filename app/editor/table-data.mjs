import {Fragment} from "prosemirror-model";
import {parseInlineContent, schema, serializeCellInline} from "./markdown.mjs";

export const TABLE_FILL_COLORS = 7;
export const TABLE_HEADER_FILL = 1;
export const TABLE_ALIGNMENTS = Object.freeze(["left", "center", "right"]);

export function defaultTableFills(columns, rows = 0) {
    const width = Math.max(0, Number.isInteger(columns) ? columns : 0);
    const height = Math.max(0, Number.isInteger(rows) ? rows : 0);
    return [
        Array(width).fill(TABLE_HEADER_FILL),
        ...Array.from({length: height}, () => Array(width).fill(0)),
    ];
}

export function normalizeFills(fills, rows, columns) {
    return Array.from({length: Math.max(0, rows)}, (_, row) =>
        Array.from({length: Math.max(0, columns)}, (_, column) => {
            const value = fills?.[row]?.[column];
            return Number.isInteger(value) && value >= 0 && value < TABLE_FILL_COLORS ? value : 0;
        }));
}

export function hasFills(fills) {
    return Array.isArray(fills) && fills.some(row => Array.isArray(row) && row.some(value => value > 0));
}

function tableShape(node) {
    const rows = node.childCount;
    const columns = node.firstChild?.childCount || 0;
    return {rows, columns};
}

export function fillsFromTableNode(node) {
    const {rows, columns} = tableShape(node);
    return normalizeFills(node.attrs.fills, rows, columns);
}

function normalizedAlign(value) {
    return TABLE_ALIGNMENTS.includes(value) ? value : null;
}

export function tableDataFromNode(node) {
    const head = [];
    const rows = [];
    const align = [];
    node.forEach((row, _offset, index) => {
        const values = [];
        row.forEach((cell, _cellOffset, column) => {
            values.push(serializeCellInline(cell));
            if (index === 0) align[column] = normalizedAlign(cell.attrs.align) || "";
        });
        if (index === 0) head.push(...values);
        else rows.push(values);
    });
    const columns = head.length;
    return {
        head,
        rows: rows.map(values => Array.from({length: columns}, (_, column) => values[column] ?? "")),
        align: Array.from({length: columns}, (_, column) => align[column] || ""),
        fills: fillsFromTableNode(node),
    };
}

export function tableNodeFromData(data) {
    let head = Array.isArray(data?.head) ? data.head.map(value => String(value ?? "")) : [];
    if (!head.length) head = [""];
    const columns = head.length;
    const sourceRows = Array.isArray(data?.rows) ? data.rows : [];
    const rows = sourceRows.map(row =>
        Array.from({length: columns}, (_, column) => String(row?.[column] ?? "")));
    const align = Array.from({length: columns}, (_, column) => {
        const value = data?.align?.[column];
        return TABLE_ALIGNMENTS.includes(value) ? value : null;
    });
    const fills = normalizeFills(data?.fills, rows.length + 1, columns);
    const header = schema.nodes.table_row.create(null, head.map((value, column) =>
        schema.nodes.table_header.create({align: align[column]}, parseInlineContent(value))));
    const body = rows.map(row => schema.nodes.table_row.create(null, row.map((value, column) =>
        schema.nodes.table_cell.create({align: align[column]}, parseInlineContent(value)))));
    const rowsArray = [header, ...body];
    return schema.nodes.table.create({fills: hasFills(fills) ? fills : null}, rowsArray);
}

export function createTableNode(columns = 2, rows = 1) {
    const width = Math.max(1, Number.isInteger(columns) ? columns : 2);
    const height = Math.max(0, Number.isInteger(rows) ? rows : 1);
    return tableNodeFromData({
        head: Array(width).fill(""),
        rows: Array.from({length: height}, () => Array(width).fill("")),
        align: Array(width).fill(""),
        fills: defaultTableFills(width, height),
    });
}

function mapTables(node, apply) {
    if (node.type === schema.nodes.table) return apply(node);
    if (!node.content.childCount) return node;
    const children = [];
    let changed = false;
    node.forEach(child => {
        const next = mapTables(child, apply);
        if (next !== child) changed = true;
        children.push(next);
    });
    return changed ? node.copy(Fragment.fromArray(children)) : node;
}

export function applyTableSettings(doc, settings) {
    if (!Array.isArray(settings) || !settings.length) return doc;
    let index = 0;
    return mapTables(doc, node => {
        const setting = index < settings.length ? settings[index] : undefined;
        index += 1;
        if (setting === undefined) return node;
        const {rows, columns} = tableShape(node);
        const fills = normalizeFills(setting?.fills, rows, columns);
        const attrs = {...node.attrs, fills: hasFills(fills) ? fills : null};
        return node.type.create(attrs, node.content, node.marks);
    });
}

export function tableSettingsFromDoc(doc) {
    const settings = [];
    doc.descendants(node => {
        if (node.type !== schema.nodes.table) return true;
        settings.push({fills: fillsFromTableNode(node)});
        return false;
    });
    return settings;
}

export function setTableFills(node, fills) {
    const {rows, columns} = tableShape(node);
    const normalized = normalizeFills(fills, rows, columns);
    return node.type.create(
        {...node.attrs, fills: hasFills(normalized) ? normalized : null},
        node.content,
        node.marks,
    );
}

export function cellIsFullyBold(value) {
    const cell = schema.nodes.table_cell.create(null, parseInlineContent(value));
    let hasText = false;
    let allBold = true;
    cell.descendants(node => {
        if (!node.isText || !node.text.trim()) return;
        hasText = true;
        if (!node.marks.some(mark => mark.type.name === "strong")) allBold = false;
    });
    return hasText && allBold;
}

export function toggleCellBold(value, bold) {
    const cell = schema.nodes.table_cell.create(null, parseInlineContent(value));
    if (!cell.content.size) return value;
    const parts = [];
    cell.forEach(node => {
        if (!node.isText) {
            parts.push(node);
            return;
        }
        const marks = node.marks.filter(mark => mark.type.name !== "strong");
        if (bold) marks.unshift(schema.marks.strong.create());
        parts.push(schema.text(node.text, marks));
    });
    return serializeCellInline(schema.nodes.table_cell.create(null, parts));
}
