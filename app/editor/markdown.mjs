import MarkdownIt from "markdown-it";
import {Fragment, Mark, Schema} from "prosemirror-model";
import {schema as commonmark, MarkdownParser, MarkdownSerializer, MarkdownSerializerState,
    defaultMarkdownParser, defaultMarkdownSerializer} from "prosemirror-markdown";

const alignment = token => /^(?:text-align:)(left|right|center)$/.exec(token.attrGet("style") || "")?.[1] || null;

export function safeLink(value) {
    if (!value || /[\s\\\x00-\x1f]/u.test(value)) return null;
    const scheme = /^([a-z][a-z\d+.-]*):/i.exec(value)?.[1].toLowerCase();
    return !scheme || ["https", "http", "mailto"].includes(scheme) ? value : null;
}

let externalImagesAllowed = true;

export function setAllowExternalImages(value) {
    externalImagesAllowed = value !== false;
}

export function safeImage(value, {allowExternal = externalImagesAllowed} = {}) {
    if (!safeLink(value)) return null;
    if (value.startsWith("/") && !value.startsWith("//")) return value;
    if (!allowExternal) return null;
    try {
        const url = new URL(value);
        if (url.protocol === "https:" && url.hostname && !url.username && !url.password) return value;
    } catch { /* Relative or invalid external URL. */ }
    return null;
}

function cell(tag) {
    return {
        content: "inline*",
        attrs: {align: {default: null}},
        toDOM: node => [tag, {"data-align": node.attrs.align}, 0],
    };
}

const codeBlock = commonmark.spec.nodes.get("code_block");

const nodes = commonmark.spec.nodes
    .update("doc", {content: "(block | image_placeholder)+"})
    .update("heading", {...commonmark.spec.nodes.get("heading"), content: "inline*"})
    .update("code_block", {
        ...codeBlock,
        attrs: {...codeBlock.attrs, collapse: {default: true}},
    })
    .update("horizontal_rule", {
        ...commonmark.spec.nodes.get("horizontal_rule"),
        selectable: false,
        toDOM: () => ["hr"],
    })
    .update("image", {
        ...commonmark.spec.nodes.get("image"),
        draggable: false,
        toDOM: ({attrs}) => ["img", {src: safeImage(attrs.src), alt: attrs.alt || "", title: attrs.title}],
    })
    .append({
        image_placeholder: {
            // Temporary image slots belong only to the top-level document.
            atom: true, isolating: true,
            attrs: {id: {default: null}},
            toDOM: () => ["div", {class: "image-block", contenteditable: "false"},
                ["span", {class: "image-placeholder"}, "Add image"]],
        },
        soft_break: {inline: true, group: "inline", selectable: false, toDOM: () => ["span", " "]},
        table: {
            group: "block", content: "table_row+", atom: true, isolating: true,
            attrs: {fills: {default: null}},
            toDOM: () => ["div", {class: "table-scroll", contenteditable: "false"}, ["table", ["tbody", 0]]],
        },
        table_row: {content: "(table_header | table_cell)+", toDOM: () => ["tr", 0]},
        table_header: cell("th"),
        table_cell: cell("td"),
    });

const marks = commonmark.spec.marks
    .update("link", {
        ...commonmark.spec.marks.get("link"),
        toDOM: ({attrs}) => ["a", {href: safeLink(attrs.href), title: attrs.title, rel: "noopener noreferrer"}, 0],
    })
    .addBefore("code", "strike", {toDOM: () => ["s", 0]})
    .addBefore("code", "underline", {toDOM: () => ["u", 0]})
    .addBefore("code", "literal", {inclusive: false, toDOM: () => ["span", 0]});

