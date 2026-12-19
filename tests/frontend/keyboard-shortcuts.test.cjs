const assert = require("node:assert/strict");
const test = require("node:test");

function keyEvent(overrides = {}) {
    return {
        type: "keydown",
        ctrlKey: false, metaKey: false, altKey: false, shiftKey: false,
        isComposing: false, repeat: false, defaultPrevented: false,
        key: "", code: "",
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() { this.propagationStopped = true; },
        ...overrides,
    };
}

async function setup(source) {
    const [{parseMarkdown, serializeMarkdown}, {createEditorState}, {applyHistoryTransaction},
        commands, format, selection, history] = await Promise.all([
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

test("shortcut matcher handles English/Russian layouts, macOS modifiers and rejects invalid chords", async () => {
    const {matchShortcut, shortcutLabel, isMacPlatform} = await import("../../app/editor/shortcuts.mjs");
    const match = (event, mac = false) => matchShortcut(keyEvent(event), {mac});

    assert.equal(match({ctrlKey: true, code: "KeyB", key: "и"}), "bold");
    assert.equal(match({ctrlKey: true, code: "KeyI", key: "ш"}), "italic");
    assert.equal(match({ctrlKey: true, code: "KeyU", key: "г"}), "underline");
    assert.equal(match({ctrlKey: true, shiftKey: true, code: "KeyS", key: "ы"}), "strikethrough");
    assert.equal(match({ctrlKey: true, code: "KeyK", key: "л"}), "link");
    assert.equal(match({ctrlKey: true, code: "KeyZ", key: "я"}), "undo");
    assert.equal(match({ctrlKey: true, shiftKey: true, code: "KeyZ", key: "Я"}), "redo");
    assert.equal(match({ctrlKey: true, code: "KeyY", key: "н"}), "redo");
    assert.equal(match({ctrlKey: true, altKey: true, code: "Digit0", key: "0"}), "paragraph");
    for (const level of [1, 2, 3, 4]) {
        assert.equal(match({ctrlKey: true, altKey: true, code: `Digit${level}`, key: String(level)}), `heading-${level}`);
    }
    assert.equal(match({ctrlKey: true, shiftKey: true, code: "Digit7", key: "?"}), "numbered-list");
    assert.equal(match({ctrlKey: true, shiftKey: true, code: "Digit8", key: "*"}), "bulleted-list");
    assert.equal(match({ctrlKey: true, altKey: true, code: "KeyC", key: "с"}), "code-block");
    assert.equal(match({altKey: true, code: "KeyI", key: "ш"}), "ai");
    assert.equal(match({ctrlKey: true, code: "KeyI", key: "i"}), "italic", "macOS uses Cmd, not Ctrl");

    // macOS: Cmd replaces Ctrl, Option replaces Alt, Control+L opens AI.
    assert.equal(match({metaKey: true, code: "KeyB", key: "b"}, true), "bold");
    assert.equal(match({metaKey: true, shiftKey: true, code: "KeyS", key: "s"}, true), "strikethrough");
    assert.equal(match({metaKey: true, altKey: true, code: "Digit2", key: "2"}, true), "heading-2");
    assert.equal(match({metaKey: true, altKey: true, code: "KeyC", key: "c"}, true), "code-block");
    assert.equal(match({ctrlKey: true, code: "KeyL", key: "l"}, true), "ai");
    assert.equal(match({altKey: true, code: "KeyI", key: "i"}, true), null, "Alt+I is Windows/Linux only");
    assert.equal(match({ctrlKey: true, code: "KeyL", key: "l"}, false), null, "Control+L is macOS only on the web");

    // Extra modifiers, wrong modifiers, composition and both-modifier chords are rejected.
    assert.equal(match({ctrlKey: true, shiftKey: true, code: "KeyB", key: "B"}), null);
    assert.equal(match({ctrlKey: true, altKey: true, shiftKey: true, code: "KeyC", key: "C"}), null);
    assert.equal(match({metaKey: true, code: "KeyB", key: "b"}), null);
    assert.equal(match({ctrlKey: true, code: "KeyB", key: "b", isComposing: true}), null);
    assert.equal(match({ctrlKey: true, code: "KeyB", key: "b", keyCode: 229}), null);
    assert.equal(match({ctrlKey: true, code: "KeyV", key: "v"}), null, "native paste is untouched");
    assert.equal(match({ctrlKey: true, code: "KeyA", key: "a"}), null, "native select-all is untouched");

    assert.equal(isMacPlatform({navigator: {platform: "MacIntel"}}), true);
    assert.equal(isMacPlatform({navigator: {platform: "Win32"}}), false);
    assert.equal(shortcutLabel("bold", {mac: false}), "Ctrl+B");
    assert.equal(shortcutLabel("bold", {mac: true}), "Cmd+B");
    assert.equal(shortcutLabel("heading-2", {mac: true}), "Cmd+Option+2");
    assert.equal(shortcutLabel("ai", {mac: false}), "Alt+I");
    assert.equal(shortcutLabel("ai", {mac: true}), "Control+L");
});

test("plain paste modifier is Mod+Shift+V only", async () => {
    const {isPlainPasteShortcut} = await import("../../app/editor/shortcuts.mjs");
    assert.equal(isPlainPasteShortcut(keyEvent({ctrlKey: true, shiftKey: true, code: "KeyV", key: "v"})), true);
    assert.equal(isPlainPasteShortcut(keyEvent({metaKey: true, shiftKey: true, code: "KeyV", key: "v"}), {mac: true}), true);
    assert.equal(isPlainPasteShortcut(keyEvent({ctrlKey: true, shiftKey: true, code: "KeyV", key: "v"}), {mac: true}), false);
    assert.equal(isPlainPasteShortcut(keyEvent({ctrlKey: true, code: "KeyV", key: "v"})), false);
    assert.equal(isPlainPasteShortcut(keyEvent({ctrlKey: true, shiftKey: true, altKey: true, code: "KeyV", key: "v"})), false);
    assert.equal(isPlainPasteShortcut(keyEvent({ctrlKey: true, shiftKey: true, code: "KeyV", key: "v", repeat: true})), false);
});

test("shortcut handlers call the same formatting commands and omit AI when disabled", async () => {
    const {createShortcutHandlers} = await import("../../app/editor/shortcuts.mjs");
    const calls = [];
    const formatting = {
        mark: (kind, options) => calls.push(["mark", kind, options]),
        style: (style, options) => calls.push(["style", style, options]),
        list: kind => calls.push(["list", kind]),
        codeBlock: () => calls.push(["code"]),
        link: () => calls.push(["link"]),
    };
    const handlers = createShortcutHandlers({formatting, ai: () => calls.push(["ai"])});
    for (const action of ["bold", "italic", "underline", "strikethrough", "link", "paragraph",
        "heading-1", "heading-2", "heading-3", "heading-4", "numbered-list", "bulleted-list",
        "code-block", "ai"]) {
        handlers[action]();
    }
    assert.deepEqual(calls, [
        ["mark", "strong", {silent: true}],
        ["mark", "em", {silent: true}],
        ["mark", "underline", {silent: true}],
        ["mark", "strike", {silent: true}],
        ["link"],
        ["style", "paragraph", {silent: true}],
        ["style", "h1", {silent: true}],
        ["style", "h2", {silent: true}],
        ["style", "h3", {silent: true}],
        ["style", "h4", {silent: true}],
        ["list", "ordered"],
        ["list", "bullet"],
        ["code"],
        ["ai"],
    ]);
    const disabled = createShortcutHandlers({formatting});
    assert.equal("ai" in disabled, false);
});

test("tooltips include OS-specific shortcuts for formatting and Ask AI", async () => {
    const {applyShortcutTooltips} = await import("../../app/editor/shortcuts.mjs");
    function pageFor(platform, aiEnabled = true) {
        const titles = new Map();
        const element = name => ({setAttribute(key, value) { titles.set(`${name}:${key}`, value); }});
        return {
            titles,
            defaultView: {navigator: {platform}},
            querySelector(selector) {
                const mark = /data-mark="([^"]+)"/.exec(selector)?.[1];
                return mark ? element(mark) : null;
            },
            getElementById(id) { return id === "editor-ai" && aiEnabled ? element(id) : null; },
        };
    }
    const windows = pageFor("Win32");
    applyShortcutTooltips(windows, {aiEnabled: true});
    assert.equal(windows.titles.get("strong:title"), "Bold (Ctrl+B)");
    assert.equal(windows.titles.get("em:title"), "Italic (Ctrl+I)");
    assert.equal(windows.titles.get("underline:title"), "Underline (Ctrl+U)");
    assert.equal(windows.titles.get("link:title"), "Link (Ctrl+K)");
    assert.equal(windows.titles.get("editor-ai:title"), "Ask AI (Alt+I)");

    const mac = pageFor("MacIntel");
    applyShortcutTooltips(mac, {aiEnabled: true});
    assert.equal(mac.titles.get("strong:title"), "Bold (Cmd+B)");
    assert.equal(mac.titles.get("link:title"), "Link (Cmd+K)");
    assert.equal(mac.titles.get("editor-ai:title"), "Ask AI (Control+L)");

    const disabled = pageFor("Win32");
    applyShortcutTooltips(disabled, {aiEnabled: false});
    assert.equal(disabled.titles.has("editor-ai:title"), false);
    assert.equal(disabled.titles.get("strong:title"), "Bold (Ctrl+B)");
});

test("document shortcut listener respects editor context, availability, repeat and single registration", async () => {
    const {mountEditorShortcuts} = await import("../../app/editor/shortcuts.mjs");
    const listeners = [];
    const page = {
        defaultView: {navigator: {platform: "Win32"}},
        addEventListener(type, callback) { if (type === "keydown") listeners.push(callback); },
        removeEventListener(type, callback) {
            const index = listeners.indexOf(callback);
            if (index >= 0) listeners.splice(index, 1);
        },
    };
    const editorNode = {closest: () => null};
    const blockedNode = {closest: selector => selector.includes("input") ? {} : null};
    const outside = {closest: () => null};
    const panelNode = {closest: () => null};
    const view = {
        dom: {contains(node) { return node === editorNode || node === blockedNode || node === outside; }},
        editable: true,
        composing: false,
    };
    const calls = [];
    const handlers = {
        bold: () => calls.push("bold"),
        link: () => calls.push("link"),
        ai: () => calls.push("ai"),
    };
    const dockPanel = {contains: node => node === panelNode};
    const first = mountEditorShortcuts({view, page, handlers, panel: dockPanel});
    // Re-mounting replaces the previous handler instead of doubling it.
    const second = mountEditorShortcuts({view, page, handlers, panel: dockPanel});
    assert.equal(listeners.length, 1);

    const fire = event => { for (const listener of [...listeners]) listener(event); };

    const bold = keyEvent({ctrlKey: true, code: "KeyB", key: "и", target: editorNode});
    fire(bold);
    assert.deepEqual(calls, ["bold"]);
    assert.equal(bold.defaultPrevented, true);
    assert.equal(bold.propagationStopped, true);

    const repeat = keyEvent({ctrlKey: true, code: "KeyB", key: "b", target: editorNode, repeat: true});
    fire(repeat);
    assert.deepEqual(calls, ["bold"]);
    assert.equal(repeat.defaultPrevented, true, "repeat is consumed without toggling again");

    const composing = keyEvent({ctrlKey: true, code: "KeyB", key: "b", target: editorNode, isComposing: true});
    fire(composing);
    assert.deepEqual(calls, ["bold"]);
    assert.equal(composing.defaultPrevented, false);

    const blocked = keyEvent({ctrlKey: true, code: "KeyB", key: "b", target: blockedNode});
    fire(blocked);
    assert.deepEqual(calls, ["bold"]);
    assert.equal(blocked.defaultPrevented, false);

    const outsideView = {dom: {contains: () => false}, editable: true, composing: false};
    const outsideListener = [];
    const outsidePage = {addEventListener: (type, cb) => { if (type === "keydown") outsideListener.push(cb); }};
    const outsideCalls = [];
    mountEditorShortcuts({view: outsideView, page: outsidePage,
        handlers: {bold: () => outsideCalls.push("bold"), ai: () => outsideCalls.push("ai")}});
    outsideListener[0](keyEvent({ctrlKey: true, code: "KeyB", key: "b", target: outside}));
    outsideListener[0](keyEvent({altKey: true, code: "KeyI", key: "i", target: outside}));
    assert.deepEqual(outsideCalls, []);

    // AI shortcut works from the editor and from an open panel, but not in unrelated fields.
    const aiEditor = keyEvent({altKey: true, code: "KeyI", key: "i", target: editorNode});
    fire(aiEditor);
    assert.equal(aiEditor.defaultPrevented, true);
    const aiPanel = keyEvent({altKey: true, code: "KeyI", key: "i", target: panelNode});
    fire(aiPanel);
    assert.equal(aiPanel.defaultPrevented, true);
    assert.deepEqual(calls, ["bold", "ai", "ai"]);
    const aiRepeat = keyEvent({altKey: true, code: "KeyI", key: "i", target: editorNode, repeat: true});
    fire(aiRepeat);
    assert.equal(aiRepeat.defaultPrevented, true);
    assert.deepEqual(calls, ["bold", "ai", "ai"], "holding AI shortcut must not run it again");

    // AI disabled/absent handler: the chord is not intercepted and has no default action.
    outsideListener[0](keyEvent({ctrlKey: true, code: "KeyZ", key: "z", target: outside}));
    const noAIListener = [];
    const noAIPage = {addEventListener: (type, cb) => { if (type === "keydown") noAIListener.push(cb); }};
    mountEditorShortcuts({view: outsideView, page: noAIPage, handlers: {bold: () => {}}});
    const disabledAI = keyEvent({altKey: true, code: "KeyI", key: "i", target: editorNode});
    noAIListener[0](disabledAI);
    assert.equal(disabledAI.defaultPrevented, false);

    // CodeMirror code blocks keep their own keyboard handling for text marks,
    // while the code-block toggle can still convert the block back.
    const codeBlockNode = {closest: selector =>
        selector.includes(".cm-content") || selector.includes(".code-block-editor") ? {} : null};
    const codeView = {dom: {contains: node => node === codeBlockNode}, editable: true, composing: false};
    const codeCalls = [];
    const codeListener = [];
    mountEditorShortcuts({view: codeView, page: {addEventListener: (type, cb) => { if (type === "keydown") codeListener.push(cb); }},
        handlers: {
            bold: () => codeCalls.push("bold"), "code-block": () => codeCalls.push("code-block"),
            ai: () => codeCalls.push("ai"),
        }});
    codeListener[0](keyEvent({ctrlKey: true, code: "KeyB", key: "b", target: codeBlockNode}));
    assert.deepEqual(codeCalls, []);
    const toggle = keyEvent({ctrlKey: true, altKey: true, code: "KeyC", key: "c", target: codeBlockNode});
    codeListener[0](toggle);
    assert.equal(toggle.defaultPrevented, true);
    assert.deepEqual(codeCalls, ["code-block"]);

    first.dispose();
    second.dispose();
});

test("block shortcuts convert and toggle lists/code blocks as single undoable operations", async () => {
    const bullet = await setup("Item");
    bullet.view.dispatch(bullet.view.state.tr.setSelection(bullet.TextSelection.create(bullet.view.state.doc, 2)));
    bullet.commands.dispatchBlockChange(bullet.view, bullet.format.applyListStyle(bullet.view.state, "bullet"));
    assert.equal(bullet.serializeMarkdown(bullet.view.state.doc), "* Item");
    assert.equal(bullet.undo(bullet.view.state, bullet.view.dispatch), true);
    assert.equal(bullet.serializeMarkdown(bullet.view.state.doc), "Item");
    assert.equal(bullet.redo(bullet.view.state, bullet.view.dispatch), true);
    assert.equal(bullet.serializeMarkdown(bullet.view.state.doc), "* Item");
    bullet.commands.dispatchBlockChange(bullet.view, bullet.format.applyListStyle(bullet.view.state, "bullet"));
    assert.equal(bullet.serializeMarkdown(bullet.view.state.doc), "Item");
    bullet.commands.dispatchBlockChange(bullet.view, bullet.format.applyListStyle(bullet.view.state, "ordered"));
    assert.equal(bullet.serializeMarkdown(bullet.view.state.doc), "1. Item");
    bullet.commands.dispatchBlockChange(bullet.view, bullet.format.applyListStyle(bullet.view.state, "ordered"));
    assert.equal(bullet.serializeMarkdown(bullet.view.state.doc), "Item");
    assert.equal(bullet.format.applyListStyle(bullet.view.state, "invalid"), null);

    const mixed = await setup("One\n\n## Two");
    mixed.view.dispatch(mixed.view.state.tr.setSelection(
        mixed.TextSelection.create(mixed.view.state.doc, 1, mixed.view.state.doc.content.size - 1)));
    mixed.commands.dispatchBlockChange(mixed.view, mixed.format.applyListStyle(mixed.view.state, "ordered"));
    assert.equal(mixed.serializeMarkdown(mixed.view.state.doc), "1. One\n2. Two");
    const listed = mixed.view.state.doc;
    mixed.view.dispatch(mixed.view.state.tr.setSelection(
        mixed.TextSelection.create(listed, 3, listed.firstChild.nodeSize - 3)));
    mixed.commands.dispatchBlockChange(mixed.view, mixed.format.applyListStyle(mixed.view.state, "ordered"));
    assert.equal(mixed.serializeMarkdown(mixed.view.state.doc), "One\n\nTwo");

    const quote = await setup("> Quote");
    quote.view.dispatch(quote.view.state.tr.setSelection(quote.TextSelection.create(quote.view.state.doc, 3)));
    assert.equal(quote.format.applyListStyle(quote.view.state, "bullet"), null);

    const code = await setup("hello");
    code.view.dispatch(code.view.state.tr.setSelection(code.TextSelection.create(code.view.state.doc, 2)));
    code.commands.dispatchBlockChange(code.view, code.format.applyCodeBlock(code.view.state));
    assert.equal(code.serializeMarkdown(code.view.state.doc), "```\nhello\n```");
    assert.equal(code.undo(code.view.state, code.view.dispatch), true);
    assert.equal(code.serializeMarkdown(code.view.state.doc), "hello");
    assert.equal(code.redo(code.view.state, code.view.dispatch), true);
    code.commands.dispatchBlockChange(code.view, code.format.applyCodeBlock(code.view.state));
    assert.equal(code.serializeMarkdown(code.view.state.doc), "hello");

    const heading = await setup("## Title");
    heading.view.dispatch(heading.view.state.tr.setSelection(heading.TextSelection.create(heading.view.state.doc, 4)));
    heading.commands.dispatchBlockChange(heading.view, heading.format.applyCodeBlock(heading.view.state));
    assert.equal(heading.serializeMarkdown(heading.view.state.doc), "```\nTitle\n```");
    assert.equal(heading.format.applyCodeBlock(heading.view.state)?.doc.firstChild.type.name, "paragraph");

    const image = await setup("![a](/media/images/x)");
    image.view.dispatch(image.view.state.tr.setSelection(image.TextSelection.create(image.view.state.doc, 1)));
    assert.equal(image.format.applyCodeBlock(image.view.state), null);
    const emptyList = await setup("");
    emptyList.view.dispatch(emptyList.view.state.tr.setSelection(emptyList.TextSelection.create(emptyList.view.state.doc, 1)));
    emptyList.commands.dispatchBlockChange(emptyList.view, emptyList.format.applyListStyle(emptyList.view.state, "bullet"));
    assert.equal(emptyList.serializeMarkdown(emptyList.view.state.doc), "* ");
});

test("Ctrl+Shift+V pastes literal Markdown without conversion and keeps one undo step", async () => {
    const {view, parseMarkdown, serializeMarkdown, undo, redo} = await setup("");
    const [{pasteMarkdown}] = await Promise.all([import("../../app/editor/behavior.mjs")]);
    assert.equal(pasteMarkdown(view, "**bold** and *italic*", {plain: true}), true);
    assert.equal(view.state.doc.firstChild.textContent, "**bold** and *italic*");
    assert.equal(view.state.doc.firstChild.firstChild.marks.length, 0);
    assert.equal(serializeMarkdown(view.state.doc).includes("\\*\\*bold\\*\\*"), true);
    assert.equal(undo(view.state, view.dispatch), true);
    assert.equal(parseMarkdown(serializeMarkdown(view.state.doc)).textContent, "");

    const {createEditorState} = await import("../../app/editor/behavior.mjs");
    let state = createEditorState(parseMarkdown(""));
    const dispatched = [];
    const fakeView = {
        get state() { return state; },
        dispatch(tr) { dispatched.push(tr); state = state.apply(tr); },
        dom: null,
    };
    const plugin = state.plugins.find(candidate =>
        candidate.props.handleDOMEvents?.keydown && candidate.props.handleDOMEvents?.paste);
    assert.ok(plugin);
    plugin.props.handleDOMEvents.keydown(fakeView, keyEvent({
        ctrlKey: true, shiftKey: true, code: "KeyV", key: "v",
    }));
    assert.equal(plugin.props.handleDOMEvents.paste(fakeView, {
        preventDefault() {},
        clipboardData: {getData: () => "# Keep literal"},
    }), true);
    assert.equal(state.doc.firstChild.type.name, "paragraph");
    assert.equal(state.doc.firstChild.textContent, "# Keep literal");
    assert.ok(dispatched.length >= 1);
});

test("Ctrl+Shift+V does not parse Markdown even when clipboard contains blocks", async () => {
    const [{parseMarkdown, serializeMarkdown}, {createEditorState, pasteMarkdown}, {applyHistoryTransaction}] =
        await Promise.all([
            import("../../app/editor/markdown.mjs"),
            import("../../app/editor/behavior.mjs"),
            import("../../app/editor/undo-history.mjs"),
        ]);
    let state = createEditorState(parseMarkdown(""));
    const view = {get state() { return state; }, dispatch(tr) { state = applyHistoryTransaction(state, tr); }};
    pasteMarkdown(view, "# Heading\n\n- one\n- two", {plain: true});
    assert.equal(state.doc.firstChild.type.name, "paragraph");
    assert.equal(state.doc.firstChild.textContent, "# Heading- one- two");
    assert.equal(state.doc.firstChild.childCount >= 1, true);
    assert.equal(serializeMarkdown(state.doc).startsWith("\\# Heading"), true);
    assert.equal(state.doc.toString().includes("heading"), false);
    assert.equal(state.doc.toString().includes("bullet_list"), false);
});
