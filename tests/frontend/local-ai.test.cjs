const assert = require("node:assert/strict");
const test = require("node:test");

const models = [{id: "small", name: "Small"}, {id: "large", name: "Large"}];

async function setup(overrides = {}) {
    const {createModelService, ModelCompatibilityError} = await import("../../app/editor/ai/model-service.mjs");
    const calls = [];
    const storage = {
        value: overrides.saved ?? null,
        getItem() { return this.value; },
        setItem(_, value) { this.value = value; },
    };
    const runtime = {
        async load(id, progress) {
            calls.push(`load ${id}`);
            progress({phase: "downloading", progress: 0.24});
            progress({phase: "initializing"});
        },
        async unload() { calls.push("unload"); },
        async operation(operation) { calls.push("operation"); return operation.instruction; },
        async budget() { calls.push("budget"); return {limit: 10}; },
        close() { calls.push("close"); },
        ...overrides.runtime,
    };
    const service = createModelService({
        models, storage, checkCompatibility: async () => {},
        checkCache: async id => id === "large",
        createRuntime: () => { calls.push("worker"); return runtime; },
        ...overrides.options?.(ModelCompatibilityError),
    });
    return {service, storage, calls};
}

test("AI button state follows runtime WebLLM readiness and loading phases", async () => {
    const {aiButtonState} = await import("../../app/editor/ai/model-ui.mjs");
    assert.equal(aiButtonState({phase: "idle", ready: false, selected: "small"}), "idle");
    assert.equal(aiButtonState({phase: "downloading", ready: false}), "loading");
    assert.equal(aiButtonState({phase: "initializing", ready: false}), "loading");
    assert.equal(aiButtonState({phase: "ready", ready: true}), "ready");
    assert.equal(aiButtonState({phase: "error", ready: false}), "error");
    assert.equal(aiButtonState(null), "idle");
});

test("saved selection does not start a worker, load a model, or enable generation", async () => {
    const {service, calls, storage} = await setup({saved: "large"});
    assert.equal(service.state.selected, "large");
    assert.equal(service.state.phase, "idle");
    assert.equal(service.state.ready, false);
    await assert.rejects(service.generateOperation({mode: "generate", instruction: "local"}), /not ready/i);
    assert.deepEqual(await service.cachedModels(), ["large"]);
    assert.deepEqual(calls, []);
    assert.equal(storage.value, "large");
});

test("Downloaded requires every pinned shard, config, tokenizer and WASM in WebLLM cache scopes", async () => {
    const [{models}, {hasCachedModel}] = await Promise.all([
        import("../../app/editor/ai/catalog.mjs"), import("../../app/editor/ai/model-cache.mjs"),
    ]);
    const [model] = models;
    const records = Array.from({length: model.shards}, (_, i) => ({dataPath: `params_shard_${i}.bin`}));
    const entries = new Map([
        [`webllm/model|${model.base}tensor-cache.json`, () => Response.json({records})],
        [`webllm/model|${model.base}tokenizer.json`, () => new Response("tokenizer")],
        [`webllm/config|${model.base}mlc-chat-config.json`, () => new Response("{}")],
        [`webllm/wasm|${model.library}`, () => new Response("wasm")],
        ...records.map(({dataPath}) => [`webllm/model|${model.base}${dataPath}`, () => new Response("shard")]),
    ]);
    const caches = {async match(url, {cacheName}) { return entries.get(`${cacheName}|${url}`)?.(); }};
    assert.equal(await hasCachedModel(caches, model.id), true);
    for (const [key, response] of [...entries]) {
        entries.delete(key);
        assert.equal(await hasCachedModel(caches, model.id), false, key);
        entries.set(key, response);
    }
    assert.equal(await hasCachedModel(caches, models[1].id), false);
});

