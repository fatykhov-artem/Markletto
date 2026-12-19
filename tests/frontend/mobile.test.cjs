const assert = require("node:assert/strict");
const test = require("node:test");

test("mobile viewport metrics turn the visual viewport into the keyboard offset", async () => {
    const {viewportMetrics} = await import("../../app/editor/mobile.mjs");
    assert.deepEqual(viewportMetrics(800, {height: 800, offsetTop: 0}), {
        height: 800, top: 0, keyboardOffset: 0, scale: 1, zoomed: false,
        overlap: 0, keyboardVisible: false,
    });
    assert.deepEqual(viewportMetrics(800, {height: 500, offsetTop: 0}), {
        height: 500, top: 0, keyboardOffset: 300, scale: 1, zoomed: false,
        overlap: 300, keyboardVisible: true,
    });
    assert.deepEqual(viewportMetrics(800, {height: 500, offsetTop: 40}), {
        height: 500, top: 40, keyboardOffset: 260, scale: 1, zoomed: false,
        overlap: 260, keyboardVisible: true,
    });
    assert.deepEqual(viewportMetrics(640, null), {
        height: 640, top: 0, keyboardOffset: 0, scale: 1, zoomed: false,
        overlap: 0, keyboardVisible: false,
    });
});

test("keyboard detection ignores pinch zoom, unfocused views and tiny height noise", async () => {
    const {viewportMetrics} = await import("../../app/editor/mobile.mjs");
    assert.equal(viewportMetrics(800, {height: 400, offsetTop: 0, scale: 2}).keyboardOffset, 0);
    assert.equal(viewportMetrics(800, {height: 400, offsetTop: 0}, {editableFocused: false}).keyboardOffset, 0);
    assert.equal(viewportMetrics(800, {height: 760, offsetTop: 0}).keyboardOffset, 0);
    const rotated = viewportMetrics(390, {height: 200, offsetTop: 0, width: 844, scale: 1});
    assert.equal(rotated.keyboardOffset, 190);
    assert.equal(rotated.keyboardVisible, true);
});

test("landscape phones use the shared mobile editor and AI mode", async () => {
    const {MOBILE_QUERY, MOBILE_UI_QUERY, SHEET_QUERY, isMobileView, isSheetView} = await import("../../app/editor/mobile.mjs");
    assert.equal(MOBILE_QUERY, "(max-width: 768px)");
    assert.equal(MOBILE_UI_QUERY, SHEET_QUERY);
    assert.ok(MOBILE_UI_QUERY.includes("(max-height: 480px)"));
    assert.ok(MOBILE_UI_QUERY.includes("(orientation: landscape)"));
    const landscapeWin = {matchMedia: query => ({matches: query === MOBILE_UI_QUERY})};
    assert.equal(isMobileView(landscapeWin), true);
    assert.equal(isSheetView(landscapeWin), true);
    const desktopWin = {matchMedia: () => ({matches: false})};
    assert.equal(isMobileView(desktopWin), false);
});

test("focus trap wraps Tab and Shift+Tab from a tabindex=-1 dialog container", async () => {
    const {trapFocus} = await import("../../app/editor/mobile.mjs");
    const doc = {
        activeElement: null,
        defaultView: {getComputedStyle: () => ({visibility: "visible"})},
    };
    const makeItem = name => ({
        name,
        hidden: false,
        tabIndex: 0,
        ownerDocument: doc,
        getClientRects() { return [{width: 10, height: 10}]; },
        focus() { doc.activeElement = this; },
    });
    const first = makeItem("first");
    const last = makeItem("last");
    const container = {
        ownerDocument: doc,
        contains(node) { return node === container || node === first || node === last; },
        querySelectorAll() { return [first, last]; },
    };
    doc.activeElement = container;
    const shiftTab = {key: "Tab", shiftKey: true, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }};
    trapFocus(container, shiftTab);
    assert.equal(shiftTab.defaultPrevented, true);
    assert.ok(doc.activeElement === last);

    doc.activeElement = container;
    const tab = {key: "Tab", shiftKey: false, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }};
    trapFocus(container, tab);
    assert.equal(tab.defaultPrevented, true);
    assert.ok(doc.activeElement === first);

    doc.activeElement = last;
    const wrap = {key: "Tab", shiftKey: false, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }};
    trapFocus(container, wrap);
    assert.equal(wrap.defaultPrevented, true);
    assert.ok(doc.activeElement === first);

    doc.activeElement = first;
    const wrapBack = {key: "Tab", shiftKey: true, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }};
    trapFocus(container, wrapBack);
    assert.equal(wrapBack.defaultPrevented, true);
    assert.ok(doc.activeElement === last);
});

