import {
    MLCEngine, prebuiltAppConfig,
    deleteChatConfigInCache, deleteModelInCache, deleteModelWasmInCache,
} from "@mlc-ai/web-llm";
import {models} from "./catalog.mjs";
import {
    configCacheUrls, checkModelData, evictRejectedArtifact, hasCachedModel, modelCacheUrls,
} from "./model-cache.mjs";
import {finalModelText} from "./model-answer.mjs";
import {measureContext, thinkingOptions} from "./webllm-context.mjs";

const WEBLLM_VERSION = "0.2.89";
const appConfig = {
    cacheBackend: "cache",
    model_list: models.map(model => {
        const upstream = prebuiltAppConfig.model_list.find(item => item.model_id === model.id);
        if (!upstream) throw new Error(`Missing release record for ${model.id}`);
        return {...upstream, model: model.base, model_lib: model.library, integrity: model.integrity};
    }),
};
let active = null;
let busy = false;
let cancelled = false;
let loadAborted = false;
let loadDeviceLost = false;
let loadState = null;
class LocalEngine extends MLCEngine {
    async reload(...args) {
        // MLCEngine.reload() starts with unload(). That internal call is part
        // of a normal load and must not look like a cancelled/device-lost load.
        this.internalUnloadPending = true;
        try {
            return await super.reload(...args);
        } finally {
            this.internalUnloadPending = false;
        }
    }
    async unload() {
        if (this.internalUnloadPending) {
            this.internalUnloadPending = false;
            await super.unload();
            return;
        }
        // WebLLM 0.2.89 calls unload() itself when the device is lost.
        // Requested unloads clear `active` before calling this method.
        if (active) {
            active = null;
            self.postMessage({type: "fatal", value: "gpu-lost"});
        } else if (loadState) {
            // reload() catches AbortError internally and resolves successfully.
            // Remember that an active load was interrupted so it cannot become Ready.
            loadAborted = true;
            loadDeviceLost = true;
        }
        await super.unload();
    }
}
const engine = new LocalEngine({appConfig, logLevel: "WARN"});

const now = () => (typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now() : Date.now());

function errorText(error) {
    if (error === null || error === undefined) return "";
    if (typeof error === "string") return error;
    return [
        error.name, error.message,
        error.cause?.name, error.cause?.message,
    ].filter(Boolean).join(" ");
}

function classifyLoadError(error, stage) {
    const name = String(error?.name || "").toLowerCase();
    const text = errorText(error);
    if (name === "integrityerror") return "integrity";
    if (name === "contextwindowsizeexceedederror") return "overflow";
    if (name === "aborterror" || /\babort(?:ed)?\b/.test(text.toLowerCase())) return "cancelled";
    if (/quotaexceedederror|quota exceeded|exceeded the quota|storage quota|disk quota/i.test(text)) return "storage";
    if (/networkerror|network error|network changed|failed to fetch|fetch failed|load failed|err_network|net::err_|internet disconnected/i.test(text)) {
        return "network";
    }
    if (/devicelosterror|device was lost|device\s+lost|devicelost/i.test(text)) return "gpu-lost";
    if (/outofmemory|out of memory|\boom\b|insufficient memory|device.*memory|memory.*exceeded|allocation failed/i.test(text)) {
        return "gpu-oom";
    }
    if (/webgpunotavailable|webgpujsnotfound|webgpu.*not available|webgpu.*not supported|shaderf16|featuresupport/i.test(text)) {
        return "init";
    }
    if (/modelnotfound|configvalueerror|unsupportedtokenizerfiles|artifactmanifesterror|missingmodelwasm|invalid model|validation error/i.test(text)) {
        return "init";
    }
    if (/cachestorage|\bcache\.add\b|\bcache\b|cannot fetch/i.test(text)) return "cache";
    if (stage === "initializing") return "init";
    return "unknown";
}

function classifyOperationError(error) {
    if (error?.name === "ContextWindowSizeExceededError") return "overflow";
    if (error?.name === "QuotaExceededError") return "storage";
    if (/devicelost|outofmemory|insufficient memory|devicelimit/i.test(errorText(error))) return "gpu";
    return undefined;
}

