const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const test = require("node:test");

const root = join(__dirname, "../..");
const css = readFileSync(join(root, "app/static/css/design-system.css"), "utf8");
const template = readFileSync(join(root, "app/templates/index.html"), "utf8");
const articleTemplate = readFileSync(join(root, "app/templates/article.html"), "utf8");
const promptPanel = readFileSync(join(root, "app/editor/ai/prompt-panel.mjs"), "utf8");
const modelUi = readFileSync(join(root, "app/editor/ai/model-ui.mjs"), "utf8");
const selectionEdit = readFileSync(join(root, "app/editor/ai/selection-edit.mjs"), "utf8");
const mobile = readFileSync(join(root, "app/editor/mobile.mjs"), "utf8");
const editorIndex = readFileSync(join(root, "app/editor/index.mjs"), "utf8");

test("the editor dock replaces the old top-right controls in the reference order", () => {
    assert.ok(!template.includes("editor-top-controls"));
    assert.ok(!template.includes("control-row"));
    assert.ok(!css.includes("editor-top-controls"));
    const nav = template.match(/<nav class="bottom-navigation" id="bottom-navigation"[\s\S]*?<\/nav>/)[0];
    assert.deepEqual([...nav.matchAll(/<button\b[^>]*\bid="([^"]+)"/g)].map(match => match[1]), [
        "publish-button", "editor-ai", "editor-theme",
    ]);
    const order = [
        nav.indexOf('id="publish-button"'),
        nav.indexOf('class="nav-divider"'),
        nav.indexOf('id="editor-ai"'),
        nav.indexOf('id="editor-theme"'),
    ];
    assert.ok(order.every((value, index) => value >= 0 && (index === 0 || value > order[index - 1])));
    assert.match(nav, /<use id="publish-icon" href="\{\{ '#i-save' if editor_published else '#i-publish' \}\}"\/>/);
    assert.match(nav, /<span id="publish-label">\{\{ 'Save' if editor_published else 'Publish' \}\}<\/span>/);
    assert.match(nav, /<use id="theme-icon" href="\{\{ '#i-sun' if editor_default_theme == 'light' else '#i-moon' \}\}"\/>/);
    assert.match(nav, /id="editor-ai" class="nav-icon ai-toggle"[\s\S]*?aria-expanded="false"[\s\S]*?<svg aria-hidden="true"><use href="#i-sparkles"\/><\/svg>/);
    assert.ok(!nav.includes("ai-button.svg") && !nav.includes("<img"));
    assert.match(template, /<symbol id="i-publish" viewBox="0 0 24 24"><path d="M7 17 17 7M7 7h10v10"\/><\/symbol>/);
    assert.match(template, /<symbol id="i-save" viewBox="0 0 24 24"><path d="m5 12 4 4L19 6"\/><\/symbol>/);
    assert.match(template, /<symbol id="i-moon"/);
    assert.match(template, /<symbol id="i-sun"/);
    assert.match(template, /<symbol id="i-sparkles" viewBox="0 0 24 24"><path d="M11\.017 2\.814a1 1 0 0 1 1\.966 0l1\.051 5\.558/);
    assert.match(template, /<linearGradient id="i-ai-gradient"[^>]*>[\s\S]*?#38BDF8[\s\S]*?#F472B6[\s\S]*?<\/linearGradient>/);
});

test("the dock is a fixed intrinsic-width pill with theme tokens and matching action widths", () => {
    assert.match(css, /\.markletto-editor \.bottom-navigation \{[^}]*position: fixed;[^}]*left: 50%;[^}]*bottom: var\(--dock-offset\);[^}]*transform: translateX\(-50%\);[^}]*width: max-content;[^}]*height: var\(--dock-height\);[^}]*border-radius: 999px;/s);
    assert.match(css, /\.mk-ui\.markletto-editor \{[^}]*--dock-height: 56px;[^}]*--dock-gap: 12px;[^}]*--dock-bottom: max\(24px, env\(safe-area-inset-bottom, 0px\)\);/s);
    assert.match(css, /\.mk-ui\.markletto-editor\[data-theme="light"\] \{[^}]*--dock-bg: #f5f5f5;[^}]*--action-bg: #303030;/s);
    assert.match(css, /\.markletto-editor \.publish-action \{[^}]*min-width: 118px;[^}]*height: 42px;[^}]*border-radius: 999px;/s);
    assert.match(css, /\.markletto-editor \.publish-action:disabled \{[^}]*background: var\(--action-disabled\);[^}]*color: var\(--action-muted\);[^}]*opacity: 1;/s);
    assert.match(css, /\.markletto-editor \.nav-icon\[aria-expanded="true"\] \{ background: var\(--hover\); \}/);
    assert.match(css, /\.markletto-editor \.nav-icon > svg \{[^}]*width: 20px;[^}]*height: 20px;[^}]*fill: none;[^}]*stroke: currentColor;[^}]*stroke-width: 1\.7;/s);
    assert.match(css, /\.markletto-editor \.bottom-navigation \.ai-toggle\[data-ai-state="ready"\] > svg \{\s*stroke: url\(#i-ai-gradient\);\s*\}/s);
    assert.ok(!css.includes("ai-button.svg") && !css.includes("ai-toggle::before"));
    assert.ok(!css.includes("--ai-icon-width") && !css.includes("--ai-icon-height"));
});

test("the AI panel sits 12px above the dock and grows upward without overlap", () => {
    assert.match(css, /\.mk-ui\.markletto-editor \.ask-ai \{[^}]*bottom: var\(--dock-clearance\);/s);
    assert.match(css, /--dock-clearance: calc\(var\(--dock-offset\) \+ var\(--dock-height\) \+ var\(--dock-gap\)\);/);
    assert.match(css, /@media \(min-width: 769px\) \{\s*\.mk-ui\.markletto-editor \.ask-ai \{[^}]*bottom: var\(--dock-clearance\);[^}]*--ai-panel-max-height: min\(80vh, 80dvh, calc\(100dvh - var\(--dock-clearance\) - 16px\)\);/s);
    assert.match(css, /@media \(max-width: 768px\), \(max-width: 1024px\) and \(max-height: 480px\) and \(orientation: landscape\) \{\s*\.mk-ui\.markletto-editor \.ask-ai \{[^}]*bottom: var\(--dock-clearance\);/s);
    assert.match(css, /@media \(min-width: 769px\) \{\s*\.mk-ui\.markletto-editor \.editor-page \{ padding-bottom: max\(calc\(var\(--vv-height, 100dvh\) \* 0\.5\), calc\(var\(--dock-height\) \+ var\(--dock-gap\) \+ var\(--dock-bottom\) \+ var\(--keyboard-offset, 0px\) \+ var\(--editor-status-height, 0px\) \+ 24px\), var\(--ai-panel-reserve, 0px\)\); \}\s*\}/s);
    assert.match(promptPanel, /editorReserveHeight\(height, metrics\)/);
    assert.match(promptPanel, /aiToggle\.setAttribute\("aria-expanded", String\(!panel\.hidden\)\)/);
});

test("editor reserve accounts for the panel height, bottom distance and 48px gap", async () => {
    const {editorReserveHeight, EDITOR_RESERVE_GAP} = await import("../../app/editor/ai/prompt-panel.mjs");
    assert.equal(EDITOR_RESERVE_GAP, 48);
    assert.equal(editorReserveHeight(360, {dockHeight: 56, dockGap: 12, dockBottom: 24}), 500);
    assert.equal(editorReserveHeight(360, {bottomOffset: 92}), 500);
    assert.equal(editorReserveHeight(360, {}), 408);
    assert.equal(editorReserveHeight(0, {dockHeight: 56}), 0);
});

test("the dock stays usable on mobile with safe areas and the visual keyboard", () => {
    assert.match(css, /\.mk-ui\.markletto-editor \{ --dock-bottom: max\(12px, env\(safe-area-inset-bottom, 0px\)\); \}/);
    assert.match(css, /--dock-offset: var\(--dock-bottom\);/);
    assert.ok(!css.includes("--dock-offset: calc(var(--dock-bottom) + var(--keyboard-offset"));
    assert.match(css, /\.markletto-editor \.bottom-navigation \{[^}]*gap: 5px;[^}]*max-width: calc\(100% - 24px - env\(safe-area-inset-left, 0px\) - env\(safe-area-inset-right, 0px\)\);/s);
    assert.match(css, /\.markletto-editor \.mobile-add-block \{[^}]*left: auto;[^}]*right: max\(2px, env\(safe-area-inset-right, 0px\)\);/s);
    assert.match(css, /\.markletto-editor \.editor-publish-status \{[^}]*bottom: max\(var\(--dock-clearance\), calc\(var\(--ai-panel-reserve, 0px\) - 12px\)\);/s);
    assert.match(css, /\.markletto-editor \.mobile-add-block\.mobile-only \{ display: inline-flex;/);
    assert.match(css, /@media \(max-width: 280px\) \{[\s\S]*?\.markletto-editor \.publish-action \{ min-width: 88px;/);
    assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{\s*\.markletto-editor \.publish-action,\s*\.markletto-editor \.nav-icon \{ transition: none; \}/s);
    assert.match(mobile, /page\.getElementById\("bottom-navigation"\)/);
    assert.match(mobile, /page\.getElementById\("editor-status"\)/);
    assert.ok(!editorIndex.includes("arrangeControlBar"));
    assert.match(editorIndex, /publishButton\.dataset\.editorReady = "true"/);
});

test("only the dock AI button toggles the panel; other entry points keep open/update behavior", () => {
    assert.match(modelUi, /localAI\.togglePanel\(\)/);
    assert.match(selectionEdit, /function toggleGeneralPanel\(\) \{\s*if \(!panel\.hidden\) \{\s*close\(\);\s*return;\s*\}\s*openGeneralPanel\(\);\s*\}/s);
    assert.match(selectionEdit, /service\.togglePanel = toggleGeneralPanel/);
    assert.match(selectionEdit, /button\.addEventListener\("click",[\s\S]*?if \(!panel\.hidden\) \{\s*updatePromptTarget\(next\);\s*return;\s*\}\s*requestAction\(next\);/, "floating toolbar AI keeps non-toggle behavior");
    assert.match(selectionEdit, /openGenerate\(at\) \{[\s\S]*?if \(!panel\.hidden\) \{\s*updatePromptTarget\(next\);\s*return;\s*\}\s*requestAction\(next\);/, "add-menu AI keeps non-toggle behavior");
    assert.ok(!selectionEdit.includes("toggleGeneralPanel") || selectionEdit.indexOf("service.togglePanel = toggleGeneralPanel") > 0);
});

test("public readers keep no dock, controls or extra editor-only reserve", () => {
    assert.ok(!articleTemplate.includes("bottom-navigation"));
    assert.ok(!articleTemplate.includes("editor-status"));
    assert.ok(!articleTemplate.includes("dock-"));
    assert.ok(!css.includes("body[data-visitor"));
    assert.ok(!css.includes(".published-article .bottom-navigation"));
});
