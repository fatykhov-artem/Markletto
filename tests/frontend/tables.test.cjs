const assert = require("node:assert/strict");
const test = require("node:test");

const codec = () => import("../../app/editor/markdown.mjs");
const tableData = () => import("../../app/editor/table-data.mjs");
const tableModel = () => import("../../app/editor/tables/model.mjs");
const engine = () => import("../../app/editor/behavior.mjs");
const blocks = () => import("../../app/editor/blocks.mjs");
const historyModule = () => import("../../app/editor/undo-history.mjs");

test("GFM model round-trips structure, alignment, inline Markdown and escaped pipes without fills", async () => {
    const {parseGfm, exportGfm} = await tableModel();
    const tables = [
        {head: ["Task"], rows: [["Review"], ["Publish"]], align: ["left"]},
        {head: ["Environment", "Response", "Status"], rows: [], align: ["left", "center", "right"]},
        {head: ["A", "B"], rows: [["x|y", "**42**"]], align: ["", "right"]},
        {head: ["A", "B", "C"], rows: [["", "~~old~~ · `x|y` · [link](https://example.test/)", "![Logo](/media/images/a)"],
            ["<https://example.test/>", "A | B", "128.50"]], align: ["left", "center", "right"]},
        {head: ["Long header ".repeat(8).trimEnd(), "Value"], rows: [["sha256_" + "a9d8".repeat(30), "12"]], align: ["left", "right"]},
    ];
    for (const table of tables) {
        const source = exportGfm(table);
        assert.equal(source.includes("fill"), false);
        assert.equal(/<[^>]+(?:style|class)=/.test(source), false);
        const parsed = parseGfm(source);
        assert.ok(parsed);
        assert.deepEqual(parsed.head.map(value => value.replace(/\\\|/g, "|")), table.head);
        assert.deepEqual(parsed.rows.map(row => row.map(value => value.replace(/\\\|/g, "|"))), table.rows);
        assert.deepEqual(parsed.align, table.align);
        assert.ok(source.includes("x\\|y") || !source.includes("x|y"));
    }
    assert.equal(parseGfm("| A | B |\n| --- |"), null);
    assert.equal(parseGfm("# Heading\n\nNot a table"), null);
    assert.equal(parseGfm("| A | B |\n| --- | --- |\n\n| C |\n| --- |"), null);
});

test("table cells keep inline-only Markdown and reject block syntax", async () => {
    const {parseInlineContent, serializeCellInline, schema} = await codec();
    const cell = value => schema.nodes.table_cell.create(null, parseInlineContent(value));
    const sample = "**bold** *em* ~~strike~~ `code|x` [link](https://example.test/) " +
        "<https://auto.example.test/> ![img](/media/images/a.png) \\*literal\\* 128.50 A | B";
    const serialized = serializeCellInline(cell(sample));
    for (const part of [
        "**bold**", "*em*", "~~strike~~", "`code|x`", "[link](<https://example.test/>)",
        "[https://auto.example.test/]", "![img](</media/images/a.png>)", "\\*literal\\*", "128.50", "A | B",
    ]) assert.ok(serialized.includes(part), `${part} missing from ${serialized}`);
    const parsed = parseInlineContent(sample);
    const names = parsed.content.map(node => node.type.name);
    assert.ok(names.includes("image"));
    const marks = new Set();
    parsed.descendants(node => { if (node.isText) node.marks.forEach(mark => marks.add(mark.type.name)); });
    for (const mark of ["strong", "em", "strike", "code", "link"]) assert.ok(marks.has(mark));

    for (const literal of ["# Heading", "## H2", "- list item", "1. ordered", "> quote", "```js", "---", "| a | b |"]) {
        const content = parseInlineContent(literal);
        const types = [];
        content.forEach(node => types.push(node.type.name));
        assert.equal(types.every(type => !["heading", "bullet_list", "ordered_list", "blockquote", "code_block", "horizontal_rule", "table"].includes(type)), true);
        assert.equal(content.textBetween(0, content.size, " ").replace(/\s+/g, " ").trim(), literal.replace(/\s+/g, " ").trim());
    }
    const html = parseInlineContent("<script>alert(1)</script> <b>x</b>");
    assert.equal(html.textBetween(0, html.size, " "), "<script>alert(1)</script> <b>x</b>");
    const invalidImage = parseInlineContent("![alt](javascript:alert(1))");
    assert.equal(invalidImage.content.some(node => node.type.name === "image"), false);
    const externalImage = parseInlineContent("![alt](https://example.test/a.png)");
    assert.equal(externalImage.firstChild.type.name, "image");
    assert.equal(externalImage.firstChild.attrs.src, "https://example.test/a.png");
});

