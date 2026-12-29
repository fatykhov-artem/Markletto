/* Models, GFM parser/serializer and validated table settings (adapted from Markletto Table v0.5). */
import MarkdownIt from "markdown-it";
import {safeImage, safeLink} from "../markdown.mjs";
import {TABLE_FILL_COLORS} from "../table-data.mjs";

export const md = new MarkdownIt("commonmark", {html: false, linkify: false, breaks: false})
    .enable(["table", "strikethrough"]);

function underlineRule(state, silent) {
    const src = state.src;
    const start = state.pos;
    if (src.charCodeAt(start) !== 0x3c || src.slice(start, start + 3) !== "<u>") return false;
    const close = src.indexOf("</u>", start + 3);
    if (close <= start + 3 || close + 4 > state.posMax) return false;
    if (!silent) {
        state.push("u_open", "u", 1);
        const previousPos = state.pos;
        const previousMax = state.posMax;
        state.pos = start + 3;
        state.posMax = close;
        state.md.inline.tokenize(state);
        state.pos = previousPos;
        state.posMax = previousMax;
        state.push("u_close", "u", -1);
    }
    state.pos = close + 4;
    return true;
}
md.inline.ruler.before("escape", "underline", underlineRule);
function controlledBreakRule(state, silent) {
    const src = state.src;
    const start = state.pos;
    if (src.charCodeAt(start) !== 0x3c) return false;
    const match = /^<br(?:\s*\/)?>/i.exec(src.slice(start, state.posMax));
    if (!match) return false;
    if (!silent) state.push("hardbreak", "br", 0);
    state.pos = start + match[0].length;
    return true;
}
md.inline.ruler.before("escape", "controlled_break", controlledBreakRule);
md.renderer.rules.hardbreak = () => "<br>";

const imageRule = md.renderer.rules.image;
md.renderer.rules.image = (tokens, idx, opts, env, self) => {
    const token = tokens[idx];
    const images = env?.images || {};
    let src = token.attrGet("src");
    if (src && Object.hasOwn(images, src)) src = images[src];
    const safe = safeImage(src);
    if (!safe) return md.utils.escapeHtml(token.content || "");
    token.attrSet("src", safe);
    token.attrSet("loading", "lazy");
    token.attrSet("referrerpolicy", "no-referrer");
    return imageRule ? imageRule(tokens, idx, opts, env, self) : self.renderToken(tokens, idx, opts);
};
const linkRule = md.renderer.rules.link_open;
md.renderer.rules.link_open = (tokens, idx, opts, env, self) => {
    const href = safeLink(tokens[idx].attrGet("href") || "");
    if (!href) {
        tokens[idx].attrSet("href", "#");
    } else {
        tokens[idx].attrSet("href", href);
    }
    tokens[idx].attrSet("target", "_blank");
    tokens[idx].attrSet("rel", "noopener noreferrer");
    return linkRule ? linkRule(tokens, idx, opts, env, self) : self.renderToken(tokens, idx, opts);
};

export const inline = (value, images = {}) => md.renderInline(String(value ?? ""), {images});

export function exportGfm(table) {
    const line = row => "| " + row.map(value => String(value ?? "").replace(/\|/g, "\\|")).join(" | ") + " |";
    return [
        line(table.head),
        line(table.align.map(align => ({left: ":---", center: ":---:", right: "---:"}[align] || "---"))),
        ...table.rows.map(line),
    ].join("\n");
}

export function parseGfm(source) {
    const tokens = md.parse(String(source ?? "").trim(), {});
    if (tokens[0]?.type !== "table_open" || tokens.at(-1)?.type !== "table_close" ||
        tokens.filter(token => token.type === "table_open").length !== 1) return null;
    const rows = [];
    const align = [];
    let current = null;
    for (let i = 1; i < tokens.length - 1; i++) {
        const token = tokens[i];
        if (token.type === "tr_open") current = [];
        if (token.type === "th_open" || token.type === "td_open") {
            if (tokens[i + 1]?.type !== "inline") return null;
            const value = tokens[i + 1].content;
            if (token.type === "th_open") {
                align.push((token.attrGet("style") || "").replace(/^text-align:/, "").trim());
            }
            current.push(value);
        }
        if (token.type === "tr_close") rows.push(current);
    }
    if (!rows.length || !rows[0].length) return null;
    let head = rows[0];
    let body = rows.slice(1);
    if (body.some(row => row.length !== head.length)) {
        // markdown-it pads or trims rows to the header width for parsed tables.
        body = body.map(row => head.map((_, column) => row[column] ?? ""));
    }
    return {
        head,
        rows: body,
        align: align.map(value => ["left", "center", "right"].includes(value) ? value : ""),
    };
}

export const clone = value => JSON.parse(JSON.stringify(value));
export const rowCount = table => 1 + table.rows.length;
export const cellValue = (table, row, column) => row === 0 ? table.head[column] : table.rows[row - 1][column];
export const setValue = (table, row, column, value) => {
    if (row === 0) table.head[column] = value;
    else table.rows[row - 1][column] = value;
};
export const colorNames = ["No fill", "Gray", "Rose", "Amber", "Green", "Blue", "Purple"];
export const normalize = value =>
    String(value ?? "").replace(/\r?\n|\r/g, " ").trim();

export function normalizeDoc(input) {
    const doc = clone(input);
    const seen = new Set();
    if (!Array.isArray(doc.tables)) throw new TypeError("Expected document.tables");
    const settings = Object.create(null);
    const source = doc.table_settings || {};
    doc.tables = doc.tables.map(table => {
        if (typeof table.id !== "string" || !/^[-_a-zA-Z0-9]+$/.test(table.id) || seen.has(table.id)) {
            throw new TypeError("Safe unique table id required");
        }
        seen.add(table.id);
        if (!Array.isArray(table.head) || !table.head.length) {
            throw new TypeError("At least one header cell required");
        }
        table.head = table.head.map(normalize);
        table.rows = (table.rows || []).map(row => table.head.map((_, column) => normalize(row[column])));
        table.align = table.head.map((_, column) =>
            ["left", "right", "center"].includes(table.align?.[column]) ? table.align[column] : "");
        table.context = (table.context || []).filter(kind => ["ul", "ol", "quote"].includes(kind));
        table.deleted = !!table.deleted;
        const given = Object.hasOwn(source, table.id) ? source[table.id]?.fills : undefined;
        settings[table.id] = {
            fills: Array.from({length: rowCount(table)}, (_, row) =>
                table.head.map((_, column) => {
                    const color = given?.[row]?.[column];
                    return Number.isInteger(color) && color >= 0 && color < colorNames.length ? color : 0;
                })),
        };
        return table;
    });
    doc.table_settings = settings;
    return doc;
}

export const fills = (doc, table) => doc.table_settings[table.id].fills;

export function resizeSettings(doc, table, old) {
    doc.table_settings[table.id] = {
        fills: Array.from({length: rowCount(table)}, (_, row) =>
            table.head.map((_, column) => old?.[row]?.[column] || 0)),
    };
}

export const tableModel = {
    md, clone, rowCount, cellValue, setValue, normalize, fills, resizeSettings,
    colorNames, colorsCount: TABLE_FILL_COLORS,
};
