const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const test = require("node:test");

const codec = () => import("../../app/editor/markdown.mjs");
const engine = () => import("../../app/editor/behavior.mjs");
const blocks = () => import("../../app/editor/blocks.mjs");
const continuation = () => import("../../app/editor/continuation.mjs");

test("a fully empty editor has one placeholder paragraph and typing adds one trailing continuation block", async () => {
    const {openMarkdown} = await codec();
    const {createEditorState} = await engine();
    const {isEmptyParagraph} = await continuation();
    const {TextSelection} = await import("prosemirror-state");
    const {undo, redo} = await import("prosemirror-history");

    const opened = openMarkdown("");
    let state = createEditorState(opened.doc);
    const apply = tr => { state = state.apply(tr); };
    assert.equal(state.doc.childCount, 1);
    assert.ok(isEmptyParagraph(state.doc.firstChild));
    assert.equal(opened.toMarkdown(state.doc), "");

    apply(state.tr.insertText("A", 1));
    assert.equal(state.doc.childCount, 2);
    assert.equal(state.doc.firstChild.textContent, "A");
    assert.ok(isEmptyParagraph(state.doc.lastChild));
    assert.equal(state.selection.from, 2, "the caret stays inside the typed block");

    apply(state.tr.insertText("B", state.selection.from));
    assert.equal(state.doc.childCount, 2, "typing does not create duplicate service blocks");
    assert.equal(state.doc.firstChild.textContent, "AB");
    assert.ok(isEmptyParagraph(state.doc.lastChild));
    assert.equal(state.selection.from, 3);
    assert.equal(opened.toMarkdown(state.doc), "AB");

    assert.equal(undo(state, apply), true);
    assert.equal(state.doc.childCount, 1);
    assert.ok(isEmptyParagraph(state.doc.firstChild));
    assert.equal(redo(state, apply), true);
    assert.equal(state.doc.firstChild.textContent, "AB");
    assert.ok(isEmptyParagraph(state.doc.lastChild));

    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 1)));
    apply(state.tr.insertText("!"));
    assert.equal(state.doc.textContent, "!AB");
    assert.equal(state.doc.childCount, 2);
    assert.equal(state.selection.from, 2);
});

test("deleting all content returns the single placeholder block and preserves undo and redo", async () => {
    const {openMarkdown} = await codec();
    const {createEditorState} = await engine();
    const {isEmptyParagraph} = await continuation();
    const {undo, redo, closeHistory} = await import("prosemirror-history");

    let state = createEditorState(openMarkdown("").doc);
    const apply = tr => { state = state.apply(tr); };
    apply(state.tr.insertText("Hello", 1));
    apply(closeHistory(state.tr));
    apply(state.tr.delete(1, 6));
    assert.equal(state.doc.childCount, 1);
    assert.ok(isEmptyParagraph(state.doc.firstChild));
    assert.equal(state.selection.from, 1);

    assert.equal(undo(state, apply), true);
    assert.equal(state.doc.childCount, 2);
    assert.equal(state.doc.firstChild.textContent, "Hello");
    assert.ok(isEmptyParagraph(state.doc.lastChild));
    assert.equal(redo(state, apply), true);
    assert.equal(state.doc.childCount, 1);
    assert.ok(isEmptyParagraph(state.doc.firstChild));
});