test("parsed Markdown tables preserve inline marks, alignment, nesting and GFM output", async () => {
    const {parseMarkdown, serializeMarkdown, markdownPreservesDocument} = await codec();
    const {tableSettingsFromDoc} = await tableData();
    const source = [
        "> | Name | Value |",
        "> | :--- | ---: |",
        "> | **bold** | `x\\|y` |",
        "> | [link](https://example.test/) | ![img](/media/images/a.png) |",
        "",
        "- Item",
        "",
        "  | A | B |",
        "  | --- | :---: |",
        "  | 1 | 2 |",
        "",
    ].join("\n");
    const doc = parseMarkdown(source);
    assert.equal(doc.firstChild.type.name, "blockquote");
    const firstTable = doc.firstChild.firstChild;
    assert.equal(firstTable.type.name, "table");
    assert.equal(firstTable.firstChild.firstChild.type.name, "table_header");
    assert.equal(firstTable.firstChild.firstChild.attrs.align, "left");
    assert.equal(firstTable.firstChild.child(1).attrs.align, "right");
    assert.equal(firstTable.child(1).child(0).firstChild.marks.some(mark => mark.type.name === "strong"), true);
    const nested = doc.child(1).firstChild.child(1);
    assert.equal(nested.type.name, "table");
    assert.equal(tableSettingsFromDoc(doc).length, 2);
    assert.equal(markdownPreservesDocument(doc), true);
    const output = serializeMarkdown(doc);
    assert.ok(output.includes("| **bold** | `x\\|y` |"));
    assert.ok(output.includes("> | Name | Value |"));
    assert.ok(output.includes("| A | B |\n  | --- | :---: |"));
    assert.equal(markdownPreservesDocument(doc), true);
});

test("table_settings apply and extract independently per table and tolerate legacy or invalid data", async () => {
    const {parseMarkdown, schema} = await codec();
    const {applyTableSettings, tableSettingsFromDoc, tableNodeFromData, tableDataFromNode, fillsFromTableNode,
        normalizeFills, hasFills} = await tableData();
    const source = "| A | B |\n| --- | --- |\n| 1 | 2 |\n\n> | C |\n> | --- |\n> | 3 |\n";
    const doc = parseMarkdown(source);
    assert.deepEqual(tableSettingsFromDoc(doc), [
        {fills: [[0, 0], [0, 0]]},
        {fills: [[0], [0]]},
    ]);
    const applied = applyTableSettings(doc, [
        {fills: [[1, 5], [0, 6]]},
        {fills: [[4], [0]]},
    ]);
    assert.deepEqual(tableSettingsFromDoc(applied), [
        {fills: [[1, 5], [0, 6]]},
        {fills: [[4], [0]]},
    ]);
    assert.deepEqual(fillsFromTableNode(applied.firstChild), [[1, 5], [0, 6]]);
    assert.equal(applied.firstChild.attrs.fills !== null, true);
    const invalid = applyTableSettings(doc, [{fills: [[7, -1], [true, "5"]]}]);
    assert.deepEqual(fillsFromTableNode(invalid.firstChild), [[0, 0], [0, 0]]);
    assert.equal(invalid.firstChild.attrs.fills, null);
    const missing = applyTableSettings(doc, [{fills: [[2, 2], [2, 2]]}]);
    assert.deepEqual(tableSettingsFromDoc(missing), [
        {fills: [[2, 2], [2, 2]]},
        {fills: [[0], [0]]},
    ]);
    const legacy = applyTableSettings(doc, []);
    assert.ok(legacy.eq(doc));

    const node = tableNodeFromData({
        head: ["A", "B"],
        rows: [["**bold**", ""]],
        align: ["center", "right"],
        fills: [[0, 3], [5, 0]],
    });
    assert.equal(node.type, schema.nodes.table);
    assert.equal(node.firstChild.firstChild.type, schema.nodes.table_header);
    assert.equal(node.firstChild.firstChild.attrs.align, "center");
    assert.equal(node.child(1).child(1).attrs.align, "right");
    assert.equal(node.child(1).child(1).childCount, 0);
    assert.deepEqual(fillsFromTableNode(node), [[0, 3], [5, 0]]);
    const data = tableDataFromNode(node);
    assert.deepEqual(data.head, ["A", "B"]);
    assert.deepEqual(data.rows, [["**bold**", ""]]);
    assert.deepEqual(data.align, ["center", "right"]);
    assert.deepEqual(data.fills, [[0, 3], [5, 0]]);
    // Structural changes resize the matrix: new cells are zero, removed cells drop.
    const resized = tableNodeFromData({...data, head: ["A"], rows: [["x"], ["y"]], align: ["left"], fills: data.fills});
    assert.deepEqual(fillsFromTableNode(resized), [[0], [5], [0]]);
    assert.equal(hasFills([[0, 0], [0, 0]]), false);
    assert.deepEqual(normalizeFills(null, 1, 2), [[0, 0]]);
});

