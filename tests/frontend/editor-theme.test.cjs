const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const test = require("node:test");
const { runInNewContext } = require("node:vm");

const source = () => readFileSync(join(__dirname, "../../app/static/js/editor-theme.js"), "utf8");

function openEditor({ defaultTheme = "dark", storage, blocked = false }) {
    const body = { dataset: { theme: defaultTheme } };
    const icon = {setAttribute(name, value) { this[name] = value; }};
    const button = {
        setAttribute(name, value) { this[name] = value; },
        addEventListener(_type, listener) { this.click = listener; },
        querySelector: selector => selector === "#theme-icon" ? icon : null,
    };
    const document = {
        body,
        getElementById: () => button,
        addEventListener(_type, listener) { this.ready = listener; },
    };
    const localStorage = blocked ? {
        getItem() { throw new Error("storage blocked"); },
        setItem() { throw new Error("storage blocked"); },
    } : {
        getItem: key => storage.get(key),
        setItem: (key, value) => storage.set(key, value),
    };
    runInNewContext(source(), { document, localStorage });
    document.ready();
    return { body, button, icon };
}

test("clicking the editor theme switcher changes and restores the local preference", () => {
    const storage = new Map();
    const { body, button, icon } = openEditor({ storage });
    assert.equal(body.dataset.theme, "dark");
    assert.equal(button["aria-pressed"], "false");
    assert.equal(button["aria-label"], "Light theme");
    assert.equal(icon.href, "#i-moon");
    button.click();
    assert.equal(body.dataset.theme, "light");
    assert.equal(button["aria-pressed"], "true");
    assert.equal(button["aria-label"], "Dark theme");
    assert.equal(icon.href, "#i-sun");
    const reloaded = openEditor({ storage });
    assert.equal(reloaded.body.dataset.theme, "light");
    assert.equal(reloaded.icon.href, "#i-sun");
    reloaded.button.click();
    assert.equal(openEditor({ storage }).body.dataset.theme, "dark");
});

test("invalid or blocked storage cannot override the configured default or break switching", () => {
    const storage = new Map([["markletto.editor.theme", "invalid"]]);
    assert.equal(openEditor({ defaultTheme: "light", storage }).body.dataset.theme, "light");
    const { body, button } = openEditor({ defaultTheme: "light", blocked: true });
    button.click();
    assert.equal(body.dataset.theme, "dark");
    assert.equal(button["aria-pressed"], "false");
});