export const schema = new Schema({nodes, marks});
export const markdownIt = new MarkdownIt("commonmark", {html: false}).enable(["table", "strikethrough"]);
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
markdownIt.inline.ruler.before("escape", "underline", underlineRule);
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
markdownIt.inline.ruler.before("escape", "controlled_break", controlledBreakRule);
export const EMPTY_LINE_MARKER = "\u200b";
const lineSeparator = "\u2028";
markdownIt.core.ruler.after("text_join", "editor_line_separator", state => {
    for (const token of state.tokens) {
        if (token.type !== "inline") continue;
        token.children = token.children.flatMap(child => {
            if (child.type !== "text" || !child.content.includes(lineSeparator)) return [child];
            const result = [];
            child.content.split(lineSeparator).forEach((part, i) => {
                if (i) result.push(new state.Token("hardbreak", "br", 0));
                if (part) {
                    const text = new state.Token("text", "", 0);
                    text.content = part;
                    result.push(text);
                }
            });
            return result;
        });
    }
});
const parser = new MarkdownParser(schema, markdownIt, {
    ...defaultMarkdownParser.tokens,
    ordered_list: {block: "ordered_list", getAttrs: (token, tokens, i) => ({
        ...defaultMarkdownParser.tokens.ordered_list.getAttrs(token, tokens, i),
        order: Number(token.attrGet("start") ?? 1),
    })},
    s: {mark: "strike"},
    u: {mark: "underline"},
    softbreak: {node: "soft_break"},
    image: {node: "image", getAttrs: token => ({
        src: token.attrGet("src"),
        title: token.attrGet("title"),
        alt: markdownIt.renderer.renderInlineAsText(token.children || [], markdownIt.options, {}),
    })},
    table: {block: "table"},
    thead: {ignore: true},
    tbody: {ignore: true},
    tr: {block: "table_row"},
    th: {block: "table_header", getAttrs: token => ({align: alignment(token)})},
    td: {block: "table_cell", getAttrs: token => ({align: alignment(token)})},
});

// Inline-only parsing for GFM table cells. Block syntax is intentionally not
// recognized here: headings, lists, quotes and code fences stay literal text.
export function parseInlineContent(value) {
    const source = String(value ?? "").replace(/\r?\n|\r/g, " ");
    const tokens = markdownIt.parseInline(source, {});
    const children = tokens[0]?.children || [];
    const parts = [];
    let marks = Mark.none;
    const addText = (text, extra = []) => {
        if (!text) return;
        let set = marks;
        for (const mark of extra) set = mark.addToSet(set);
        parts.push(schema.text(text, set));
    };
    const addMark = mark => {
        if (mark) marks = mark.addToSet(marks);
    };
    const removeMark = name => {
        marks = marks.filter(mark => mark.type.name !== name);
    };
    const links = [];
    for (const token of children) {
        switch (token.type) {
            case "text":
                addText(token.content);
                break;
            case "softbreak":
                addText(" ");
                break;
            case "hardbreak":
                parts.push(schema.nodes.hard_break.create());
                break;
            case "code_inline":
                addText(token.content, [schema.marks.code.create()]);
                break;
            case "strong_open": addMark(schema.marks.strong.create()); break;
            case "strong_close": removeMark("strong"); break;
            case "em_open": addMark(schema.marks.em.create()); break;
            case "em_close": removeMark("em"); break;
            case "s_open": addMark(schema.marks.strike.create()); break;
            case "s_close": removeMark("strike"); break;
            case "u_open": addMark(schema.marks.underline.create()); break;
            case "u_close": removeMark("underline"); break;
            case "link_open": {
                const href = safeLink(token.attrGet("href") || "");
                const link = href ? schema.marks.link.create({href, title: token.attrGet("title")}) : null;
                links.push(link);
                addMark(link);
                break;
            }
            case "link_close": {
                const link = links.pop();
                if (link) {
                    let next = Mark.none;
                    let removed = false;
                    marks.forEach(mark => {
                        if (!removed && mark.type === link.type && mark.attrs.href === link.attrs.href) {
                            removed = true;
                            return;
                        }
                        next = mark.addToSet(next);
                    });
                    marks = next;
                }
                break;
            }
            case "image": {
                // Keep the parsed Markdown source intact like the top-level parser;
                // display-time policies (safeImage) filter the rendered src instead.
                const src = token.attrGet("src");
                const alt = markdownIt.renderer.renderInlineAsText(token.children || [], markdownIt.options, {});
                if (src) {
                    parts.push(schema.nodes.image.create(
                        {src, title: token.attrGet("title"), alt}, null, marks,
                    ));
                } else if (alt) {
                    addText(alt);
                }
                break;
            }
            case "html_inline":
                // Raw HTML stays literal text because the dialect disables HTML.
                addText(token.content);
                break;
            default:
                if (token.content) addText(token.content);
                break;
        }
    }
    return Fragment.fromArray(parts);
}

