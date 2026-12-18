const assert = require("node:assert/strict");
const test = require("node:test");

async function setup(source = "") {
    const [{parseMarkdown, serializeMarkdown, openMarkdown}, {createEditorState, typeMarkdown, pasteMarkdown},
        {applyHistoryTransaction, historyBoundary, historyShortcut, historyShortcutPlugin, undoDepth, redoDepth},
        blocks, format, images, codeBlock, selection, commands, history, list, stateModule] = await Promise.all([
        import("../../app/editor/markdown.mjs"),
        import("../../app/editor/behavior.mjs"),
        import("../../app/editor/undo-history.mjs"),
        import("../../app/editor/blocks.mjs"),
        import("../../app/editor/format.mjs"),
        import("../../app/editor/images.mjs"),
        import("../../app/editor/code-block.mjs"),
        import("prosemirror-state"),
        import("prosemirror-commands"),
        import("prosemirror-history"),
        import("prosemirror-schema-list"),
        import("prosemirror-state"),
    ]);
    const opened = openMarkdown(source);
    let state = createEditorState(opened.doc);
    const view = {
        editable: true,
        get state() { return state; },
        dispatch(tr) { state = applyHistoryTransaction(state, tr); },
    };
    let now = Date.now();
    const api = {
        view, opened,
        get state() { return state; },
        parseMarkdown, serializeMarkdown, typeMarkdown, pasteMarkdown, blocks, format, images, codeBlock,
        selection, commands, history, list, historyBoundary,
        now: () => now,
        advance(ms) { now += ms; },
        dispatch(build, {advance = 0} = {}) {
            const tr = typeof build === "function" ? build(state) : build;
            tr.setTime(now);
            view.dispatch(tr);
            now += advance;
        },
        type(text, {step = 100} = {}) {
            for (const char of text) {
                api.dispatch(s => s.tr.insertText(char, s.selection.from), {advance: step});
            }
        },
        undo() { return history.undo(state, view.dispatch); },
        redo() { return history.redo(state, view.dispatch); },
        undoDepth() { return undoDepth(state); },
        redoDepth() { return redoDepth(state); },
        structure() { return state.doc.toJSON(); },
    };
    return api;
}

test("hotkeys detect English, Russian, Cmd and alternative redo combinations", async () => {
    const {historyShortcut} = await import("../../app/editor/undo-history.mjs");
    const base = {altKey: false, shiftKey: false};
    assert.equal(historyShortcut({...base, ctrlKey: true, key: "z", code: "KeyZ"}), "undo");
    assert.equal(historyShortcut({...base, ctrlKey: true, key: "я", code: "KeyZ", keyCode: 90}), "undo");
    assert.equal(historyShortcut({...base, ctrlKey: true, shiftKey: true, key: "z", code: "KeyZ"}), "redo");
    assert.equal(historyShortcut({...base, ctrlKey: true, shiftKey: true, key: "Я", code: "KeyZ"}), "redo");
    assert.equal(historyShortcut({...base, ctrlKey: true, key: "y", code: "KeyY"}), "redo");
    assert.equal(historyShortcut({...base, ctrlKey: true, key: "н", code: "KeyY", keyCode: 89}), "redo");
    assert.equal(historyShortcut({...base, metaKey: true, key: "z", code: "KeyZ"}), "undo");
    assert.equal(historyShortcut({...base, metaKey: true, shiftKey: true, key: "z", code: "KeyZ"}), "redo");
    assert.equal(historyShortcut({...base, metaKey: true, key: "y", code: "KeyY"}), "redo");
    assert.equal(historyShortcut({...base, ctrlKey: true, altKey: true, key: "z", code: "KeyZ"}), null);
    assert.equal(historyShortcut({...base, ctrlKey: false, key: "z", code: "KeyZ"}), null);
    assert.equal(historyShortcut({...base, ctrlKey: true, key: "z", code: "KeyZ", isComposing: true}), null);
});

