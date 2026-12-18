const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const test = require("node:test");

test("storage helpers format quota minus usage and never confuse it with GPU memory", async () => {
    const {bytesLabel, freeSpaceText, freeSpaceValue, modelSpaceWarning, storageFreeBytes} =
        await import("../../app/editor/ai/storage.mjs");
    assert.equal(bytesLabel(290_845_588), "291 MB");
    assert.equal(bytesLabel(1_250_000_000), "1.25 GB");
    assert.equal(storageFreeBytes({quota: 4e9, usage: 0.8e9}), 3.2e9);
    assert.equal(storageFreeBytes({quota: 1e9, usage: 2e9}), 0);
    assert.equal(storageFreeBytes(null), null);
    assert.equal(storageFreeBytes({quota: "NaN", usage: 1}), null);
    assert.equal(freeSpaceValue(3.2e9), "≈ 3.2 GB");
    assert.equal(freeSpaceValue(null), "Unknown");
    assert.equal(freeSpaceText(3.2e9), "Free space: ≈ 3.2 GB");
    assert.equal(freeSpaceText(500e6), "Free space: ≈ 500 MB");
    assert.equal(freeSpaceText(null), "Free space: Unknown");
    const model = {bytes: 2.3e9, vramMB: 100};
    assert.equal(modelSpaceWarning(model, 1.2e9),
        "Not enough free space: this model needs ≈ 2.3 GB, but ≈ 1.2 GB is available.");
    assert.equal(modelSpaceWarning(model, 3e9), "");
    assert.equal(modelSpaceWarning({...model, bytes: undefined}, 1.2e9), "");
    assert.equal(modelSpaceWarning(model, null), "");
});

test("cache status distinguishes complete downloads from removable partial leftovers", async () => {
    const [{models}, {getModelCacheStatus, hasModelData}] = await Promise.all([
        import("../../app/editor/ai/catalog.mjs"), import("../../app/editor/ai/model-cache.mjs"),
    ]);
    const [model] = models;
    const records = Array.from({length: model.shards}, (_, i) => ({dataPath: `params_shard_${i}.bin`}));
    const entries = new Map();
    const caches = {async match(url, {cacheName}) { return entries.get(`${cacheName}|${url}`)?.(); }};
    assert.deepEqual(await getModelCacheStatus(caches), {complete: [], local: [], unknown: []});
    assert.equal(await hasModelData(caches, model.id), false);

    entries.set(`webllm/config|${model.base}mlc-chat-config.json`, () => new Response("{}"));
    assert.equal(await hasModelData(caches, model.id), true);
    assert.deepEqual(await getModelCacheStatus(caches), {complete: [], local: [model.id], unknown: []});

    entries.delete(`webllm/config|${model.base}mlc-chat-config.json`);
    entries.set(`webllm/model|${model.base}tensor-cache.json`, () => Response.json({records}));
    assert.equal(await hasModelData(caches, model.id), true);
    assert.deepEqual(await getModelCacheStatus(caches), {complete: [], local: [model.id], unknown: []});

    // An interrupted download may leave a known shard without any manifest.
    entries.delete(`webllm/model|${model.base}tensor-cache.json`);
    entries.set(`webllm/model|${model.base}params_shard_2.bin`, () => new Response("shard"));
    assert.equal(await hasModelData(caches, model.id), true);
    assert.deepEqual(await getModelCacheStatus(caches), {complete: [], local: [model.id], unknown: []});
    entries.delete(`webllm/model|${model.base}params_shard_2.bin`);

    // A corrupt manifest does not hide known shards from partial detection.
    entries.set(`webllm/model|${model.base}tensor-cache.json`, () => new Response("not json"));
    entries.set(`webllm/model|${model.base}params_shard_0.bin`, () => new Response("shard"));
    assert.equal(await hasModelData(caches, model.id), true);
    assert.deepEqual(await getModelCacheStatus(caches), {complete: [], local: [model.id], unknown: []});
    entries.delete(`webllm/model|${model.base}params_shard_0.bin`);

    entries.set(`webllm/model|${model.base}tensor-cache.json`, () => Response.json({records}));
    entries.set(`webllm/config|${model.base}mlc-chat-config.json`, () => new Response("{}"));
    entries.set(`webllm/model|${model.base}tokenizer.json`, () => new Response("tokenizer"));
    entries.set(`webllm/wasm|${model.library}`, () => new Response("wasm"));
    for (const {dataPath} of records) {
        entries.set(`webllm/model|${model.base}${dataPath}`, () => new Response("shard"));
    }
    assert.deepEqual(await getModelCacheStatus(caches), {complete: [model.id], local: [model.id], unknown: []});
    entries.delete(`webllm/config|${model.base}mlc-chat-config.json`);
    assert.deepEqual(await getModelCacheStatus(caches), {complete: [], local: [model.id], unknown: []});
    // WebLLM's deleteTensorCache removes shards but can leave tensor-cache.json.
    entries.delete(`webllm/model|${model.base}tokenizer.json`);
    entries.delete(`webllm/wasm|${model.library}`);
    for (const {dataPath} of records) entries.delete(`webllm/model|${model.base}${dataPath}`);
    assert.deepEqual(await getModelCacheStatus(caches), {complete: [], local: [model.id], unknown: []});
    entries.delete(`webllm/model|${model.base}tensor-cache.json`);
    assert.deepEqual(await getModelCacheStatus(caches), {complete: [], local: [], unknown: []});

    const failing = {async match() { throw new Error("CacheStorage unavailable"); }};
    const status = await getModelCacheStatus(failing);
    assert.deepEqual(status.complete, []);
    assert.deepEqual(status.local, []);
    assert.ok(status.unknown.includes(model.id));
});