test("automatic continuation follows every supported block kind including image, code and AI output", async () => {
    const {openMarkdown} = await codec();
    const {createEditorState, pasteMarkdown} = await engine();
    const {insertBlock, dispatchBlockChange} = await blocks();
    const {isEmptyParagraph} = await continuation();
    const {completeImage} = await import("../../app/editor/images.mjs");
    const {insertGenerated} = await import("../../app/editor/ai/selection-edit.mjs");

    for (const [kind, type] of [
        ["text", "paragraph"], ["heading-1", "heading"], ["code", "code_block"],
        ["quote", "blockquote"], ["bullet-list", "bullet_list"],
        ["numbered-list", "ordered_list"], ["divider", "horizontal_rule"],
    ]) {
        let state = createEditorState(openMarkdown("First").doc);
        const view = {get state() { return state; }, dispatch(tr) { state = state.apply(tr); }};
        const index = state.doc.childCount - 1;
        dispatchBlockChange(view, insertBlock(state, index, kind));
        assert.ok(isEmptyParagraph(state.doc.lastChild), kind);
        assert.equal(state.doc.child(state.doc.childCount - 2).type.name, type, kind);
        if (kind === "code") {
            const pos = state.doc.child(0).nodeSize + 1;
            dispatchBlockChange(view, state.tr.insertText("const a = 1;", pos));
            assert.equal(state.doc.child(1).textContent, "const a = 1;");
            assert.equal(state.doc.childCount, 3);
            assert.ok(isEmptyParagraph(state.doc.lastChild));
        }
    }

    let state = createEditorState(openMarkdown("First").doc);
    const view = {get state() { return state; }, dispatch(tr) { state = state.apply(tr); }};
    dispatchBlockChange(view, insertBlock(state, state.doc.childCount - 1, "image"));
    const slot = state.doc.child(1);
    assert.equal(slot.type.name, "image_placeholder");
    assert.ok(isEmptyParagraph(state.doc.lastChild));
    dispatchBlockChange(view, completeImage(state, slot.attrs.id,
        "/media/images/d9319466-1857-4b79-860b-255c40dde03a"));
    assert.equal(state.doc.child(1).firstChild.type.name, "image");
    assert.ok(isEmptyParagraph(state.doc.lastChild));
    assert.equal(state.doc.childCount, 3);

    state = createEditorState(openMarkdown("Intro").doc);
    const generated = insertGenerated(state, state.doc.content.size, "## New\n\nText");
    const applied = state.apply(generated);
    assert.deepEqual(applied.doc.content.content.slice(1).map(node => node.type.name),
        ["heading", "paragraph", "paragraph"]);
    assert.ok(isEmptyParagraph(applied.doc.lastChild));
    assert.equal(applied.doc.textContent, "IntroNewText");

    state = createEditorState(openMarkdown("").doc);
    const pasted = {get state() { return state; }, dispatch(tr) { state = state.apply(tr); }};
    assert.equal(pasteMarkdown(pasted, "```python\nprint(1)\n```"), true);
    assert.equal(state.doc.firstChild.type.name, "code_block");
    assert.ok(isEmptyParagraph(state.doc.lastChild));
    assert.equal(state.doc.childCount, 2);
});

test("the trailing empty block is excluded from publication and restored when reopening an article", async () => {
    const {openMarkdown, serializeMarkdown, markdownPreservesDocument} = await codec();
    const {createEditorState} = await engine();
    const {isEmptyParagraph} = await continuation();
    const source = "## Heading\n\nParagraph with **bold**";
    const opened = openMarkdown(source);
    assert.equal(opened.toMarkdown(opened.doc), source);
    assert.equal(serializeMarkdown(opened.doc), source);
    assert.equal(markdownPreservesDocument(opened.doc), true);
    assert.ok(isEmptyParagraph(opened.doc.lastChild));

    const reopened = createEditorState(openMarkdown(source).doc);
    assert.equal(reopened.doc.childCount, 3);
    assert.ok(isEmptyParagraph(reopened.doc.lastChild));
    assert.equal(openMarkdown("").toMarkdown(createEditorState(openMarkdown("").doc).doc), "");
});

test("intentional user empty lines are preserved while the service block stays unique", async () => {
    const {openMarkdown} = await codec();
    const {createEditorState} = await engine();
    const {isEmptyParagraph} = await continuation();
    const {TextSelection} = await import("prosemirror-state");
    const {splitBlock} = await import("prosemirror-commands");

    let state = createEditorState(openMarkdown("First").doc);
    const apply = tr => { state = state.apply(tr); };
    apply(state.tr.setSelection(TextSelection.create(state.doc, state.doc.content.size - 1)));
    splitBlock(state, apply);
    splitBlock(state, apply);
    assert.deepEqual(state.doc.content.content.map(node => node.type.name),
        ["paragraph", "paragraph", "paragraph", "paragraph"]);
    apply(state.tr.insertText("Tail", state.selection.from));
    assert.deepEqual(state.doc.content.content.map(node => node.content.size > 0 ? node.textContent : ""),
        ["First", "", "", "Tail", ""]);
    assert.ok(isEmptyParagraph(state.doc.lastChild));
});

