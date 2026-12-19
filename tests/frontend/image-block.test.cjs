const assert = require("node:assert/strict");
const test = require("node:test");

const URL_A = "/media/images/d9319466-1857-4b79-860b-255c40dde03a";
const URL_B = "/media/images/a9319466-1857-4b79-860b-255c40dde03b";

async function setup(source) {
    const [{parseMarkdown, serializeMarkdown, openMarkdown}, {createEditorState}, {applyHistoryTransaction},
        images, {undo, redo}, {NodeSelection, TextSelection}] = await Promise.all([
        import("../../app/editor/markdown.mjs"),
        import("../../app/editor/behavior.mjs"),
        import("../../app/editor/undo-history.mjs"),
        import("../../app/editor/images.mjs"),
        import("prosemirror-history"),
        import("prosemirror-state"),
    ]);
    let state = createEditorState(parseMarkdown(source));
    const view = {
        get state() { return state; },
        dispatch(tr) { state = applyHistoryTransaction(state, tr); },
    };
    return {view, parseMarkdown, serializeMarkdown, openMarkdown, images, undo, redo,
        NodeSelection, TextSelection, get state() { return state; }};
}

test("standalone image title stores a multiline caption through Markdown round-trip", async () => {
    const {parseMarkdown, serializeMarkdown} = await setup(`![Alt](${URL_A} "Line 1")`);
    const doc = parseMarkdown(`![Alt](${URL_A} "Line 1&#10;Line 2")`);
    assert.equal(doc.firstChild.firstChild.type.name, "image");
    assert.equal(doc.firstChild.firstChild.attrs.title, "Line 1\nLine 2");
    const serialized = serializeMarkdown(doc);
    const reopened = parseMarkdown(serialized);
    assert.equal(reopened.firstChild.firstChild.attrs.title, "Line 1\nLine 2");
    assert.equal(reopened.firstChild.firstChild.attrs.alt, "Alt");
    assert.equal(reopened.firstChild.firstChild.attrs.src, URL_A);
});

test("caption edits group as one undoable operation and redo restores the new title", async () => {
    const api = await setup(`![Alt](${URL_A} "Initial")`);
    const pos = 1;
    const first = api.images.imageCaptionTransaction(api.state, pos, "Initial one");
    assert.ok(first);
    api.view.dispatch(first);
    const second = api.images.imageCaptionTransaction(api.state, pos, "Initial one two");
    assert.ok(second);
    api.view.dispatch(second);
    assert.equal(api.state.doc.firstChild.firstChild.attrs.title, "Initial one two");
    assert.equal(api.undo(api.state, api.view.dispatch), true);
    assert.equal(api.state.doc.firstChild.firstChild.attrs.title, "Initial");
    assert.equal(api.redo(api.state, api.view.dispatch), true);
    assert.equal(api.state.doc.firstChild.firstChild.attrs.title, "Initial one two");
    const cleared = api.images.imageCaptionTransaction(api.state, pos, "");
    api.view.dispatch(cleared);
    assert.equal(api.state.doc.firstChild.firstChild.attrs.title, null);
    assert.equal(api.serializeMarkdown(api.state.doc), `![Alt](<${URL_A}>)`);
});

test("replace keeps caption and alt; delete removes the whole block and undo restores it", async () => {
    const api = await setup(`Before\n\n![Alt](${URL_A} "Keep this caption")\n\nAfter`);
    const imageAt = api.state.doc.child(0).nodeSize + 1;
    const replace = api.images.replaceImageTransaction(api.state, imageAt, URL_B);
    assert.ok(replace);
    api.view.dispatch(replace);
    const changed = api.state.doc.child(1).firstChild.attrs;
    assert.equal(changed.src, URL_B);
    assert.equal(changed.title, "Keep this caption");
    assert.equal(changed.alt, "Alt");
    assert.equal(api.undo(api.state, api.view.dispatch), true);
    assert.equal(api.state.doc.child(1).firstChild.attrs.src, URL_A);
    assert.equal(api.redo(api.state, api.view.dispatch), true);
    assert.equal(api.state.doc.child(1).firstChild.attrs.src, URL_B);

    const deleteAt = api.state.doc.child(0).nodeSize + 1;
    assert.equal(api.images.deleteImageAt(api.state, deleteAt, tr => api.view.dispatch(tr)), true);
    assert.equal(api.state.doc.content.content.some(node => node.firstChild?.type?.name === "image"), false);
    assert.equal(api.serializeMarkdown(api.state.doc), "Before\n\nAfter");
    assert.equal(api.undo(api.state, api.view.dispatch), true);
    assert.equal(api.state.doc.child(1).firstChild.attrs.src, URL_B);
    assert.equal(api.state.doc.child(1).firstChild.attrs.title, "Keep this caption");
});