test("Save reports real progress; switching unloads the previous model before loading another", async () => {
    const {service, calls, storage} = await setup();
    const states = [];
    service.subscribe(state => states.push([state.phase, state.progress]));
    await service.save("small");
    assert.deepEqual(states, [
        ["idle", null], ["initializing", null], ["downloading", 0.24], ["initializing", null], ["ready", null],
    ]);
    assert.equal(service.state.ready, true);
    assert.equal(await service.generateOperation({mode: "generate", instruction: "local"}), "local");
    await service.save("large");
    assert.deepEqual(calls, ["worker", "load small", "operation", "unload", "load large"]);
    assert.equal(storage.value, "large");
    assert.deepEqual(await service.cachedModels(), ["large"]);
    assert.equal(service.state.active, "large");
});

test("a second Save is blocked during loading and an error allows retry with the saved model", async () => {
    let rejectLoad;
    let first = true;
    let signalLoad;
    const started = new Promise(resolve => { signalLoad = resolve; });
    const {service, storage, calls} = await setup({
        runtime: {async load() {
            if (!first) return;
            first = false;
            await new Promise((_, reject) => { rejectLoad = reject; signalLoad(); });
        }},
    });
    const starting = service.save("small");
    await started;
    assert.equal(await service.save("large"), false);
    assert.equal(storage.value, "small");
    rejectLoad(new Error("network"));
    assert.equal(await starting, false);
    assert.equal(service.state.phase, "error");
    assert.deepEqual(calls, ["worker", "close"]);
    assert.equal(await service.save("small"), true);
    assert.equal(service.state.active, "small");
});

test("without WebGPU the selected model is retained but no model runtime is created", async () => {
    const {service, calls, storage} = await setup({
        options: CompatibilityError => ({
            checkCompatibility: async () => { throw new CompatibilityError("WebGPU is not available."); },
        }),
    });
    assert.equal(await service.save("small"), false);
    assert.equal(storage.value, "small");
    assert.equal(service.state.phase, "error");
    assert.match(service.state.error, /WebGPU/);
    assert.deepEqual(calls, []);
});

test("ready becomes unavailable after a worker crash or GPU loss and Save can restart it", async () => {
    const [{createModelService}, {connectWorker}] = await Promise.all([
        import("../../app/editor/ai/model-service.mjs"), import("../../app/editor/ai/worker-client.mjs"),
    ]);
    const workers = [];
    class Worker extends EventTarget {
        postMessage({id, type}) {
            assert.equal(type, "load");
            queueMicrotask(() => this.dispatchEvent(new MessageEvent("message", {data: {id, type: "result"}})));
        }
        terminate() { this.terminated = true; }
    }
    const service = createModelService({
        models, checkCompatibility: async () => {},
        createRuntime(onFatal) {
            const worker = new Worker();
            workers.push(worker);
            return connectWorker(worker, onFatal);
        },
    });
    await service.save("small");
    workers[0].dispatchEvent(new Event("error", {cancelable: true}));
    assert.equal(service.state.ready, false);
    assert.equal(service.state.phase, "error");
    assert.equal(workers[0].terminated, true);
    await service.save("small");
    assert.equal(workers.length, 2);
    workers[0].dispatchEvent(new Event("messageerror"));
    assert.equal(service.state.ready, true);
    workers[1].dispatchEvent(new MessageEvent("message", {data: {type: "fatal", value: "gpu"}}));
    assert.equal(service.state.ready, false);
    assert.match(service.state.error, /GPU/);
    await service.save("small");
    assert.equal(workers.length, 3);
    assert.equal(service.state.ready, true);
});

test("cache status exposes complete and partial local models without hiding existing cachedModels", async () => {
    const {service} = await setup({
        options: () => ({
            readCacheStatus: async () => ({complete: ["large"], local: ["large", "small"]}),
        }),
    });
    assert.deepEqual(await service.cacheStatus(), {complete: ["large"], local: ["large", "small"], unknown: []});
    assert.deepEqual(await service.cachedModels(), ["large"]);
    const {service: fallback} = await setup();
    assert.deepEqual(await fallback.cacheStatus(), {complete: ["large"], local: ["large"], unknown: []});
});