test("intentional empty lines between paragraphs survive publication and reopening", async () => {
    const {openMarkdown, serializeMarkdown, parseMarkdown, markdownPreservesDocument, EMPTY_LINE_MARKER} = await codec();
    const {createEditorState} = await engine();
    const {TextSelection} = await import("prosemirror-state");
    const {splitBlock} = await import("prosemirror-commands");

    let state = createEditorState(openMarkdown("First\n\nTail").doc);
    const apply = tr => { state = state.apply(tr); };
    apply(state.tr.setSelection(TextSelection.create(state.doc, 6)));
    splitBlock(state, apply);
    splitBlock(state, apply);
    assert.deepEqual(
        state.doc.content.content.map(node => node.textContent),
        ["First", "", "", "Tail", ""],
    );
    const markdown = serializeMarkdown(state.doc);
    assert.equal(markdown, `First\n\n${EMPTY_LINE_MARKER}\n\n${EMPTY_LINE_MARKER}\n\nTail`);
    assert.equal(markdownPreservesDocument(state.doc), true);

    const reopened = openMarkdown(markdown);
    assert.deepEqual(reopened.doc.toJSON(), state.doc.toJSON());
    assert.equal(reopened.toMarkdown(state.doc), markdown);

    let editing = createEditorState(reopened.doc);
    editing = editing.apply(editing.tr.insertText("!", editing.doc.content.size - 3));
    assert.equal(
        reopened.toMarkdown(editing.doc),
        `First\n\n${EMPTY_LINE_MARKER}\n\n${EMPTY_LINE_MARKER}\n\nTail!`,
    );

    const parsed = parseMarkdown(markdown);
    assert.deepEqual(parsed.content.content.map(node => node.textContent),
        ["First", "", "", "Tail"]);
});

test("empty line markers do not alter code blocks, inline text or trailing placeholders", async () => {
    const {openMarkdown, serializeMarkdown, EMPTY_LINE_MARKER} = await codec();
    const code = "```python\na = 1\n\nb = 2\n```";
    assert.equal(openMarkdown(code).toMarkdown(openMarkdown(code).doc), code);
    assert.equal(serializeMarkdown(openMarkdown(code).doc), code);
    const withMarkerInCode = `\`\`\`\n${EMPTY_LINE_MARKER}\n\`\`\``;
    assert.equal(openMarkdown(withMarkerInCode).toMarkdown(openMarkdown(withMarkerInCode).doc),
        withMarkerInCode);
    const inline = `Text ${EMPTY_LINE_MARKER} stays inline`;
    const opened = openMarkdown(inline);
    assert.equal(opened.doc.firstChild.textContent, inline);
    assert.equal(opened.toMarkdown(opened.doc), inline);
    const withTrailing = openMarkdown("First");
    assert.equal(withTrailing.toMarkdown(withTrailing.doc), "First");
    assert.equal(withTrailing.doc.childCount, 2);
    assert.equal(withTrailing.doc.lastChild.childCount, 0);
    const doubleTrailing = "First\n\nTail\n\n\n\n";
    assert.equal(serializeMarkdown(openMarkdown(doubleTrailing).doc), "First\n\nTail");
});

test("the placeholder exists only in the single empty paragraph, not in the continuation block", () => {
    const css = readFileSync(join(__dirname, "../../app/static/css/design-system.css"), "utf8");
    assert.match(css, /\.visual-document > p:only-child:is\(:empty,:has\(> br\.ProseMirror-trailingBreak:only-child\)\)::before/);
    assert.doesNotMatch(css, /\.visual-document > p:last-child:is\(:empty,:has\(> br\.ProseMirror-trailingBreak:only-child\)\)::before/);
    assert.match(css, /content: "Start writing right here\.\.\.";/);
});