test("the hotkey plugin consumes undo/redo only inside the editor and handles mobile beforeinput", async () => {
    const api = await setup();
    api.type("abc", {step: 100});
    api.advance(1000);
    const plugin = api.state.plugins.find(candidate => candidate.props.handleKeyDown) ||
        api.state.plugins.find(candidate => candidate.props.handleDOMEvents?.beforeinput);
    assert.ok(plugin);
    let prevented = false;
    let stopped = false;
    const event = {
        ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, key: "я", code: "KeyZ",
        keyCode: 90, isComposing: false, defaultPrevented: false, target: null,
        preventDefault() { prevented = true; this.defaultPrevented = true; },
        stopPropagation() { stopped = true; },
    };
    const handled = plugin.props.handleKeyDown(api.view, event);
    assert.equal(handled, true);
    assert.equal(prevented, true);
    assert.equal(api.state.doc.textContent, "");

    // An input field target must be left to the browser's native undo.
    const fieldEvent = {...event, defaultPrevented: false, target: {closest: selector => selector.includes("input") ? {} : null}};
    const fieldHandled = plugin.props.handleKeyDown(api.view, fieldEvent);
    assert.equal(fieldHandled, false);
    assert.equal(api.state.doc.textContent, "");

    // Redo through Ctrl+Shift+Z.
    const redoEvent = {...event, shiftKey: true, key: "Z", defaultPrevented: false};
    assert.equal(plugin.props.handleKeyDown(api.view, redoEvent), true);
    assert.equal(api.state.doc.textContent, "abc");

    // Mobile/system historyUndo arrives through beforeinput.
    let beforePrevented = false;
    const beforeinput = {inputType: "historyUndo", preventDefault() { beforePrevented = true; }};
    const beforePlugin = api.state.plugins.find(candidate => candidate.props.handleDOMEvents?.beforeinput);
    assert.equal(beforePlugin.props.handleDOMEvents.beforeinput(api.view, beforeinput), true);
    assert.equal(beforePrevented, true);
    assert.equal(api.state.doc.textContent, "");
    let redoBeforePrevented = false;
    const redoBeforeinput = {inputType: "historyRedo", preventDefault() { redoBeforePrevented = true; }};
    assert.equal(beforePlugin.props.handleDOMEvents.beforeinput(api.view, redoBeforeinput), true);
    assert.equal(redoBeforePrevented, true);
    assert.equal(api.state.doc.textContent, "abc");
});

test("typing groups within 500 ms, pauses split groups, and undo/redo restore text and caret", async () => {
    const api = await setup();
    api.type("hello", {step: 100});
    assert.equal(api.state.doc.textContent, "hello");
    assert.equal(api.undoDepth(), 1);
    assert.equal(api.undo(), true);
    assert.equal(api.state.doc.textContent, "");
    assert.equal(api.state.selection.from, 1);
    assert.equal(api.redo(), true);
    assert.equal(api.state.doc.textContent, "hello");
    assert.equal(api.state.selection.from, 6);

    api.advance(1000);
    api.type(" world", {step: 100});
    assert.equal(api.undoDepth(), 2);
    assert.equal(api.undo(), true);
    assert.equal(api.state.doc.textContent, "hello");
    assert.equal(api.redo(), true);
    assert.equal(api.state.doc.textContent, "hello world");
});

test("caret movement, selection changes and block changes end the current typing group", async () => {
    const api = await setup();
    api.type("ab", {step: 100});
    api.advance(50);
    api.dispatch(s => s.tr.setSelection(api.selection.TextSelection.create(s.doc, 1)));
    api.type("X", {step: 100});
    assert.equal(api.state.doc.textContent, "Xab");
    assert.equal(api.undo(), true);
    assert.equal(api.state.doc.textContent, "ab");
    assert.equal(api.state.selection.from, 1);
    assert.equal(api.undo(), true);
    assert.equal(api.state.doc.textContent, "");

    const blocks = await setup("First\n\nSecond");
    blocks.dispatch(s => s.tr.setSelection(blocks.selection.TextSelection.create(s.doc, s.doc.child(0).content.size + 1)));
    blocks.type("A", {step: 100});
    blocks.advance(50);
    blocks.dispatch(s => s.tr.setSelection(blocks.selection.TextSelection.create(s.doc, s.doc.child(0).nodeSize + 1)));
    blocks.type("B", {step: 100});
    assert.equal(blocks.state.doc.child(1).textContent, "BSecond");
    assert.equal(blocks.undo(), true);
    assert.equal(blocks.state.doc.child(0).textContent, "FirstA");
    assert.equal(blocks.state.doc.child(1).textContent, "Second");
});

test("typing to deletion starts a new group and consecutive deletions group together", async () => {
    const api = await setup();
    api.type("abc", {step: 100});
    api.advance(50);
    api.dispatch(s => s.tr.delete(s.selection.from - 1, s.selection.from), {advance: 100});
    api.dispatch(s => s.tr.delete(s.selection.from - 1, s.selection.from), {advance: 100});
    assert.equal(api.state.doc.textContent, "a");
    assert.equal(api.undo(), true);
    assert.equal(api.state.doc.textContent, "abc");
    assert.equal(api.undo(), true);
    assert.equal(api.state.doc.textContent, "");
    assert.equal(api.redo(), true);
    assert.equal(api.state.doc.textContent, "abc");
    assert.equal(api.redo(), true);
    assert.equal(api.state.doc.textContent, "a");
});

test("replacing a selection is one operation and does not merge with later typing", async () => {
    const api = await setup("hello world");
    api.dispatch(s => s.tr.setSelection(api.selection.TextSelection.create(s.doc, 7, 12)));
    api.dispatch(s => s.tr.insertText("there", 7, 12), {advance: 50});
    api.type("!", {step: 100});
    assert.equal(api.state.doc.textContent, "hello there!");
    assert.equal(api.undo(), true);
    assert.equal(api.state.doc.textContent, "hello there");
    assert.equal(api.undo(), true);
    assert.equal(api.state.doc.textContent, "hello world");
    assert.equal(api.state.selection.from, 7);
    assert.equal(api.state.selection.to, 12);
});