test("deleting a cached model unloads it only when active and uses the WebLLM delete API through the runtime", async () => {
    const {service, calls} = await setup({
        runtime: {async deleteModel(id) { calls.push(`delete ${id}`); return true; }},
    });
    assert.equal(await service.deleteModel("unknown"), false);
    assert.equal(await service.deleteModel("small"), true);
    assert.deepEqual(calls, ["worker", "delete small", "close"]);
    calls.length = 0;

    await service.save("small");
    calls.length = 0;
    assert.equal(await service.deleteModel("small"), true);
    assert.deepEqual(calls, ["unload", "delete small"]);
    assert.equal(service.state.ready, false);
    assert.equal(service.state.active, null);
    assert.equal(service.state.phase, "idle");

    calls.length = 0;
    await service.save("small");
    calls.length = 0;
    assert.equal(await service.deleteModel("large"), true);
    assert.deepEqual(calls, ["delete large"]);
    assert.equal(service.state.ready, true);
    assert.equal(service.state.active, "small");
});

test("deleting a model fails safely while busy or when the runtime cannot delete", async () => {
    let release;
    const {service, calls} = await setup({
        runtime: {
            operation: () => new Promise(resolve => { release = resolve; }),
            async deleteModel() { return false; },
        },
    });
    await service.save("small");
    const pending = service.generateOperation({mode: "generate", instruction: "x"});
    assert.equal(await service.deleteModel("small"), false);
    release("done");
    await pending;
    assert.equal(await service.deleteModel("small"), false);
});

test("cancelling an active operation interrupts the worker and keeps the model ready", async () => {
    let rejectOperation;
    let interrupts = 0;
    const {service, calls} = await setup({
        runtime: {
            operation: () => new Promise((_, reject) => { rejectOperation = reject; }),
            interrupt: async () => {
                interrupts++;
                calls.push("interrupt");
                rejectOperation(Object.assign(new Error("The model worker could not complete its operation."),
                    {code: "cancelled"}));
            },
        },
    });
    await service.save("small");
    assert.equal(await service.cancel(), false);
    assert.equal(interrupts, 0);
    const pending = service.generateOperation({mode: "generate", instruction: "Write"});
    assert.equal(service.busy, true);
    const rejection = assert.rejects(pending, error => error.code === "cancelled");
    assert.equal(await service.cancel(), true);
    await rejection;
    assert.equal(interrupts, 1);
    assert.equal(service.busy, false);
    assert.equal(service.state.ready, true);
    assert.equal(service.state.phase, "ready");
    assert.equal(await service.cancel(), false);
    assert.deepEqual(calls, ["worker", "load small", "interrupt"]);
});

test("a worker timeout invalidates readiness and a repeated Save creates a fresh worker", async () => {
    const [{createModelService}, {connectWorker}] = await Promise.all([
        import("../../app/editor/ai/model-service.mjs"), import("../../app/editor/ai/worker-client.mjs"),
    ]);
    const workers = [];
    class Worker extends EventTarget {
        constructor(ignoreBudget) {
            super();
            this.ignoreBudget = ignoreBudget;
        }
        postMessage({id, type}) {
            if (type === "budget" && this.ignoreBudget) return;
            queueMicrotask(() => this.dispatchEvent(new MessageEvent("message",
                {data: {id, type: "result", value: type === "budget" ? {limit: 10} : undefined}})));
        }
        terminate() { this.terminated = true; }
    }
    let created = 0;
    const service = createModelService({
        models, checkCompatibility: async () => {},
        createRuntime(onFatal) {
            const worker = new Worker(created === 0);
            workers.push(worker);
            created++;
            return connectWorker(worker, onFatal, 25);
        },
    });
    await service.save("small");
    assert.equal(service.state.ready, true);
    await assert.rejects(service.budget({mode: "generate", instruction: "x"}), /timed out/i);
    assert.equal(service.state.ready, false);
    assert.equal(service.state.phase, "error");
    assert.equal(workers[0].terminated, true);
    assert.equal(await service.save("small"), true);
    assert.equal(workers.length, 2);
    assert.equal(service.state.ready, true);
    assert.deepEqual(await service.budget({mode: "generate", instruction: "x"}), {limit: 10});
});

