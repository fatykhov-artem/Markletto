const assert = require("node:assert/strict");
const test = require("node:test");

const URL_A = "/media/images/d9319466-1857-4b79-860b-255c40dde03a";
const URL_B = "/media/images/a9319466-1857-4b79-860b-255c40dde03b";
const PNG = {name: "one.png", type: "image/png"};
const JPG = {name: "two.jpg", type: "image/jpeg"};

async function modules() {
    return Promise.all([
        import("../../app/editor/markdown.mjs"),
        import("../../app/editor/behavior.mjs"),
        import("../../app/editor/undo-history.mjs"),
        import("../../app/editor/images.mjs"),
        import("../../app/editor/blocks.mjs"),
        import("prosemirror-state"),
        import("prosemirror-history"),
    ]);
}

function shape(doc) {
    const parts = [];
    doc.forEach(node => {
        if (node.type.name === "image_placeholder") {
            parts.push(`ph:${node.attrs.id}`);
        } else if (node.type.name === "paragraph" && node.childCount === 1 && node.firstChild.type.name === "image") {
            parts.push(`image:${node.firstChild.attrs.src}`);
        } else {
            parts.push(`${node.type.name}:${node.textContent}`);
        }
    });
    return parts.join("|");
}

function pastePlugin(state) {
    return state.plugins.find(candidate =>
        candidate.props.handleDOMEvents?.keydown && candidate.props.handleDOMEvents?.paste);
}

function pasteEvent(clipboardData, overrides = {}) {
    return {
        shiftKey: false,
        defaultPrevented: false,
        preventDefault() { this.prevented = true; },
        clipboardData,
        ...overrides,
    };
}

test("clipboardImageFiles extracts image items and falls back to files without taking text", async () => {
    const [, {clipboardImageFiles}] = await modules();
    assert.deepEqual(clipboardImageFiles(null), []);
    const png = {type: "image/png"};
    const jpg = {type: "image/jpeg"};
    const itemPaste = {
        items: [
            {kind: "string", type: "text/plain"},
            {kind: "file", type: "image/png", getAsFile: () => png},
            {kind: "file", type: "image/jpeg", getAsFile: () => jpg},
        ],
        files: [],
    };
    assert.ok(clipboardImageFiles(itemPaste)[0] === png);
    assert.ok(clipboardImageFiles(itemPaste)[1] === jpg);
    assert.equal(clipboardImageFiles(itemPaste).length, 2);
    const filePaste = {
        items: [{kind: "string", type: "text/plain"}],
        files: [png, {type: "text/plain"}, jpg],
    };
    assert.equal(clipboardImageFiles(filePaste).length, 2);
    assert.ok(clipboardImageFiles(filePaste)[1] === jpg);
    assert.deepEqual(clipboardImageFiles({items: [], files: [{type: "text/plain"}]}), []);
});

test("insertPastedImages inserts one placeholder per file at the cursor and splits the block", async () => {
    const [{parseMarkdown, serializeMarkdown}, {createEditorState}, {applyHistoryTransaction, DEFER_HISTORY_CLOSE},
        images, , {TextSelection}] = await modules();
    let state = createEditorState(parseMarkdown("Hello world"));
    const view = {get state() { return state; }, dispatch(tr) { state = applyHistoryTransaction(state, tr); }};
    view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, 6)));
    const result = images.insertPastedImages(state, [PNG, JPG]);
    assert.ok(result);
    assert.equal(result.tr.getMeta(DEFER_HISTORY_CLOSE), true);
    assert.equal(result.slots.length, 2);
    view.dispatch(result.tr);

    const placeholders = [];
    state.doc.forEach(node => {
        if (node.type.name === "image_placeholder") placeholders.push(node.attrs.id);
    });
    assert.equal(placeholders.length, 2);
    assert.equal(result.slots[0].id, placeholders[0]);
    assert.equal(result.slots[1].id, placeholders[1]);
    assert.ok(result.slots[0].file === PNG);
    assert.ok(result.slots[1].file === JPG);
    assert.equal(shape(state.doc),
        `paragraph:Hello|ph:${placeholders[0]}|ph:${placeholders[1]}|paragraph: world|paragraph:`);
    assert.equal(state.selection.$from.parent.textContent, " world");
    assert.equal(state.selection.$from.parentOffset, 0);
    assert.ok(serializeMarkdown(state.doc).startsWith("Hello"));
});