test("the horizontal rule shortcut reuses the continuation block instead of duplicating it", async () => {
    const {openMarkdown} = await codec();
    const {createEditorState, typeMarkdown} = await engine();
    const {isEmptyParagraph} = await continuation();
    let state = createEditorState(openMarkdown("").doc);
    const view = {get state() { return state; }, dispatch(tr) { state = state.apply(tr); }};
    for (const char of "---") {
        const {from, to} = state.selection;
        const input = () => state.tr.insertText(char, from, to);
        if (!typeMarkdown(view, from, to, char, input)) view.dispatch(input());
    }
    assert.deepEqual(state.doc.content.content.map(node => node.type.name), ["horizontal_rule", "paragraph"]);
    assert.ok(isEmptyParagraph(state.doc.lastChild));
    assert.equal(state.selection.$from.parent.type.name, "paragraph");
});

test("undoing typing or deleting text in the trailing block leaves one service block when content exists", async () => {
    const {openMarkdown} = await codec();
    const {createEditorState} = await engine();
    const {isEmptyParagraph} = await continuation();
    const {TextSelection} = await import("prosemirror-state");
    const {undo, redo, closeHistory} = await import("prosemirror-history");

    let state = createEditorState(openMarkdown("Intro").doc);
    const apply = tr => { state = state.apply(tr); };
    const tailInside = state.doc.child(0).nodeSize + 1;
    apply(state.tr.setSelection(TextSelection.create(state.doc, tailInside)));
    apply(state.tr.insertText("New"));
    assert.equal(state.doc.childCount, 3);
    assert.equal(state.doc.child(1).textContent, "New");
    assert.ok(isEmptyParagraph(state.doc.lastChild));

    assert.equal(undo(state, apply), true);
    assert.equal(state.doc.childCount, 2, "Undo must not leave a duplicate trailing paragraph");
    assert.equal(state.doc.child(0).textContent, "Intro");
    assert.ok(isEmptyParagraph(state.doc.lastChild));
    assert.equal(redo(state, apply), true);
    assert.equal(state.doc.childCount, 3);
    assert.equal(state.doc.child(1).textContent, "New");
    assert.ok(isEmptyParagraph(state.doc.lastChild));
    assert.equal(undo(state, apply), true);
    assert.equal(state.doc.childCount, 2);
    assert.ok(isEmptyParagraph(state.doc.lastChild));

    apply(state.tr.setSelection(TextSelection.create(state.doc, state.doc.child(0).nodeSize + 1)));
    apply(state.tr.insertText("New"));
    apply(closeHistory(state.tr));
    apply(state.tr.delete(tailInside, tailInside + 3));
    assert.equal(state.doc.childCount, 2);
    assert.equal(state.doc.child(0).textContent, "Intro");
    assert.ok(isEmptyParagraph(state.doc.lastChild));
    assert.equal(undo(state, apply), true);
    assert.equal(state.doc.childCount, 3);
    assert.equal(state.doc.child(1).textContent, "New");
    assert.ok(isEmptyParagraph(state.doc.lastChild));
    assert.equal(redo(state, apply), true);
    assert.equal(state.doc.childCount, 2);
    assert.ok(isEmptyParagraph(state.doc.lastChild));
});