test("connectWorker timeout is fatal and rejects pending requests", async () => {
    const [{connectWorker}] = await Promise.all([import("../../app/editor/ai/worker-client.mjs")]);
    let fatal = null;
    class Worker extends EventTarget {
        postMessage() {}
        terminate() { this.terminated = true; }
    }
    const worker = new Worker();
    const runtime = connectWorker(worker, error => { fatal = error; }, 15);
    await assert.rejects(runtime.budget({}), /timed out/i);
    assert.ok(fatal);
    assert.equal(worker.terminated, true);
    await assert.rejects(runtime.operation({}), /timed out/i);
});

test("connectWorker sends interrupt requests and resolves their reply", async () => {
    const [{connectWorker}] = await Promise.all([import("../../app/editor/ai/worker-client.mjs")]);
    const sent = [];
    class Worker extends EventTarget {
        postMessage({id, type}) {
            sent.push(type);
            queueMicrotask(() => this.dispatchEvent(new MessageEvent("message",
                {data: {id, type: "result", value: type === "budget" ? {limit: 1} : undefined}})));
        }
        terminate() {}
    }
    const runtime = connectWorker(new Worker());
    assert.equal(await runtime.interrupt(), undefined);
    assert.deepEqual(await runtime.budget({mode: "generate", instruction: ""}), {limit: 1});
    assert.deepEqual(sent, ["interrupt", "budget"]);
});

test("cache recovery evicts only the pinned artifact actually rejected by WebLLM", async () => {
    const [{models}, {evictRejectedArtifact}] = await Promise.all([
        import("../../app/editor/ai/catalog.mjs"), import("../../app/editor/ai/model-cache.mjs"),
    ]);
    const [model] = models;
    const calls = [];
    const caches = {async open(scope) {
        return {async delete(url) { calls.push([scope, url]); return true; }};
    }};
    const config = `${model.base}mlc-chat-config.json`;
    assert.equal(await evictRejectedArtifact(caches, model.id, `${model.base}params_shard_0.bin`), false);
    assert.equal(await evictRejectedArtifact(caches, model.id, `${models[1].base}mlc-chat-config.json`), false);
    assert.equal(await evictRejectedArtifact(caches, model.id, config), true);
    assert.deepEqual(calls, [["webllm/config", config]]);
});

test("temporary network errors retry on fresh workers with bounded delay and recover", async () => {
    const {createModelService} = await import("../../app/editor/ai/model-service.mjs");
    const delays = [];
    const closed = [];
    let created = 0;
    let service;
    service = createModelService({
        models, checkCompatibility: async () => {}, retryDelays: [10, 20],
        sleep: async ms => {
            delays.push({ms, phase: service.state.phase, ready: service.state.ready, retrying: service.state.retrying});
        },
        createRuntime: () => {
            const attempt = created++;
            return {
                async load(id, progress) {
                    progress({phase: "downloading", progress: 0.25});
                    if (attempt < 2) {
                        throw Object.assign(new Error("Failed to fetch"), {
                            code: "network",
                            details: {
                                modelId: id, webllmVersion: "0.2.89", stage: "downloading",
                                lastProgress: 0.25, durationMs: 100,
                                exception: {name: "TypeError", message: "Failed to fetch"},
                                workerState: {busy: true, active: null, cancelled: false, aborted: false},
                            },
                        });
                    }
                },
                async unload() {}, close() { closed.push(attempt); },
            };
        },
    });
    assert.equal(await service.save("small"), true);
    assert.equal(created, 3);
    assert.deepEqual(delays.map(item => item.ms), [10, 20]);
    assert.ok(delays.every(item => !item.ready && item.retrying && item.phase === "downloading"));
    assert.deepEqual(closed, [0, 1]);
    assert.equal(service.state.ready, true);
    assert.equal(service.state.active, "small");
    assert.equal(service.state.phase, "ready");
    assert.equal(service.state.errorCode, null);
});