test("pasting a large plain-text block is one undoable operation and restores the selection", async () => {
    const api = await setup("before after");
    api.dispatch(s => s.tr.setSelection(api.selection.TextSelection.create(s.doc, 7, 7)));
    const raw = "large pasted text\nwith a second line and literal marks";
    assert.equal(api.pasteMarkdown(api.view, raw), true);
    assert.equal(api.state.doc.textContent.includes("large pasted text"), true);
    assert.equal(api.undo(), true);
    assert.equal(api.state.doc.textContent, "before after");
    assert.equal(api.state.selection.from, 7);
    assert.equal(api.redo(), true);
    assert.equal(api.state.doc.textContent.includes("large pasted text"), true);
    assert.equal(api.undoDepth() >= 1, true);
});

test("markdown auto-formatting and paste conversion undo literally without re-triggering formatting", async () => {
    const inline = await setup();
    const typeInline = char => {
        const {from, to} = inline.state.selection;
        const input = () => inline.state.tr.insertText(char, from, to);
        if (!inline.typeMarkdown(inline.view, from, to, char, input)) {
            inline.dispatch(input, {advance: 50});
        } else {
            inline.advance(50);
        }
    };
    for (const char of "**bold**") typeInline(char);
    assert.equal(inline.state.doc.firstChild.firstChild.marks[0].type.name, "strong");
    assert.equal(inline.undo(), true);
    assert.equal(inline.state.doc.firstChild.textContent, "**bold**");
    assert.equal(inline.state.doc.firstChild.firstChild.marks.length, 0);
    assert.equal(inline.undo(), true);
    assert.equal(inline.state.doc.textContent, "");
    assert.equal(inline.redo(), true);
    assert.equal(inline.state.doc.firstChild.textContent, "**bold**");
    assert.equal(inline.redo(), true);
    assert.equal(inline.state.doc.firstChild.firstChild.marks[0].type.name, "strong");

    const block = await setup();
    const typeBlock = char => {
        const {from, to} = block.state.selection;
        const input = () => block.state.tr.insertText(char, from, to);
        if (!block.typeMarkdown(block.view, from, to, char, input)) {
            block.dispatch(input, {advance: 50});
        } else {
            block.advance(50);
        }
    };
    typeBlock("#");
    typeBlock(" ");
    assert.equal(block.state.doc.firstChild.type.name, "heading");
    assert.equal(block.undo(), true);
    assert.equal(block.state.doc.firstChild.type.name, "paragraph");
    assert.equal(block.state.doc.firstChild.textContent, "# ");
    assert.equal(block.undo(), true);
    assert.equal(block.state.doc.textContent, "");
    assert.equal(block.redo(), true);
    assert.equal(block.state.doc.firstChild.textContent, "# ");
    assert.equal(block.redo(), true);
    assert.equal(block.state.doc.firstChild.type.name, "heading");

    const pasted = await setup("");
    assert.equal(pasted.pasteMarkdown(pasted.view, "# Title\n\n- **one**\n- two"), true);
    assert.equal(pasted.state.doc.firstChild.type.name, "heading");
    assert.equal(pasted.undo(), true);
    assert.equal(pasted.state.doc.firstChild.type.name, "paragraph");
    const literal = pasted.state.doc.firstChild.textBetween(0, pasted.state.doc.firstChild.content.size, "\n", node =>
        node.type.name === "hard_break" ? "\n" : "");
    assert.equal(literal, "# Title\n\n- **one**\n- two");
    assert.equal(pasted.undo(), true);
    assert.equal(pasted.state.doc.textContent, "");
    assert.equal(pasted.redo(), true);
    assert.equal(pasted.redo(), true);
    assert.equal(pasted.state.doc.child(1).type.name, "bullet_list");
});