test("undoing any block added over the trailing empty block restores one trailing block", async () => {
    const {openMarkdown} = await codec();
    const {createEditorState, pasteMarkdown} = await engine();
    const {insertBlock, dispatchBlockChange} = await blocks();
    const {isEmptyParagraph} = await continuation();
    const {TextSelection} = await import("prosemirror-state");
    const {undo, redo} = await import("prosemirror-history");

    for (const kind of ["heading-1", "quote", "bullet-list", "numbered-list", "code", "divider"]) {
        let state = createEditorState(openMarkdown("Intro").doc);
        const view = {get state() { return state; }, dispatch(tr) { state = state.apply(tr); }};
        dispatchBlockChange(view, insertBlock(state, state.doc.childCount - 1, kind));
        assert.ok(isEmptyParagraph(state.doc.lastChild), kind);
        assert.equal(undo(state, view.dispatch), true, kind);
        assert.equal(state.doc.childCount, 2, kind);
        assert.equal(state.doc.child(0).textContent, "Intro", kind);
        assert.ok(isEmptyParagraph(state.doc.lastChild), kind);
        assert.equal(redo(state, view.dispatch), true, kind);
        assert.ok(isEmptyParagraph(state.doc.lastChild), kind);
    }

    for (const raw of ["plain text", "# Heading\n\nBody"]) {
        let state = createEditorState(openMarkdown("Intro").doc);
        const view = {get state() { return state; }, dispatch(tr) { state = state.apply(tr); }};
        const tailInside = state.doc.child(0).nodeSize + 1;
        view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, tailInside)));
        assert.equal(pasteMarkdown(view, raw), true, raw);
        const pastedCount = state.doc.childCount;
        assert.ok(isEmptyParagraph(state.doc.lastChild), raw);
        assert.equal(undo(state, view.dispatch), true, raw);
        const undoneCount = state.doc.childCount;
        assert.ok(isEmptyParagraph(state.doc.lastChild), raw);
        assert.equal(isEmptyParagraph(state.doc.child(undoneCount - 2)), false, raw);
        if (undoneCount > 2) {
            assert.equal(undo(state, view.dispatch), true, raw);
            assert.equal(state.doc.childCount, 2, raw);
            assert.ok(isEmptyParagraph(state.doc.lastChild), raw);
            assert.equal(redo(state, view.dispatch), true, raw);
            assert.equal(redo(state, view.dispatch), true, raw);
        } else {
            assert.equal(redo(state, view.dispatch), true, raw);
        }
        assert.equal(state.doc.childCount, pastedCount, raw);
        assert.ok(isEmptyParagraph(state.doc.lastChild), raw);
    }
});

test("undo after typing in a paragraph created with Enter keeps the intentional trailing empty block", async () => {
    const {openMarkdown} = await codec();
    const {createEditorState} = await engine();
    const {isEmptyParagraph} = await continuation();
    const {TextSelection} = await import("prosemirror-state");
    const {splitBlock} = await import("prosemirror-commands");
    const {undo, closeHistory} = await import("prosemirror-history");

    let state = createEditorState(openMarkdown("Intro").doc);
    const apply = tr => { state = state.apply(tr); };
    apply(state.tr.setSelection(TextSelection.create(state.doc, 6)));
    splitBlock(state, apply);
    assert.equal(state.doc.childCount, 3);
    apply(closeHistory(state.tr));
    apply(state.tr.insertText("X", state.doc.child(0).nodeSize + 1));
    assert.equal(state.doc.childCount, 3);
    assert.equal(undo(state, apply), true);
    assert.equal(state.doc.childCount, 3, "Undo must restore the state after Enter");
    assert.ok(isEmptyParagraph(state.doc.child(1)));
    assert.ok(isEmptyParagraph(state.doc.child(2)));
});

test("clearing text before an intentional trailing empty line keeps it across undo and redo", async () => {
    const {openMarkdown} = await codec();
    const {createEditorState} = await engine();
    const {isEmptyParagraph} = await continuation();
    const {TextSelection} = await import("prosemirror-state");
    const {splitBlock} = await import("prosemirror-commands");
    const {undo, redo, closeHistory} = await import("prosemirror-history");

    let state = createEditorState(openMarkdown("Intro\n\nNew").doc);
    const apply = tr => { state = state.apply(tr); };
    apply(state.tr.setSelection(TextSelection.create(state.doc, 11)));
    splitBlock(state, apply);
    assert.equal(state.doc.childCount, 4);
    apply(closeHistory(state.tr));
    apply(state.tr.delete(8, 11));
    assert.equal(state.doc.childCount, 3);
    assert.equal(undo(state, apply), true);
    assert.equal(state.doc.childCount, 4, "Undo restores the tail removed by cleanup");
    assert.equal(redo(state, apply), true);
    assert.equal(state.doc.childCount, 3, "Redo keeps the intentional empty line");
    assert.equal(state.doc.childCount, 3);
    assert.ok(isEmptyParagraph(state.doc.lastChild));
});