test("table model applies kit normalization, fill shifts and GFM export", async () => {
    const {normalizeDoc, exportGfm, tableModel: model} = await tableModel();
    const doc = normalizeDoc({
        tables: [{
            id: "t1", head: ["A", "B"], rows: [["1", "2"]], align: ["left", "center"],
            context: ["quote", "unknown"], deleted: false,
        }],
        table_settings: {t1: {fills: [[0, 4], [5, 0]]}},
    });
    assert.deepEqual(model.fills(doc, doc.tables[0]), [[0, 4], [5, 0]]);
    const old = model.fills(doc, doc.tables[0]);
    const table = doc.tables[0];
    // Insert a row at index 1 and a column at index 1 like the editor helpers do.
    table.rows.splice(0, 0, ["", ""]);
    old.splice(1, 0, [0, 0]);
    [table.head, ...table.rows].forEach(row => row.splice(1, 0, ""));
    old.forEach(row => row.splice(1, 0, 0));
    table.align.splice(1, 0, "");
    model.resizeSettings(doc, table, old);
    assert.deepEqual(model.fills(doc, table), [
        [0, 0, 4],
        [0, 0, 0],
        [5, 0, 0],
    ]);
    assert.ok(exportGfm(table).startsWith("| A |  | B |"));
    assert.throws(() => normalizeDoc({tables: [{id: "bad id", head: ["A"], rows: []}]}));
    assert.throws(() => normalizeDoc({tables: [{id: "a", head: [], rows: []}]}));
    assert.throws(() => normalizeDoc({tables: [{id: "a", head: ["A"]}, {id: "a", head: ["B"]}]}));
});

