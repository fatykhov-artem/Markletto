const assert = require("node:assert/strict");
const test = require("node:test");

const codec = () => import("../../app/editor/markdown.mjs");
const engine = () => import("../../app/editor/behavior.mjs");

test("existing complex Markdown round-trips and unchanged documents keep the exact source", async () => {
    const {openMarkdown, parseMarkdown, serializeMarkdown} = await codec();
    const source = [
        "## Article *title*",
        "> A **quote**",
        "3. First\n4. Second",
        "![Photo *with detail*](/media/images/example \"caption\")",
        "| A | B |\n| :-- | --: |\n| `a\\|b` | ~~old~~ |",
        "~~~lang`flag\nraw ``` and ~~~ inside\n~~~",
        "\\*literal\\* and [link](https://example.test/)",
    ].join("\r\n\r\n");
    const {doc, toMarkdown} = openMarkdown(source + "\r\n");
    assert.equal(toMarkdown(doc), source + "\r\n");
    const saved = serializeMarkdown(doc);
    assert.deepEqual(parseMarkdown(saved).toJSON(), parseMarkdown(source).toJSON());
    assert.match(saved, /\\\*literal\\\*/);
});

test("editing a neighboring paragraph preserves multiline image alt and padded inline code", async () => {
    const {openMarkdown, parseMarkdown, schema} = await codec();
    const {EditorState} = await import("prosemirror-state");
    const source = "![first\n\\# second](/media/images/example)\n\n`  x  `\n\nBefore";
    const {doc, toMarkdown} = openMarkdown(source);
    const initialImage = doc.firstChild.firstChild.attrs;
    const state = EditorState.create({schema, doc});
    const edited = state.tr.insertText("New ", doc.child(0).nodeSize + doc.child(1).nodeSize + 1).doc;
    const reopened = parseMarkdown(toMarkdown(edited));
    assert.equal(reopened.firstChild.firstChild.type.name, "image");
    assert.deepEqual(reopened.firstChild.firstChild.attrs, initialImage);
    assert.equal(reopened.child(1).textContent, " x ");
    assert.equal(reopened.child(2).textContent, "New Before");
});

async function typingEditor() {
    const {openMarkdown} = await codec();
    const {createEditorState, typeMarkdown} = await engine();
    const {doc, toMarkdown} = openMarkdown("");
    let state = createEditorState(doc);
    const view = {
        get state() { return state; },
        dispatch(tr) { state = state.apply(tr); },
    };
    return {
        view,
        type(text) {
            for (const char of text) {
                const {from, to} = state.selection;
                const input = () => state.tr.insertText(char, from, to);
                if (!typeMarkdown(view, from, to, char, input)) view.dispatch(input());
            }
        },
        source: () => toMarkdown(state.doc),
    };
}

test("typing shortcuts undo to the entire literal trigger and redo the formatting", async () => {
    const {undo, redo} = await import("prosemirror-history");
    const {TextSelection} = await import("prosemirror-state");
    const {view, type, source} = await typingEditor();
    type("**bold**");
    assert.equal(view.state.doc.firstChild.firstChild.marks[0].type.name, "strong");
    assert.equal(undo(view.state, view.dispatch), true);
    assert.equal(view.state.doc.textContent, "**bold**");
    assert.equal(view.state.selection.from, 9);
    assert.equal(source(), "\\*\\*bold\\*\\*");
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 4)));
    assert.equal(view.state.doc.textContent, "**bold**");
    assert.equal(redo(view.state, view.dispatch), true);
    assert.equal(view.state.doc.textContent, "bold");
});

test("typing supports the agreed block and inline shortcuts", async () => {
    for (const [prefix, block, attr, value] of [
        ["# ", "heading", "level", 1], ["## ", "heading", "level", 2],
        ["### ", "heading", "level", 3], ["#### ", "heading", "level", 4],
        ["##### ", "heading", "level", 5], ["###### ", "heading", "level", 6],
        ["> ", "blockquote"], ["- ", "bullet_list"], ["3. ", "ordered_list", "order", 3],
        ["---", "horizontal_rule"],
    ]) {
        const {view, type} = await typingEditor();
        type(prefix);
        assert.equal(view.state.doc.firstChild.type.name, block, prefix);
        if (attr) assert.equal(view.state.doc.firstChild.attrs[attr], value, prefix);
    }
    for (const [source, mark, text] of [
        ["*italic*", "em", "italic"], ["_other_", "em", "other"],
        ["~~strike~~", "strike", "strike"], ["`inline`", "code", "inline"],
        ["[link](/article)", "link", "link"],
    ]) {
        const {view, type} = await typingEditor();
        type(source);
        assert.equal(view.state.doc.textContent, text);
        assert.ok(view.state.doc.firstChild.firstChild.marks.some(m => m.type.name === mark), source);
    }
});

