const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const test = require("node:test");

const root = join(__dirname, "../..");
const read = path => readFileSync(join(root, path), "utf8");

const codec = () => import("../../app/editor/markdown.mjs");
const tableData = () => import("../../app/editor/table-data.mjs");
const tableModel = () => import("../../app/editor/tables/model.mjs");
const engine = () => import("../../app/editor/behavior.mjs");
const historyModule = () => import("../../app/editor/undo-history.mjs");
const tableNode = () => import("../../app/editor/table-node.mjs");
const tableEditor = () => import("../../app/editor/tables/editor.mjs");
const blocksModule = () => import("../../app/editor/blocks.mjs");

test("toolbar omits the selection counter and exposes Select only on mobile", () => {
    const editor = read("app/editor/tables/editor.mjs");
    const controls = read("app/editor/tables/controls.mjs");
    const css = read("app/static/css/table-ui.css");
    assert.equal(editor.includes("selection-count"), false);
    assert.equal(css.includes("selection-count"), false);
    assert.equal(editor.includes("confirmDialog"), false);
    assert.equal(editor.includes("confirm-dialog"), false);
    assert.equal(controls.includes("confirm-dialog"), false);
    assert.equal(controls.includes("confirm-title"), false);
    assert.match(editor, /const range = mobile\(\) \? button\("range"/);
    assert.match(css, /\.mk-ui \.mk-table-ui:not\(\.mobile-ui\) \.floating-toolbar \.range-button\{display:none!important\}/);
    assert.match(editor, /rangeMode && mobile\(\)/);
});

test("table toolbar and alignment menu use the agreed Lucide icons", () => {
    const template = read("app/templates/index.html");
    const editor = read("app/editor/tables/editor.mjs");
    for (const symbol of ["i-rows-3", "i-columns-3", "i-text-align-start", "i-text-align-center", "i-text-align-end",
        "i-arrow-up-from-line", "i-arrow-down-from-line", "i-arrow-left-from-line", "i-arrow-right-from-line"]) {
        assert.ok(template.includes(`<symbol id="${symbol}"`), `${symbol} missing`);
    }
    for (const path of ["M21 9H3", "M9 3v18", "M15 12H3", "M17 12H7", "M21 12H9",
        "m18 9-6-6-6 6", "M19 3H5", "m9 6-6 6 6 6", "M3 5v14"]) {
        assert.ok(template.includes(path), `${path} missing`);
    }
    assert.match(editor, /trigger\("rows", "Row", "Row actions", icon\("rows-3"/);
    assert.match(editor, /trigger\("cols", "Column", "Column actions", icon\("columns-3"/);
    assert.match(editor, /text-align-start.*text-align-center.*text-align-end/s);
    const alignBlock = editor.slice(editor.indexOf("const currentAlign"), editor.indexOf("const extra"));
    assert.ok(alignBlock.includes("table?.align?.[active.c]"));
    assert.ok(alignBlock.includes("text-align-start") && alignBlock.includes("text-align-center") &&
        alignBlock.includes("text-align-end"));
    for (const label of ["Align left", "Align center", "Align right"]) {
        assert.ok(editor.includes(`"${label}"`), `${label} missing`);
    }
    for (const [label, icon] of [["Insert above", "arrow-up-from-line"], ["Insert below", "arrow-down-from-line"],
        ["Insert left", "arrow-left-from-line"], ["Insert right", "arrow-right-from-line"]]) {
        assert.ok(editor.includes(`menuItem(panel, "${label}", "${icon}"`), `${label} icon missing`);
    }
    assert.ok(editor.includes('button("add-row"') === false);
    const surface = read("app/editor/tables/surface.mjs");
    assert.ok(surface.includes('["row", "Add row", "add-row"]'));
    assert.ok(surface.includes('["col", "Add column", "add-col"]'));
});

test("controlled cell line breaks round-trip as <br> without physical Markdown newlines", async () => {
    const {parseInlineContent, serializeCellInline, schema, parseMarkdown, serializeMarkdown,
        markdownPreservesDocument} = await codec();
    const {tableNodeFromData, tableDataFromNode} = await tableData();
    const {inline} = await tableModel();

    const content = parseInlineContent("line1<br>line2<br/>line3");
    const breaks = [];
    content.descendants(node => { if (node.type.name === "hard_break") breaks.push(node); });
    assert.equal(breaks.length, 2);
    const cell = schema.nodes.table_cell.create(null, content);
    assert.equal(serializeCellInline(cell), "line1<br>line2<br>line3");

    const node = tableNodeFromData({
        head: ["A", "B"], rows: [["line1<br>line2", "**bold**<br>tail"]], align: ["left", "center"], fills: [],
    });
    const doc = schema.nodes.doc.create(null, [node]);
    const markdown = serializeMarkdown(doc);
    assert.ok(markdown.includes("| line1<br>line2 | **bold**<br>tail |"));
    assert.equal(markdown.split("\n").filter(line => line.includes("line2")).length, 1);
    assert.ok(parseMarkdown(markdown).eq(doc));
    assert.equal(markdownPreservesDocument(doc), true);
    assert.deepEqual(tableDataFromNode(node).rows, [["line1<br>line2", "**bold**<br>tail"]]);

    assert.ok(inline("line1<br>line2").includes("<br>"));
    const unsafe = parseInlineContent('<br onclick="alert(1)">');
    assert.equal(unsafe.content.some(item => item.type.name === "hard_break"), false);
    assert.equal(unsafe.textBetween(0, unsafe.size), '<br onclick="alert(1)">');
    const inlineUnsafe = inline('<br onclick="alert(1)">');
    assert.equal(inlineUnsafe.includes("<br onclick"), false);
    assert.ok(inlineUnsafe.includes("&lt;br"));

    const editor = await tableEditor();
    assert.equal(editor.displayCellValue("line1<br>line2"), "line1\nline2");
    assert.equal(editor.storeCellValue("line1\r\nline2"), "line1<br>line2");
    assert.equal(editor.storeCellValue(editor.displayCellValue("a<br>b<br/>c")), "a<br>b<br>c");
    assert.equal(editor.storeCellValue(editor.displayCellValue('<br onclick="x">')), '<br onclick="x">');
});

test("deleting a table is a single ProseMirror history operation and restores all data", async () => {
    const {openMarkdown, parseMarkdown, serializeMarkdown} = await codec();
    const {applyTableSettings, tableSettingsFromDoc} = await tableData();
    const {createEditorState} = await engine();
    const {applyHistoryTransaction} = await historyModule();
    const {tableDeletionTransaction} = await tableNode();
    const {undo, redo} = await import("prosemirror-history");

    const source = "Before\n\n| Task | Value |\n| :--- | ---: |\n| **bold** | 128.50 |\n\nAfter\n";
    const doc = applyTableSettings(openMarkdown(source).doc, [{fills: [[0, 5], [3, 0]]}]);
    let state = createEditorState(doc);
    let tablePos = null;
    let tableIndex = -1;
    state.doc.forEach((node, offset, index) => {
        if (node.type.name === "table" && tablePos === null) {
            tablePos = offset;
            tableIndex = index;
        }
    });
    const original = state.doc.nodeAt(tablePos);
    const originalMarkdown = serializeMarkdown(state.doc);
    const tr = tableDeletionTransaction(state, tablePos);
    assert.ok(tr);
    state = applyHistoryTransaction(state, tr);
    assert.equal(state.doc.toString().includes("table("), false);
    assert.equal(state.doc.childCount, 3);
    assert.equal(state.doc.firstChild.textContent, "Before");
    assert.equal(state.doc.child(1).textContent, "After");

    undo(state, transaction => { state = applyHistoryTransaction(state, transaction); });
    let restoredPos = null;
    let restoredIndex = -1;
    state.doc.forEach((node, offset, index) => {
        if (node.type.name === "table" && restoredPos === null) {
            restoredPos = offset;
            restoredIndex = index;
        }
    });
    assert.equal(restoredIndex, tableIndex);
    assert.equal(restoredPos, tablePos);
    assert.ok(state.doc.nodeAt(restoredPos).eq(original));
    assert.deepEqual(tableSettingsFromDoc(state.doc), [{fills: [[0, 5], [3, 0]]}]);
    assert.equal(serializeMarkdown(state.doc), originalMarkdown);

    redo(state, transaction => { state = applyHistoryTransaction(state, transaction); });
    assert.equal(state.doc.toString().includes("table("), false);
    undo(state, transaction => { state = applyHistoryTransaction(state, transaction); });
    assert.equal(state.doc.toString().includes("table("), true);

    // Nested table deletion replaces an only child with a paragraph and restores it.
    const nested = applyTableSettings(parseMarkdown("> | A |\n> | --- |\n> | 1 |"), [{fills: [[2], [6]]}]);
    let nestedState = createEditorState(nested);
    let nestedPos = null;
    nestedState.doc.descendants((node, at) => {
        if (node.type.name === "table" && nestedPos === null) nestedPos = at;
    });
    const nestedOriginal = nestedState.doc.nodeAt(nestedPos);
    const nestedTr = tableDeletionTransaction(nestedState, nestedPos);
    nestedState = applyHistoryTransaction(nestedState, nestedTr);
    assert.equal(nestedState.doc.firstChild.firstChild.type.name, "paragraph");
    undo(nestedState, transaction => { nestedState = applyHistoryTransaction(nestedState, transaction); });
    let restoredNestedPos = null;
    nestedState.doc.descendants((node, at) => {
        if (node.type.name === "table" && restoredNestedPos === null) restoredNestedPos = at;
    });
    assert.ok(nestedState.doc.nodeAt(restoredNestedPos).eq(nestedOriginal));
    assert.deepEqual(tableSettingsFromDoc(nestedState.doc), [{fills: [[2], [6]]}]);
});

test("cell editing uses the rich inline model, shortcuts and link adapter", () => {
    const editor = read("app/editor/tables/editor.mjs");
    const format = read("app/editor/format.mjs");
    assert.match(editor, /new EditorView\(mount/);
    assert.match(editor, /applyFormat\(editing\.view\.state, kind\)/);
    assert.match(editor, /matchShortcut\(event, \{mac: isMac\}\)/);
    assert.match(editor, /import \{isMacPlatform, MARK_ACTIONS, matchShortcut\} from "\.\.\/shortcuts\.mjs"/);
    assert.match(editor, /const mark = MARK_ACTIONS\[action\];/);
    assert.match(read("app/editor/shortcuts.mjs"), /if \(target\.closest\("\.cell-input"\)\) return true;/);
    assert.match(editor, /import \{createHistoryPlugin, historyShortcut, historyShortcutPlugin\} from "\.\.\/undo-history\.mjs"/);
    assert.match(editor, /plugins: \[createHistoryPlugin\(\), historyShortcutPlugin\(\), cellEditPlugin\(id, row, column\)\]/);
    assert.equal(editor.includes("prosemirror-history"), false);
    assert.equal(editor.includes("pmHistory"), false);
    // Cell text editing keeps native selection/keyboard operations; table range
    // selection handlers must ignore targets inside the cell editor.
    assert.match(editor, /if \(target\.closest\("\.cell-input"\)\) return;\s*if \(editing && editing\.el === el\) \{/);
    assert.match(editor, /const point = rect \? \{[\s\S]*?left: clamp\(event\.clientX, rect\.left \+ 1/);
    assert.match(editor, /const coords = view\.posAtCoords\?\.\(point\);/);
    assert.match(editor, /if \(primary && !event\.shiftKey && \(event\.code === "KeyA"/);
    assert.match(editor, /TextSelection\.create\(view\.state\.doc, 1, maxPos\)/);
    assert.match(editor, /schema\.nodes\.hard_break\.create\(\)/);
    assert.match(editor, /openExternalLink\(linkPopoverEl\(\), adapter/);
    assert.equal(editor.includes("linkMode"), false);
    assert.equal(editor.includes("data-part=\"link-dialog\"") , false);
    assert.match(format, /__marklettoLinkController = \{/);
    assert.match(format, /linkTarget\.external/);
    assert.match(editor, /function linkSegments\(state\)/);
    assert.match(editor, /onClose\(\) \{[\s\S]*?syncSelection\(\);[\s\S]*?focus\(\{preventScroll: true\}\)/);
    // Shared link popover pointer interactions stay inside cell editing and close in its lifecycle.
    assert.match(editor, /if \(target\?\.closest\?\.\("#editor-link, \.link-popover"\)\) return;/);
    assert.match(editor, /function closeEditingLink\(edit\) \{[\s\S]*?closeExternalLink\(linkPopoverEl\(\), adapter\);/);
    const discard = editor.match(/function discardEditing\([^)]*\) \{[\s\S]*?\n    \}/)?.[0];
    const finish = editor.match(/function finishEdit\(apply\) \{[\s\S]*?\n    \}/)?.[0];
    assert.ok(discard?.includes("closeEditingLink(edit);"));
    assert.ok(finish?.includes("discardEditing();"));
    assert.match(editor, /if \(tr\.docChanged && shared\?\.linkTarget\) \{[\s\S]*?shared\.linkTarget\.range = \{from: Math\.min\(from, to\), to: Math\.max\(from, to\)\};/);
    assert.match(editor, /if \(stableRect\) return stableRect;/);
    assert.match(editor, /if \(edit\.linkTarget === target\)|edit\.linkAdapter === adapter/);
    assert.match(format, /export function closeExternalLink\(popover, adapter\)/);
    assert.match(format, /closeExternal\(adapter\) \{[\s\S]*?closeLink\(\);/);
    assert.match(format, /target\.adapter\?\.applyLink\?\.\(normalized\) === false\) \{\s*closeLink\(\);/);
    assert.match(format, /target\.adapter\?\.removeLink\?\.\(\) !== false\) \{[\s\S]*?closeLink\(\);[\s\S]*?\}\s*closeLink\(\);/);
    const css = read("app/static/css/table-ui.css");
    assert.match(css, /\.mk-ui \.mk-table-ui \.cell-input::selection\{background:var\(--selection,#264b77\);color:inherit\}/);
    assert.match(css, /\.mk-ui \.mk-table-ui \.cell-input p\{margin:0;min-height:1\.5em;font:inherit;line-height:inherit\}/);
});

test("rich inline formatting reuses the editor mark model inside a cell document", async () => {
    const {schema, parseInlineContent} = await codec();
    const {applyFormat, activeFormat} = await import("../../app/editor/format.mjs");
    const {EditorState, TextSelection} = await import("prosemirror-state");
    const paragraph = schema.nodes.paragraph.create(null,
        parseInlineContent("[link](https://example.test/) ![img](/static/favicon.svg) text<br>line"));
    let state = EditorState.create({doc: schema.nodes.doc.create(null, [paragraph])});
    state = state.apply(state.tr.setSelection(TextSelection.create(
        state.doc, 1, state.doc.content.size - 1)));
    for (const kind of ["strong", "em", "strike", "underline", "code"]) {
        const tr = applyFormat(state, kind);
        assert.ok(tr, `${kind} format command`);
        const next = state.apply(tr);
        assert.equal(activeFormat(next, kind), true, `${kind} active`);
        const removed = applyFormat(next, kind);
        assert.ok(removed, `${kind} toggle off`);
        assert.equal(activeFormat(next.apply(removed), kind), false, `${kind} inactive`);
    }
    const linkTr = applyFormat(state, "link", "https://two.test/", state.selection);
    assert.ok(linkTr, "link command");
    const linked = state.apply(linkTr);
    const marks = [];
    linked.doc.descendants(node => {
        if (node.isText) node.marks.forEach(mark => {
            if (mark.type.name === "link") marks.push(mark.attrs.href);
        });
    });
    assert.ok(marks.includes("https://two.test/"));
    const unlinkTr = applyFormat(linked, "link", "", TextSelection.create(
        linked.doc, 1, linked.doc.content.size - 1));
    assert.ok(unlinkTr, "unlink command");
    const unlinked = linked.apply(unlinkTr);
    let remainingLinks = 0;
    unlinked.doc.descendants(node => {
        if (node.isText && node.marks.some(mark => mark.type.name === "link")) remainingLinks += 1;
    });
    assert.equal(remainingLinks, 0);
});

test("table insertion always provides an editable paragraph below without duplicating existing ones", async () => {
    const {openMarkdown, parseMarkdown, serializeMarkdown} = await codec();
    const {insertBlock, appendBlock} = await blocksModule();
    const {createEditorState} = await engine();
    const {applyHistoryTransaction} = await historyModule();
    let state = createEditorState(openMarkdown("Intro\n").doc);
    state = applyHistoryTransaction(state, insertBlock(state, 0, "table"));
    let tableIndex = -1;
    state.doc.forEach((node, _offset, index) => { if (node.type.name === "table") tableIndex = index; });
    assert.ok(tableIndex >= 0);
    assert.equal(state.doc.child(tableIndex + 1).type.name, "paragraph");
    const afterTable = state.doc.child(tableIndex + 1);
    assert.equal(afterTable.textContent, "");
    // Existing paragraph below is reused rather than duplicated.
    let withParagraph = createEditorState(parseMarkdown(
        "Head\n\n| A |\n| --- |\n| 1 |\n\nExisting text\n"));
    withParagraph = applyHistoryTransaction(withParagraph, insertBlock(withParagraph, 0, "table"));
    const tableIndices = [];
    const paragraphTexts = [];
    withParagraph.doc.forEach((node, _offset, index) => {
        if (node.type.name === "table") tableIndices.push(index);
        if (node.type.name === "paragraph") paragraphTexts.push(node.textContent);
    });
    assert.deepEqual(tableIndices.length, 2);
    const insertedIndex = tableIndices[0];
    assert.equal(withParagraph.doc.child(insertedIndex).type.name, "table");
    assert.equal(withParagraph.doc.child(insertedIndex + 1).type.name, "paragraph");
    assert.equal(withParagraph.doc.child(insertedIndex + 1).textContent, "");
    assert.equal(withParagraph.doc.child(insertedIndex + 2).type.name, "table");
    assert.equal(withParagraph.doc.child(insertedIndex + 3).type.name, "paragraph");
    assert.equal(withParagraph.doc.child(insertedIndex + 3).textContent, "Existing text");
    // One empty paragraph was inserted between the two tables; the trailing empty
    // paragraph belongs to the editor continuation plugin, not table insertion.
    assert.deepEqual(paragraphTexts, ["Head", "", "Existing text", ""]);
    assert.equal(serializeMarkdown(withParagraph.doc).includes("Existing text"), true);

    // Inserting before a plain paragraph reuses that same paragraph without adding one.
    let beforeParagraph = createEditorState(parseMarkdown("Head\n\nExisting text\n"));
    beforeParagraph = applyHistoryTransaction(beforeParagraph, insertBlock(beforeParagraph, 0, "table"));
    const plainTypes = [];
    beforeParagraph.doc.forEach(node => plainTypes.push(node.type.name));
    assert.deepEqual(plainTypes, ["paragraph", "table", "paragraph", "paragraph"]);
    assert.equal(beforeParagraph.doc.child(0).textContent, "Head");
    assert.equal(beforeParagraph.doc.child(2).textContent, "Existing text");
    assert.equal(beforeParagraph.doc.child(3).textContent, "");

    // Non-paragraph blocks after the table stay unchanged and get a paragraph between them.
    let withQuote = createEditorState(parseMarkdown("# Heading\n\n> Quote\n"));
    withQuote = applyHistoryTransaction(withQuote, insertBlock(withQuote, 0, "table"));
    assert.equal(withQuote.doc.child(0).type.name, "heading");
    assert.equal(withQuote.doc.child(1).type.name, "table");
    assert.equal(withQuote.doc.child(2).type.name, "paragraph");
    assert.equal(withQuote.doc.child(3).type.name, "blockquote");
    assert.equal(withQuote.doc.child(3).textContent, "Quote");

    let appended = createEditorState(openMarkdown("Intro\n").doc);
    appended = applyHistoryTransaction(appended, appendBlock(appended, "table"));
    const lastTable = [...Array(appended.doc.childCount).keys()]
        .find(index => appended.doc.child(index).type.name === "table");
    assert.ok(lastTable >= 0);
    assert.equal(appended.doc.child(lastTable + 1).type.name, "paragraph");
});
