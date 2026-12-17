const assert = require("node:assert/strict");
const test = require("node:test");

test("the pinned catalog contains every requested release ID and preserves both installed selections", async () => {
    const [{models}, {prebuiltAppConfig}] = await Promise.all([
        import("../../app/editor/ai/catalog.mjs"), import("@mlc-ai/web-llm"),
    ]);
    const ids = [
        ...[0.8, 2, 4, 9].map(n => `Qwen3.5-${n}B`),
        ...[0.6, 1.7, 4, 8].map(n => `Qwen3-${n}B`),
        ...[0.5, 1.5, 3, 7].map(n => `Qwen2.5-${n}B-Instruct`),
        ...[0.5, 1.5, 7].map(n => `Qwen2-${n}B-Instruct`),
        "Ministral-3-3B-Instruct-2512-BF16", "Ministral-3-3B-Reasoning-2512",
        "DeepSeek-R1-Distill-Qwen-7B", "DeepSeek-R1-Distill-Llama-8B", "Phi-3.5-mini-instruct", "gemma-4-E2B-it",
    ].map(id => `${id}-q4f16_1-MLC`);
    assert.deepEqual(new Set(models.map(model => model.id)).size, models.length);
    for (const id of ids) {
        const model = models.find(item => item.id === id);
        assert.ok(model, `catalog is missing ${id}`);
        const upstream = prebuiltAppConfig.model_list.find(item => item.model_id === id);
        assert.ok(upstream, `${id} must be in the installed WebLLM release`);
        assert.equal(model.vramMB, upstream.vram_required_MB);
        assert.deepEqual(model.features, upstream.required_features ?? []);
        assert.equal(model.bufferBytes, upstream.buffer_size_required_bytes ?? 0);
        assert.equal(model.packageManifest, upstream.model_manifest);
        assert.equal(model.library.replace(/\/[a-f0-9]{40}\//, "/main/"), upstream.model_lib);
        assert.match(model.base, /\/resolve\/[a-f0-9]{40}\/$/);
        assert.ok(model.bytes > 0 && model.shards > 0 && model.parameters && model.family && model.license);
        assert.match(model.card, /^https:\/\//);
    }
    assert.equal(models[0].id, "Qwen2.5-0.5B-Instruct-q4f32_1-MLC");
    assert.ok(models[0].base.endsWith("/8e6ec5f417c7d0e1414703ef619b8a24686e3ab0/"));
    assert.equal(models[1].id, "Qwen2.5-1.5B-Instruct-q4f32_1-MLC");
    assert.ok(models[1].base.endsWith("/a822ee410075710c9673005eafa017b90136b85d/"));
});

test("only the four product recommendations lead the list without changing the saved default", async () => {
    const {models, orderedModels, modelTags} = await import("../../app/editor/ai/catalog.mjs");
    const ids = [
        "Qwen3-1.7B-q4f16_1-MLC", "Qwen3-4B-q4f16_1-MLC",
        "Phi-3.5-mini-instruct-q4f16_1-MLC", "Qwen2.5-1.5B-Instruct-q4f16_1-MLC",
    ];
    assert.deepEqual(orderedModels.slice(0, 4).map(model => model.id), ids);
    assert.deepEqual(new Set(orderedModels), new Set(models));
    for (const model of orderedModels) {
        const tags = modelTags(model).map(tag => tag.label);
        assert.ok(tags.length <= 3);
        assert.equal(tags.includes("Recommended"), ids.includes(model.id));
        assert.equal(tags.includes(model.resource), !ids.includes(model.id));
        assert.ok(!tags.some(tag => /\bRussian\b|Downloaded/.test(tag)));
    }
});

test("the popup is capped at 320px and flips within a scrolled visual viewport", async () => {
    const {listGeometry} = await import("../../app/editor/ai/model-picker.mjs");
    const viewport = {left: 0, top: 0, right: 800, bottom: 800, layoutHeight: 800};
    assert.deepEqual(listGeometry({left: 150, width: 400, top: 120, bottom: 170}, viewport), {
        left: 150, width: 400, maxHeight: 320, top: 176, bottom: null,
    });
    const small = {left: 20, top: 50, right: 340, bottom: 390, layoutHeight: 800};
    assert.deepEqual(listGeometry({left: 12, width: 360, top: 280, bottom: 330}, small), {
        left: 28, width: 304, maxHeight: 216, top: null, bottom: 526,
    });
    assert.equal(listGeometry({left: 30, width: 260, top: 430, bottom: 480}, small), null);
});

test("Gemma's package manifest is required for a Downloaded badge", async () => {
    const {models} = await import("../../app/editor/ai/catalog.mjs");
    const {hasCachedModel} = await import("../../app/editor/ai/model-cache.mjs");
    const model = models.find(item => item.family === "Gemma 4");
    const records = Array.from({length: model.shards}, (_, i) => ({dataPath: `params_shard_${i}.bin`}));
    let packageCached = false;
    const caches = {async match(url, {cacheName}) {
        if (url.endsWith("tensor-cache.json")) return Response.json({records});
        if (url.endsWith(model.packageManifest)) {
            assert.equal(cacheName, "webllm/config");
            if (!packageCached) return undefined;
        }
        return new Response("cached");
    }};
    assert.equal(await hasCachedModel(caches, model.id), false);
    packageCached = true;
    assert.equal(await hasCachedModel(caches, model.id), true);
});

test("the compatibility check rejects missing f16 and GPU buffer limits before loading", async () => {
    const [{models}, {assertWebGPU}] = await Promise.all([
        import("../../app/editor/ai/catalog.mjs"), import("../../app/editor/ai/model-ui.mjs"),
    ]);
    const adapter = {features: new Set(), limits: {maxStorageBufferBindingSize: 128 * 2 ** 20}};
    const window = {isSecureContext: true, Worker: Boolean, navigator: {gpu: {requestAdapter: async () => adapter}}};
    const gemma = models.find(item => item.family === "Gemma 4");
    await assertWebGPU(window, models[0]);
    await assert.rejects(assertWebGPU(window, gemma), /shader-f16/);
    adapter.features.add("shader-f16");
    await assert.rejects(assertWebGPU(window, gemma), /buffer size/);
    for (const limit of [192, 256]) {
        adapter.limits.maxStorageBufferBindingSize = limit * 2 ** 20;
        await assert.rejects(assertWebGPU(window, gemma), /buffer size/);
    }
    adapter.limits.maxStorageBufferBindingSize = 1024 * 2 ** 20;
    await assertWebGPU(window, gemma);
});

test("reasoning trace wrappers are not inserted into the article", async () => {
    const {finalModelText} = await import("../../app/editor/ai/model-answer.mjs");
    assert.equal(finalModelText("<think>\n\n</think>\n**Edited.**", "qwen"), "**Edited.**");
    assert.equal(finalModelText("[THINK]trace[/THINK]\nEdited.", "ministral"), "Edited.");
    assert.equal(finalModelText("<think>trace</think>\nEdited.", "deepseek"), "Edited.");
    assert.equal(finalModelText("<|channel>thought\ntrace<channel|>Edited.", "gemma"), "Edited.");
    assert.equal(finalModelText("<think>unfinished", "qwen"), "");
    assert.equal(finalModelText("Keep `<think>` literally.", null), "Keep `<think>` literally.");
    assert.equal(finalModelText("Before `</think>` after", "deepseek"), "Before `</think>` after");
    assert.equal(finalModelText("[THINK]trace[/THINK]\nUse `[/THINK]` literally.", "ministral"),
        "Use `[/THINK]` literally.");
});