test("typed escapes reopen as literal text and inline code is not reformatted", async () => {
    const {parseMarkdown} = await codec();
    const {view, type, source} = await typingEditor();
    type("\\*literal\\* `**raw**`");
    assert.equal(view.state.doc.textContent, "*literal* **raw**");
    const reopened = parseMarkdown(source());
    assert.equal(reopened.textContent, "*literal* **raw**");
    assert.equal(reopened.firstChild.firstChild.marks.length, 0);
    assert.equal(reopened.firstChild.lastChild.marks[0].type.name, "code");
});

test("pasting Markdown is separately undoable, including the text replaced by the paste", async () => {
    const {parseMarkdown} = await codec();
    const {createEditorState, pasteMarkdown} = await engine();
    const {undo, redo} = await import("prosemirror-history");
    const {TextSelection} = await import("prosemirror-state");
    let state = createEditorState(parseMarkdown("before old after"));
    const dispatch = tr => { state = state.apply(tr); };
    dispatch(state.tr.setSelection(TextSelection.create(state.doc, 8, 11)));
    const raw = "# Title\n\n- **one**\n- two";
    assert.equal(pasteMarkdown({get state() { return state; }, dispatch}, raw), true);
    assert.equal(state.doc.child(1).type.name, "heading");
    const formatted = state.doc.toJSON();
    assert.ok(undo(state, dispatch));
    const contentEnd = state.doc.lastChild.type.name === "paragraph" && !state.doc.lastChild.childCount
        ? state.doc.content.size - state.doc.lastChild.nodeSize : state.doc.content.size;
    assert.equal(state.doc.textBetween(0, contentEnd, "\n", node =>
        node.type.name === "hard_break" ? "\n" : ""), `before ${raw} after`);
    const reopened = parseMarkdown((await codec()).serializeMarkdown(state.doc));
    assert.equal(reopened.childCount, 1, "undone Markdown must not reopen as formatted blocks");
    assert.equal(reopened.textBetween(0, reopened.content.size, "\n", node =>
        node.type.name === "hard_break" ? "\n" : ""), `before ${raw} after`);
    assert.ok(undo(state, dispatch));
    assert.equal(state.doc.textContent, "before old after");
    assert.ok(redo(state, dispatch));
    assert.ok(redo(state, dispatch));
    assert.deepEqual(state.doc.toJSON(), formatted);
});

test("an undone pasted table stays literal on publication; redo restores the table", async () => {
    const {parseMarkdown, serializeMarkdown} = await codec();
    const {createEditorState, pasteMarkdown} = await engine();
    const {undo, redo} = await import("prosemirror-history");
    let state = createEditorState(parseMarkdown(""));
    const dispatch = tr => { state = state.apply(tr); };
    const raw = "| a | b\n| --- | --- |";
    pasteMarkdown({get state() { return state; }, dispatch}, raw);
    assert.equal(state.doc.firstChild.type.name, "table");
    assert.ok(undo(state, dispatch));
    const literal = parseMarkdown(serializeMarkdown(state.doc));
    assert.equal(literal.firstChild.type.name, "paragraph");
    assert.equal(literal.textBetween(0, literal.content.size, "\n", () => "\n"), raw);
    assert.ok(redo(state, dispatch));
    assert.equal(state.doc.firstChild.type.name, "table");
});

test("the editable document does not create raw HTML or load unsupported image sources", async () => {
    const {parseMarkdown} = await codec();
    const doc = parseMarkdown("<img src=\"/not-a-node\">\n\n![remote](https://example.test/a.png)\n\n![blocked](http://example.test/a.png)");
    assert.equal(doc.firstChild.firstChild.type.name, "text");
    const remote = doc.child(1).firstChild;
    const blocked = doc.child(2).firstChild;
    assert.equal(remote.type.spec.toDOM(remote)[1].src, "https://example.test/a.png");
    assert.equal(blocked.type.spec.toDOM(blocked)[1].src, null);
});

test("line breaks inside a heading survive serialization without splitting the block", async () => {
    const {schema, parseMarkdown, serializeMarkdown} = await codec();
    const br = () => schema.nodes.hard_break.create();
    const header = schema.nodes.heading.create({level: 4}, [
        br(), schema.text("First"), br(), schema.text("Second"),
    ]);
    const paragraph = schema.nodes.paragraph.create(null, [schema.text("End"), br()]);
    const doc = schema.nodes.doc.create(null, [header, paragraph]);
    const stored = serializeMarkdown(doc);
    assert.equal(stored, "#### &#8232;First&#8232;Second\n\nEnd&#8232;");
    assert.deepEqual(parseMarkdown(stored).toJSON(), doc.toJSON());
});
