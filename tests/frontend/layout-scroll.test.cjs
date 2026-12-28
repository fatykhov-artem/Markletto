const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const test = require("node:test");

const root = join(__dirname, "../..");
const css = readFileSync(join(root, "app/static/css/design-system.css"), "utf8");

test("root reserves the classic scrollbar gutter to keep centered content stable", () => {
    assert.match(css, /(^|\n)html \{ scrollbar-gutter: stable; \}/);
});

test("published code blocks contain horizontal overscroll and leave vertical scrolling to the page", () => {
    const viewport = css.match(/\.mk-ui \.code-block \.code-viewport \{([^}]*)\}/)?.[1] || "";
    assert.match(viewport, /overscroll-behavior-x:\s*contain;/);
    assert.ok(!/(^|\n)\s*overscroll-behavior\s*:/.test(viewport));
    assert.match(viewport, /overflow:\s*auto;/);

    const collapsed = css.match(/\.mk-ui \.code-block\[data-collapsed="true"\] \.code-viewport \{([^}]*)\}/)?.[1] || "";
    assert.ok(collapsed);
    assert.match(collapsed, /overflow-y:\s*visible;/);
    assert.ok(!/overflow-y:\s*hidden/.test(collapsed));
    assert.ok(!/max-height:\s*calc/.test(collapsed));
    const collapsedViewportRules = [...css.matchAll(
        /\.mk-ui \.code-block\[data-collapsed="true"\] \.code-viewport \{([^}]*)\}/g,
    )].map(match => match[1]);
    assert.ok(collapsedViewportRules.every(body => !/max-height:\s*calc/.test(body)));

    const collapsedPre = css.match(
        /\.mk-ui \.code-block\[data-collapsed="true"\] \.code-viewport pre \{([^}]*)\}/,
    )?.[1] || "";
    assert.match(collapsedPre, /max-height:\s*calc\(6 \* var\(--code-line\)\);/);
    assert.match(collapsedPre, /overflow:\s*clip;/);
});