test("AI storage UI icons, controls and CSS match the current panel design", () => {
    const root = join(__dirname, "../..");
    const template = readFileSync(join(root, "app/templates/index.html"), "utf8");
    const css = readFileSync(join(root, "app/static/css/design-system.css"), "utf8");
    for (const part of ['class="picker-heading ai-picker-heading"', 'id="free-space"',
        'Free space: <strong id="free-space">Unknown</strong>',
        'id="space-warning"', 'id="picker-error"',
        'id="model-delete-button"', 'class="icon-button ai-model-trash"', 'title="Delete model"',
        'class="ai-trash-glyph"', 'id="delete-confirm"', 'class="delete-dialog ai-delete-dialog"',
        'id="delete-title"', 'id="delete-description"', 'class="control danger ai-install ai-delete-confirm"',
        'id="picker-title">Choose a model']) {
        assert.ok(template.includes(part), part);
    }
    assert.match(template, /<svg class="ai-trash-glyph"[^>]*viewBox="0 0 24 24"/);
    assert.ok(template.includes("M3 6h18") && template.includes("M10 11v6m4-6v6"));
    assert.match(css, /\.ai-picker-heading \{[^}]*justify-content: space-between/s);
    assert.match(css, /\.ai-free-space strong \{ font-weight: 600; color: var\(--ai-text\)/);
    assert.match(css, /\.ai-model-row \{[^}]*grid-template-columns: minmax\(0, 1fr\) 32px;[^}]*height: 70px;/s);
    assert.match(css, /\.ai-model-meta \{[^}]*flex-wrap: nowrap;[^}]*height: 21px;/s);
    assert.match(css, /\.ai-model-trash \{[^}]*width: 32px; height: 32px;/s);
    assert.match(css, /\.ai-model-trash:hover:not\(:disabled\) \{ color: var\(--ai-red\); border-color: var\(--ai-red\)/);
    assert.match(css, /\.ai-model-trash \.ai-trash-glyph \{[^}]*width: 17px; height: 17px;/s);
    assert.match(css, /\.ai-delete-dialog \{[^}]*width: min\(382px, calc\(100% - 32px\)\)/s);
    assert.match(css, /@media[^{]*\{[\s\S]*\.ai-model-trash \{ width: 38px; height: 38px; min-height: 38px; min-width: 38px; \}/);
});