test("exhausted network retries report a network failure with secret-free diagnostics", async () => {
    const {createModelService} = await import("../../app/editor/ai/model-service.mjs");
    const warnings = [];
    let attempts = 0;
    const service = createModelService({
        models, checkCompatibility: async () => {}, retryDelays: [0],
        readStorageEstimate: async () => ({quota: 8e9, usage: 5e9}),
        logger: {warn: (...args) => warnings.push(args)},
        createRuntime: () => ({
            async load(id, progress) {
                attempts++;
                progress({phase: "downloading", progress: 0.3});
                throw Object.assign(new Error("Failed to fetch"), {
                    code: "network",
                    details: {
                        modelId: id, webllmVersion: "0.2.89", stage: "downloading",
                        lastProgress: 0.3, durationMs: 321,
                        exception: {name: "TypeError", message: "Failed to fetch"},
                        workerState: {busy: true, active: null, cancelled: false, aborted: false},
                    },
                });
            },
            async unload() {}, close() {},
        }),
    });
    assert.equal(await service.save("small"), false);
    assert.equal(attempts, 2);
    assert.equal(service.state.ready, false);
    assert.equal(service.state.active, null);
    assert.equal(service.state.phase, "error");
    assert.equal(service.state.errorCode, "network");
    assert.equal(service.state.errorTitle, "Network error");
    assert.match(service.state.error, /network error/i);
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(warnings.length, 1);
    const [label, entry] = warnings[0];
    assert.equal(label, "Markletto local AI failure");
    assert.equal(entry.modelId, "small");
    assert.equal(entry.webllmVersion, "0.2.89");
    assert.equal(entry.stage, "downloading");
    assert.equal(entry.lastProgress, 0.3);
    assert.equal(entry.quota, 8e9);
    assert.equal(entry.usage, 5e9);
    assert.equal(entry.durationMs, 321);
    assert.equal(entry.errorCode, "network");
    assert.equal(entry.exception.name, "TypeError");
    assert.equal(entry.workerState.active, null);
});

test("non-network model failures keep their own category and are not retried", async () => {
    const {createModelService, MODEL_ERROR_MESSAGES} = await import("../../app/editor/ai/model-service.mjs");
    const expectations = [
        ["storage", "Browser storage is full"],
        ["stalled", "Download stalled"],
        ["gpu-oom", "Not enough GPU memory"],
        ["gpu-lost", "GPU device lost"],
        ["init", "Model initialization failed"],
        ["cache", "Model cache error"],
        ["unknown", "Couldn't load this model"],
    ];
    for (const [code, title] of expectations) {
        let attempts = 0;
        const service = createModelService({
            models, checkCompatibility: async () => {},
            logger: {warn() {}},
            createRuntime: () => ({
                async load() {
                    attempts++;
                    throw Object.assign(new Error("failure"), {code});
                },
                async unload() {}, close() {},
            }),
        });
        assert.equal(await service.save("small"), false, code);
        assert.equal(attempts, 1, code);
        assert.equal(service.state.ready, false);
        assert.equal(service.state.active, null);
        assert.equal(service.state.errorCode, code);
        assert.equal(service.state.errorTitle, title);
        assert.equal(service.state.error, MODEL_ERROR_MESSAGES[code].message);
    }
});

