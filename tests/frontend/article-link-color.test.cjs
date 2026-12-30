const test = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");

const root = join(__dirname, "../..");
const css = readFileSync(join(root, "app/static/css/design-system.css"), "utf8");
const tableCss = readFileSync(join(root, "app/static/css/table-ui.css"), "utf8");

test("article and editor links share the existing blue link token in both themes", () => {
    const dark = css.match(/\.mk-ui\s*\{([\s\S]*?)\n\}/)[1];
    const light = css.match(/\.mk-ui\[data-theme="light"\]\s*\{([\s\S]*?)\n\}/)[1];
    assert.match(dark, /--link-blue:\s*#438beb;/);
    assert.match(light, /--link-blue:\s*#256fcb;/);
    assert.match(css, /\.mk-ui :is\(\.article-body,\.markdown-content\) a \{ color: var\(--link-blue\); text-decoration: underline; \}/);
    assert.doesNotMatch(css, /\.mk-ui :is\(\.article-body,\.markdown-content\) a \{ color: inherit;/);
    assert.match(css, /\.mk-ui :is\(\.article-body,\.markdown-content\) u \{ text-decoration: underline; \}/);
    assert.doesNotMatch(css, /:is\(\.article-body,\.markdown-content\) u \{[^}]*color:/);
});

test("editor table cell links use the same blue while underlines stay neutral", () => {
    assert.match(tableCss, /\.mk-ui \.mk-table-ui \.cell-content a\{color:var\(--link-blue\);text-decoration:underline;/);
    assert.match(tableCss, /\.mk-ui \.mk-table-ui \.cell-input a\{color:var\(--link-blue\);text-decoration:underline;/);
    assert.doesNotMatch(tableCss, /\.cell-(?:content|input) a\{color:inherit/);
});