function diagnostic(error, code) {
    const state = loadState || {};
    const source = error instanceof Error ? error : null;
    const message = source?.message ?? (typeof error === "string" ? error : "");
    return {
        modelId: state.modelId ?? null,
        webllmVersion: WEBLLM_VERSION,
        stage: state.stage ?? null,
        lastProgress: state.lastProgress ?? null,
        durationMs: state.startedAt === undefined ? null : Math.max(0, Math.round(now() - state.startedAt)),
        errorCode: code ?? "unknown",
        exception: {
            name: source?.name || (error === undefined || error === null ? "UnknownError" : typeof error),
            message: String(message).slice(0, 500),
        },
        workerState: {
            busy,
            active: active?.id ?? null,
            cancelled,
            aborted: loadAborted,
        },
    };
}

async function deleteCachedUrls(scope, urls) {
    if (!self.caches || !urls.length) return;
    try {
        const cache = await self.caches.open(`webllm/${scope}`);
        if (!cache || typeof cache.delete !== "function") return;
        for (const url of new Set(urls)) {
            try { await cache.delete(url); } catch { /* Continue cleaning other files. */ }
        }
    } catch { /* Cache cleanup is verified below. */ }
}

self.addEventListener("message", async ({data}) => {
    const {id, type, args} = data;
    const send = (messageType, value, meta) => self.postMessage(
        meta === undefined ? {id, type: messageType, value} : {id, type: messageType, value, meta});
    // An interrupt must reach a running generation, so it bypasses the busy queue.
    if (type === "interrupt") {
        cancelled = true;
        try {
            await engine.interruptGenerate();
            send("result");
        } catch {
            send("error");
        }
        return;
    }
    if (busy) {
        send("error");
        return;
    }
    busy = true;
    cancelled = false;
    let value;
    let success = false;
    let meta;
    try {
        if (type === "load") {
            const [model] = args;
            if (active || !models.some(item => item.id === model)) throw new Error("Invalid model selection.");
            // TVM 0.28.0-dev2 reports cache preparation progress, then resets
            // it when loading the prepared tensors onto WebGPU.
            const cached = await hasCachedModel(self.caches, model).catch(() => false);
            loadAborted = false;
            loadDeviceLost = false;
            loadState = {
                modelId: model, stage: cached ? "initializing" : "downloading",
                lastProgress: null, startedAt: now(),
            };
            send("progress", {phase: loadState.stage});
            engine.setInitProgressCallback(({progress, text = ""}) => {
                if (text.startsWith("Fetching param cache[")) {
                    loadState.stage = "downloading";
                    loadState.lastProgress = Number.isFinite(progress) ? progress : null;
                    send("progress", {phase: "downloading", progress});
                } else if (text.startsWith("Loading model from cache[") ||
                    text.startsWith("Loading GPU shader modules[") || text.startsWith("Finish loading on ")) {
                    loadState.stage = "initializing";
                    loadState.lastProgress = Number.isFinite(progress) ? progress : null;
                    send("progress", {phase: "initializing"});
                } else if (text.startsWith("Start to fetch params")) {
                    loadState.lastProgress = Number.isFinite(progress) ? progress : loadState.lastProgress;
                    send("progress", {
                        phase: loadState.stage,
                        ...(loadState.stage === "downloading" ? {progress} : {}),
                    });
                }
            });
            await engine.reload(model);
            if (loadDeviceLost) {
                const error = new Error("The WebGPU device was lost while loading the model.");
                error.name = "DeviceLostError";
                throw error;
            }
            if (loadAborted) {
                const error = new Error("The model load was cancelled.");
                error.name = "AbortError";
                throw error;
            }
            // reload() catches AbortError internally, so verify that the
            // pipeline really exists before marking the model Ready.
            if (typeof engine.getLLMStates === "function") {
                engine.getLLMStates("Markletto model load", model);
            }
            active = models.find(item => item.id === model);
        } else if (type === "unload") {
            active = null;
            await engine.unload();
        } else if ((type === "budget" || type === "operation") && active) {
            const [operation] = args;
            let measured;
            try {
                measured = measureContext(engine, active, operation);
            } catch {
                value = "context-unavailable";
                return;
            }
            if (type === "budget") value = measured.budget;
            else {
                if (measured.budget.issue) {
                    value = measured.budget.issue;
                    return;
                }
                const result = await engine.chat.completions.create({
                    model: active.id, messages: measured.messages, extra_body: measured.extra_body,
                    max_tokens: measured.budget.output + measured.prefix, temperature: 0, stream: false,
                });
                const choice = result.choices[0];
                if (cancelled || choice?.finish_reason === "abort") {
                    value = "cancelled";
                    return;
                }
                if (choice?.finish_reason !== "stop") {
                    value = choice?.finish_reason === "length" ? "length" : "worker";
                    return;
                }
                value = finalModelText(choice.message.content, active.thinking);
            }
        } else if (type === "deleteModel") {
            const [modelId] = args;
            const model = models.find(item => item.id === modelId);
            if (!model) throw new Error("Invalid model selection.");
            let sharedBase = false, sharedLibrary = false;
            for (const other of models) {
                if (other.id === modelId) continue;
                const sameBase = other.base === model.base;
                const sameLibrary = other.library === model.library;
                if (!sameBase && !sameLibrary) continue;
                // Unknown cache state is treated as present so shared files
                // are preserved when CacheStorage cannot be inspected.
                const local = await checkModelData(self.caches, other.id).catch(() => null);
                let present = local !== false;
                if (!present) {
                    const complete = await hasCachedModel(self.caches, other.id).catch(() => null);
                    present = complete !== false;
                }
                if (present) {
                    if (sameBase) sharedBase = true;
                    if (sameLibrary) sharedLibrary = true;
                }
            }
            let manifestPresent = false;
            const records = [];
            try {
                const response = await self.caches?.match(`${model.base}tensor-cache.json`, {
                    cacheName: "webllm/model",
                });
                manifestPresent = !!response?.ok;
                if (manifestPresent) {
                    const data = await response.json();
                    if (Array.isArray(data?.records)) records.push(...data.records);
                }
            } catch { /* A corrupt manifest still falls through to direct cleanup. */ }

            // WebLLM's per-model helpers use the official cache API. Its
            // deleteTensorCache needs tensor-cache.json and can trigger a
            // network cache.add when that manifest is missing, so direct URL
            // cleanup handles interrupted downloads and leftover manifests.
            if (!sharedBase) {
                if (manifestPresent) {
                    try { await deleteModelInCache(modelId, appConfig); } catch { /* Direct cleanup below. */ }
                }
                try { await deleteChatConfigInCache(modelId, appConfig); } catch { /* Direct cleanup below. */ }
                await deleteCachedUrls("model", modelCacheUrls(model, records));
                await deleteCachedUrls("config", configCacheUrls(model));
            }
            if (!sharedLibrary) {
                try { await deleteModelWasmInCache(modelId, appConfig); } catch { /* Direct cleanup below. */ }
                await deleteCachedUrls("wasm", [model.library]);
            }

            let remaining = false;
            let verified = true;
            if (!sharedBase) {
                const state = await checkModelData(self.caches, modelId).catch(() => null);
                if (state === null) verified = false;
                else remaining = state;
                if (verified && !remaining && !sharedLibrary && self.caches) {
                    try {
                        const wasm = await self.caches.match(model.library, {cacheName: "webllm/wasm"});
                        remaining = !!wasm?.ok;
                    } catch {
                        verified = false;
                    }
                }
            }
            value = sharedBase || (verified && !remaining);
        } else {
            throw new Error("Unsupported worker operation.");
        }
        success = true;
    } catch (error) {
        // Detailed errors contain artifact URLs; expose only a category to UI.
        if (type === "load") {
            active = null;
            if (error?.name === "IntegrityError") {
                const removed = await evictRejectedArtifact(self.caches, args[0], error.url).catch(() => false);
                value = removed ? "integrity" : "cache";
            } else {
                value = classifyLoadError(error, loadState?.stage ?? null);
            }
            meta = diagnostic(error, value);
        } else if (cancelled && type !== "load") {
            value = "cancelled";
        } else if (error?.name === "ContextWindowSizeExceededError") {
            value = "overflow";
        } else if (error?.name === "QuotaExceededError") {
            value = "storage";
        } else {
            value = classifyOperationError(error);
        }
    } finally {
        busy = false;
        loadState = null;
        loadAborted = false;
        loadDeviceLost = false;
        send(success ? "result" : "error", value, meta);
    }
});