test("insertPastedImages replaces the selected text and adds a typing paragraph at the end", async () => {
    const [{parseMarkdown}, {createEditorState}, {applyHistoryTransaction}, images, , {TextSelection}] =
        await modules();
    let state = createEditorState(parseMarkdown("Hello world"));
    const view = {get state() { return state; }, dispatch(tr) { state = applyHistoryTransaction(state, tr); }};
    view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, 2, 6)));
    const replaced = images.insertPastedImages(state, [PNG]);
    view.dispatch(replaced.tr);
    assert.equal(shape(state.doc),
        `paragraph:H|ph:${replaced.slots[0].id}|paragraph: world|paragraph:`);
    assert.equal(state.doc.textContent.includes("ello"), false);

    let tailState = createEditorState(parseMarkdown("Hello world"));
    const tailView = {get state() { return tailState; }, dispatch(tr) { tailState = applyHistoryTransaction(tailState, tr); }};
    tailView.dispatch(tailState.tr.setSelection(TextSelection.create(tailState.doc, tailState.doc.content.size - 1)));
    const tail = images.insertPastedImages(tailState, [PNG, JPG]);
    tailView.dispatch(tail.tr);
    assert.equal(shape(tailState.doc),
        `paragraph:Hello world|ph:${tail.slots[0].id}|ph:${tail.slots[1].id}|paragraph:`);
    assert.equal(tailState.selection.$from.parent.textContent, "");

    let emptyState = createEditorState(parseMarkdown(""));
    const emptyView = {get state() { return emptyState; }, dispatch(tr) { emptyState = applyHistoryTransaction(emptyState, tr); }};
    emptyView.dispatch(emptyState.tr.setSelection(TextSelection.create(emptyState.doc, 1)));
    const empty = images.insertPastedImages(emptyState, [PNG]);
    emptyView.dispatch(empty.tr);
    assert.equal(shape(emptyState.doc), `ph:${empty.slots[0].id}|paragraph:`);
});

test("pasted images complete through the existing upload lifecycle and persist in Markdown", async () => {
    const [{parseMarkdown, serializeMarkdown}, {createEditorState}, {applyHistoryTransaction}, images, commands,
        {TextSelection}, history] = await modules();
    let state = createEditorState(parseMarkdown("Hello world"));
    const view = {get state() { return state; }, dispatch(tr) { state = applyHistoryTransaction(state, tr); }};
    view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, 6)));
    const result = images.insertPastedImages(state, [PNG]);
    commands.dispatchBlockChange(view, result.tr);
    const slot = result.slots[0].id;
    commands.dispatchBlockChange(view, images.completeImage(view.state, slot, URL_A));
    assert.equal(serializeMarkdown(state.doc), `Hello\n\n![](<${URL_A}>)\n\n&#32;world`);

    assert.equal(history.undo(state, view.dispatch), true);
    assert.equal(serializeMarkdown(state.doc), "Hello world");
    assert.equal(history.redo(state, view.dispatch), true);
    assert.equal(serializeMarkdown(state.doc), `Hello\n\n![](<${URL_A}>)\n\n&#32;world`);

    // A second paste into the same editor still keeps image files separate from text.
    const second = images.insertPastedImages(state, [PNG, JPG]);
    assert.ok(second);
    assert.equal(second.slots.length, 2);
    assert.ok(second.slots[0].id !== slot);
    assert.ok(second.slots[0].id !== second.slots[1].id);
});