test("replace rejects non-local or unknown targets and caption edit ignores non-image nodes", async () => {
    const api = await setup(`Text\n\n![Alt](${URL_A})`);
    const textPos = 1;
    assert.equal(api.images.replaceImageTransaction(api.state, textPos, URL_B), null);
    assert.equal(api.images.imageCaptionTransaction(api.state, textPos, "x"), null);
    const imageAt = api.state.doc.child(0).nodeSize + 1;
    assert.equal(api.images.replaceImageTransaction(api.state, imageAt, "https://example.test/a.png"), null);
    assert.equal(api.images.deleteImageAt(api.state, textPos, () => {}), false);
});

test("caption insert and delete form separate undo steps while consecutive inserts group", async () => {
    const api = await setup(`![Alt](${URL_A} "Initial")`);
    const pos = 1;
    const insert = api.images.imageCaptionTransaction(api.state, pos, "InitialX");
    assert.deepEqual(insert.getMeta("marklettoImageCaption"), {direction: "insert"});
    api.view.dispatch(insert);
    const remove = api.images.imageCaptionTransaction(api.state, pos, "Initial");
    assert.deepEqual(remove.getMeta("marklettoImageCaption"), {direction: "delete"});
    api.view.dispatch(remove);
    assert.equal(api.state.doc.firstChild.firstChild.attrs.title, "Initial");
    assert.equal(api.undo(api.state, api.view.dispatch), true);
    assert.equal(api.state.doc.firstChild.firstChild.attrs.title, "InitialX");
    assert.equal(api.undo(api.state, api.view.dispatch), true);
    assert.equal(api.state.doc.firstChild.firstChild.attrs.title, "Initial");
    const replace = api.images.imageCaptionTransaction(api.state, pos, "Other");
    assert.deepEqual(replace.getMeta("marklettoImageCaption"), {direction: "replace"});
});

test("NodeView source guard and upload messages follow the existing safety contract", async () => {
    const [{safeImage}, images] = await Promise.all([
        import("../../app/editor/markdown.mjs"),
        import("../../app/editor/images.mjs"),
    ]);
    for (const unsafe of [
        "//evil.example/track.png",
        "assets/a.png",
        "http://example.test/a.png",
        "data:image/svg+xml;base64,AAAA",
        "https://user:pass@example.test/a.png",
    ]) {
        assert.equal(safeImage(unsafe), null, unsafe);
    }
    assert.equal(safeImage(URL_A), URL_A);
    assert.equal(safeImage("https://example.test/a.png"), "https://example.test/a.png");
    const environment = Object.assign(new Error("Image upload requires HTTPS."), {code: "unsupported-environment"});
    assert.equal(images.uploadErrorMessage(environment), "Image upload requires HTTPS.");
    const unsupported = Object.assign(new Error("unsupported"), {retryWithPicker: true});
    assert.equal(images.uploadErrorMessage(unsupported), "Choose a PNG, JPEG or WebP image.");
    assert.equal(images.uploadErrorMessage({status: 413}), "The image is too large.");
    assert.equal(images.uploadErrorMessage({status: 415}), "The image is invalid or unsupported.");
    assert.equal(images.uploadErrorMessage(new Error("network")), "Something went wrong. Please try again.");
});
