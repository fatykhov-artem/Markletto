const assert = require("node:assert/strict");
const test = require("node:test");
const path = require("node:path");
const esbuild = require("esbuild");

let loads = 0;

async function loadWorker() {
    const {models} = await import("../../app/editor/ai/catalog.mjs");
    const ids = models.map(model => model.id);
    const result = await esbuild.build({
        entryPoints: [path.resolve(__dirname, "../../app/editor/ai/worker.mjs")],
        bundle: true, write: false, format: "esm", platform: "browser", logLevel: "silent",
        plugins: [{
            name: "worker-stub",
            setup(build) {
                build.onResolve({filter: /^@mlc-ai\/web-llm$/}, () => ({path: "webllm", namespace: "worker-stub"}));
                build.onResolve({filter: /^\.\/webllm-context\.mjs$/}, args => args.importer.endsWith("worker.mjs")
                    ? {path: "context", namespace: "worker-stub"} : null);
                build.onLoad({filter: /^webllm$/, namespace: "worker-stub"}, () => ({
                    loader: "js",
                    contents: `
                        export const prebuiltAppConfig = {model_list: ${JSON.stringify(ids.map(model_id => ({model_id})))}};
                        const deletes = () => globalThis.__workerDeletes ??= [];
                        export async function deleteModelInCache(id) {
                            deletes().push(["model", id]);
                            if (globalThis.__workerDeleteFailure === "model") throw new Error("network unavailable");
                        }
                        export async function deleteChatConfigInCache(id) { deletes().push(["config", id]); }
                        export async function deleteModelWasmInCache(id) { deletes().push(["wasm", id]); }
                        export class MLCEngine {
                            constructor() { globalThis.__workerEngine = this; this.interrupts = 0; }
                            setInitProgressCallback(callback) { this.progressCallback = callback; }
                            async reload(id) {
                                await this.unload();
                                this.unloaded = undefined;
                                if (globalThis.__workerLoadBefore) await globalThis.__workerLoadBefore(this, id);
                                if (globalThis.__workerLoadError) throw globalThis.__workerLoadError;
                                this.loaded = id;
                            }
                            getLLMStates() { return ["model", {}, {}]; }
                            async unload() { this.unloaded = true; }
                            async interruptGenerate() { this.interrupts++; }
                            get chat() { return {completions: {create: request => globalThis.__workerCreate(request)}}; }
                        }
                    `,
                }));
                build.onLoad({filter: /^context$/, namespace: "worker-stub"}, () => ({
                    loader: "js",
                    contents: `
                        export const thinkingOptions = () => undefined;
                        export const measureContext = () => ({
                            messages: [{role: "system", content: "System"}, {role: "user", content: "User"}],
                            extra_body: undefined,
                            budget: {window: 1024, used: 4, limit: 900, total: 20, output: 64, issue: null},
                            prefix: 0,
                        });
                    `,
                }));
            },
        }],
    });
    // A unique suffix busts the ESM cache so each test gets a fresh worker module.
    const source = `${result.outputFiles[0].text}\n// harness ${++loads}\n`;
    globalThis.__workerDeletes = [];
    globalThis.__workerProgress = [];
    globalThis.__workerLoadError = null;
    globalThis.__workerLoadBefore = null;
    const listeners = [];
    const waiting = new Map();
    let nextId = 0;
    globalThis.self = {
        addEventListener(type, listener) {
            if (type === "message") listeners.push(listener);
        },
        postMessage(message) {
            if (message.type === "progress") {
                globalThis.__workerProgress.push({id: message.id, value: message.value});
                return;
            }
            const request = waiting.get(message.id);
            if (!request) return;
            waiting.delete(message.id);
            clearTimeout(request.timer);
            if (message.type === "result") request.resolve(message.value);
            else request.reject(Object.assign(new Error("worker error"), {code: message.value, meta: message.meta}));
        },
    };
    await import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`);
    const engine = globalThis.__workerEngine;
    function call(type, args = []) {
        return new Promise((resolve, reject) => {
            const id = ++nextId;
            const timer = setTimeout(() => {
                waiting.delete(id);
                reject(new Error(`No worker reply for ${type}.`));
            }, 2000);
            waiting.set(id, {resolve, reject, timer});
            for (const listener of listeners) listener({data: {id, type, args}});
        });
    }
    return {call, engine, ids, models};
}

function cachedFixture(modelsToSeed) {
    const entries = new Map();
    const seed = model => {
        const records = Array.from({length: model.shards}, (_, i) => ({dataPath: `params_shard_${i}.bin`}));
        entries.set(`webllm/model|${model.base}tensor-cache.json`, () => Response.json({records}));
        entries.set(`webllm/model|${model.base}tokenizer.json`, () => new Response("tokenizer"));
        entries.set(`webllm/config|${model.base}mlc-chat-config.json`, () => new Response("{}"));
        if (model.packageManifest) {
            entries.set(`webllm/config|${model.base}${model.packageManifest}`, () => new Response("{}"));
        }
        entries.set(`webllm/wasm|${model.library}`, () => new Response("wasm"));
        for (const {dataPath} of records) {
            entries.set(`webllm/model|${model.base}${dataPath}`, () => new Response("shard"));
        }
    };
    for (const model of modelsToSeed) seed(model);
    const caches = {
        entries,
        async match(url, {cacheName}) { return entries.get(`${cacheName}|${url}`)?.(); },
        async open(scope) {
            return {async delete(url) { return entries.delete(`${scope}|${url}`); }};
        },
    };
    return {entries, caches, seed};
}

test("worker abort interrupts an active operation, stays usable and keeps cancelled non-fatal", async () => {
    const {call, engine, ids} = await loadWorker();
    await call("load", [ids[0]]);
    assert.equal(engine.loaded, ids[0]);

    let release;
    const requests = [];
    globalThis.__workerCreate = request => {
        requests.push(request);
        return new Promise(resolve => { release = resolve; });
    };
    const operation = call("operation", [{mode: "generate", instruction: "Write"}]); // eslint-disable-line no-unused-vars
    assert.equal(requests.length, 1);
    assert.equal(requests[0].max_tokens, 64);
    assert.equal(engine.interrupts, 0);
    await call("interrupt");
    assert.equal(engine.interrupts, 1);
    release({choices: [{finish_reason: "abort", message: {content: "Partial answer"}}]});
    await assert.rejects(operation, error => error.code === "cancelled");

    globalThis.__workerCreate = async () => ({
        choices: [{finish_reason: "stop", message: {content: "Fresh answer"}}],
    });
    assert.equal(await call("operation", [{mode: "generate", instruction: "Again"}]), "Fresh answer");

    let reject;
    globalThis.__workerCreate = () => new Promise((_, fail) => { reject = fail; });
    const failing = call("operation", [{mode: "generate", instruction: "Fail"}]);
    const rejection = assert.rejects(failing, error => error.code === "cancelled");
    await call("interrupt");
    reject(new Error("device lost"));
    await rejection;
    assert.equal(engine.unloaded, undefined);
});

test("worker maps finish reasons and clears an interrupt that arrived while idle", async () => {
    const {call, engine, ids} = await loadWorker();
    await call("load", [ids[0]]);
    await call("interrupt");
    assert.equal(engine.interrupts, 1);
    globalThis.__workerCreate = async () => ({
        choices: [{finish_reason: "stop", message: {content: "After idle interrupt"}}],
    });
    assert.equal(await call("operation", [{mode: "generate", instruction: "Write"}]), "After idle interrupt");

    globalThis.__workerCreate = async () => ({
        choices: [{finish_reason: "length", message: {content: "Partial"}}],
    });
    await assert.rejects(call("operation", [{mode: "generate", instruction: "Long"}]),
        error => error.code === "length");

    globalThis.__workerCreate = async () => ({
        choices: [{finish_reason: "content_filter", message: {content: "Blocked"}}],
    });
    await assert.rejects(call("operation", [{mode: "generate", instruction: "Blocked"}]),
        error => error.code === "worker");
});

test("worker deletes only the selected model cache and preserves a shared WASM library", async () => {
    const {call, ids, models} = await loadWorker();
    await assert.rejects(call("deleteModel", ["not-a-model"]));
    const target = models[0];
    const first = cachedFixture([target]);
    globalThis.self.caches = first.caches;
    assert.equal(await call("deleteModel", [target.id]), true);
    assert.deepEqual(globalThis.__workerDeletes, [
        ["model", target.id], ["config", target.id], ["wasm", target.id],
    ]);
    assert.equal([...first.entries.keys()].some(key => key.includes(target.base) ||
        key.includes(target.library)), false);
    delete globalThis.self.caches;

    const shared = models.find(item => models.some(other => other.id !== item.id &&
        other.library === item.library));
    assert.ok(shared, "catalog should contain models sharing a WASM library");
    const other = models.find(item => item.id !== shared.id && item.library === shared.library);
    const both = cachedFixture([shared, other]);
    globalThis.self.caches = both.caches;
    globalThis.__workerDeletes = [];
    assert.equal(await call("deleteModel", [shared.id]), true);
    assert.deepEqual(globalThis.__workerDeletes, [
        ["model", shared.id], ["config", shared.id],
    ]);
    assert.equal([...both.entries.keys()].some(key => key.includes(shared.base)), false);
    assert.ok([...both.entries.keys()].some(key => key.includes(other.base)));
    assert.equal(both.entries.has(`webllm/wasm|${shared.library}`), true);
    delete globalThis.self.caches;
    assert.ok(ids.includes(shared.id) && ids.includes(other.id));
});

test("worker cleans interrupted downloads without tensor-cache.json and avoids network cache.add", async () => {
    const {call, models} = await loadWorker();
    const model = models[0];
    const cache = cachedFixture([]);
    cache.entries.set(`webllm/model|${model.base}tokenizer.json`, () => new Response("tokenizer"));
    cache.entries.set(`webllm/config|${model.base}mlc-chat-config.json`, () => new Response("{}"));
    cache.entries.set(`webllm/wasm|${model.library}`, () => new Response("wasm"));
    globalThis.self.caches = cache.caches;
    const originalFetch = globalThis.fetch;
    globalThis.fetch = () => { throw new Error("Network must not be used for cache deletion."); };
    try {
        assert.equal(await call("deleteModel", [model.id]), true);
    } finally {
        globalThis.fetch = originalFetch;
    }
    assert.deepEqual(globalThis.__workerDeletes, [
        ["config", model.id], ["wasm", model.id],
    ]);
    assert.equal(cache.entries.size, 0);

    // Config-only leftovers are also removed without a manifest or network request.
    cache.entries.set(`webllm/config|${model.base}mlc-chat-config.json`, () => new Response("{}"));
    globalThis.__workerDeletes = [];
    assert.equal(await call("deleteModel", [model.id]), true);
    assert.deepEqual(globalThis.__workerDeletes, [["config", model.id], ["wasm", model.id]]);
    delete globalThis.self.caches;
});

test("worker removes a lone known shard without a manifest and reports unverified cleanup", async () => {
    const {call, models} = await loadWorker();
    const model = models[0];
    const cache = cachedFixture([]);
    const shard = `webllm/model|${model.base}params_shard_3.bin`;
    cache.entries.set(shard, () => new Response("shard"));
    globalThis.self.caches = cache.caches;
    assert.equal(await call("deleteModel", [model.id]), true);
    assert.equal(cache.entries.has(shard), false);

    const unique = models.find(item => models.every(other =>
        other === item || (other.base !== item.base && other.library !== item.library)));
    assert.ok(unique, "catalog should contain a model with unique cache artifacts");
    const failing = {
        entries: new Map([[`webllm/model|${unique.base}params_shard_0.bin`, () => new Response("shard")]]),
        async match() { throw new Error("CacheStorage unavailable"); },
        async open(scope) {
            return {async delete(url) { failing.entries.delete(`${scope}|${url}`); return true; }};
        },
    };
    globalThis.self.caches = failing;
    assert.equal(await call("deleteModel", [unique.id]), false);
    delete globalThis.self.caches;
});

test("worker does not report success when only tensor-cache remains", async () => {
    const {call, models} = await loadWorker();
    const model = models[0];
    const cache = cachedFixture([model]);
    const originalOpen = cache.caches.open;
    cache.caches.open = async scope => {
        const opened = await originalOpen(scope);
        return {
            async delete(url) {
                if (scope === "webllm/model" && url.endsWith("tensor-cache.json")) return false;
                return opened.delete(url);
            },
        };
    };
    globalThis.self.caches = cache.caches;
    assert.equal(await call("deleteModel", [model.id]), false);
    assert.equal(cache.entries.has(`webllm/model|${model.base}tensor-cache.json`), true);
    delete globalThis.self.caches;
});

test("worker classifies load failures with model, stage and exception diagnostics", async () => {
    const {call, ids} = await loadWorker();
    const cases = [
        [new DOMException("Failed to execute 'add' on 'Cache': Quota exceeded.", "QuotaExceededError"), "storage"],
        [new TypeError("Failed to fetch"), "network"],
        [new TypeError("Cache.add() encountered a network error"), "network"],
        [Object.assign(new Error("The WebGPU device was lost while loading the model. This issue often occurs due to running out of memory (OOM)."),
            {name: "DeviceLostError"}), "gpu-lost"],
        [new Error("Out of memory allocating WebGPU buffer"), "gpu-oom"],
        [new Error("Cannot fetch https://example.invalid/model"), "cache"],
    ];
    for (const [error, code] of cases) {
        globalThis.__workerLoadError = error;
        try {
            await assert.rejects(call("load", [ids[0]]), rejected => {
                assert.equal(rejected.code, code);
                assert.equal(rejected.meta.modelId, ids[0]);
                assert.equal(rejected.meta.webllmVersion, "0.2.89");
                assert.equal(rejected.meta.stage, "downloading");
                assert.equal(rejected.meta.workerState.active, null);
                assert.equal(rejected.meta.exception.name, error.name);
                assert.match(rejected.meta.exception.message, /Quota|fetch|network|device|memory|Cannot/);
                return true;
            });
        } finally {
            globalThis.__workerLoadError = null;
        }
    }
});

test("worker separates download progress from cache loading and GPU initialization", async () => {
    const {call, ids} = await loadWorker();
    globalThis.__workerLoadBefore = async current => {
        const report = (progress, text) => current.progressCallback?.({progress, text});
        report(0, "Start to fetch params");
        report(0.4, "Fetching param cache[1/2]: 40MB fetched. 40% completed, 1 secs elapsed.");
        report(0.9, "Fetching param cache[2/2]: 90MB fetched. 90% completed, 2 secs elapsed.");
        // WebLLM 0.2.89 resets progress to zero for the cache loading phase.
        report(0.2, "Loading model from cache[1/2]: 20MB loaded. 20% completed, 2 secs elapsed.");
        report(0.6, "Loading GPU shader modules[1/2]: 50% completed, 3 secs elapsed.");
        report(1, "Finish loading on WebGPU");
    };
    try {
        await call("load", [ids[0]]);
    } finally {
        globalThis.__workerLoadBefore = null;
    }
    const events = globalThis.__workerProgress
        .map(entry => entry.value)
        .filter(value => value && typeof value === "object" && "phase" in value);
    assert.deepEqual(events, [
        {phase: "downloading"},
        {phase: "downloading", progress: 0},
        {phase: "downloading", progress: 0.4},
        {phase: "downloading", progress: 0.9},
        {phase: "initializing"},
        {phase: "initializing"},
        {phase: "initializing"},
    ]);
});

test("worker reports initialization failures and never marks an aborted load active", async () => {
    const {call, engine, ids} = await loadWorker();
    globalThis.__workerLoadBefore = async current => {
        current.progressCallback?.({progress: 0.4, text: "Loading model from cache[1/2]: 10MB loaded."});
        throw new Error("Pipeline compilation failed");
    };
    try {
        await assert.rejects(call("load", [ids[0]]), rejected => {
            assert.equal(rejected.code, "init");
            assert.equal(rejected.meta.stage, "initializing");
            assert.equal(rejected.meta.lastProgress, 0.4);
            return true;
        });
    } finally {
        globalThis.__workerLoadBefore = null;
    }
    assert.equal(engine.loaded, undefined, "failed initialization must not report the model as loaded");

    // WebLLM resolves reload() after an internal AbortError caused by device loss.
    globalThis.__workerLoadBefore = async current => { await current.unload(); };
    try {
        await assert.rejects(call("load", [ids[0]]), rejected => rejected.code === "gpu-lost");
    } finally {
        globalThis.__workerLoadBefore = null;
    }
    globalThis.__workerLoadError = Object.assign(new Error("aborted"), {name: "AbortError"});
    try {
        await assert.rejects(call("load", [ids[0]]), rejected => rejected.code === "cancelled");
    } finally {
        globalThis.__workerLoadError = null;
    }
    // A subsequent successful load works and ignores WebLLM's internal unload() at start.
    assert.equal(await call("load", [ids[0]]), undefined);
    assert.equal(engine.loaded, ids[0]);
});

test("worker reports failure if WebLLM deletion throws and direct cleanup cannot remove leftovers", async () => {
    const {call, models} = await loadWorker();
    const model = models[0];
    const cache = cachedFixture([model]);
    globalThis.self.caches = {
        async match(url, {cacheName}) { return cache.entries.get(`${cacheName}|${url}`)?.(); },
        async open() { return {async delete() { return false; }}; },
    };
    globalThis.__workerDeleteFailure = "model";
    try {
        assert.equal(await call("deleteModel", [model.id]), false);
    } finally {
        globalThis.__workerDeleteFailure = undefined;
        delete globalThis.self.caches;
    }
});