test("formatting across blocks, removal and link changes undo/redo as single operations", async () => {
    const api = await setup("First text\n\nSecond text");
    const doc = api.state.doc;
    const endOfContent = doc.content.size - doc.lastChild.nodeSize - 2;
    api.dispatch(s => s.tr.setSelection(api.selection.TextSelection.create(s.doc, 2, endOfContent)));
    api.dispatch(s => api.format.applyFormat(s, "strong"));
    assert.equal(api.format.activeFormat(api.state, "strong"), true);
    assert.equal(api.undo(), true);
    assert.equal(api.serializeMarkdown(api.state.doc), "First text\n\nSecond text");
    assert.equal(api.redo(), true);
    assert.equal(api.format.activeFormat(api.state, "strong"), true);

    // Removing formatting keeps the text and is a single operation.
    api.advance(1000);
    api.dispatch(s => api.format.applyFormat(s, "strong"));
    assert.equal(api.format.activeFormat(api.state, "strong"), false);
    assert.equal(api.undo(), true);
    assert.equal(api.format.activeFormat(api.state, "strong"), true);

    const links = await setup("First text\n\nSecond text");
    const linkDoc = links.state.doc;
    const linkEnd = linkDoc.content.size - linkDoc.lastChild.nodeSize - 2;
    links.dispatch(s => s.tr.setSelection(links.selection.TextSelection.create(s.doc, 2, linkEnd)));
    links.dispatch(s => links.format.applyFormat(s, "link", "https://example.test/a"));
    assert.match(links.serializeMarkdown(links.state.doc), /\[irst text\]\(<https:\/\/example\.test\/a>\)/);
    links.advance(1000);
    links.dispatch(s => links.format.applyFormat(s, "link", "https://example.test/b"));
    assert.match(links.serializeMarkdown(links.state.doc), /example\.test\/b/);
    assert.equal(links.undo(), true);
    assert.match(links.serializeMarkdown(links.state.doc), /example\.test\/a/);
    assert.equal(links.redo(), true);
    assert.match(links.serializeMarkdown(links.state.doc), /example\.test\/b/);

    links.advance(1000);
    links.dispatch(s => links.format.applyFormat(s, "link", ""));
    assert.doesNotMatch(links.serializeMarkdown(links.state.doc), /https:\/\/example\.test/);
    assert.equal(links.undo(), true);
    assert.match(links.serializeMarkdown(links.state.doc), /example\.test\/b/);
});

test("block creation, type changes and multi-block deletion undo/redo with attributes and order", async () => {
    const api = await setup("First\n\nLast");
    for (const kind of ["heading-2", "quote", "bullet-list", "divider"]) {
        api.advance(1000);
        api.blocks.dispatchBlockChange(api.view, api.blocks.insertBlock(api.state, 0, kind));
    }
    const created = api.structure();
    assert.deepEqual(api.state.doc.content.content.map(node => node.type.name),
        ["paragraph", "horizontal_rule", "bullet_list", "blockquote", "heading", "paragraph", "paragraph"]);
    assert.equal(api.undo(), true);
    assert.equal(api.state.doc.child(1).type.name, "bullet_list");
    assert.equal(api.undo(), true);
    assert.equal(api.state.doc.child(1).type.name, "blockquote");
    assert.equal(api.undo(), true);
    assert.equal(api.state.doc.child(1).type.name, "heading");
    assert.equal(api.state.doc.child(1).attrs.level, 2);
    assert.equal(api.undo(), true);
    assert.deepEqual(api.structure(), (await setup("First\n\nLast")).structure());
    api.redo();
    api.redo();
    api.redo();
    api.redo();
    assert.deepEqual(api.structure(), created);

    // Change a block type: heading level change is one history operation.
    api.advance(1000);
    const headingIndex = api.state.doc.content.content.findIndex(node => node.type.name === "heading");
    let headingPos = 0;
    for (let index = 0; index < headingIndex; index += 1) headingPos += api.state.doc.child(index).nodeSize;
    const heading = api.state.doc.child(headingIndex);
    api.dispatch(s => s.tr.setNodeMarkup(headingPos, undefined, {...heading.attrs, level: 3}));
    assert.equal(api.state.doc.child(headingIndex).attrs.level, 3);
    assert.equal(api.undo(), true);
    assert.equal(api.state.doc.child(headingIndex).attrs.level, 2);
    assert.equal(api.redo(), true);
    assert.equal(api.state.doc.child(headingIndex).attrs.level, 3);

    // Delete several selected blocks at once.
    api.advance(1000);
    const start = api.state.doc.resolve(0).posAtIndex(1);
    const end = api.state.doc.resolve(0).posAtIndex(3);
    const beforeDelete = api.structure();
    api.dispatch(s => s.tr.delete(start, end));
    assert.ok(api.state.doc.childCount < beforeDelete.content.length);
    assert.equal(api.undo(), true);
    assert.deepEqual(api.structure(), beforeDelete);
    assert.equal(api.redo(), true);
    assert.equal(api.undo(), true);
});

test("drag reorder and list indentation are single undoable operations", async () => {
    const api = await setup('# Title\n\n![alt](/image.png "caption")\n\n> **Quote**\n\n- one\n- *two*');
    const original = api.state.doc;
    api.blocks.dispatchBlockChange(api.view, api.blocks.moveBlock(api.state, 0, 4));
    const moved = api.structure();
    assert.equal(api.state.doc.child(3).type.name, "heading");
    assert.equal(api.undo(), true);
    assert.ok(api.state.doc.child(0).eq(original.firstChild));
    assert.equal(api.redo(), true);
    assert.deepEqual(api.structure(), moved);

    const list = await setup("- one\n- two");
    // Select the second list item and indent it with the list command.
    const itemPos = list.state.doc.resolve(0).posAtIndex(0) + 1 + list.state.doc.child(0).child(0).nodeSize + 1;
    list.dispatch(s => s.tr.setSelection(list.selection.TextSelection.create(s.doc, itemPos + 1)));
    const canSink = list.list.sinkListItem(list.state.doc.type.schema.nodes.list_item)(list.state, tr => list.view.dispatch(tr), list.view);
    assert.equal(canSink, true);
    assert.equal(list.state.doc.child(0).childCount, 1, "second item nested into first");
    assert.equal(list.undo(), true);
    assert.equal(list.state.doc.child(0).childCount, 2);
    assert.equal(list.redo(), true);
    assert.equal(list.state.doc.child(0).childCount, 1);
});

