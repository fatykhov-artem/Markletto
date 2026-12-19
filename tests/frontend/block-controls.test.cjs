const assert = require("node:assert/strict");
const test = require("node:test");

async function setup(source) {
    const [{parseMarkdown, serializeMarkdown}, {createEditorState}, {applyHistoryTransaction}, commands, history] =
        await Promise.all([
            import("../../app/editor/markdown.mjs"),
            import("../../app/editor/behavior.mjs"),
            import("../../app/editor/undo-history.mjs"),
            import("../../app/editor/blocks.mjs"),
            import("prosemirror-history"),
        ]);
    let state = createEditorState(parseMarkdown(source));
    const view = {get state() { return state; }, dispatch(tr) { state = applyHistoryTransaction(state, tr); }};
    return {view, commands, history, parseMarkdown, serializeMarkdown};
}

test("add inserts after the target, reuses an empty block and puts the caret inside", async () => {
    const {view, commands, history} = await setup("First\n\nLast");
    const {insertBlock, dispatchBlockChange} = commands;
    dispatchBlockChange(view, insertBlock(view.state, 0, "heading-3"));
    assert.equal(view.state.doc.child(1).type.name, "heading");
    assert.equal(view.state.doc.child(1).attrs.level, 3);
    assert.ok(view.state.selection.$from.parent === view.state.doc.child(1));
    dispatchBlockChange(view, insertBlock(view.state, 1, "quote"));
    assert.equal(view.state.doc.childCount, 4);
    assert.equal(view.state.doc.child(1).type.name, "blockquote");
    assert.equal(view.state.selection.$from.parent.type.name, "paragraph");
    history.undo(view.state, view.dispatch);
    assert.equal(view.state.doc.child(1).type.name, "heading");
    history.undo(view.state, view.dispatch);
    assert.equal(view.state.doc.childCount, 3);
    history.redo(view.state, view.dispatch);
    history.redo(view.state, view.dispatch);
    assert.equal(view.state.doc.child(1).type.name, "blockquote");
});

test("every add-menu choice replaces an empty paragraph with the corresponding node", async () => {
    const choices = [
        ["text", "paragraph"], ["heading-1", "heading", 1], ["heading-2", "heading", 2],
        ["heading-3", "heading", 3], ["heading-4", "heading", 4], ["image", "image_placeholder"],
        ["quote", "blockquote"], ["bullet-list", "bullet_list"], ["numbered-list", "ordered_list"],
        ["divider", "horizontal_rule"],
    ];
    for (const [kind, type, level] of choices) {
        const {view, commands, parseMarkdown, serializeMarkdown} = await setup("");
        const {doc, selection} = commands.insertBlock(view.state, 0, kind);
        assert.equal(doc.firstChild.type.name, type, kind);
        assert.equal(doc.firstChild.attrs.level, level, kind);
        assert.equal(doc.childCount, doc.firstChild.isAtom ? 2 : 1, kind);
        if (kind === "divider") {
            assert.equal(selection.$from.parent.type.name, "paragraph", kind);
            assert.equal(selection.$from.index(0), 1, kind);
            assert.equal(selection.$from.parentOffset, 0, kind);
        } else if (doc.firstChild.isAtom) {
            assert.ok(selection.node === doc.firstChild, kind);
        } else {
            assert.equal(selection.$from.index(0), 0, kind);
            assert.ok(selection.$from.parent.isTextblock, kind);
        }
        if (kind !== "text" && kind !== "image") {
            assert.equal(parseMarkdown(serializeMarkdown(doc)).firstChild.type.name, type, kind);
        }
    }
});

test("moving top-level blocks preserves whole nodes and serialized order, one undo per move", async () => {
    const {view, commands, history, parseMarkdown, serializeMarkdown} = await setup(
        '# Title\n\n![alt](/image.png "caption")\n\n> **Quote**\n\n- one\n- *two*\n\n---\n\nLast',
    );
    const {moveBlock, dispatchBlockChange} = commands;
    const original = view.state.doc;
    const persisted = doc => parseMarkdown(serializeMarkdown(doc)).toJSON();
    const withoutService = doc => {
        const last = doc.lastChild;
        return last.type.name === "paragraph" && !last.childCount
            ? doc.copy(doc.content.cut(0, doc.content.size - last.nodeSize)) : doc;
    };
    assert.equal(moveBlock(view.state, 0, 1), null);
    dispatchBlockChange(view, moveBlock(view.state, 0, original.childCount));
    assert.ok(view.state.doc.child(view.state.doc.childCount - 2).eq(original.firstChild));
    dispatchBlockChange(view, moveBlock(view.state, 2, 0));
    assert.ok(view.state.doc.firstChild.eq(original.child(3)));
    const moved = view.state.doc;
    assert.deepEqual(persisted(moved), withoutService(moved).toJSON());
    history.undo(view.state, view.dispatch);
    history.undo(view.state, view.dispatch);
    assert.deepEqual(persisted(view.state.doc), persisted(original));
    history.redo(view.state, view.dispatch);
    history.redo(view.state, view.dispatch);
    assert.deepEqual(persisted(view.state.doc), persisted(moved));
});