test("escaped pipes and literal backslashes survive the v0.5 bridge and fill changes", async () => {
    const {schema, serializeMarkdown, parseMarkdown} = await codec();
    const {tableNodeFromData, tableDataFromNode} = await tableData();
    const {normalizeDoc, normalize} = await tableModel();
    const node = tableNodeFromData({
        head: ["Code", "Text"],
        rows: [["`a\\|b`", "a\\\\\\|b"]],
        align: ["", ""],
        fills: [],
    });
    const doc = schema.nodes.doc.create(null, [node]);
    const markdown = serializeMarkdown(doc);
    assert.ok(markdown.includes("`a\\\\|b`"));
    assert.ok(parseMarkdown(markdown).eq(doc));
    assert.equal(normalize("`a\\|b`"), "`a\\|b`");

    const data = tableDataFromNode(node);
    // The v0.5 editor normalizes cell strings before any structural/fill change.
    const normalized = normalizeDoc({
        tables: [{
            id: "t", head: data.head, rows: data.rows, align: data.align,
        }],
        table_settings: {t: {fills: [[0, 0], [5, 0]]}},
    });
    assert.deepEqual(normalized.tables[0].head, data.head);
    assert.deepEqual(normalized.tables[0].rows, data.rows);
    const next = tableNodeFromData({
        head: normalized.tables[0].head,
        rows: normalized.tables[0].rows,
        align: normalized.tables[0].align,
        fills: normalized.table_settings.t.fills,
    });
    assert.equal(next.child(1).child(0).textContent, "a\\|b");
    assert.equal(next.child(1).child(1).textContent, "a\\|b");
    const expected = tableNodeFromData({
        head: ["Code", "Text"],
        rows: [["`a\\|b`", "a\\\\\\|b"]],
        align: ["", ""],
        fills: [[0, 0], [5, 0]],
    });
    assert.ok(next.eq(expected));
    assert.deepEqual(tableDataFromNode(next).rows, [["`a\\|b`", "a\\\\|b"]]);
});

test("inline parsing preserves external images for display-time filtering policy", async () => {
    const {parseInlineContent, parseMarkdown, serializeMarkdown, setAllowExternalImages} = await codec();
    const {tableNodeFromData, tableDataFromNode} = await tableData();
    setAllowExternalImages(false);
    try {
        const content = parseInlineContent("![Logo](https://example.test/a.png)");
        assert.equal(content.firstChild.type.name, "image");
        assert.equal(content.firstChild.attrs.src, "https://example.test/a.png");
        const source = "| Logo |\n| --- |\n| ![Logo](https://example.test/a.png) |\n";
        const doc = parseMarkdown(source);
        const data = tableDataFromNode(doc.firstChild);
        const next = tableNodeFromData({...data, fills: [[0], [5]]});
        assert.equal(next.child(1).firstChild.firstChild.type.name, "image");
        assert.equal(next.child(1).firstChild.firstChild.attrs.src, "https://example.test/a.png");
        const output = serializeMarkdown(next.type.schema.nodes.doc.create(null, [next]));
        assert.ok(output.includes("![Logo](<https://example.test/a.png>)"));
        assert.deepEqual(tableDataFromNode(next).fills, [[0], [5]]);
    } finally {
        setAllowExternalImages(true);
    }
});

test("bold toggle handles multi-span bold safely without corrupting Markdown", async () => {
    const {cellIsFullyBold, toggleCellBold} = await tableData();
    assert.equal(cellIsFullyBold("**one** and **two**"), false);
    const bolded = toggleCellBold("**one** and **two**", true);
    assert.equal(cellIsFullyBold(bolded), true);
    assert.equal(bolded, "**one and two**");
    assert.equal(toggleCellBold(bolded, false), "one and two");
    assert.equal(cellIsFullyBold("**bold**"), true);
    assert.equal(toggleCellBold("**bold**", false), "bold");
    assert.equal(toggleCellBold("bold", true), "**bold**");
    assert.equal(cellIsFullyBold("**a** *b*"), false);
    assert.equal(toggleCellBold("**a** *b*", true), "**a *b***");
    assert.equal(toggleCellBold("", true), "");
    assert.equal(toggleCellBold("![img](/media/images/a.png)", true), "![img](</media/images/a.png>)");
});