const baseNodes = defaultMarkdownSerializer.nodes;
const baseMarks = defaultMarkdownSerializer.marks;
const textOptions = {escapeExtraCharacters: /[<>&=)|]/g};
const cellTextOptions = {escapeExtraCharacters: /[<>&=)]/g};
const dest = value => `<${value.replace(/&/g, "&amp;").replace(/[<>\\]/g, "\\$&")}>`;
const encodeBreaks = value => value.replace(/[\r\n]/g, char => `&#${char.charCodeAt(0)};`);
const title = value => value == null ? "" :
    ` "${encodeBreaks(value.replace(/&/g, "&amp;").replace(/[\\"]/g, "\\$&"))}"`;

const lastList = new WeakMap();
function renderList(state, node, parent, index, markers, start) {
    // Blank lines alone do not separate same-kind lists in CommonMark.
    const previous = lastList.get(state);
    const alternate = previous?.parent === parent && previous.index === index - 1 &&
        previous.type === node.type && !previous.alternate;
    const marker = markers[alternate ? 1 : 0];
    // Only the first item sets the starting number. Saturate later markers
    // rather than exceeding CommonMark's nine-digit limit.
    const lastNumber = start === null ? 0 : Math.min(start + node.childCount - 1, 999_999_999);
    const width = start === null ? 0 : String(lastNumber).length;
    state.renderList(node, " ".repeat(width + 2), i =>
        `${start === null ? "" : String(Math.min(start + i, lastNumber)).padStart(width)}${marker} `);
    lastList.set(state, {parent, index, type: node.type, alternate});
}

