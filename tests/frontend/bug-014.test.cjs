const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const test = require("node:test");

const root = join(__dirname, "../..");
const css = readFileSync(join(root, "app/static/css/design-system.css"), "utf8");
const promptPanel = readFileSync(join(root, "app/editor/ai/prompt-panel.mjs"), "utf8");
const articleTemplate = readFileSync(join(root, "app/templates/article.html"), "utf8");

test("BUG-014: editor base padding is half the visible viewport and public articles keep normal padding", () => {
    assert.match(css, /@media \(min-width: 769px\) \{\s*\.mk-ui\.markletto-editor \.editor-page \{ padding-bottom: max\(calc\(var\(--vv-height, 100dvh\) \* 0\.5\), calc\(var\(--dock-height\) \+ var\(--dock-gap\) \+ var\(--dock-bottom\) \+ var\(--keyboard-offset, 0px\) \+ var\(--editor-status-height, 0px\) \+ 24px\), var\(--ai-panel-reserve, 0px\)\); \}\s*\}/s);
    assert.match(css, /\.markletto-editor \.editor-page \{[^}]*max\(calc\(var\(--vv-height, 100dvh\) \* 0\.5\),/s);
    assert.match(css, /\.mk-ui \.page \{[^}]*padding: var\(--top\) 0 var\(--page-bottom\);/s);
    assert.ok(!css.includes(".published-article .editor-page"));
    assert.ok(!articleTemplate.includes("editor-page"));
    assert.ok(!articleTemplate.includes("ai-panel-reserve"));
});

test("BUG-014: the AI reserve uses actual panel height, measured bottom distance and 48px free space", async () => {
    const {editorReserveHeight, EDITOR_RESERVE_GAP} = await import("../../app/editor/ai/prompt-panel.mjs");
    assert.equal(EDITOR_RESERVE_GAP, 48);
    assert.equal(editorReserveHeight(464, {bottomOffset: 92}), 604);
    assert.equal(editorReserveHeight(720, {bottomOffset: 92}), 860);
    assert.match(promptPanel, /const layoutHeight = Number\.isFinite\(win\?\.innerHeight\) && win\.innerHeight > 0/);
    assert.match(promptPanel, /Math\.max\(0, layoutHeight - rect\.bottom\)/);
    assert.match(promptPanel, /new win\.ResizeObserver\(\(\) => \{ if \(!panel\.hidden\) updateReserve\(\); \}\)\.observe\(panel\)/);
    assert.match(promptPanel, /root\.style\.setProperty\("--ai-panel-reserve", "0px"\)/);
    assert.match(promptPanel, /win\.requestAnimationFrame\(\(\) => \{\s*reserveFrame = null;\s*if \(!panel\.hidden\) updateReserve\(\);/s);
    assert.match(promptPanel, /updateReserve\(\);\s*scheduleReserveUpdate\(\);/s);
    assert.match(promptPanel, /panel\.classList\.remove\("ai-state-enter"\);\s*if \(!panel\.hidden\) updateReserve\(\);/s);
});
