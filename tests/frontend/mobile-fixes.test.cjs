const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const test = require("node:test");

const root = join(__dirname, "../..");
const template = readFileSync(join(root, "app/templates/index.html"), "utf8");
const css = readFileSync(join(root, "app/static/css/design-system.css"), "utf8");
const formatSource = readFileSync(join(root, "app/editor/format.mjs"), "utf8");
const blockControlsSource = readFileSync(join(root, "app/editor/block-controls.mjs"), "utf8");
const promptPanelSource = readFileSync(join(root, "app/editor/ai/prompt-panel.mjs"), "utf8");

test("MOB-FIX-001 dock stays at the bottom and is hidden for any on-screen keyboard", () => {
    assert.match(css, /--dock-offset: var\(--dock-bottom\);/);
    assert.ok(!css.includes("--dock-offset: calc(var(--dock-bottom) + var(--keyboard-offset"));
    assert.match(css, /html\[data-keyboard-open="true"\] \.markletto-editor \.bottom-navigation,[\s\S]*?visibility: hidden;/);
    assert.match(css, /\.markletto-editor \.bottom-navigation \{[^}]*bottom: var\(--dock-offset\);/s);
});

test("MOB-FIX-002 mobile block picker is fullscreen with pinned filter/footer and scrolling list", () => {
    assert.match(css, /\.markletto-editor \.block-picker \{[^}]*inset: var\(--vv-top, 0px\) 0 auto 0;[^}]*height: var\(--vv-height, 100dvh\);[^}]*border-radius: 0;/s);
    assert.match(css, /\.markletto-editor \.block-picker \.block-scroll \{[^}]*flex: 1 1 auto;[^}]*min-height: 0;[^}]*overflow-y: auto;/s);
    assert.match(css, /\.markletto-editor \.block-picker \.block-filter-area \{[^}]*padding: max\(16px, env\(safe-area-inset-top, 0px\)\) 16px 12px;/s);
    assert.match(css, /\.markletto-editor \.block-picker \.block-filter-area \{\s*display: flex;\s*align-items: center;\s*gap: 8px;/s);
    assert.match(blockControlsSource, /if \(filterInput\) filterInput\.value = "";/);
    assert.match(blockControlsSource, /if \(scrollBox\) scrollBox\.scrollTop = 0;/);
    assert.match(blockControlsSource, /if \(isMobile\) \{[\s\S]*?menu\.focus\(\{preventScroll: true\}\);/s);
    assert.match(blockControlsSource, /function setPickerBackgroundInert\(inert\) \{/);
    assert.match(blockControlsSource, /setPickerBackgroundInert\(true\);/);
    assert.match(blockControlsSource, /setPickerBackgroundInert\(false\);/);
    assert.match(css, /\.markletto-editor \.block-filter input \{ font-size: 16px; \}/);
    assert.match(blockControlsSource, /matchesBlockQuery\(row\.dataset\.label, shortcut, query\)/);
    assert.match(css, /\.markletto-editor \.block-picker \.block-scroll \{[^}]*padding: 0 16px 12px;/s);
});

test("MOB-FIX-003/007 mobile toolbar persists through touch focus changes and More is outside clipping", () => {
    assert.match(formatSource, /let mobileEditorActive = false;/);
    assert.match(formatSource, /mobileEditorActive = true;[\s\S]*?mobileEditorActive = false;/);
    assert.match(formatSource, /const mobileVisible = mobileMode && !tableActive &&\s*!outsideField && !aiOpen && !overlayOpen &&\s*\(editorActive \|\| parts\.length > 0 \|\| toolbarFocus \|\| mobileEditorActive\);/);
    assert.match(formatSource, /if \(mobile\(\)\) \{\s*if \(moreMenuOpen\) closeMoreMenu\(false\);[\s\S]*?return;\s*\}\s*if \(!toolbar\.hidden\) dismiss\(false\);/s);
    assert.match(formatSource, /moreMenu\?\.addEventListener\("pointerdown", event => \{\s*if \(event\.target\.closest\?\.\("button"\)\) event\.preventDefault\?\.\(\);/s);
    assert.match(formatSource, /moreMenu\?\.addEventListener\("click", event => \{\s*if \(!moreMenuOpen\) return;[\s\S]*?runToolbarAction\(choice\.dataset\.toolbarAction\);/s);
    const toolbarStart = template.indexOf('<div class="floating-toolbar"');
    const linkStart = template.indexOf('<section class="link-popover"');
    const toolbar = template.slice(toolbarStart, linkStart);
    assert.ok(!toolbar.includes('id="editor-more-menu"'));
    assert.ok(template.indexOf('id="editor-more-menu"') > linkStart);
    assert.match(css, /\.mk-ui \.format-more-menu \{[^}]*z-index: 80;[^}]*overflow-y: auto;/s);
    assert.match(css, /\.mk-ui\[data-theme="light"\] \.format-more-menu \{/);
    assert.match(formatSource, /const moreMenu = page\.getElementById\?\.\("editor-more-menu"\) \|\| toolbar\.querySelector\("#editor-more-menu"\);/);
    assert.match(formatSource, /moreTarget = \{doc: view\.state\.doc, index: topLevelIndex\(view\.state\)\};/);
    assert.match(formatSource, /const targetIndex = moreTarget\?\.doc === view\.state\.doc \? moreTarget\.index : topLevelIndex\(view\.state\);/);
});

test("MOB-FIX-004 sheet focus recovery is deferred and ignores focus moving inside the panel", () => {
    assert.match(promptPanelSource, /panel\.addEventListener\("focusout", event => \{\s*const related = event\?\.relatedTarget;\s*if \(related && panel\.contains\(related\)\) return;/s);
    assert.match(promptPanelSource, /const schedule = typeof win\?\.setTimeout === "function"\s*\?\s*callback => win\.setTimeout\(callback, 0\)/s);
    assert.ok(!promptPanelSource.includes("Promise.resolve().then(() => {\n            if (destroyed || panel.hidden || !isSheet() || deleteConfirm?.open) return;"));
    assert.match(promptPanelSource, /if \(refocusTimer !== null\) win\?\.clearTimeout\?\.\(refocusTimer\);/);
});

test("MOB-FIX-006 mobile removes the legacy right-side block handles and reserved column", () => {
    assert.match(css, /\.markletto-editor \.block-controls \{ display: none !important; \}/);
    assert.match(css, /\.markletto-editor \.visual-editor-shell \{ --block-gutter: 0px; \}/);
    assert.match(css, /\.markletto-editor \.editor-page \{[\s\S]*?padding: calc\(42px \+ env\(safe-area-inset-top, 0px\)\) max\(18px, env\(safe-area-inset-right, 0px\)\)/);
    assert.ok(!css.includes("padding-right: max(44px, env(safe-area-inset-right"));
    assert.match(blockControlsSource, /handles\.hidden = mobile\(\) \|\| !block;/);
    assert.ok(template.includes("data-drag-block") && template.includes("data-delete-block"));
    assert.match(css, /\.markletto-editor \.block-controls \{\s*display: flex;/);
});

async function setupDivider(source) {
    const [{openMarkdown, schema}, {createEditorState}, {applyHistoryTransaction}, blocks, {TextSelection, NodeSelection}, {undo, redo}, divider] =
        await Promise.all([
            import("../../app/editor/markdown.mjs"),
            import("../../app/editor/behavior.mjs"),
            import("../../app/editor/undo-history.mjs"),
            import("../../app/editor/blocks.mjs"),
            import("prosemirror-state"),
            import("prosemirror-history"),
            import("../../app/editor/divider-guard.mjs"),
        ]);
    const opened = openMarkdown(source);
    let state = createEditorState(opened.doc);
    const view = {
        get state() { return state; },
        dispatch(tr) { state = applyHistoryTransaction(state, tr); },
        focus() {},
        composing: false,
        dom: {ownerDocument: {defaultView: {}}},
    };
    const plugin = state.config.plugins.find(item => item.key === divider.dividerGuardKey.key);
    const keydown = props => {
        const event = {
            key: "Backspace", code: "Backspace", keyCode: 8, isComposing: false, repeat: false,
            ctrlKey: false, metaKey: false, altKey: false, defaultPrevented: false,
            preventDefault() { this.defaultPrevented = true; },
            ...props,
        };
        const handled = plugin.props.handleKeyDown(view, event);
        return {handled, prevented: event.defaultPrevented};
    };
    const keyup = props => plugin.props.handleDOMEvents.keyup(view, {
        key: "Backspace", code: "Backspace", keyCode: 8, ...props,
    });
    const blur = () => plugin.props.handleDOMEvents.blur(view, {});
    const keyupUnidentified = () => plugin.props.handleDOMEvents.keyup(view, {
        key: "Unidentified", code: "", keyCode: 229, which: 229,
    });
    const pageListeners = new Map();
    const page = {
        addEventListener(type, callback, capture) {
            pageListeners.set(`${type}:${!!capture}`, callback);
        },
        removeEventListener(type, callback, capture) {
            if (pageListeners.get(`${type}:${!!capture}`) === callback) pageListeners.delete(`${type}:${!!capture}`);
        },
        dispatchCapture(type, event) {
            pageListeners.get(`${type}:true`)?.(event);
        },
    };
    const pluginView = plugin.spec.view({
        get state() { return view.state; },
        dispatch: tr => view.dispatch(tr),
        dom: {ownerDocument: page},
    });
    const captureKeydown = props => page.dispatchCapture("keydown", {
        key: "z", code: "KeyZ", keyCode: 90, which: 90,
        ctrlKey: false, metaKey: false, altKey: false, shiftKey: false,
        repeat: false, defaultPrevented: false, ...props,
    });
    const beforeinput = inputType => {
        const event = {
            inputType, isComposing: false, defaultPrevented: false,
            preventDefault() { this.defaultPrevented = true; },
        };
        const handled = plugin.props.handleDOMEvents.beforeinput(view, event);
        return {handled, prevented: event.defaultPrevented};
    };
    const selectBlockStart = text => {
        let position = null;
        view.state.doc.descendants((node, pos) => {
            if (position === null && node.isTextblock && node.textContent.startsWith(text)) position = pos + 1;
        });
        assert.ok(position !== null, `missing block ${text}`);
        view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, position)));
    };
    return {
        ...blocks, ...divider, ...opened, schema, view, keydown, keyup, keyupUnidentified,
        blur, beforeinput, captureKeydown, pluginView,
        TextSelection, NodeSelection, undo, redo, selectBlockStart,
        get state() { return view.state; },
        markdown: () => opened.toMarkdown(view.state.doc),
    };
}

test("divider is not selectable and insertion moves the caret to the next text block", async () => {
    const ctx = await setupDivider("First\n\nSecond");
    assert.equal(ctx.schema.nodes.horizontal_rule.spec.selectable, false);
    assert.equal(ctx.NodeSelection.isSelectable(ctx.schema.nodes.horizontal_rule.create()), false);
    const next = ctx.insertBlock(ctx.state, 0, "divider");
    assert.ok(next.selection instanceof ctx.TextSelection);
    assert.ok(!(next.selection instanceof ctx.NodeSelection));
    assert.equal(next.selection.$from.parent.textContent, "Second");
    assert.equal(next.selection.$from.parentOffset, 0);
    assert.equal(ctx.toMarkdown(next.doc), "First\n\n---\n\nSecond");

    const appended = ctx.appendBlock(ctx.state, "divider");
    assert.ok(appended.selection instanceof ctx.TextSelection);
    assert.equal(appended.selection.$from.parent.type.name, "paragraph");
    assert.equal(appended.selection.$from.parentOffset, 0);
    assert.equal(ctx.toMarkdown(appended.doc), "First\n\nSecond\n\n---");

    const empty = await setupDivider("");
    const emptyNext = empty.insertBlock(empty.state, 0, "divider");
    assert.ok(emptyNext.selection instanceof empty.TextSelection);
    assert.equal(emptyNext.selection.$from.parent.type.name, "paragraph");
    assert.equal(empty.toMarkdown(emptyNext.doc), "---");

    const dividerCtx = await setupDivider("A\n\n---\n\nB");
    const moved = dividerCtx.moveBlock(dividerCtx.state, 1, 0);
    assert.ok(moved);
    assert.ok(moved.selection instanceof dividerCtx.TextSelection);
    assert.equal(dividerCtx.toMarkdown(moved.doc), "---\n\nA\n\nB");
});

test("MOB-FIX-005 first Backspace protects the divider, second deletes only the divider with undo/redo", async () => {
    const ctx = await setupDivider("Before\n\n---\n\nAfter");
    ctx.selectBlockStart("After");
    const original = ctx.state.doc;
    const first = ctx.keydown();
    assert.equal(first.handled, true);
    assert.equal(first.prevented, true);
    assert.ok(ctx.state.doc.eq(original));
    assert.equal(ctx.dividerBoundary(ctx.state)?.index, 2);
    assert.equal(ctx.dividerGuardKey.getState(ctx.state).armed, true);

    // A held-key repeat must be consumed without becoming the second press.
    const repeat = ctx.keydown({repeat: true});
    assert.equal(repeat.handled, true);
    assert.equal(repeat.prevented, true);
    assert.ok(ctx.state.doc.eq(original));
    ctx.keyup();

    const second = ctx.keydown();
    assert.equal(second.handled, true);
    assert.equal(second.prevented, true);
    assert.equal(ctx.markdown(), "Before\n\nAfter");
    assert.equal(ctx.state.selection.$from.parent.textContent, "After");
    assert.equal(ctx.state.selection.$from.parentOffset, 0);
    assert.equal(ctx.dividerGuardKey.getState(ctx.state).armed, false);

    ctx.undo(ctx.state, ctx.view.dispatch);
    assert.equal(ctx.markdown(), "Before\n\n---\n\nAfter");
    ctx.redo(ctx.state, ctx.view.dispatch);
    assert.equal(ctx.markdown(), "Before\n\nAfter");

    // Insertion, protected first press and delete form separate undoable operations.
    const inserted = await setupDivider("Before\n\nAfter");
    inserted.selectBlockStart("After");
    const insertion = inserted.insertBlock(inserted.state, 0, "divider");
    inserted.dispatchBlockChange(inserted.view, insertion);
    assert.equal(inserted.markdown(), "Before\n\n---\n\nAfter");
    assert.equal(inserted.state.selection.$from.parent.textContent, "After");
    assert.equal(inserted.state.selection.$from.parentOffset, 0);
    inserted.keydown();
    inserted.keyup();
    inserted.keydown();
    assert.equal(inserted.markdown(), "Before\n\nAfter");
    inserted.undo(inserted.state, inserted.view.dispatch);
    assert.equal(inserted.markdown(), "Before\n\n---\n\nAfter");
    inserted.undo(inserted.state, inserted.view.dispatch);
    assert.equal(inserted.markdown(), "Before\n\nAfter");
    inserted.redo(inserted.state, inserted.view.dispatch);
    assert.equal(inserted.markdown(), "Before\n\n---\n\nAfter");
});

test("divider guard resets on caret movement, other keys and paste, and ignores other boundaries", async () => {
    const ctx = await setupDivider("Before\n\n---\n\nAfter");
    ctx.selectBlockStart("After");
    ctx.keydown();
    assert.equal(ctx.dividerGuardKey.getState(ctx.state).armed, true);
    const otherKey = ctx.keydown({key: "a", code: "KeyA", keyCode: 65});
    assert.equal(otherKey.handled, false);
    assert.equal(otherKey.prevented, false);
    assert.equal(ctx.dividerGuardKey.getState(ctx.state).armed, false);

    ctx.keydown(); // arms again
    assert.equal(ctx.dividerGuardKey.getState(ctx.state).armed, true);
    ctx.blur();
    assert.equal(ctx.dividerGuardKey.getState(ctx.state).armed, false);
    ctx.keydown();
    assert.equal(ctx.dividerGuardKey.getState(ctx.state).armed, true);
    ctx.view.dispatch(ctx.state.tr.setSelection(ctx.TextSelection.create(ctx.state.doc, 2)));
    assert.equal(ctx.dividerGuardKey.getState(ctx.state).armed, false);

    // Backspace inside text or at the start of a block without a preceding divider is untouched.
    const inside = ctx.keydown();
    assert.equal(inside.handled, false);
    assert.equal(inside.prevented, false);

    const plain = await setupDivider("First\n\nSecond");
    plain.selectBlockStart("Second");
    const normal = plain.keydown();
    assert.equal(normal.handled, false);
    assert.equal(normal.prevented, false);
});

test("divider guard handles consecutive dividers and mobile beforeinput without repeat deletion", async () => {
    const ctx = await setupDivider("Before\n\n---\n\n---\n\nAfter");
    ctx.selectBlockStart("After");
    ctx.keydown();
    ctx.keyup();
    ctx.keydown();
    assert.equal(ctx.markdown(), "Before\n\n---\n\nAfter");
    assert.equal(ctx.state.selection.$from.parent.textContent, "After");
    ctx.keydown();
    ctx.keyup();
    ctx.keydown();
    assert.equal(ctx.markdown(), "Before\n\nAfter");
    assert.equal(ctx.state.selection.$from.parent.textContent, "After");

    // Mobile beforeinput fallback: two separate deleteContentBackward events.
    const mobile = await setupDivider("Before\n\n---\n\nAfter");
    mobile.selectBlockStart("After");
    const first = mobile.beforeinput("deleteContentBackward");
    assert.equal(first.handled, true);
    assert.equal(mobile.markdown(), "Before\n\n---\n\nAfter");
    const second = mobile.beforeinput("deleteContentBackward");
    assert.equal(second.handled, true);
    assert.equal(mobile.markdown(), "Before\n\nAfter");
    assert.equal(mobile.state.selection.$from.parent.textContent, "After");

    // While the physical key is still held, repeated beforeinput events do not delete.
    const held = await setupDivider("Before\n\n---\n\nAfter");
    held.selectBlockStart("After");
    held.keydown();
    await new Promise(resolve => setTimeout(resolve, 120));
    const repeat = held.beforeinput("deleteContentBackward");
    assert.equal(repeat.handled, true);
    assert.equal(held.markdown(), "Before\n\n---\n\nAfter");
    held.keyup();
    const release = held.beforeinput("deleteContentBackward");
    assert.equal(release.handled, true);
    assert.equal(held.markdown(), "Before\n\nAfter");
});

test("divider guard handles Android/IME keyCode 229 sequences and service-command resets", async () => {
    // Two separate IME key presses: keydown 229 + its beforeinput each time.
    const ime = await setupDivider("Before\n\n---\n\nAfter");
    ime.selectBlockStart("After");
    const imeKeydown = repeat => ime.keydown({key: "Unidentified", code: "", keyCode: 229, which: 229, repeat});
    assert.equal(ime.beforeinput("deleteContentBackward").handled, true);
    assert.equal(ime.markdown(), "Before\n\n---\n\nAfter");
    assert.equal(imeKeydown(false).handled, false);
    assert.equal(ime.dividerGuardKey.getState(ime.state).armed, true, "keydown 229 must not reset armed");
    assert.equal(ime.beforeinput("deleteContentBackward").handled, true);
    assert.equal(ime.markdown(), "Before\n\nAfter");
    assert.equal(ime.state.selection.$from.parent.textContent, "After");
    ime.undo(ime.state, ime.view.dispatch);
    assert.equal(ime.markdown(), "Before\n\n---\n\nAfter");
    ime.redo(ime.state, ime.view.dispatch);
    assert.equal(ime.markdown(), "Before\n\nAfter");

    // Holding the IME Backspace repeats keydown 229 and must not delete.
    const held = await setupDivider("Before\n\n---\n\nAfter");
    held.selectBlockStart("After");
    held.beforeinput("deleteContentBackward");
    assert.equal(held.dividerGuardKey.getState(held.state).armed, true);
    held.keydown({key: "Unidentified", code: "", keyCode: 229, which: 229, repeat: true});
    const suppressed = held.beforeinput("deleteContentBackward");
    assert.equal(suppressed.prevented, true);
    assert.equal(held.markdown(), "Before\n\n---\n\nAfter");
    held.keyupUnidentified();
    held.keydown({key: "Unidentified", code: "", keyCode: 229, which: 229, repeat: false});
    held.beforeinput("deleteContentBackward");
    assert.equal(held.markdown(), "Before\n\nAfter");

    // Repeat/key-dedupe must never swallow normal deletion outside the Divider boundary.
    const outside = await setupDivider("Before\n\nAfter");
    outside.selectBlockStart("After");
    outside.keydown({key: "Unidentified", code: "", keyCode: 229, which: 229, repeat: true});
    const outsideRepeat = outside.beforeinput("deleteContentBackward");
    assert.equal(outsideRepeat.handled, false);
    assert.equal(outsideRepeat.prevented, false);
    assert.equal(outside.markdown(), "Before\n\nAfter");

    const recent = await setupDivider("Before\n\n---\n\nAfter");
    recent.selectBlockStart("After");
    recent.keydown();
    recent.keyup();
    recent.keydown(); // deletes the Divider and sets lastKeyHandledAt
    assert.equal(recent.markdown(), "Before\n\nAfter");
    const afterBoundary = recent.beforeinput("deleteContentBackward");
    assert.equal(afterBoundary.handled, false);
    assert.equal(afterBoundary.prevented, false);

    // Escape and history shortcuts handled outside ProseMirror reset the guard.
    const commands = await setupDivider("Before\n\n---\n\nAfter");
    commands.selectBlockStart("After");
    commands.keydown();
    assert.equal(commands.dividerGuardKey.getState(commands.state).armed, true);
    commands.captureKeydown({key: "Escape", code: "Escape", keyCode: 27, which: 27});
    assert.equal(commands.dividerGuardKey.getState(commands.state).armed, false);
    commands.keydown();
    assert.equal(commands.markdown(), "Before\n\n---\n\nAfter");
    assert.equal(commands.dividerGuardKey.getState(commands.state).armed, true);
    commands.captureKeydown({key: "z", code: "KeyZ", keyCode: 90, ctrlKey: true});
    assert.equal(commands.dividerGuardKey.getState(commands.state).armed, false);
    commands.keydown();
    assert.equal(commands.markdown(), "Before\n\n---\n\nAfter");
    // Plain Backspace is not reset by the command listener itself.
    commands.captureKeydown({key: "Backspace", code: "Backspace", keyCode: 8, which: 8});
    assert.equal(commands.dividerGuardKey.getState(commands.state).armed, true);
    commands.pluginView.destroy();
});
