const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const test = require("node:test");

const root = join(__dirname, "../..");
const template = readFileSync(join(root, "app/templates/index.html"), "utf8");
const css = readFileSync(join(root, "app/static/css/design-system.css"), "utf8");

test("block picker matches labels and shortcuts case-insensitively", async () => {
    const {matchesBlockQuery} = await import("../../app/editor/block-controls.mjs");
    assert.equal(matchesBlockQuery("Paragraph", "", ""), true);
    assert.equal(matchesBlockQuery("Paragraph", "", "  "), true);
    assert.equal(matchesBlockQuery("Heading 2", "##", "heading"), true);
    assert.equal(matchesBlockQuery("Heading 2", "##", "##"), true);
    assert.equal(matchesBlockQuery("Heading 4", "####", "####"), true);
    assert.equal(matchesBlockQuery("Heading 2", "##", "####"), false);
    assert.equal(matchesBlockQuery("Numbered list", "1.", "1."), true);
    assert.equal(matchesBlockQuery("Quote", ">", ">"), true);
    assert.equal(matchesBlockQuery("Bulleted list", "-", "-"), true);
    assert.equal(matchesBlockQuery("Heading 2", "##", "-"), false);
    assert.equal(matchesBlockQuery("Numbered list", "1.", "-"), false);
    assert.equal(matchesBlockQuery("Code block", "", "CODE"), true);
    assert.equal(matchesBlockQuery("Table", "", "table"), true);
    assert.equal(matchesBlockQuery("Divider", "", "table"), false);
});

test("block picker markup has the reference groups, shortcuts, filter and fixed AI footer", () => {
    const start = template.indexOf('<section class="block-picker"');
    const end = template.indexOf('<div class="block-drop-indicator"', start);
    const picker = template.slice(start, end);
    assert.ok(start >= 0 && end > start);
    assert.match(picker, /class="block-filter-area"[\s\S]*placeholder="Filter blocks\.\.\."/);
    assert.ok(picker.indexOf('class="block-filter-area"') < picker.indexOf('class="block-scroll"'));
    assert.ok(picker.indexOf('class="block-scroll"') < picker.indexOf('class="block-picker-footer"'));
    assert.match(picker, /id="editor-block-empty"[^>]*hidden>No matching blocks<\/p>/);
    assert.equal(picker.includes("Close menu"), false);
    const textGroup = picker.slice(picker.indexOf('aria-label="Text"'), picker.indexOf('aria-label="Lists &amp; quotes"'));
    const listGroup = picker.slice(picker.indexOf('aria-label="Lists &amp; quotes"'), picker.indexOf('aria-label="Media &amp; blocks"'));
    const mediaGroup = picker.slice(picker.indexOf('aria-label="Media &amp; blocks"'), picker.indexOf("No matching blocks"));
    assert.deepEqual([...textGroup.matchAll(/\("([^"]+)", "([^"]+)", "([^"]+)", "([^"]*)"\)/g)]
        .map(match => [match[1], match[3], match[4]]), [
        ["text", "Paragraph", ""], ["heading-1", "Heading 1", "#"], ["heading-2", "Heading 2", "##"],
        ["heading-3", "Heading 3", "###"], ["heading-4", "Heading 4", "####"],
    ]);
    assert.deepEqual([...listGroup.matchAll(/\("([^"]+)", "([^"]+)", "([^"]+)", "([^"]*)"\)/g)]
        .map(match => [match[1], match[3], match[4]]), [
        ["bullet-list", "Bulleted list", "-"], ["numbered-list", "Numbered list", "1."],
        ["quote", "Quote", ">"],
    ]);
    assert.deepEqual([...mediaGroup.matchAll(/\("([^"]+)", "([^"]+)", "([^"]+)"\)/g)]
        .map(match => [match[1], match[3]]), [
        ["image", "Image"], ["code", "Code block"], ["table", "Table"], ["divider", "Divider"],
    ]);
    assert.ok(textGroup.includes('data-block-kind="{{ kind }}"') && textGroup.includes('data-label="{{ label }}"'));
    assert.ok(listGroup.includes('data-block-kind="{{ kind }}"') && listGroup.includes('data-label="{{ label }}"'));
    assert.ok(mediaGroup.includes('data-block-kind="{{ kind }}"') && mediaGroup.includes('data-label="{{ label }}"'));
    assert.match(picker, /data-local-ai-gate data-ai-generate disabled/);
    assert.match(picker, /\{% if editor_ai_enabled %\}\s*<footer class="block-picker-footer">/);
});

test("block picker reuses original Lucide symbols and reference dimensions/themes", () => {
    for (const symbol of [
        "i-pilcrow", "i-heading-1", "i-heading-2", "i-heading-3", "i-heading-4",
        "i-list", "i-list-ordered", "i-quote", "i-image", "i-code-xml", "i-minus",
        "i-search", "i-sparkles",
    ]) {
        assert.ok(template.includes(`<symbol id="${symbol}" viewBox="0 0 24 24">`), symbol);
    }
    for (const path of [
        'M3 5h.01"/><path d="M3 12h.01"/><path d="M3 19h.01"/><path d="M8 5h13',
        'M11 5h10"/><path d="M11 12h10"/><path d="M11 19h10',
        'M16 3a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2 1 1 0 0 1 1 1v1a2 2 0 0 1-2 2',
        'M21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21'.replace("M21", "m21"),
        'm18 16 4-4-4-4"/><path d="m6 8-4 4 4 4"/><path d="m14.5 4-5 16',
        'M5 12h14',
        'm21 21-4.34-4.34"/><circle cx="11" cy="11" r="8"',
    ]) {
        assert.ok(template.includes(path), path);
    }
    assert.match(css, /\.mk-ui \.block-picker \{[\s\S]*--picker-width: 290px;[\s\S]*--picker-max-height: 420px;/);
    assert.match(css, /\.mk-ui \.block-picker \{[\s\S]*border-radius: 12px;[\s\S]*background: var\(--picker-bg\);/);
    assert.match(css, /\.mk-ui\[data-theme="light"\] \.block-picker \{[\s\S]*--picker-bg: #f8f8f8;/);
    assert.match(css, /\.mk-ui \.block-option,[\s\S]*?height: 34px;/);
    assert.match(css, /\.mk-ui \.block-icon \{[\s\S]*width: 18px;[\s\S]*height: 18px;/);
    assert.match(css, /\.mk-ui \.block-group:not\(\[hidden\]\) \+ \.block-group:not\(\[hidden\]\) \{/);
    assert.match(css, /\.mk-ui \.block-filter-area \{ flex: none;/);
    assert.match(css, /\.mk-ui \.block-scroll \{[\s\S]*overflow-y: auto;/);
    assert.match(css, /\.mk-ui \.block-picker-footer \{[\s\S]*flex: none;[\s\S]*border-top: 1px solid var\(--picker-line\);/);
    assert.match(css, /\.mk-ui \.block-ai-mark \{[\s\S]*color: #fff;/);
    assert.match(css, /\.mk-ui\[data-theme="light"\] \.block-ai-mark \{ color: #272727; \}/);
    assert.match(css, /\.mk-ui \.block-ai-action:is\(:hover, :focus-visible\) \.block-ai-mark \{ stroke: url\(#i-ai-gradient\); \}/);
    assert.match(css, /\.markletto-editor \.block-picker \{[\s\S]*z-index: 60;[\s\S]*border-radius: 16px 16px 0 0;/);
    assert.ok(!css.includes(".markletto-editor .add-menu"));
    assert.ok(!css.includes(".magic-item"));
    assert.ok(!css.includes(".menu-item"));
});
