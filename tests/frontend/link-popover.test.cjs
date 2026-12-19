const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const test = require("node:test");

const root = join(__dirname, "../..");
const template = readFileSync(join(root, "app/templates/index.html"), "utf8");
const css = readFileSync(join(root, "app/static/css/design-system.css"), "utf8");

async function setup(source) {
    const [{parseMarkdown, serializeMarkdown}, {createEditorState}, {applyHistoryTransaction}, commands, format, selection, history] =
        await Promise.all([
            import("../../app/editor/markdown.mjs"),
            import("../../app/editor/behavior.mjs"),
            import("../../app/editor/undo-history.mjs"),
            import("../../app/editor/blocks.mjs"),
            import("../../app/editor/format.mjs"),
            import("prosemirror-state"),
            import("prosemirror-history"),
        ]);
    let state = createEditorState(parseMarkdown(source));
    const view = {get state() { return state; }, dispatch(tr) { state = applyHistoryTransaction(state, tr); }};
    return {view, parseMarkdown, serializeMarkdown, commands, format, ...selection, ...history};
}

test("link URL policy trims and rejects unsafe destinations", async () => {
    const {normalizeLinkUrl} = await import("../../app/editor/format.mjs");
    for (const value of ["", "   ", "javascript:alert(1)", "JaVaScRiPt:\talert(1)", "//example.test",
        "/\\example.test", "https://example.test/a b"]) {
        assert.equal(normalizeLinkUrl(value), null, JSON.stringify(value));
    }
    assert.equal(normalizeLinkUrl(" https://example.test/a%20b "), "https://example.test/a%20b");
    assert.equal(normalizeLinkUrl("/article"), "/article");
});

test("middle truncation keeps the prefix and the last four characters within the available width", async () => {
    const {middleTruncate} = await import("../../app/editor/format.mjs");
    const measure = text => Array.from(text).length * 10;
    const url = "https://github.com/fatykhov/markletto/blob/main";
    const shortened = middleTruncate(url, 190, measure);
    assert.ok(measure(shortened) <= 190);
    assert.ok(shortened.startsWith("https://"));
    assert.ok(shortened.includes("..."));
    assert.equal(shortened.slice(-4), "main");
    assert.equal(shortened, "https://gith...main");

    assert.equal(middleTruncate("https://example.com", 170, measure), "https://ex....com");
    assert.equal(middleTruncate("https://a.test/x", 1000, measure), "https://a.test/x");
    assert.equal(middleTruncate("https://example.com", 60, measure), "....com");
});

test("link add and unlink operate on a stored range and preserve history", async () => {
    const {view, TextSelection, format, commands, serializeMarkdown, undo, redo} =
        await setup("plain text");
    const doc = view.state.doc;
    const range = TextSelection.create(doc, 1, 6);
    view.dispatch(view.state.tr.setSelection(range));
    const add = format.applyFormat(view.state, "link", "https://example.test/a", range);
    assert.ok(add);
    commands.dispatchBlockChange(view, add);
    assert.equal(serializeMarkdown(view.state.doc), "[plain](<https://example.test/a>) text");
    assert.ok(view.state.selection.eq(range));
    assert.equal(format.applyFormat(view.state, "link", "javascript:alert(1)", range), null);
    const remove = format.applyFormat(view.state, "link", "", range);
    commands.dispatchBlockChange(view, remove);
    assert.equal(serializeMarkdown(view.state.doc), "plain text");
    undo(view.state, view.dispatch);
    assert.match(serializeMarkdown(view.state.doc), /\[plain\]\(<https:\/\/example\.test\/a>\)/);
    redo(view.state, view.dispatch);
    assert.equal(serializeMarkdown(view.state.doc), "plain text");
});

test("editing and removing an existing link preserves text and other formatting", async () => {
    const {view, TextSelection, format, commands, serializeMarkdown, undo, redo} =
        await setup("**bold** [linked](https://example.test/a)");
    const range = TextSelection.create(view.state.doc, 6, 12);
    commands.dispatchBlockChange(view, format.applyFormat(view.state, "link", "https://example.test/b", range));
    assert.equal(serializeMarkdown(view.state.doc), "**bold** [linked](<https://example.test/b>)");
    undo(view.state, view.dispatch);
    assert.equal(serializeMarkdown(view.state.doc), "**bold** [linked](<https://example.test/a>)");
    redo(view.state, view.dispatch);
    assert.match(serializeMarkdown(view.state.doc), /example\.test\/b/);
    commands.dispatchBlockChange(view, format.applyFormat(view.state, "link", "", range));
    assert.equal(serializeMarkdown(view.state.doc), "**bold** linked");
    undo(view.state, view.dispatch);
    assert.match(serializeMarkdown(view.state.doc), /\[linked\]\(<https:\/\/example\.test\/b>\)/);
});

test("link popover markup uses Lucide symbols and fixed stable geometry", () => {
    for (const symbol of ["i-link", "i-external-link", "i-copy", "i-pencil", "i-unlink", "i-arrow-up-right", "i-check", "i-x"]) {
        assert.ok(template.includes(`<symbol id="${symbol}" viewBox="0 0 24 24">`), symbol);
    }
    assert.ok(template.includes('placeholder="Paste a link..."'));
    assert.ok(template.includes('class="link-popover" id="editor-link"'));
    assert.ok(template.indexOf('class="link-popover"') > template.indexOf('class="floating-toolbar"'));
    assert.ok(template.includes("data-cancel-link"), "mobile add/edit needs an explicit cancel action");
    assert.match(template, /<span class="link-destination" data-link-destination/);
    assert.ok(!template.includes('<a class="link-destination"'), "link preview must not navigate on tap");
    assert.match(css, /\.mk-ui \.link-popover \{[\s\S]*width: 350px;[\s\S]*max-width: calc\(100vw - 16px\);[\s\S]*white-space: nowrap;/);
    assert.match(css, /\.mk-ui \.link-popover svg \{[\s\S]*width: 18px;[\s\S]*height: 18px;/);
    assert.match(css, /\.mk-ui \.link-confirm,[\s\S]*width: 34px;[\s\S]*min-width: 34px;[\s\S]*height: 34px;/);
    assert.match(css, /\.mk-ui \.link-destination \{[\s\S]*overflow: hidden;[\s\S]*white-space: nowrap;/);
    assert.match(css, /\.markletto-editor \.link-popover \{[^}]*left: max\(8px, env\(safe-area-inset-left, 0px\)\);[^}]*bottom: calc\(var\(--keyboard-offset, 0px\) \+ max\(8px, env\(safe-area-inset-bottom, 0px\)\)\);/s);
    assert.match(css, /\.markletto-editor \.link-popover \.link-remove \{ display: none; \}/);
    assert.match(css, /\.markletto-editor \.link-popover \.link-cancel\.mobile-only \{ display: inline-grid; \}/);
    assert.match(css, /\.mk-ui \.link-field input \{ font-size: 16px; \}/);
    assert.match(css, /\.mk-ui \.link-confirm:disabled \{[\s\S]*opacity: 1;/);
});