test("viewport helper classifies editable fields and article content focus", async () => {
    const {isEditableTarget, isEditorContentTarget} = await import("../../app/editor/mobile.mjs");
    const editorRoot = {
        contains(node) { return node === inside || node === textarea; },
    };
    const inside = {
        tagName: "DIV",
        getAttribute(name) { return name === "contenteditable" ? "true" : null; },
        closest(selector) { return selector.includes("visual-editor-shell") ? editorRoot : null; },
    };
    const textarea = {tagName: "TEXTAREA", closest() { return null; }};
    const button = {tagName: "INPUT", type: "button", closest() { return null; }};
    const page = {
        activeElement: inside,
        getElementById(id) { return id === "visual-editor" ? editorRoot : null; },
        querySelector() { return null; },
    };
    assert.equal(isEditableTarget(page), true);
    assert.equal(isEditorContentTarget(page), true);
    page.activeElement = textarea;
    assert.equal(isEditableTarget(page), true);
    assert.equal(isEditorContentTarget(page), true);
    page.activeElement = button;
    assert.equal(isEditableTarget(page), false);
    assert.equal(isEditorContentTarget(page), false);
    page.activeElement = null;
    assert.equal(isEditableTarget(page), false);
    assert.equal(isEditorContentTarget(page), false);
});

test("mountMobileViewport shares geometry, tracks editor keyboard state and cleans up", async () => {
    const {mountMobileViewport} = await import("../../app/editor/mobile.mjs");
    const makeTarget = () => {
        const listeners = new Map();
        return {
            listeners,
            addEventListener(type, callback) {
                if (!listeners.has(type)) listeners.set(type, []);
                listeners.get(type).push(callback);
            },
            removeEventListener(type, callback) {
                const list = listeners.get(type) || [];
                const index = list.indexOf(callback);
                if (index >= 0) list.splice(index, 1);
            },
            emit(type, event = {type}) {
                for (const callback of [...(listeners.get(type) || [])]) callback(event);
            },
        };
    };
    const values = new Map();
    const root = {
        style: {
            setProperty(name, value) { values.set(name, value); },
            getPropertyValue(name) { return values.get(name) || ""; },
            removeProperty(name) { values.delete(name); },
        },
        dataset: {},
    };
    const win = makeTarget();
    Object.assign(win, {
        innerHeight: 800,
        visualViewport: {
            height: 800, offsetTop: 0, offsetLeft: 0, width: 390, scale: 1,
            ...makeTarget(),
        },
        requestAnimationFrame(callback) { win.frame = callback; return 1; },
        cancelAnimationFrame() { win.frame = null; },
    });
    const page = makeTarget();
    const editorRoot = {contains(node) { return node === editable; }};
    const editable = {
        tagName: "DIV",
        getAttribute(name) { return name === "contenteditable" ? "true" : null; },
        closest(selector) { return selector.includes("contenteditable") ? this : null; },
    };
    Object.assign(page, {
        defaultView: win,
        documentElement: root,
        activeElement: null,
        getElementById(id) { return id === "visual-editor" ? editorRoot : null; },
        querySelector() { return null; },
    });
    const viewport = mountMobileViewport(page);
    assert.equal(viewport.metrics.keyboardOffset, 0);
    assert.equal(root.dataset.editorKeyboard, "false");
    assert.equal(values.get("--vv-height"), "800px");
    assert.equal(values.get("--keyboard-offset"), "0px");

    page.activeElement = editable;
    page.emit("focusin");
    win.visualViewport.height = 500;
    win.visualViewport.scale = 2;
    win.visualViewport.emit("resize");
    win.frame();
    assert.equal(viewport.metrics.keyboardOffset, 0, "pinch zoom is not an on-screen keyboard");
    assert.equal(root.dataset.editorKeyboard, "false");

    win.visualViewport.scale = 1;
    win.visualViewport.emit("resize");
    win.frame();
    assert.equal(viewport.metrics.height, 500);
    assert.equal(viewport.metrics.keyboardOffset, 300);
    assert.equal(values.get("--keyboard-offset"), "300px");
    assert.equal(root.dataset.keyboardOpen, "true");
    assert.equal(root.dataset.editorKeyboard, "true");

    page.activeElement = null;
    page.emit("focusout");
    win.visualViewport.height = 800;
    win.visualViewport.emit("resize");
    win.frame();
    assert.equal(viewport.metrics.keyboardOffset, 0);
    assert.equal(root.dataset.editorKeyboard, "false");

    values.set("--editor-status-height", "24px");
    viewport.destroy();
    assert.equal(win.listeners.get("resize")?.length || 0, 0);
    assert.equal(win.visualViewport.listeners.get("resize")?.length || 0, 0);
    assert.equal(page.listeners.get("focusin")?.length || 0, 0);
    assert.equal(values.has("--vv-height"), false);
    assert.equal(values.has("--editor-status-height"), false);
    assert.equal("editorKeyboard" in root.dataset, false);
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
