const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const script = readFileSync(join(__dirname, "../../app/static/js/article.js"), "utf8");

test("copy buttons use the permanent URL and exact code text, not its markup", async () => {
    let codeButton;
    const buttons = [];
    const clipboard = [];
    const link = {href: "https://example.test/articles/public"};
    const status = {};
    const code = {
        textContent: "\n  print('<tag>')  \n",
        parentElement: {before(button) { codeButton = button; }},
    };
    const newButton = () => ({
        addEventListener(_, listener) { this.click = listener; },
    });
    const copyLink = newButton();
    const elements = {
        "article-content": {querySelectorAll: () => [code]},
        "copy-status": status,
        "public-article-link": link,
        "copy-article-link": copyLink,
    };
    vm.runInNewContext(script, {
        document: {
            addEventListener(_, listener) { listener(); },
            getElementById: (name) => elements[name],
            createElement() {
                const button = newButton();
                buttons.push(button);
                return button;
            },
        },
        navigator: {clipboard: {async writeText(text) { clipboard.push(text); }}},
    });

    assert.equal(buttons.length, 1);
    await codeButton.click();
    assert.equal(status.textContent, "Code copied.");
    await copyLink.click();
    assert.equal(status.textContent, "Link copied.");
    assert.deepEqual(clipboard, [code.textContent, link.href]);
});
