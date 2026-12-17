const assert = require("node:assert/strict");
const test = require("node:test");

test("mobile viewport metrics turn the visual viewport into the keyboard offset", async () => {
    const {viewportMetrics} = await import("../../app/editor/mobile.mjs");
    assert.deepEqual(viewportMetrics(800, {height: 800, offsetTop: 0}), {
        height: 800, top: 0, keyboardOffset: 0,
    });
    assert.deepEqual(viewportMetrics(800, {height: 500, offsetTop: 0}), {
        height: 500, top: 0, keyboardOffset: 300,
    });
    assert.deepEqual(viewportMetrics(800, {height: 500, offsetTop: 40}), {
        height: 500, top: 40, keyboardOffset: 260,
    });
    assert.deepEqual(viewportMetrics(640, null), {
        height: 640, top: 0, keyboardOffset: 0,
    });
});

test("appendBlock adds after the last block and reuses only the trailing empty paragraph", async () => {
    const [{parseMarkdown, serializeMarkdown}, {createEditorState}, blocks] = await Promise.all([
        import("../../app/editor/markdown.mjs"), import("../../app/editor/behavior.mjs"),
        import("../../app/editor/blocks.mjs"),
    ]);
    const state = createEditorState(parseMarkdown("First\n\n## Existing"));
    const appended = blocks.appendBlock(state, "divider").doc;
    assert.equal(appended.childCount, 4);
    assert.equal(appended.child(1).type.name, "heading");
    assert.equal(appended.child(2).type.name, "horizontal_rule");
    assert.equal(appended.child(3).type.name, "paragraph");
    assert.equal(serializeMarkdown(appended), "First\n\n## Existing\n\n---");

    const empty = createEditorState(parseMarkdown(""));
    const heading = blocks.appendBlock(empty, "heading-2").doc;
    assert.equal(heading.childCount, 1);
    assert.equal(heading.firstChild.type.name, "heading");
    assert.equal(heading.firstChild.attrs.level, 2);
    assert.equal(blocks.appendBlock(empty, "unknown"), null);
});


test("mobile block deletion keeps the document valid, serializable and undoable as one step", async () => {
    const [{parseMarkdown, serializeMarkdown}, {createEditorState}, {removeBlock, dispatchBlockChange}, history] =
        await Promise.all([
            import("../../app/editor/markdown.mjs"), import("../../app/editor/behavior.mjs"),
            import("../../app/editor/blocks.mjs"), import("prosemirror-history"),
        ]);
    let state = createEditorState(parseMarkdown("First\n\nSecond\n\nLast"));
    const view = {get state() { return state; }, dispatch(tr) { state = state.apply(tr); }};
    assert.equal(removeBlock(state, -1), null);
    assert.equal(removeBlock(state, 3), null);
    dispatchBlockChange(view, removeBlock(state, 1));
    assert.equal(serializeMarkdown(view.state.doc), "First\n\nLast");
    assert.equal(serializeMarkdown(view.state.doc), serializeMarkdown(parseMarkdown("First\n\nLast")));
    history.undo(view.state, view.dispatch);
    assert.equal(serializeMarkdown(view.state.doc), "First\n\nSecond\n\nLast");
    history.redo(view.state, view.dispatch);
    assert.equal(serializeMarkdown(view.state.doc), "First\n\nLast");

    let single = createEditorState(parseMarkdown("Only"));
    const singleView = {get state() { return single; }, dispatch(tr) { single = single.apply(tr); }};
    dispatchBlockChange(singleView, removeBlock(single, 0));
    assert.equal(single.doc.childCount, 1);
    assert.equal(single.doc.firstChild.type.name, "paragraph");
    assert.equal(single.doc.firstChild.content.size, 0);
});
