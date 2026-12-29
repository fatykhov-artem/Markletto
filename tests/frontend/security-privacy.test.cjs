const assert = require("node:assert/strict");
const test = require("node:test");

function memoryStorage(initial = {}) {
    const values = new Map(Object.entries(initial));
    return {
        values,
        get length() { return values.size; },
        key(index) { return [...values.keys()][index] ?? null; },
        getItem(key) { return values.has(key) ? values.get(key) : null; },
        setItem(key, value) { values.set(key, String(value)); },
        removeItem(key) { values.delete(key); },
    };
}

test("external image policy blocks only external URLs while preserving saved Markdown", async () => {
    const {schema, safeImage, setAllowExternalImages, openMarkdown} = await import("../../app/editor/markdown.mjs");
    try {
        setAllowExternalImages(true);
        assert.equal(safeImage("https://example.test/photo.png"), "https://example.test/photo.png");
        assert.equal(safeImage("/media/images/00000000-0000-0000-0000-000000000000"),
            "/media/images/00000000-0000-0000-0000-000000000000");

        setAllowExternalImages(false);
        assert.equal(safeImage("https://example.test/photo.png"), null);
        assert.equal(safeImage("/media/images/00000000-0000-0000-0000-000000000000"),
            "/media/images/00000000-0000-0000-0000-000000000000");
        const rendered = schema.nodes.image.spec.toDOM({
            attrs: {src: "https://example.test/photo.png", alt: "Photo", title: null},
        });
        assert.equal(rendered[1].src, null);
        const source = '![Photo](https://example.test/photo.png "Caption")\n\nLocal ![Local](/media/images/00000000-0000-0000-0000-000000000000)';
        const opened = openMarkdown(source);
        assert.equal(opened.toMarkdown(opened.doc), source);
    } finally {
        setAllowExternalImages(true);
    }
});

test("upload error messages cover missing session confirmation and rate limiting", async () => {
    const {uploadErrorMessage} = await import("../../app/editor/images.mjs");
    assert.match(uploadErrorMessage(Object.assign(new Error("session"), {code: "session"})),
        /Could not confirm your editing session/);
    assert.match(uploadErrorMessage({status: 429}), /Too many requests/);
    assert.equal(uploadErrorMessage({status: 415}), "The image is invalid or unsupported.");
});

test("AI history uses tab sessionStorage and is hidden from opener-cloned tabs", async () => {
    const {
        TAB_NAME_PREFIX, createHistoryStore, historyKey, tabSessionStorage, tabToken, purgeLegacyHistory,
    } = await import("../../app/editor/ai/history.mjs");
    const scope = "article:/articles/tab-test";
    const backing = memoryStorage();
    const firstWindow = {name: "", sessionStorage: backing};
    const token = tabToken(firstWindow);
    assert.ok(firstWindow.name.startsWith(TAB_NAME_PREFIX));
    const firstStorage = tabSessionStorage(firstWindow);
    const store = createHistoryStore(firstStorage, scope);
    store.save([{role: "user", text: "Private question", context: "Private selection"}]);
    const raw = backing.getItem(historyKey(scope));
    assert.ok(raw.includes("Private question"));

    // Reload of the same tab keeps window.name and sessionStorage.
    const reloadedWindow = {name: firstWindow.name, sessionStorage: backing};
    const reloaded = createHistoryStore(tabSessionStorage(reloadedWindow), scope);
    assert.equal(reloaded.load()[0].text, "Private question");

    // A tab opened through window.opener gets a cloned sessionStorage but a fresh tab token.
    const clonedBacking = memoryStorage(Object.fromEntries(backing.values));
    const clonedWindow = {name: "", sessionStorage: clonedBacking};
    assert.notEqual(tabToken(clonedWindow), token);
    const clonedStore = createHistoryStore(tabSessionStorage(clonedWindow), scope);
    assert.deepEqual(clonedStore.load(), []);
    clonedStore.save([{role: "user", text: "New tab only"}]);
    assert.equal(clonedStore.load()[0].text, "New tab only");
    assert.equal(reloaded.load()[0].text, "Private question");
});

test("legacy localStorage history purge removes only known Markletto history keys", async () => {
    const {HISTORY_PREFIX, purgeLegacyHistory} = await import("../../app/editor/ai/history.mjs");
    const local = memoryStorage({
        [`${HISTORY_PREFIX}article:/articles/old`]: JSON.stringify({version: 2, messages: []}),
        [`${HISTORY_PREFIX}draft:old`]: "{}",
        "markletto.ai.model": "model-a",
        "markletto.ai.panel-height": "360",
        "unrelated.history.v1": "keep",
    });
    assert.equal(purgeLegacyHistory(local), 2);
    assert.equal(local.getItem(`${HISTORY_PREFIX}article:/articles/old`), null);
    assert.equal(local.getItem("markletto.ai.model"), "model-a");
    assert.equal(local.getItem("markletto.ai.panel-height"), "360");
    assert.equal(local.getItem("unrelated.history.v1"), "keep");
    assert.equal(local.length, 3);
});
