const assert = require("node:assert/strict");
const test = require("node:test");

async function setup(source) {
    const [{parseMarkdown, serializeMarkdown}, {createEditorState}, {applyHistoryTransaction}, commands, format, images,
        selection, history] = await Promise.all([
        import("../../app/editor/markdown.mjs"), import("../../app/editor/behavior.mjs"),
        import("../../app/editor/undo-history.mjs"), import("../../app/editor/blocks.mjs"),
        import("../../app/editor/format.mjs"), import("../../app/editor/images.mjs"),
        import("prosemirror-state"), import("prosemirror-history"),
    ]);
    let state = createEditorState(parseMarkdown(source));
    const view = {get state() { return state; }, dispatch(tr) { state = applyHistoryTransaction(state, tr); }};
    return {view, parseMarkdown, serializeMarkdown, commands, format, images, ...selection, ...history};
}

test("formats a selection across blocks and restores the original text and selection with undo", async () => {
    const {view, TextSelection, commands, format, parseMarkdown, serializeMarkdown, undo, redo} =
        await setup("First text\n\nSecond text");
    const doc = view.state.doc;
    view.dispatch(view.state.tr.setSelection(TextSelection.create(doc, 2, doc.content.size - 2)));
    const range = view.state.selection;
    commands.dispatchBlockChange(view, format.applyFormat(view.state, "strong"));
    assert.equal(format.activeFormat(view.state, "strong"), true);
    assert.ok(view.state.selection.eq(TextSelection.create(view.state.doc, range.from, range.to)));
    const last = view.state.doc.lastChild;
    const content = last.type.name === "paragraph" && !last.childCount
        ? view.state.doc.copy(view.state.doc.content.cut(0, view.state.doc.content.size - last.nodeSize))
        : view.state.doc;
    assert.deepEqual(parseMarkdown(serializeMarkdown(view.state.doc)).toJSON(), content.toJSON());
    undo(view.state, view.dispatch);
    assert.equal(serializeMarkdown(view.state.doc), "First text\n\nSecond text");
    redo(view.state, view.dispatch);
    assert.equal(format.activeFormat(view.state, "strong"), true);
});

test("supports italic, strike, links and inline code, rejecting unsafe URLs", async () => {
    for (const [kind, expected] of [["em", "*link*"], ["strike", "~~link~~"], ["code", "`link`"],
        ["link", "[link](<https://example.test/a%20b>)"]]) {
        const {view, TextSelection, format, serializeMarkdown} = await setup("link");
        view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1, 5)));
        for (const url of ["javascript:alert(1)", "/\\example.test", "JaVaScRiPt:\talert(1)", "//example.test"]) {
            assert.equal(format.applyFormat(view.state, "link", url), null);
        }
        view.dispatch(format.applyFormat(view.state, kind, "https://example.test/a%20b"));
        assert.equal(serializeMarkdown(view.state.doc), expected);
        assert.equal(format.activeFormat(view.state, kind), true);
        view.dispatch(format.applyFormat(view.state, kind, kind === "link" ? "" : undefined));
        assert.equal(serializeMarkdown(view.state.doc), "link");
    }
});

test("unsupported emphasis boundaries never change the published text", async () => {
    const {view, TextSelection, format, parseMarkdown, serializeMarkdown} = await setup("a.b");
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 2, 3)));
    const tr = format.applyFormat(view.state, "strong");
    const reopened = parseMarkdown(serializeMarkdown(tr?.doc || view.state.doc));
    assert.equal(reopened.textContent, "a.b");
    if (tr) assert.equal(reopened.firstChild.child(1).marks[0]?.type.name, "strong");
});

test("Ctrl+B/Cmd+B at a collapsed cursor toggles bold for the next input and reports its state", async () => {
    const {view, TextSelection, format, commands, serializeMarkdown} = await setup("Hello world");
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 6)));
    assert.equal(format.activeFormat(view.state, "strong"), false);

    const enable = format.applyFormat(view.state, "strong");
    assert.ok(enable);
    assert.equal(enable.docChanged, false);
    commands.dispatchBlockChange(view, enable);
    assert.equal(format.activeFormat(view.state, "strong"), true);
    view.dispatch(view.state.tr.insertText("X"));
    assert.equal(serializeMarkdown(view.state.doc), "Hello**X** world");
    assert.equal(format.activeFormat(view.state, "strong"), true);
    view.dispatch(view.state.tr.insertText("Y"));
    assert.equal(serializeMarkdown(view.state.doc), "Hello**XY** world");

    const disable = format.applyFormat(view.state, "strong");
    assert.ok(disable);
    commands.dispatchBlockChange(view, disable);
    assert.equal(format.activeFormat(view.state, "strong"), false);
    view.dispatch(view.state.tr.insertText("Z"));
    assert.equal(serializeMarkdown(view.state.doc), "Hello**XY**Z world");
    assert.equal(format.activeFormat(view.state, "strong"), false);
});

test("collapsed formatting works in empty paragraphs and stays unavailable in code blocks and for links", async () => {
    const empty = await setup("");
    empty.commands.dispatchBlockChange(empty.view, empty.format.applyFormat(empty.view.state, "strong"));
    assert.equal(empty.format.activeFormat(empty.view.state, "strong"), true);
    empty.view.dispatch(empty.view.state.tr.insertText("A"));
    assert.equal(empty.serializeMarkdown(empty.view.state.doc), "**A**");
    assert.equal(empty.format.activeFormat(empty.view.state, "strong"), true);

    const code = await setup("```\ncode\n```");
    code.view.dispatch(code.view.state.tr.setSelection(code.TextSelection.create(code.view.state.doc, 3)));
    assert.equal(code.format.applyFormat(code.view.state, "strong"), null);
    assert.equal(code.format.activeFormat(code.view.state, "strong"), false);

    const link = await setup("Hello");
    link.view.dispatch(link.view.state.tr.setSelection(link.TextSelection.create(link.view.state.doc, 6)));
    assert.equal(link.format.applyFormat(link.view.state, "link", "https://example.test"), null);
    assert.equal(link.format.activeFormat(link.view.state, "link"), false);
});

test("upload result replaces only the matching moved slot; deletion and upload undo preserve the document", async () => {
    const {view, commands, images, serializeMarkdown, undo, redo} = await setup("First\n\nLast");
    const url = "/media/images/d9319466-1857-4b79-860b-255c40dde03a";
    commands.dispatchBlockChange(view, commands.insertBlock(view.state, 0, "image"));
    const slot = view.state.doc.child(1).attrs.id;
    commands.dispatchBlockChange(view, commands.moveBlock(view.state, 1, 0));
    assert.equal(images.completeImage(view.state, "wrong", url), null);
    assert.equal(images.completeImage(view.state, slot, "https://foreign.test/image.png"), null);
    commands.dispatchBlockChange(view, images.completeImage(view.state, slot, url));
    assert.equal(serializeMarkdown(view.state.doc), `![](<${url}>)\n\nFirst\n\nLast`);
    images.deleteImageBlock(view.state, view.dispatch);
    assert.equal(serializeMarkdown(view.state.doc), "First\n\nLast");
    undo(view.state, view.dispatch);
    assert.equal(serializeMarkdown(view.state.doc), `![](<${url}>)\n\nFirst\n\nLast`);
    undo(view.state, view.dispatch);
    assert.equal(view.state.doc.firstChild.type.name, "image_placeholder");
    redo(view.state, view.dispatch);
    assert.equal(view.state.doc.firstChild.firstChild.attrs.src, url);
});