test("table block insertion and fill/structure metadata participate in ProseMirror undo/redo", async () => {
    const {parseMarkdown, serializeMarkdown} = await codec();
    const {createEditorState} = await engine();
    const {insertBlock, appendBlock} = await blocks();
    const {applyHistoryTransaction} = await historyModule();
    const {undo, redo} = await import("prosemirror-history");
    const {tableDataFromNode, tableNodeFromData, tableSettingsFromDoc} = await tableData();

    let state = createEditorState(parseMarkdown("Before\n"));
    state = applyHistoryTransaction(state, insertBlock(state, state.doc.childCount - 1, "table"));
    let tableIndex = -1;
    state.doc.forEach((node, _offset, index) => { if (node.type.name === "table") tableIndex = index; });
    assert.ok(tableIndex >= 0);
    let tablePos = state.doc.resolve(0).posAtIndex(tableIndex);
    let tableNode = state.doc.nodeAt(tablePos);
    assert.equal(tableNode.childCount, 2);
    assert.equal(tableNode.firstChild.childCount, 2);
    assert.equal(tableNode.firstChild.firstChild.type.name, "table_header");
    assert.deepEqual(tableSettingsFromDoc(state.doc), [{fills: [[1, 1], [0, 0]]}]);

    // Fill the header and one cell, then add a row while keeping fill coordinates.
    state = applyHistoryTransaction(state, state.tr.setNodeMarkup(tablePos, undefined, {
        ...tableNode.attrs, fills: [[0, 5], [3, 0]],
    }));
    tableNode = state.doc.nodeAt(tablePos);
    let data = tableDataFromNode(tableNode);
    data.rows.push(["", ""]);
    data.fills = [...data.fills, [0, 0]];
    const expanded = tableNodeFromData(data);
    state = applyHistoryTransaction(state, state.tr.replaceWith(tablePos, tablePos + tableNode.nodeSize, expanded));
    assert.deepEqual(tableSettingsFromDoc(state.doc), [{fills: [[0, 5], [3, 0], [0, 0]]}]);
    assert.ok(serializeMarkdown(state.doc).includes("|  |  |"));

    // Undo restores the previous structure and fills; second undo restores cells without fills.
    undo(state, tr => { state = applyHistoryTransaction(state, tr); });
    assert.deepEqual(tableSettingsFromDoc(state.doc), [{fills: [[0, 5], [3, 0]]}]);
    undo(state, tr => { state = applyHistoryTransaction(state, tr); });
    assert.deepEqual(tableSettingsFromDoc(state.doc), [{fills: [[1, 1], [0, 0]]}]);
    redo(state, tr => { state = applyHistoryTransaction(state, tr); });
    assert.deepEqual(tableSettingsFromDoc(state.doc), [{fills: [[0, 5], [3, 0]]}]);
    undo(state, tr => { state = applyHistoryTransaction(state, tr); });
    undo(state, tr => { state = applyHistoryTransaction(state, tr); });
    undo(state, tr => { state = applyHistoryTransaction(state, tr); });
    assert.equal(state.doc.toString().includes("table"), false);
    assert.equal(state.doc.firstChild.textContent, "Before");
    redo(state, tr => { state = applyHistoryTransaction(state, tr); });
    assert.equal(state.doc.toString().includes("table"), true);

    // appendBlock also creates a valid table at the end of the article.
    let appended = createEditorState(parseMarkdown("Text\n"));
    appended = applyHistoryTransaction(appended, appendBlock(appended, "table"));
    const appendedTable = appended.doc.child(1);
    assert.equal(appendedTable.type.name, "table");
    assert.equal(appendedTable.firstChild.childCount, 2);
});

test("table settings are independent for consecutive tables", async () => {
    const {parseMarkdown, serializeMarkdown} = await codec();
    const {applyTableSettings, tableSettingsFromDoc, fillsFromTableNode} = await tableData();
    const source = "| A |\n| --- |\n| 1 |\n\n| B | C |\n| --- | --- |\n| 2 | 3 |\n";
    const doc = applyTableSettings(parseMarkdown(source), [
        {fills: [[0], [6]]},
        {fills: [[4, 0], [0, 5]]},
    ]);
    assert.deepEqual(tableSettingsFromDoc(doc), [
        {fills: [[0], [6]]},
        {fills: [[4, 0], [0, 5]]},
    ]);
    assert.equal(doc.child(0).child(1).firstChild.type.name, "table_cell");
    assert.deepEqual(fillsFromTableNode(doc.lastChild), [[4, 0], [0, 5]]);
    assert.equal(serializeMarkdown(doc), source);
});