test("connectWorker keeps long loads alive while progress arrives and reports stalled downloads", async () => {
    const {connectWorker} = await import("../../app/editor/ai/worker-client.mjs");
    class ProgressWorker extends EventTarget {
        constructor() {
            super();
            this.timer = null;
            this.terminated = false;
        }
        postMessage({id, type}) {
            if (type !== "load") return;
            let count = 0;
            this.timer = setInterval(() => {
                count++;
                this.dispatchEvent(new MessageEvent("message", {data: {id, type: "progress", value: {phase: "downloading", progress: count / 10}}}));
                if (count >= 6) {
                    clearInterval(this.timer);
                    this.timer = null;
                    this.dispatchEvent(new MessageEvent("message", {data: {id, type: "result"}}));
                }
            }, 8);
        }
        terminate() {
            this.terminated = true;
            if (this.timer) clearInterval(this.timer);
        }
    }
    const progressing = new ProgressWorker();
    const runtime = connectWorker(progressing, () => {}, 25);
    await runtime.load("small");
    assert.equal(progressing.terminated, false);

    class SilentWorker extends EventTarget {
        postMessage() {}
        terminate() { this.terminated = true; }
    }
    const silent = new SilentWorker();
    let fatal = null;
    const stalled = connectWorker(silent, error => { fatal = error; }, 20);
    await assert.rejects(stalled.load("small"), error =>
        error.code === "stalled" && /stalled|timed out/i.test(error.message));
    assert.equal(silent.terminated, true);
    assert.equal(fatal?.code, "stalled");
});

test("stalled timeout during initialization is reported as initialization failure", async () => {
    const {createModelService} = await import("../../app/editor/ai/model-service.mjs");
    const service = createModelService({
        models, checkCompatibility: async () => {}, logger: {warn() {}},
        createRuntime: () => ({
            async load(id, progress) {
                progress({phase: "initializing"});
                throw Object.assign(new Error("The model download stalled (worker timed out)."), {code: "stalled"});
            },
            async unload() {}, close() {},
        }),
    });
    assert.equal(await service.save("small"), false);
    assert.equal(service.state.ready, false);
    assert.equal(service.state.errorCode, "stalled");
    assert.equal(service.state.errorTitle, "Model initialization failed");
    assert.match(service.state.error, /initialization stopped making progress/i);
});

test("model service assigns a monotonic attempt id to each load and keeps it through phases", async () => {
    const {service} = await setup();
    const seen = [];
    service.subscribe(state => seen.push({phase: state.phase, progress: state.progress, attempt: state.attempt}));
    assert.equal(seen.at(-1).attempt, 0);
    seen.length = 0;
    await service.save("small");
    assert.deepEqual(seen.map(item => item.phase), ["initializing", "downloading", "initializing", "ready"]);
    assert.ok(seen.every(item => item.attempt === 1), `first load attempt: ${JSON.stringify(seen)}`);
    seen.length = 0;
    await service.save("large");
    assert.ok(seen.length > 0);
    assert.ok(seen.every(item => item.attempt === 2), `second load attempt: ${JSON.stringify(seen)}`);
});

test("model service keeps attempt on error and increments it on retry", async () => {
    const {createModelService} = await import("../../app/editor/ai/model-service.mjs");
    let failures = 1;
    const service = createModelService({
        models, checkCompatibility: async () => {},
        createRuntime: () => ({
            async load() {
                if (failures > 0) {
                    failures--;
                    throw Object.assign(new Error("broken init"), {code: "init"});
                }
            },
            async unload() {}, close() {},
        }),
        logger: {warn() {}},
    });
    const seen = [];
    service.subscribe(state => seen.push({phase: state.phase, attempt: state.attempt}));
    assert.equal(await service.save("small"), false);
    assert.equal(service.state.phase, "error");
    assert.equal(service.state.attempt, 1);
    assert.ok(seen.filter(item => item.phase !== "idle").every(item => item.attempt === 1));
    seen.length = 0;
    assert.equal(await service.save("small"), true);
    assert.equal(service.state.phase, "ready");
    assert.equal(service.state.attempt, 2);
    assert.ok(seen.length > 0 && seen.every(item => item.attempt === 2));
});