function codeDelimiter(text, open) {
    let length = 1;
    for (const [ticks] of text.matchAll(/`+/g)) length = Math.max(length, ticks.length + 1);
    const fence = "`".repeat(length);
    const needsPadding = /^`|`$/.test(text) || (text.startsWith(" ") && text.endsWith(" ") && /[^ ]/.test(text));
    if (!needsPadding) return fence;
    return open ? fence + " " : " " + fence;
}

function hasMark(node, name) {
    return !!node?.marks?.some(mark => mark.type.name === name);
}

function contiguousMarkRun(parent, name, near) {
    if (!parent.childCount) return null;
    let index = Math.max(0, Math.min(parent.childCount - 1, near));
    if (!hasMark(parent.child(index), name) && index > 0 && hasMark(parent.child(index - 1), name)) index--;
    if (!hasMark(parent.child(index), name)) return null;
    let start = index;
    let end = index + 1;
    while (start > 0 && hasMark(parent.child(start - 1), name)) start--;
    while (end < parent.childCount && hasMark(parent.child(end), name)) end++;
    return {start, end};
}

let emMode = "stars";
let emCrossingSeen = false;

function emRunInfo(parent, index) {
    const em = contiguousMarkRun(parent, "em", index);
    if (!em) return null;
    let crossing = false;
    let crossingAtStart = false;
    let crossingAtEnd = false;
    for (let i = 0; i < parent.childCount;) {
        if (!hasMark(parent.child(i), "strong")) { i++; continue; }
        const start = i;
        while (i < parent.childCount && hasMark(parent.child(i), "strong")) i++;
        const end = i;
        const overlaps = start < em.end && end > em.start;
        const containsEm = start <= em.start && end >= em.end;
        const containedInEm = em.start <= start && em.end >= end;
        if (!overlaps || containsEm || containedInEm) continue;
        crossing = true;
        if (start < em.start && end > em.start && end < em.end) crossingAtStart = true;
        if (start > em.start && start < em.end && end > em.end) crossingAtEnd = true;
    }
    return {...em, crossing, crossingAtStart, crossingAtEnd};
}

function emDelimiter(parent, index) {
    const info = emRunInfo(parent, index);
    if (!info || !info.crossing) return "*";
    emCrossingSeen = true;
    if (emMode === "underscores") return "_";
    if (emMode === "smart") return info.crossingAtEnd && !info.crossingAtStart ? "_" : "*";
    return "*";
}

const serializer = new MarkdownSerializer({
    ...baseNodes,
    paragraph(state, node, parent) {
        if (!node.childCount && parent.type === schema.nodes.doc) {
            state.write(EMPTY_LINE_MARKER);
            state.closeBlock(node);
            return;
        }
        baseNodes.paragraph(state, node);
    },
    bullet_list: (state, node, parent, index) => renderList(state, node, parent, index, "*-", null),
    ordered_list: (state, node, parent, index) => renderList(state, node, parent, index, ".)", node.attrs.order),
    text(state, node, parent, index) {
        const preceding = parent.maybeChild(index - 1);
        if (!preceding || ["soft_break", "hard_break"].includes(preceding.type.name)) {
            // Markdown-it considers block markers after hard and soft line breaks
            // too; the upstream serializer only escapes the first line of a block.
            const prefix = /^[ \t]*/.exec(node.text)[0];
            state.text(prefix.replace(/ /g, "&#32;").replace(/\t/g, "&#9;") +
                state.esc(node.text.slice(prefix.length), true), false);
        } else {
            baseNodes.text(state, node, parent, index);
        }
    },
    soft_break: state => state.write("\n"),
    hard_break(state, node, parent, index) {
        if (parent.type === schema.nodes.table_cell || parent.type === schema.nodes.table_header) {
            // GFM table rows cannot contain physical Markdown newlines.
            state.write("<br>");
            return;
        }
        // A Markdown newline would terminate an ATX heading (or a paragraph at
        // EOF). Unicode line separators keep these breaks inside the same block.
        const next = parent.maybeChild(index + 1);
        if (parent.type.name === "heading" || !next || next.type === node.type) {
            // Entities survive Markdown-it's trimming at block boundaries.
            state.write("&#8232;");
        } else {
            baseNodes.hard_break(state, node, parent, index);
        }
    },
    image(state, {attrs}) {
        state.write(`![${encodeBreaks(state.esc(attrs.alt || ""))}](${dest(attrs.src)}${title(attrs.title)})`);
    },
    code_block(state, node) {
        if (!node.attrs.params.includes("`")) return baseNodes.code_block(state, node);
        const length = Math.max(3, ...[...node.textContent.matchAll(/~{3,}/g)].map(m => m[0].length + 1));
        const fence = "~".repeat(length);
        state.write(`${fence}${node.attrs.params}\n`);
        state.text(node.textContent, false);
        state.write(`\n${fence}`);
        state.closeBlock(node);
    },
    table(state, table) {
        const writeRow = values => state.write(`| ${values.join(" | ")} |\n`);
        table.forEach((row, _, index) => {
            const values = [];
            const separators = [];
            row.forEach(cell => {
                // Render inline syntax first; markdown-it then unescapes pipes at table-token level.
                const inline = new MarkdownSerializerState(serializer.nodes, serializer.marks, {...cellTextOptions});
                inline.renderInline(cell, false);
                values.push(inline.out.replace(/\|/g, "\\|"));
                separators.push(({left: ":---", right: "---:", center: ":---:"})[cell.attrs.align] || "---");
            });
            writeRow(values);
            if (index === 0) writeRow(separators);
        });
        state.closeBlock(table);
    },
}, {
    ...baseMarks,
    em: {
        open: (_, _mark, parent, index) => emDelimiter(parent, index),
        close: (_, _mark, parent, index) => emDelimiter(parent, index - 1),
        mixable: true,
        expelEnclosingWhitespace: true,
    },
    literal: {open: "", close: "", mixable: true},
    strike: {open: "~~", close: "~~", mixable: true, expelEnclosingWhitespace: true},
    underline: {open: "<u>", close: "</u>", mixable: true, expelEnclosingWhitespace: true},
    link: {open: "[", close: (_, {attrs}) => `](${dest(attrs.href)}${title(attrs.title)})`},
    code: {
        open: (_, _mark, parent, index) => codeDelimiter(parent.child(index).text || "", true),
        close: (_, _mark, parent, index) => codeDelimiter(parent.child(index - 1).text || "", false),
        escape: false,
    },
}, textOptions);

// Inline Markdown for one table cell, without table pipe escaping or block
// delimiters. The table serializer applies pipe escaping for GFM output.
export function serializeCellInline(cellNode) {
    const state = new MarkdownSerializerState(serializer.nodes, serializer.marks, {...cellTextOptions});
    state.renderInline(cellNode, false);
    return state.out;
}

function restoreEmptyParagraphs(node) {
    if (node.isText) return node;
    const children = [];
    let changed = false;
    node.forEach(child => {
        const converted = restoreEmptyParagraphs(child);
        if (converted !== child) changed = true;
        children.push(converted);
    });
    const current = changed ? node.copy(Fragment.fromArray(children)) : node;
    if (current.type === schema.nodes.paragraph && current.childCount === 1) {
        const only = current.firstChild;
        if (only.isText && only.text === EMPTY_LINE_MARKER && only.marks.length === 0) {
            return schema.nodes.paragraph.create();
        }
    }
    return current;
}

export const parseMarkdown = source => restoreEmptyParagraphs(parser.parse(source));
const emptyParagraph = node => node.type === schema.nodes.paragraph && !node.childCount;

function canonicalDisplay(node) {
    if (node.isText) return node;
    const children = [];
    node.forEach(child => children.push(canonicalDisplay(child)));
    const attrs = node.type === schema.nodes.code_block ? {...node.attrs, collapse: true}
        : node.type === schema.nodes.table ? {...node.attrs, fills: null} : node.attrs;
    return node.type.create(attrs, Fragment.fromArray(children), node.marks);
}

function persistable(doc) {
    // Keep intentional empty paragraphs between blocks, but never persist the
    // trailing continuation placeholder(s) or temporary image slots.
    let end = doc.childCount;
    while (end > 0) {
        const block = doc.child(end - 1);
        if (block.type === schema.nodes.image_placeholder || emptyParagraph(block)) end -= 1;
        else break;
    }
    const blocks = [];
    for (let index = 0; index < end; index += 1) {
        const block = doc.child(index);
        if (block.type !== schema.nodes.image_placeholder) blocks.push(block);
    }
    return doc.copy(Fragment.fromArray(blocks));
}

function roundTripPreserves(content, markdown) {
    const target = canonicalDisplay(persistable(content));
    const reopened = canonicalDisplay(persistable(parseMarkdown(markdown)));
    return canonicalMarks(target).eq(canonicalMarks(reopened));
}

function serializePersisted(content) {
    let fallback = "";
    for (const mode of ["stars", "underscores", "smart"]) {
        const previous = emMode;
        emMode = mode;
        emCrossingSeen = false;
        let markdown;
        try {
            markdown = serializer.serialize(content);
        } finally {
            emMode = previous;
        }
        if (!fallback) fallback = markdown;
        if (!emCrossingSeen || roundTripPreserves(content, markdown)) return markdown;
    }
    return fallback;
}

export const serializeMarkdown = doc => serializePersisted(persistable(doc));

function canonicalMarks(node) {
    if (node.isLeaf) return node;
    const children = [];
    node.forEach(child => {
        if (!child.isText) {
            children.push(canonicalMarks(child));
            return;
        }
        const marks = child.marks.filter(mark => mark.type !== schema.marks.literal);
        for (const piece of child.text.match(/\s+|\S+/gu)) {
            // Markdown may move whitespace outside emphasis delimiters.
            children.push(schema.text(piece, /\S/u.test(piece) || schema.marks.code.isInSet(marks) ? marks : []));
        }
    });
    return node.copy(Fragment.fromArray(children));
}

export function markdownPreservesDocument(doc) {
    const persisted = canonicalDisplay(persistable(doc));
    const reopened = canonicalDisplay(persistable(parseMarkdown(serializeMarkdown(doc))));
    return canonicalMarks(persisted).eq(canonicalMarks(reopened));
}

export function openMarkdown(source) {
    let doc = parseMarkdown(source);
    if (!emptyParagraph(doc.lastChild)) {
        doc = doc.copy(doc.content.append(Fragment.from(schema.nodes.paragraph.create())));
    }
    const initial = persistable(doc);
    return {doc, toMarkdown: current => {
        const content = persistable(current);
        const unchanged = canonicalDisplay(content).eq(canonicalDisplay(initial));
        return unchanged ? source : serializePersisted(content);
    }};
}
