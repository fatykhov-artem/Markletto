const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const test = require("node:test");

const root = join(__dirname, "../..");
const css = readFileSync(join(root, "app/static/css/design-system.css"), "utf8");
const template = readFileSync(join(root, "app/templates/index.html"), "utf8");
const articleTemplate = readFileSync(join(root, "app/templates/article.html"), "utf8");
const modelUi = readFileSync(join(root, "app/editor/ai/model-ui.mjs"), "utf8");
const aiPanelCss = css.slice(css.indexOf("/* FEAT-002.1: unified Ask AI panel"), css.indexOf("@media (prefers-reduced-motion: reduce)") + 300);

test("the AI sheet query covers portrait and landscape phones", async () => {
    const {SHEET_QUERY, MOBILE_QUERY, isSheetView, isMobileView} = await import("../../app/editor/mobile.mjs");
    assert.equal(MOBILE_QUERY, "(max-width: 768px)");
    assert.ok(SHEET_QUERY.includes("(max-width: 768px)"));
    assert.ok(SHEET_QUERY.includes("(max-height: 480px)"));
    assert.ok(SHEET_QUERY.includes("(orientation: landscape)"));
    const win = {matchMedia: query => ({matches: query === SHEET_QUERY || query === MOBILE_QUERY})};
    assert.equal(isSheetView(win), true);
    assert.equal(isMobileView(win), true);
    assert.equal(isSheetView({matchMedia: () => ({matches: false})}), false);
    assert.equal(isSheetView({}), false);
    assert.ok(css.includes(`@media ${SHEET_QUERY}`));
});

test("mobile AI sheet covers the visual viewport, respects safe areas and scrolls internally", () => {
    assert.match(css, /\.mk-ui \.ai-backdrop:not\(\[hidden\]\) \{[^}]*top: var\(--vv-top, 0px\)/s);
    assert.match(css, /\.mk-ui \.ai-backdrop:not\(\[hidden\]\) \{[^}]*height: max\(100vh, var\(--vv-height, 100vh\)\)/s);
    assert.match(css, /\.mk-ui \.ai-backdrop:not\(\[hidden\]\) \{[^}]*width: 100vw/s);
    assert.match(css, /\.mk-ui \.ask-ai \{[^}]*bottom: var\(--keyboard-offset, 0px\)/s);
    assert.match(css, /\.mk-ui \.ask-ai \{[^}]*--ai-panel-max-height: min\(calc\(var\(--vv-height, 100dvh\) \* 0\.8\), calc\(var\(--vv-height, 100dvh\) - 24px\)\)/s);
    assert.match(css, /env\(safe-area-inset-right, 0px\)/);
    assert.match(css, /env\(safe-area-inset-left, 0px\)/);
    assert.match(css, /env\(safe-area-inset-bottom, 0px\)/);
    assert.match(css, /\.mk-ui \.ask-ai \.ai-scroll \{[^}]*overflow: auto;[^}]*overflow-x: hidden;[^}]*overscroll-behavior: contain;/s);
    assert.match(css, /\.mk-ui \.ask-ai \.ai-scroll \{ max-height: min\(42dvh, 330px, max\(0px, calc\(var\(--vv-height, 100dvh\) - 200px\)\)\)/);
    assert.match(css, /\.mk-ui \.ask-ai \.ai-model-list \{[^}]*overflow-y: auto;[^}]*overflow-x: hidden;/s);
    assert.match(css, /\.mk-ui \.ask-ai \.ai-model-list \{ max-height: min\(280px, 35dvh, max\(0px, calc\(var\(--vv-height, 100dvh\) - 200px\)\)\)/);
    assert.match(css, /\.mk-ui \.ask-ai \{[^}]*overflow-x: hidden;/s);
    assert.match(css, /\.mk-ui \.ask-ai \{[^}]*overflow-x: hidden;\s*overflow-y: auto;\s*overscroll-behavior: contain;/s);
});

test("selected text stays pinned under the header and clamps visually to two lines", () => {
    const headerEnd = template.indexOf("</header>");
    const contextStart = template.indexOf('id="context"');
    const scrollStart = template.indexOf('<div class="ai-scroll">');
    assert.ok(headerEnd >= 0 && contextStart > headerEnd && scrollStart > contextStart);
    const scrollMarkup = template.slice(scrollStart, template.indexOf('<section class="ai-picker"', scrollStart));
    assert.ok(!scrollMarkup.includes('id="context"'));
    assert.match(template, /id="remove-context"[^>]*title="Delete context"/);
    assert.match(css, /\.mk-ui \.ask-ai \.ai-context blockquote \{[^}]*display: -webkit-box;[^}]*-webkit-line-clamp: 2;[^}]*-webkit-box-orient: vertical;[^}]*overflow: hidden;[^}]*\}/s);
    assert.ok(!css.includes("-webkit-line-clamp: 3"));
});

test("AI panel resize handle, chat-only heights and reduced-motion styles follow the contract", () => {
    assert.match(template, /id="resize-handle"[^>]*role="separator"[^>]*aria-orientation="horizontal"/);
    assert.match(aiPanelCss, /\.ask-ai \.ai-resize-handle \{[^}]*display: none;[^}]*touch-action: none;/s);
    assert.match(aiPanelCss, /\.ask-ai:is\(\[data-state="empty"\][^{]*\.ai-resize-handle \{ display: flex; \}/);
    assert.match(aiPanelCss, /\.ask-ai:is\(\[data-state="empty"\][^{]*\{[^}]*height: var\(--ai-panel-height, auto\);[^}]*overflow-y: hidden;/s);
    assert.match(aiPanelCss, /\.ask-ai:is\(\[data-state="empty"\][^{]*\.ai-scroll \{[^}]*flex: 1 1 auto;[^}]*min-height: 0;[^}]*max-height: none;/s);
    assert.ok(aiPanelCss.includes('.ask-ai:is([data-state="empty"], [data-state="selection"], [data-state="history"], [data-state="generating"]) .ai-scroll:not(:has(>:not([hidden]):not(:empty))) { display: flex; }'));
    assert.match(aiPanelCss, /--ai-panel-max-height: min\(80vh, 80dvh, calc\(100dvh - 56px\)\)/);
    assert.match(aiPanelCss, /\.ask-ai \.ai-history \{[^}]*margin-top: auto;/s);
    assert.match(aiPanelCss, /\.ask-ai\.is-resizing,[^{]*\{ transition: none !important; animation: none !important; \}/s);
    assert.match(aiPanelCss, /@keyframes ai-state-settle/);
    assert.match(aiPanelCss, /@media \(prefers-reduced-motion: reduce\) \{[^}]*\.ask-ai[^}]*transition: none !important; animation: none !important;/s);
});

test("obsolete AI styles and handlers are removed while the active panel contract stays", () => {
    assert.ok(!css.includes(".ai-send"));
    assert.ok(!modelUi.includes("openSettings"));
    assert.ok(!modelUi.includes("editor-ai-status"));
    for (const active of ['id="ask-ai"', 'id="ai-backdrop"', 'id="picker"', "data-local-ai-gate", "data-ai-edit", "data-ai-generate"]) {
        assert.ok(template.includes(active), active);
    }
    for (const removed of ["model-dialog", "ai-prompt", "Create local magic", "editor-ai-status"]) {
        assert.ok(!template.includes(removed), removed);
    }
    for (const publicRemoved of ["ask-ai", "ai-backdrop", "data-worker-url", "visual-editor", "data-ai-"]) {
        assert.ok(!articleTemplate.includes(publicRemoved), publicRemoved);
    }
});
