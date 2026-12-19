const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const test = require("node:test");

const root = join(__dirname, "../..");
const template = readFileSync(join(root, "app/templates/index.html"), "utf8");
const articleTemplate = readFileSync(join(root, "app/templates/article.html"), "utf8");
const css = readFileSync(join(root, "app/static/css/design-system.css"), "utf8");
const formatSource = readFileSync(join(root, "app/editor/format.mjs"), "utf8");
const blockControlsSource = readFileSync(join(root, "app/editor/block-controls.mjs"), "utf8");
const promptPanel = readFileSync(join(root, "app/editor/ai/prompt-panel.mjs"), "utf8");
const selectionEdit = readFileSync(join(root, "app/editor/ai/selection-edit.mjs"), "utf8");
const mobileSource = readFileSync(join(root, "app/editor/mobile.mjs"), "utf8");
const editorIndex = readFileSync(join(root, "app/editor/index.mjs"), "utf8");

test("MOB-003/004/005 mobile toolbar exposes add, styles, marks, AI, more actions and picker close", () => {
    const toolbar = template.slice(
        template.indexOf('<div class="floating-toolbar"'),
        template.indexOf('<section class="link-popover"'),
    );
    assert.ok(toolbar.indexOf('data-mobile-add-block') < toolbar.indexOf('class="type-picker"'));
    const marksLoop = toolbar.search(/\{% for mark, icon, label in \[/);
    assert.ok(toolbar.indexOf('class="type-picker"') < marksLoop);
    assert.ok(toolbar.indexOf('data-ai-edit') > marksLoop);
    for (const action of ["undo", "redo", "move-up", "move-down", "delete"]) {
        assert.ok(toolbar.includes(`data-toolbar-action="${action}"`), action);
    }
    assert.ok(toolbar.includes('aria-label="More actions"'));
    assert.ok(toolbar.includes('href="#i-undo"') && toolbar.includes('href="#i-redo"'));
    assert.ok(toolbar.includes('href="#i-trash"') && toolbar.includes('href="#i-more-horizontal"'));
    assert.ok(template.includes('data-close-block-picker'));
    assert.ok(template.includes('aria-label="Close block picker"'));
    assert.match(template, /<section id="ask-ai"[^>]*tabindex="-1"[^>]*hidden>/);
});

test("MOB-001/002/003 mobile CSS uses one viewport, hides the dock for the keyboard and keeps touch targets", () => {
    assert.match(css, /\.mk-ui \.floating-toolbar \.mobile-only,\s*\.mk-ui \.block-picker \.mobile-only \{ display: none; \}/);
    assert.match(css, /html\[data-editor-keyboard="true"\] \.markletto-editor \.bottom-navigation,[\s\S]*?visibility: hidden;/);
    assert.match(css, /html\[data-link-open="true"\] \.markletto-editor \.bottom-navigation/);
    assert.match(css, /html\[data-editor-keyboard="true"\] \.markletto-editor \.floating-toolbar \{\s*bottom: calc\(var\(--keyboard-offset, 0px\) \+ 8px\);/);
    assert.match(css, /\.markletto-editor \.floating-toolbar \{[^}]*height: 54px;[^}]*flex-wrap: nowrap;[^}]*overflow-x: auto;[^}]*scrollbar-width: none;/s);
    assert.match(css, /\.mk-ui \.floating-toolbar button \{\s*height: 44px;\s*min-width: 44px;/);
    assert.match(css, /\.markletto-editor \.floating-toolbar \.format-button,\s*\.markletto-editor \.floating-toolbar \.format-ai \{\s*width: 44px;\s*min-width: 44px;\s*height: 44px;/);
    assert.match(css, /\.markletto-editor \.floating-toolbar \.editor-format-status \{ display: none; \}/);
    assert.match(css, /\.floating-toolbar\[data-block-kind="code"\] \.format-button\[data-mark\]/);
    assert.match(css, /\.markletto-editor \.block-controls \.icon-plain \{\s*width: 44px;\s*height: 44px;/);
    assert.match(css, /\.markletto-editor \.editor-page \{[\s\S]*?padding: calc\(18px \+ env\(safe-area-inset-top, 0px\)\) 44px/);
    assert.match(css, /\.markletto-editor \.visual-document > \*,\s*\.markletto-editor \.article-header > \* \{\s*min-width: 0;\s*max-width: 100%;/);
});

test("MOB-006 mobile link form, code settings and AI panel use the visual viewport", () => {
    assert.match(css, /\.markletto-editor \.link-popover \{[^}]*bottom: var\(--keyboard-offset, 0px\);[^}]*width: min\(350px, calc\(100vw - 16px/s);
    assert.match(css, /\.markletto-editor \.link-popover \.link-field \{ height: 44px;/);
    assert.match(css, /\.mk-ui \.code-block \.code-settings \{[^}]*position: fixed;[^}]*max-height: calc\(var\(--vv-height, 100dvh\) - 24px\);/s);
    assert.match(css, /\.mk-ui \.ask-ai \{[^}]*top: var\(--vv-top, 0px\);[^}]*height: var\(--vv-height, 100dvh\);[^}]*overflow: hidden;/s);
    assert.match(css, /\.mk-ui \.ask-ai \.ai-resize-handle,\s*\.mk-ui \.ask-ai\[data-chat="true"\] \.ai-resize-handle \{ display: none !important; \}/);
    assert.match(css, /\.mk-ui \.ask-ai \.ai-scroll,[\s\S]*?max-height: none;\s*overflow-y: auto;/);
    assert.match(css, /\.mk-ui \.ask-ai \.ai-picker \{[^}]*flex: 1 1 auto;[^}]*min-height: 0;/s);
    assert.match(css, /\.mk-ui \.ask-ai \.ai-model-list \{[^}]*flex: 1 1 auto;[^}]*max-height: none;/s);
    assert.match(css, /@media \(max-width: 768px\), \(max-width: 1024px\) and \(max-height: 480px\) and \(orientation: landscape\) \{[\s\S]*?\.published-article \.page \{/);
    assert.match(css, /\.mk-ui \.floating-toolbar \.mobile-only,\s*\.mk-ui \.block-picker \.mobile-only \{ display: none; \}/);
    assert.ok(!css.includes(".published-article .bottom-navigation"));
});

test("MOB-007 handlers disable mobile resize, preserve draft and avoid keyboard focus", () => {
    assert.match(promptPanel, /if \(isSheet\(\)\) \{\s*\/\/ Mobile panel geometry[\s\S]*?panel\.style\.removeProperty\?\.\("--ai-panel-height"\);/s);
    assert.match(promptPanel, /function focusInitial\(\) \{[\s\S]*?if \(isSheet\(\)\) closeButton\?\.focus\?\.\(\{preventScroll: true\}\);/s);
    assert.ok(!promptPanel.includes('if (field) field.value = "";'));
    assert.match(promptPanel, /resizeHandle\?\.addEventListener\("pointerdown", event => \{\s*if \(isSheet\(\)\) return;/);
    assert.match(promptPanel, /resizeHandle\?\.addEventListener\("keydown", event => \{\s*if \(isSheet\(\)\) return;/);
    assert.match(promptPanel, /if \(panel\.hidden \|\| isSheet\(\)\) \{\s*root\.style\.setProperty\("--ai-panel-reserve", "0px"\);/);
    assert.match(selectionEdit, /if \(mobile\) \{\s*if \(page\.activeElement && page\.activeElement !== page\.body\) page\.activeElement\.blur\?\.\(\);\s*\} else \{\s*view\.focus\(\);/);
    assert.match(blockControlsSource, /if \(isMobile\) \{[\s\S]*?menu\.focus\(\{preventScroll: true\}\);/s);
    assert.match(blockControlsSource, /if \(mobile\(\)\) trapFocus\(menu, event\);/);
    assert.match(formatSource, /import \{redo, redoDepth, undo, undoDepth\} from "prosemirror-history";/);
    assert.match(formatSource, /if \(action === "move-up"\) tr = moveBlock\(state, index, index - 1\);/);
    assert.match(formatSource, /if \(action === "delete"\) tr = removeBlock\(state, index\);/);
    assert.match(formatSource, /toolbar\.addEventListener\("pointerdown", event => \{\s*if \(event\.target\.closest\?\.\("button, \.type-trigger"\)\) event\.preventDefault\?\.\(\);/);
    assert.match(formatSource, /if \(mobile\(\)\) setLinkOpen\(true\);/);
    assert.match(mobileSource, /isEditableTarget\(page\)/);
    assert.match(mobileSource, /isEditorContentTarget\(page\)/);
    assert.match(mobileSource, /destroy\(\) \{/);
    assert.match(editorIndex, /mobileViewport\.destroy\?\.\(\)/);
});

test("mobile block commands move and delete blocks as single undoable history operations", async () => {
    const [{openMarkdown}, {createEditorState}, {applyHistoryTransaction}, blocks, {TextSelection}, {undo, redo}] =
        await Promise.all([
            import("../../app/editor/markdown.mjs"),
            import("../../app/editor/behavior.mjs"),
            import("../../app/editor/undo-history.mjs"),
            import("../../app/editor/blocks.mjs"),
            import("prosemirror-state"),
            import("prosemirror-history"),
        ]);
    const {doc, toMarkdown} = openMarkdown("First\n\nSecond\n\nLast");
    let state = createEditorState(doc);
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 10)));
    const view = {
        get state() { return state; },
        dispatch(tr) { state = applyHistoryTransaction(state, tr); },
        focus() {},
    };
    blocks.dispatchBlockChange(view, blocks.moveBlock(state, 1, 0));
    assert.equal(toMarkdown(view.state.doc), "Second\n\nFirst\n\nLast");
    undo(view.state, view.dispatch);
    assert.equal(toMarkdown(view.state.doc), "First\n\nSecond\n\nLast");
    redo(view.state, view.dispatch);
    assert.equal(toMarkdown(view.state.doc), "Second\n\nFirst\n\nLast");
    blocks.dispatchBlockChange(view, blocks.removeBlock(view.state, 1));
    assert.equal(toMarkdown(view.state.doc), "Second\n\nLast");
    undo(view.state, view.dispatch);
    assert.equal(toMarkdown(view.state.doc), "Second\n\nFirst\n\nLast");
});

test("public article keeps reading typography without editor-only mobile controls", () => {
    for (const forbidden of ["bottom-navigation", "editor-format-toolbar", "data-format-more", "data-mobile-add-block", "ask-ai"]) {
        assert.ok(!articleTemplate.includes(forbidden), forbidden);
    }
    assert.match(css, /\.published-article \.article-body > \* \{\s*overflow-wrap: anywhere;/);
    assert.match(css, /\.published-article \.article-body img \{\s*max-width: 100%;/);
});
