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
                        export class MLCEngine {
                            constructor() { globalThis.__workerEngine = this; this.interrupts = 0; }
                            setInitProgressCallback() {}
                            async reload(id) { this.loaded = id; }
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
    const listeners = [];
    const waiting = new Map();
    let nextId = 0;
    globalThis.self = {
        addEventListener(type, listener) {
            if (type === "message") listeners.push(listener);
        },
        postMessage(message) {
            const request = waiting.get(message.id);
            if (!request || message.type === "progress") return;
            waiting.delete(message.id);
            clearTimeout(request.timer);
            if (message.type === "result") request.resolve(message.value);
            else request.reject(Object.assign(new Error("worker error"), {code: message.value}));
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
    return {call, engine, ids};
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