test("image add merges upload completion into one operation; delete and redo restore the stored URL", async () => {
    const api = await setup("First\n\nLast");
    const url = "/media/images/d9319466-1857-4b79-860b-255c40dde03a";
    api.blocks.dispatchBlockChange(api.view, api.blocks.insertBlock(api.state, 0, "image"));
    const slot = api.state.doc.child(1).attrs.id;
    assert.equal(api.state.doc.child(1).type.name, "image_placeholder");
    // Simulate a slow upload: the merge must not depend on wall-clock delay.
    api.advance(10_000);
    const completion = api.images.completeImage(api.state, slot, url);
    assert.ok(completion);
    api.blocks.dispatchBlockChange(api.view, completion);
    assert.equal(api.state.doc.child(1).firstChild.type.name, "image");
    assert.equal(api.state.doc.child(1).firstChild.attrs.src, url);
    assert.equal(api.undo(), true);
    assert.equal(api.state.doc.childCount, 3);
    assert.equal(api.state.doc.textContent, "FirstLast");
    assert.equal(api.redo(), true);
    assert.equal(api.state.doc.child(1).firstChild.attrs.src, url);

    // Deleting the image restores it with URL/attributes intact on undo.
    const imagePos = api.state.doc.resolve(0).posAtIndex(1);
    api.dispatch(s => s.tr.setSelection(api.selection.NodeSelection.create(s.doc, imagePos + 1)));
    assert.equal(api.images.deleteImageBlock(api.state, api.view.dispatch), true);
    assert.equal(api.state.doc.textContent, "FirstLast");
    assert.equal(api.undo(), true);
    assert.equal(api.state.doc.child(1).firstChild.attrs.src, url);
    assert.equal(api.redo(), true);
    assert.equal(api.state.doc.textContent, "FirstLast");
    assert.equal(api.state.doc.content.content.some(node => node.firstChild?.type?.name === "image"), false);
});

test("cancelling an unfinished image upload removes the placeholder and late results are rejected", async () => {
    const api = await setup("First");
    const url = "/media/images/d9319466-1857-4b79-860b-255c40dde03a";
    api.blocks.dispatchBlockChange(api.view, api.blocks.insertBlock(api.state, 0, "image"));
    const slot = api.state.doc.child(1).attrs.id;
    assert.equal(api.state.doc.child(1).type.name, "image_placeholder");
    assert.equal(api.undo(), true);
    assert.equal(api.state.doc.childCount, 2);
    assert.equal(api.state.doc.childCount, 2);
    assert.equal(api.images.completeImage(api.state, slot, url), null);
    assert.equal(api.state.doc.textContent, "First");
    assert.equal(api.redo(), true);
    assert.equal(api.state.doc.child(1).type.name, "image_placeholder");
});