test("Image creates an editor-only selectable placeholder, without altering persisted Markdown", async () => {
    const {view, commands, history} = await setup("");
    const {openMarkdown} = await import("../../app/editor/markdown.mjs");
    const {insertBlock, dispatchBlockChange} = commands;
    dispatchBlockChange(view, insertBlock(view.state, 0, "image"));
    assert.equal(view.state.doc.firstChild.type.name, "image_placeholder");
    assert.equal(view.state.selection.node.type.name, "image_placeholder");
    assert.equal(openMarkdown("").toMarkdown(view.state.doc), "");
    // Both deletion and restoration operate on the ProseMirror node.
    const {deleteSelection} = await import("prosemirror-commands");
    deleteSelection(view.state, view.dispatch);
    assert.equal(view.state.doc.firstChild.type.name, "paragraph");
    history.undo(view.state, view.dispatch);
    assert.equal(view.state.doc.firstChild.type.name, "image_placeholder");
});

test("separate lists stay separate when a move makes them adjacent", async () => {
    for (const [before, after] of [
        ["- One", "- Two"], ["3. One", "5. Two"],
    ]) {
        const {view, commands, parseMarkdown, serializeMarkdown} = await setup(`${before}\n\nText\n\n${after}`);
        const moved = commands.moveBlock(view.state, 1, 3).doc;
        assert.deepEqual(parseMarkdown(serializeMarkdown(moved)).toJSON(), moved.toJSON());
    }
});

test("three independently created lists stay separate even across a blank text block", async () => {
    const {parseMarkdown, serializeMarkdown} = await setup("");
    const root = parseMarkdown("- One\n\n+ Two\n\n- Three");
    const {paragraph} = root.type.schema.nodes;
    const doc = root.type.create(null, [root.child(0), paragraph.create(), root.child(1), root.child(2)]);
    assert.deepEqual(parseMarkdown(serializeMarkdown(doc)).toJSON(), root.toJSON());
});

test("Delete from the end of a quote cannot nest a temporary image or break serialization", async () => {
    const {view, commands, parseMarkdown, serializeMarkdown} = await setup("> Quote");
    const {joinForward} = await import("prosemirror-commands");
    const {TextSelection} = await import("prosemirror-state");
    commands.dispatchBlockChange(view, commands.insertBlock(view.state, 0, "image"));
    const quoteEnd = view.state.doc.child(0).nodeSize - 2;
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, quoteEnd)));
    joinForward(view.state, view.dispatch);
    view.dispatch(view.state.tr.insertText(" edited", quoteEnd));
    assert.equal(view.state.doc.firstChild.lastChild.type.name, "paragraph");
    assert.equal(parseMarkdown(serializeMarkdown(view.state.doc)).firstChild.textContent, "Quote edited");
});

test("a moved numbered list with a nine-digit start retains every item", async () => {
    const {view, commands, parseMarkdown, serializeMarkdown} = await setup("999999999. One\n1. Two\n\nText");
    const moved = commands.moveBlock(view.state, 1, 0).doc;
    assert.deepEqual(parseMarkdown(serializeMarkdown(moved)).toJSON(), moved.toJSON());
});

test("the edge speed stops outside the viewport edges and insert slots include both ends", async () => {
    const {edgeVelocity, findDropSlot} = await import("../../app/editor/block-controls.mjs");
    assert.equal(edgeVelocity(300, 600), 0);
    assert.equal(edgeVelocity(-5, 600), 0);
    assert.ok(edgeVelocity(3, 600) < edgeVelocity(40, 600));
    assert.ok(edgeVelocity(597, 600) > edgeVelocity(560, 600));
    const rectangles = [{top: 10, bottom: 30}, {top: 40, bottom: 100}, {top: 110, bottom: 250}];
    assert.deepEqual([0, 25, 100, 400].map(y => findDropSlot(rectangles.length, i => rectangles[i], y)), [0, 1, 2, 3]);
});
