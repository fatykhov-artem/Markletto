const test = require("node:test");
const assert = require("node:assert/strict");
async function setup(source, from, to) {
    const [{createEditorState}, {openMarkdown}, ai, {TextSelection}, history, blocks] = await Promise.all([
        import("../../app/editor/behavior.mjs"), import("../../app/editor/markdown.mjs"),
        import("../../app/editor/ai/selection-edit.mjs"), import("prosemirror-state"), import("prosemirror-history"),
        import("../../app/editor/blocks.mjs"),
    ]);
    const {doc, toMarkdown} = openMarkdown(source);
    let state = createEditorState(doc);
    state = state.apply(state.tr.setSelection(TextSelection.create(doc, from, to)));
    return {state, toMarkdown, ...ai, ...history, ...blocks};
}

test("AI replaces only the selected text with formatted Markdown and is one history event", async () => {
    const ai = await setup("Before **old** after.\n\nPrivate paragraph.", 8, 11);
    let {state} = ai;
    const target = ai.selectionTarget(state);
    assert.equal(target.text, "old");
    assert.deepEqual(JSON.parse(ai.rewriteMessages(target.text, "Make it clearer")[1].content),
        {instruction: "Make it clearer", selection: "old"});
    const tr = ai.rewriteSelection(state, target, "*new*");
    const apply = change => { state = state.apply(change); };
    ai.dispatchBlockChange({get state() { return state; }, dispatch: apply}, tr);
    assert.equal(ai.toMarkdown(state.doc), "Before ***new*** after.\n\nPrivate paragraph.");
    assert.equal(ai.undo(state, apply), true);
    assert.equal(ai.toMarkdown(state.doc), "Before **old** after.\n\nPrivate paragraph.");
    assert.equal(ai.redo(state, apply), true);
    assert.equal(ai.toMarkdown(state.doc), "Before ***new*** after.\n\nPrivate paragraph.");
});

test("typing immediately after an AI edit is a separate undo event", async () => {
    const ai = await setup("old tail", 1, 4);
    let {state} = ai;
    const apply = tr => { state = state.apply(tr); };
    const tr = ai.rewriteSelection(state, ai.selectionTarget(state), "new");
    ai.dispatchBlockChange({get state() { return state; }, dispatch: apply}, tr);
    apply(state.tr.insertText("!", 4));
    ai.undo(state, apply);
    assert.equal(state.doc.textContent, "new tail");
    ai.undo(state, apply);
    assert.equal(state.doc.textContent, "old tail");
});

test("empty, image and incompatible structural output leave the source unchanged", async () => {
    const ai = await setup("Keep old text.", 6, 9);
    const target = ai.selectionTarget(ai.state);
    for (const output of ["  ", "![alt](https://example.com/image.png)", "- new\n- list", "## New"]) {
        assert.equal(ai.rewriteSelection(ai.state, target, output), null);
    }
    assert.equal(ai.toMarkdown(ai.state.doc), "Keep old text.");
});

test("AI rejects a splice that would turn adjacent bold markup into literal asterisks on Publish", async () => {
    const ai = await setup("**!** old", 2, 6);
    const target = ai.selectionTarget(ai.state);
    assert.equal(target.text, " old");
    assert.equal(ai.rewriteSelection(ai.state, target, "new"), null);
    assert.equal(ai.toMarkdown(ai.state.doc), "**!** old");
});

test("AI does not flatten a structural response inside an inline code span", async () => {
    const ai = await setup("Keep `old` text.", 6, 9);
    const target = ai.selectionTarget(ai.state);
    assert.equal(ai.rewriteSelection(ai.state, target, "## New"), null);
    assert.equal(ai.toMarkdown(ai.rewriteSelection(ai.state, target, "`new`").doc), "Keep `new` text.");
});

test("AI tracks edits outside the source range but rejects edits inside even if reverted in one transaction", async () => {
    const ai = await setup("Before old after.", 8, 11);
    const {state} = ai;
    const target = ai.selectionTarget(state);
    const outside = state.tr.insertText("Well, ", 1);
    const mapped = ai.mapSelectionTarget(target, outside);
    const moved = state.apply(outside);
    assert.equal(ai.rewriteSelection(moved, mapped, "new").doc.textContent, "Well, Before new after.");
    const inside = state.tr.insertText("X", 9).delete(9, 10);
    assert.equal(ai.mapSelectionTarget(target, inside), null);
    assert.equal(ai.mapSelectionTarget(target, state.tr.delete(8, 11)), null);
    assert.equal(ai.mapSelectionTarget(target, state.tr.addMark(8, 11, state.schema.marks.em.create())), null);
});

test("AI can rewrite a selection spanning paragraphs without consuming its neighbors", async () => {
    const ai = await setup("Keep first\n\nsecond end.\n\nNeighbors.", 6, 19);
    const target = ai.selectionTarget(ai.state);
    assert.equal(target.text, "first\n\nsecond");
    const tr = ai.rewriteSelection(ai.state, target, "**replacement**");
    assert.equal(ai.toMarkdown(tr.doc), "Keep **replacement** end.\n\nNeighbors.");
});