test("code blocks group code input, preserve newlines/tabs and undo language/collapse/delete settings", async () => {
    const api = await setup("Intro");
    api.blocks.dispatchBlockChange(api.view, api.blocks.insertBlock(api.state, 0, "code"));
    const codeIndex = api.state.doc.content.content.findIndex(node => node.type.name === "code_block");
    assert.ok(codeIndex >= 0);
    let pos = 0;
    for (let index = 0; index < codeIndex; index += 1) pos += api.state.doc.child(index).nodeSize;
    const inside = pos + 1;
    // Simulate CodeMirror's incremental sync for multiline code with tabs.
    const code = "def hello():\n\tprint(\"hi\")\n\n\treturn 1";
    let current = "";
    for (const char of code) {
        const patch = api.codeBlock.minimalTextPatch(current, current + char);
        current += char;
        api.dispatch(s => {
            const tr = s.tr;
            const from = pos + 1 + patch.from;
            const to = pos + 1 + patch.to;
            if (patch.insert) tr.replaceWith(from, to, s.schema.text(patch.insert));
            else tr.delete(from, to);
            return tr;
        }, {advance: 100});
    }
    assert.equal(api.state.doc.child(codeIndex).textContent, code);
    assert.equal(api.state.doc.child(codeIndex).attrs.params, "");
    assert.equal(api.undo(), true);
    assert.equal(api.state.doc.child(codeIndex).textContent, "");
    assert.equal(api.state.doc.child(codeIndex).type.name, "code_block");
    assert.equal(api.redo(), true);
    assert.equal(api.state.doc.child(codeIndex).textContent, code);

    api.advance(1000);
    api.blocks.dispatchBlockChange(api.view, api.state.tr.setNodeMarkup(pos, undefined,
        {...api.state.doc.child(codeIndex).attrs, params: "python"}));
    assert.equal(api.state.doc.child(codeIndex).attrs.params, "python");
    assert.equal(api.undo(), true);
    assert.equal(api.state.doc.child(codeIndex).attrs.params, "");
    assert.equal(api.redo(), true);
    assert.equal(api.state.doc.child(codeIndex).attrs.params, "python");

    api.advance(1000);
    api.blocks.dispatchBlockChange(api.view, api.state.tr.setNodeMarkup(pos, undefined,
        {...api.state.doc.child(codeIndex).attrs, collapse: false}));
    assert.equal(api.state.doc.child(codeIndex).attrs.collapse, false);
    assert.equal(api.undo(), true);
    assert.equal(api.state.doc.child(codeIndex).attrs.collapse, true);
    assert.equal(api.redo(), true);
    assert.equal(api.state.doc.child(codeIndex).attrs.collapse, false);

    api.advance(1000);
    api.dispatch(s => s.tr.delete(pos, pos + s.doc.child(codeIndex).nodeSize));
    assert.equal(api.state.doc.textContent, "Intro");
    assert.equal(api.undo(), true);
    const restored = api.state.doc.child(codeIndex);
    assert.equal(restored.type.name, "code_block");
    assert.equal(restored.textContent, code);
    assert.equal(restored.attrs.params, "python");
    assert.equal(restored.attrs.collapse, false);
    assert.equal(api.redo(), true);
    assert.equal(api.state.doc.textContent, "Intro");
});

test("text and code block edits can be undone and redone in a mixed sequence", async () => {
    const api = await setup("");
    for (const char of "Plan") api.dispatch(s => s.tr.insertText(char, s.selection.from), {advance: 50});
    api.advance(1000);
    api.blocks.dispatchBlockChange(api.view, api.blocks.insertBlock(api.state, 0, "heading-1"));
    api.type("Title", {step: 50});
    api.advance(1000);
    api.blocks.dispatchBlockChange(api.view, api.blocks.insertBlock(api.state, 1, "bullet-list"));
    api.type("item", {step: 50});
    api.advance(1000);
    api.blocks.dispatchBlockChange(api.view, api.blocks.insertBlock(api.state, 2, "code"));
    const codePos = (() => {
        let at = 0;
        api.state.doc.forEach((node, offset, index) => {
            if (node.type.name === "code_block") at = offset + 1;
        });
        return at;
    })();
    api.dispatch(s => s.tr.insertText("x = 1", codePos), {advance: 50});
    const finalDoc = api.structure();
    assert.deepEqual(api.state.doc.content.content.map(node => node.type.name),
        ["paragraph", "heading", "bullet_list", "code_block", "paragraph"]);
    let undone = 0;
    while (api.undo()) undone += 1;
    assert.ok(undone >= 5);
    assert.equal(api.state.doc.textContent, "");
    let redone = 0;
    while (api.redo()) redone += 1;
    assert.equal(redone, undone);
    assert.deepEqual(api.structure(), finalDoc);
});

test("new edits after undo clear redo; alternating undo/redo does not create new operations", async () => {
    const api = await setup("");
    api.type("alpha", {step: 50});
    api.advance(1000);
    api.type(" beta", {step: 50});
    assert.equal(api.undo(), true);
    assert.equal(api.state.doc.textContent, "alpha");
    assert.equal(api.redoDepth(), 1);
    api.advance(1000);
    api.type(" gamma", {step: 50});
    assert.equal(api.state.doc.textContent, "alpha gamma");
    assert.equal(api.redoDepth(), 0);
    assert.equal(api.redo(), false);

    for (let index = 0; index < 4; index += 1) {
        assert.equal(api.undo(), index < 2);
    }
    assert.equal(api.state.doc.textContent, "");
    assert.equal(api.redo(), true);
    assert.equal(api.state.doc.textContent, "alpha");
    assert.equal(api.redo(), true);
    assert.equal(api.state.doc.textContent, "alpha gamma");
    assert.equal(api.redo(), false);
    assert.equal(api.undoDepth(), 2);
});

test("selection changes and service transactions do not add history or clear redo", async () => {
    const api = await setup("One\n\nTwo");
    api.dispatch(s => s.tr.setSelection(api.selection.TextSelection.create(s.doc, 4)));
    api.type("!", {step: 50});
    api.advance(1000);
    api.undo();
    assert.equal(api.redoDepth(), 1);
    const beforeDepth = api.undoDepth();
    // Selection movement.
    api.dispatch(s => s.tr.setSelection(api.selection.TextSelection.create(s.doc, 1)));
    // Service metadata update (AI result highlight / panel state).
    api.dispatch(s => s.tr.setMeta("ai-edit-result", {from: 1, to: 2}));
    // Selection focus inside a block performed as a non-history service change.
    api.dispatch(s => s.tr.setSelection(api.selection.TextSelection.create(s.doc, 1)).setMeta("addToHistory", false));
    assert.equal(api.undoDepth(), beforeDepth);
    assert.equal(api.redoDepth(), 1);
    assert.equal(api.redo(), true);
    assert.equal(api.state.doc.firstChild.textContent, "One!");
});

