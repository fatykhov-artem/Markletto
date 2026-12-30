const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const test = require("node:test");

const root = join(__dirname, "../..");
const read = path => readFileSync(join(root, path), "utf8");
const tableData = () => import("../../app/editor/table-data.mjs");
const controls = () => import("../../app/editor/tables/controls.mjs");

const has = (source, part, message) => assert.ok(source.includes(part), message || part);

test("new tables store the default gray header fill in cell state", async () => {
    const {createTableNode, tableDataFromNode, tableSettingsFromDoc, defaultTableFills} = await tableData();
    const node = createTableNode(2, 1);
    assert.deepEqual(tableDataFromNode(node).fills, [[1, 1], [0, 0]]);
    assert.deepEqual(defaultTableFills(3, 2), [[1, 1, 1], [0, 0, 0], [0, 0, 0]]);
    const settings = tableSettingsFromDoc(node.type.schema.nodes.doc.create(null, [node]));
    assert.deepEqual(settings, [{fills: [[1, 1], [0, 0]]}]);
});

test("header gray is not reapplied by presentation CSS and palette uses one dark gray", () => {
    const tableCss = read("app/static/css/table-ui.css");
    const designCss = read("app/static/css/design-system.css");
    assert.equal(tableCss.includes("#393939"), false, "table palette still has separate gray");
    assert.match(tableCss, /\[data-theme="dark"\][\s\S]*?--mkt-fill-1:#282828/);
    assert.match(designCss, /\.mk-ui \{[\s\S]*?--mkt-fill-1: #282828;/);
    assert.match(designCss, /--ai-line: #393939;/);
    assert.match(designCss, /\.published-article \.article-body \.table-scroll th \{ font-weight: 650; \}/);
    assert.equal(designCss.includes(".published-article .article-body .table-scroll th { background: var(--head);"), false);
    assert.equal(tableCss.includes(".mk-ui .mk-table-ui th{background:var(--fill,var(--head))"), false);
    assert.match(tableCss, /\.mk-ui \.mk-table-ui th\{font-weight:650\}/);
});

test("column insertion and table restore use the shared default header fill", () => {
    const editor = read("app/editor/tables/editor.mjs");
    has(editor, "tableFills.forEach((row, rowIndex) => row.splice(index, 0, rowIndex === 0 ? TABLE_HEADER_FILL : 0));");
    has(editor, "resizeSettings(d, table, defaultTableFills(table.head.length, table.rows.length));");
});

test("table spacing reserves only the add-row control and ignores hidden dialog whitespace", async () => {
    const {dialogs} = await controls();
    const tableCss = read("app/static/css/table-ui.css");
    assert.ok(dialogs.startsWith("<dialog"));
    assert.equal(/<\/dialog>\s+<dialog/.test(dialogs), false);
    has(tableCss, "--mkt-add-row-gap:7px;--mkt-add-row-height:26px");
    has(tableCss, "--mkt-plus-gap:4px;--mkt-add-row-height:32px");
    has(tableCss, ".mk-ui .mk-table-ui .table-block{position:relative;min-width:0;max-width:100%;margin:0 var(--mkt-control-gutter) calc(var(--mkt-add-row-gap) + var(--mkt-add-row-height)) 0}");
    has(tableCss, ".mk-ui .mk-table-ui .add-row{top:calc(100% + var(--mkt-add-row-gap));left:0;width:100%}");
    assert.match(tableCss, /\.mk-ui \.mk-table-ui\.table-node\s*\{\s*white-space:\s*normal;\s*\}/);
    assert.equal(tableCss.includes("margin-bottom: 56px"), false);
    assert.equal(tableCss.includes(".mk-ui .mk-table-ui.mobile-ui .table-block { margin-bottom: 64px; }"), false);
});