test("several pasted images share one upload group and undo as one operation", async () => {
    const [{parseMarkdown, serializeMarkdown}, {createEditorState}, {applyHistoryTransaction}, images, commands,
        {TextSelection}, history] = await modules();
    let state = createEditorState(parseMarkdown("Hello world"));
    const view = {get state() { return state; }, dispatch(tr) { state = applyHistoryTransaction(state, tr); }};
    view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, 6)));
    const beforeMarkdown = serializeMarkdown(state.doc);
    const beforeShape = shape(state.doc);

    const result = images.insertPastedImages(state, [PNG, JPG]);
    commands.dispatchBlockChange(view, result.tr);
    const [first, second] = result.slots.map(slot => slot.id);
    // Completions can arrive out of order and long after the 500 ms typing delay.
    commands.dispatchBlockChange(view, images.completeImage(view.state, second, URL_B));
    commands.dispatchBlockChange(view, images.completeImage(view.state, first, URL_A));

    const afterShape = shape(state.doc);
    const afterMarkdown = serializeMarkdown(state.doc);
    assert.equal(afterShape, `paragraph:Hello|image:${URL_A}|image:${URL_B}|paragraph: world|paragraph:`);
    assert.equal(afterMarkdown, `Hello\n\n![](<${URL_A}>)\n\n![](<${URL_B}>)\n\n&#32;world`);

    assert.equal(history.undo(state, view.dispatch), true);
    assert.equal(serializeMarkdown(state.doc), beforeMarkdown);
    assert.equal(shape(state.doc), `${beforeShape}|paragraph:`);
    let leftover = 0;
    state.doc.descendants(node => {
        if (node.type.name === "image_placeholder" || node.type.name === "image") leftover += 1;
    });
    assert.equal(leftover, 0);
    assert.equal(history.redo(state, view.dispatch), true);
    assert.equal(shape(state.doc), afterShape);
    assert.equal(serializeMarkdown(state.doc), afterMarkdown);
});

test("editor paste handler prioritizes clipboard images over text and leaves text paste untouched", async () => {
    const [{parseMarkdown}, {createEditorState}, {applyHistoryTransaction}, , , {TextSelection}] = await modules();
    const received = [];
    let state = createEditorState(parseMarkdown("Plain"), {
        insertImages: (view, files) => { received.push([view, files]); return true; },
    });
    const view = {get state() { return state; }, dispatch(tr) { state = applyHistoryTransaction(state, tr); }};
    const plugin = pastePlugin(state);
    const event = pasteEvent({
        items: [{kind: "file", type: "image/png", getAsFile: () => PNG}],
        getData: () => "replacement text",
    });
    assert.equal(plugin.props.handleDOMEvents.paste(view, event), true);
    assert.equal(event.prevented, true);
    assert.equal(received.length, 1);
    assert.ok(received[0][0] === view);
    assert.ok(received[0][1][0] === PNG);
    assert.equal(state.doc.textContent, "Plain");

    // Ctrl+Shift+V / Shift+Insert plain paste prefers the literal text.
    view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, state.doc.content.size - 1)));
    const plainEvent = pasteEvent({
        files: [PNG],
        getData: type => type === "text/plain" ? "**literal**" : "",
    }, {shiftKey: true});
    assert.equal(plugin.props.handleDOMEvents.paste(view, plainEvent), true);
    assert.equal(received.length, 1);
    assert.equal(state.doc.textContent, "Plain**literal**");

    // Text-only clipboard keeps the existing Markdown paste path.
    let textState = createEditorState(parseMarkdown("Plain"));
    const textPlugin = pastePlugin(textState);
    const textView = {get state() { return textState; }, dispatch(tr) { textState = applyHistoryTransaction(textState, tr); }};
    textView.dispatch(textState.tr.setSelection(TextSelection.create(textState.doc, textState.doc.content.size - 1)));
    const textEvent = pasteEvent({
        files: [{type: "text/plain"}],
        getData: type => type === "text/plain" ? "**bold**" : "",
    });
    assert.equal(textPlugin.props.handleDOMEvents.paste(textView, textEvent), true);
    assert.equal(textState.doc.firstChild.textContent, "Plainbold");
    assert.equal(textState.doc.firstChild.lastChild.marks[0].type.name, "strong");

    // Composition keeps native behavior, and image paste without an uploader falls back to text.
    const composing = pasteEvent({files: [PNG], getData: () => "x"});
    const composeView = {state, composing: true, dispatch() {}};
    assert.equal(plugin.props.handleDOMEvents.paste(composeView, composing), false);
    assert.equal(Boolean(composing.prevented), false);
    let noUploader = createEditorState(parseMarkdown("Plain"));
    const noUploaderView = {get state() { return noUploader; }, dispatch(tr) { noUploader = applyHistoryTransaction(noUploader, tr); }};
    noUploaderView.dispatch(noUploader.tr.setSelection(TextSelection.create(noUploader.doc, noUploader.doc.content.size - 1)));
    const fallback = pasteEvent({files: [PNG], getData: () => "text"});
    pastePlugin(noUploader).props.handleDOMEvents.paste(noUploaderView, fallback);
    assert.equal(noUploader.doc.textContent, "Plaintext");
});