test("clearing all content keeps one service placeholder through undo and redo", async () => {
    const api = await setup();
    api.type("Hi", {step: 50});
    api.advance(1000);
    const state = api.state;
    api.dispatch(s => s.tr.setSelection(api.selection.TextSelection.create(s.doc, 1, 3)));
    api.dispatch(s => s.tr.delete(1, 3));
    assert.equal(api.state.doc.childCount, 1);
    assert.equal(api.state.doc.firstChild.type.name, "paragraph");
    assert.equal(api.state.doc.firstChild.childCount, 0);
    assert.equal(api.undo(), true);
    assert.equal(api.state.doc.firstChild.textContent, "Hi");
    assert.equal(api.state.doc.childCount, 2);
    assert.equal(api.redo(), true);
    assert.equal(api.state.doc.childCount, 1);
    assert.equal(api.state.doc.firstChild.childCount, 0);
});

test("Enter splits and Backspace joins blocks as single operations", async () => {
    const split = await setup("First");
    split.dispatch(s => s.tr.setSelection(split.selection.TextSelection.create(s.doc, 4)));
    split.advance(1000);
    assert.equal(split.commands.splitBlock(split.state, split.view.dispatch), true);
    assert.equal(split.state.doc.firstChild.textContent, "Fir");
    assert.equal(split.state.doc.child(1).textContent, "st");
    assert.equal(split.undo(), true);
    assert.equal(split.state.doc.child(0).textContent, "First");
    assert.equal(split.redo(), true);
    assert.equal(split.state.doc.child(1).textContent, "st");

    const join = await setup("One\n\nTwo");
    const secondStart = join.state.doc.child(0).nodeSize + 1;
    join.dispatch(s => s.tr.setSelection(join.selection.TextSelection.create(s.doc, secondStart)));
    join.advance(1000);
    assert.equal(join.commands.joinBackward(join.state, join.view.dispatch), true);
    assert.equal(join.state.doc.firstChild.textContent, "OneTwo");
    assert.equal(join.undo(), true);
    assert.equal(join.state.doc.firstChild.textContent, "One");
    assert.equal(join.state.doc.child(1).textContent, "Two");
    assert.equal(join.redo(), true);
    assert.equal(join.state.doc.firstChild.textContent, "OneTwo");
});

test("code block deletions group and undo/redo independently of the body history", async () => {
    const api = await setup("Body");
    api.blocks.dispatchBlockChange(api.view, api.blocks.insertBlock(api.state, 0, "code"));
    let codeIndex = api.state.doc.content.content.findIndex(node => node.type.name === "code_block");
    let codePos = 0;
    for (let index = 0; index < codeIndex; index += 1) codePos += api.state.doc.child(index).nodeSize;
    api.advance(1000);
    api.dispatch(s => s.tr.insertText("abc", codePos + 1));
    api.advance(1000);
    const end = codePos + 1 + 3;
    api.dispatch(s => s.tr.delete(end - 1, end), {advance: 100});
    const nextSelection = api.state.selection;
    api.dispatch(s => s.tr.delete(end - 2, end - 1), {advance: 100});
    assert.equal(api.state.doc.child(codeIndex).textContent, "a");
    assert.equal(api.undo(), true);
    assert.equal(api.state.doc.child(codeIndex).textContent, "abc");
    assert.equal(api.undo(), true);
    assert.equal(api.state.doc.child(codeIndex).textContent, "");
    assert.equal(api.redo(), true);
    assert.equal(api.state.doc.child(codeIndex).textContent, "abc");
    assert.ok(nextSelection);
});

test("history keeps the latest 100 logical operations available", async () => {
    const api = await setup("");
    for (let index = 0; index < 100; index += 1) {
        api.dispatch(s => s.tr.insertText(String.fromCharCode(65 + (index % 26)), s.selection.from), {advance: 1000});
    }
    assert.equal(api.undoDepth(), 100);
    for (let index = 0; index < 100; index += 1) assert.equal(api.undo(), true, `undo ${index}`);
    assert.equal(api.state.doc.textContent, "");
    assert.equal(api.undo(), false);

    const capped = await setup("");
    for (let index = 0; index < 105; index += 1) {
        capped.dispatch(s => s.tr.insertText(String.fromCharCode(33 + index), s.selection.from), {advance: 1000});
    }
    assert.equal(capped.undoDepth(), 100);
    for (let index = 0; index < 100; index += 1) assert.equal(capped.undo(), true, `capped undo ${index}`);
    assert.equal(capped.state.doc.textContent, "!\"#$%");
    assert.equal(capped.undo(), false);

    // Trimming at the cap must not lose the typing/deletion grouping state.
    const trimGrouping = await setup("");
    for (let index = 0; index < 100; index += 1) {
        trimGrouping.dispatch(s => s.tr.insertText("x", s.selection.from), {advance: 1000});
    }
    assert.equal(trimGrouping.undoDepth(), 100);
    trimGrouping.dispatch(s => s.tr.insertText("A", s.selection.from), {advance: 50});
    trimGrouping.dispatch(s => s.tr.delete(s.selection.from - 1, s.selection.from), {advance: 50});
    assert.equal(trimGrouping.state.doc.textContent.length, 100);
    assert.equal(trimGrouping.undo(), true);
    assert.equal(trimGrouping.state.doc.textContent.length, 101);
    assert.equal(trimGrouping.state.doc.textContent.endsWith("xA"), true);
    assert.equal(trimGrouping.undo(), true);
    assert.equal(trimGrouping.state.doc.textContent.length, 100);
    assert.equal(trimGrouping.state.doc.textContent.endsWith("x"), true);

    // The 101st event being an image placeholder keeps its pending upload.
    const trimImage = await setup("Intro");
    for (let index = 0; index < 100; index += 1) {
        trimImage.dispatch(s => s.tr.insertText("x", s.selection.from), {advance: 1000});
    }
    trimImage.blocks.dispatchBlockChange(trimImage.view, trimImage.blocks.insertBlock(trimImage.state, 0, "image"));
    const trimSlot = trimImage.state.doc.child(1).attrs.id;
    trimImage.advance(10_000);
    trimImage.blocks.dispatchBlockChange(trimImage.view,
        trimImage.images.completeImage(trimImage.state, trimSlot, "/media/images/d9319466-1857-4b79-860b-255c40dde03a"));
    assert.equal(trimImage.state.doc.child(1).firstChild.type.name, "image");
    assert.equal(trimImage.undo(), true);
    assert.equal(trimImage.state.doc.content.content.some(node => node.type.name === "image_placeholder" ||
        node.firstChild?.type?.name === "image"), false);
    assert.equal(trimImage.state.doc.textContent.includes("Intro"), true);
});

test("boundaries and service changes during image upload keep the pending merge", async () => {
    const api = await setup("First");
    const url = "/media/images/d9319466-1857-4b79-860b-255c40dde03a";
    api.blocks.dispatchBlockChange(api.view, api.blocks.insertBlock(api.state, 0, "image"));
    const slot = api.state.doc.child(1).attrs.id;
    api.dispatch(s => api.historyBoundary(s));
    api.advance(10_000);
    api.blocks.dispatchBlockChange(api.view, api.images.completeImage(api.state, slot, url));
    assert.equal(api.state.doc.child(1).firstChild.type.name, "image");
    assert.equal(api.undo(), true);
    assert.equal(api.state.doc.content.content.some(node => node.type.name === "image_placeholder" ||
        node.firstChild?.type?.name === "image"), false);
    assert.equal(api.state.doc.textContent, "First");
    assert.equal(api.redo(), true);
    assert.equal(api.state.doc.child(1).firstChild.attrs.src, url);

    const service = await setup("First");
    service.blocks.dispatchBlockChange(service.view, service.blocks.insertBlock(service.state, 0, "image"));
    const serviceSlot = service.state.doc.child(1).attrs.id;
    service.dispatch(s => s.tr.insert(s.doc.content.size, s.schema.nodes.paragraph.create())
        .setMeta("addToHistory", false));
    service.advance(10_000);
    service.blocks.dispatchBlockChange(service.view, service.images.completeImage(service.state, serviceSlot, url));
    assert.equal(service.state.doc.child(1).firstChild.type.name, "image");
    assert.equal(service.undo(), true);
    assert.equal(service.state.doc.content.content.some(node => node.type.name === "image_placeholder" ||
        node.firstChild?.type?.name === "image"), false);
    assert.equal(service.state.doc.textContent.includes("First"), true);
    assert.equal(service.undoDepth() >= 0, true);
});

test("composition transactions stay one undo group even across the 500 ms window", async () => {
    const api = await setup("");
    api.dispatch(s => s.tr.insertText("か", s.selection.from).setMeta("composition", 7), {advance: 900});
    api.dispatch(s => s.tr.insertText("な", s.selection.from).setMeta("composition", 7), {advance: 100});
    api.dispatch(s => s.tr.insertText("a", s.selection.from), {advance: 50});
    assert.equal(api.state.doc.textContent, "かなa");
    assert.equal(api.undo(), true);
    assert.equal(api.state.doc.textContent, "かな");
    assert.equal(api.undo(), true);
    assert.equal(api.state.doc.textContent, "");
    assert.equal(api.redo(), true);
    assert.equal(api.state.doc.textContent, "かな");
    assert.equal(api.redo(), true);
    assert.equal(api.state.doc.textContent, "かなa");
});
