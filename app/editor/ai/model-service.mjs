export const MODEL_SETTING = "markletto.ai.model";
export const WEBLLM_VERSION = "0.2.89";

export const MODEL_ERROR_MESSAGES = Object.freeze({
    storage: {
        title: "Browser storage is full",
        message: "Browser storage is full. Free up space or choose a smaller model.",
    },
    network: {
        title: "Network error",
        message: "The download was interrupted by a network error. Check your connection and try again.",
    },
    stalled: {
        title: "Download stalled",
        message: "The model download stopped making progress. Check your connection and try again. Downloaded files are kept.",
    },
    "gpu-oom": {
        title: "Not enough GPU memory",
        message: "The GPU ran out of memory while loading this model. Try a smaller model or close other GPU-heavy tabs.",
    },
    "gpu-lost": {
        title: "GPU device lost",
        message: "The GPU device was lost while loading this model. Try again or choose a smaller model.",
    },
    init: {
        title: "Model initialization failed",
        message: "The model could not be initialized. Try again or choose another model.",
    },
    cache: {
        title: "Model cache error",
        message: "The cached model files could not be read or written. Try again, or delete this model and download it again.",
    },
    integrity: {
        title: "Invalid model file",
        message: "An invalid model file was removed from the cache. Save to retry.",
    },
    unknown: {
        title: "Couldn't load this model",
        message: "Could not load or run the model. Check your connection, storage and GPU memory, then try again.",
    },
});

export class ModelCompatibilityError extends Error {}

function storedSelection(storage, models) {
    try {
        const saved = storage?.getItem(MODEL_SETTING);
        if (models.some(model => model.id === saved)) return saved;
    } catch { /* Storage restrictions should not prevent local inference. */ }
    return models[0].id;
}

const ERROR_ALIASES = new Map([
    ["storage", "storage"], ["quota", "storage"], ["quotaexceeded", "storage"],
    ["network", "network"], ["networkerror", "network"],
    ["stalled", "stalled"], ["timeout", "stalled"],
    ["gpu", "gpu-lost"], ["gpu-lost", "gpu-lost"], ["devicelost", "gpu-lost"],
    ["gpu-oom", "gpu-oom"], ["outofmemory", "gpu-oom"],
    ["init", "init"], ["initialization", "init"],
    ["cache", "cache"], ["integrity", "integrity"],
    ["unknown", "unknown"], ["worker", "unknown"],
]);

function failureCode(error) {
    if (error instanceof ModelCompatibilityError) return "compatibility";
    if (error?.code) {
        const code = ERROR_ALIASES.get(String(error.code).toLowerCase());
        if (code) return code;
    }
    const name = String(error?.name || "").toLowerCase();
    if (name === "quotaexceedederror") return "storage";
    if (name === "devicelosterror") return "gpu-lost";
    if (name === "networkerror") return "network";
    return "unknown";
}

function failureInfo(error) {
    const code = failureCode(error);
    if (code === "compatibility") {
        return {
            code: "init",
            title: "Couldn't load this model",
            message: error.message || "Local AI is not supported by this browser.",
        };
    }
    const known = MODEL_ERROR_MESSAGES[code] || MODEL_ERROR_MESSAGES.unknown;
    return {code, ...known};
}

export function createModelService({
    models, storage, createRuntime, checkCompatibility, checkCache, readCacheStatus,
    readStorageEstimate, logger, retryDelays, sleep,
}) {
    const listeners = new Set();
    const delays = Array.isArray(retryDelays) ? retryDelays : [400, 1200];
    const wait = typeof sleep === "function" ? sleep : milliseconds =>
        new Promise(resolve => setTimeout(resolve, milliseconds));
    const log = logger ?? (typeof console !== "undefined" ? console : null);
    let runtime = null;
    let busy = false;
    let attemptCounter = 0;
    let state = Object.freeze({
        phase: "idle", selected: storedSelection(storage, models), active: null,
        ready: false, progress: null, error: null, errorCode: null, errorTitle: null,
        retrying: false, diagnostics: null, attempt: 0,
    });

    function update(changes) {
        state = Object.freeze({...state, ...changes});
        for (const listener of listeners) listener(state);
    }

    function diagnosticsFor(error, code, context = {}) {
        const details = error?.details && typeof error.details === "object" ? error.details : {};
        const startedAt = Number.isFinite(context.startedAt) ? context.startedAt : Date.now();
        const exception = details.exception || {
            name: error?.name || "Error",
            message: String(error?.message ?? error ?? "Unknown error").slice(0, 500),
        };
        return {
            event: "local-ai-model-failure",
            modelId: context.modelId ?? details.modelId ?? state.active ?? state.selected ?? null,
            webllmVersion: details.webllmVersion || WEBLLM_VERSION,
            stage: details.stage ?? context.stage ?? state.phase ?? "unknown", // context.stage is null before first progress
            lastProgress: details.lastProgress ?? context.progress ?? state.progress ?? null,
            quota: null,
            usage: null,
            durationMs: Number.isFinite(details.durationMs) ? details.durationMs :
                Math.max(0, Date.now() - startedAt),
            errorCode: code,
            exception,
            workerState: details.workerState ?? {status: "terminated", active: null},
        };
    }

    function writeDiagnostic(entry) {
        if (!log || typeof log.warn !== "function") return;
        try { log.warn("Markletto local AI failure", entry); } catch { /* Logging must not affect recovery. */ }
    }

    function reportFailure(error, context = {}) {
        const previous = runtime;
        runtime = null;
        try { previous?.close?.(); } catch { /* Worker may already be terminated. */ }
        const info = failureInfo(error);
        const initializationStalled = info.code === "stalled" && context.stage === "initializing";
        const entry = diagnosticsFor(error, info.code, context);
        update({
            phase: "error", active: null, ready: false, progress: null,
            error: initializationStalled ?
                "Model initialization stopped making progress. Try again or choose another model." : info.message,
            errorCode: info.code,
            errorTitle: initializationStalled ? "Model initialization failed" : info.title,
            retrying: false, diagnostics: entry,
        });
        if (typeof readStorageEstimate !== "function") {
            writeDiagnostic(entry);
            return Promise.resolve();
        }
        return Promise.resolve().then(() => readStorageEstimate()).then(estimate => {
            const quota = Number(estimate?.quota);
            const usage = Number(estimate?.usage);
            if (Number.isFinite(quota)) entry.quota = quota;
            if (Number.isFinite(usage)) entry.usage = usage;
            writeDiagnostic(entry);
        }).catch(() => writeDiagnostic(entry));
    }

    async function save(id) {
        const model = models.find(item => item.id === id);
        if (!model || busy) return false;
        if (state.ready && state.active === id) return true;
        busy = true;
        const attemptId = ++attemptCounter;
        const context = {modelId: id, startedAt: Date.now(), stage: null, progress: null, attempt: 0};
        try {
            try { storage?.setItem(MODEL_SETTING, id); } catch { /* Selection still applies to this page. */ }
            update({
                selected: id, phase: "initializing", ready: false, progress: null,
                error: null, errorCode: null, errorTitle: null, retrying: false, diagnostics: null,
                attempt: attemptId,
            });
            try {
                await checkCompatibility(model);
            } catch (error) {
                await reportFailure(error, context);
                return false;
            }
            for (let attempt = 0; ; attempt++) {
                context.attempt = attempt;
                try {
                    if (runtime && state.active) await runtime.unload();
                    if (state.active) update({active: null});
                    if (!runtime) {
                        const next = createRuntime(error => {
                            if (runtime === next) reportFailure(error, context);
                        });
                        runtime = next;
                    }
                    await runtime.load(id, ({phase, progress}) => {
                        context.stage = phase;
                        if (Number.isFinite(progress)) context.progress = progress;
                        if (phase === "downloading") {
                            update({
                                phase, progress: Number.isFinite(progress) ? Math.min(1, Math.max(0, progress)) : null,
                                retrying: false,
                            });
                        } else if (phase === "initializing") {
                            update({phase, progress: null, retrying: false});
                        }
                    });
                    update({
                        phase: "ready", active: id, ready: true, progress: null,
                        error: null, errorCode: null, errorTitle: null, retrying: false, diagnostics: null,
                    });
                    return true;
                } catch (error) {
                    const code = failureCode(error);
                    if (code === "network" && attempt < delays.length && state.phase !== "error") {
                        const failed = runtime;
                        runtime = null;
                        try { failed?.close?.(); } catch { /* Worker may already be terminated. */ }
                        context.stage = context.stage === "initializing" || !context.stage ?
                            "downloading" : context.stage;
                        context.progress = null;
                        update({
                            phase: context.stage, progress: null, retrying: true,
                            error: null, errorCode: null, errorTitle: null,
                        });
                        await wait(delays[attempt]);
                        continue;
                    }
                    if (state.phase !== "error") await reportFailure(error, context);
                    return false;
                }
            }
        } catch (error) {
            if (state.phase !== "error") await reportFailure(error, context);
            return false;
        } finally {
            busy = false;
        }
    }

    async function cancel() {
        if (!state.ready || !busy || !runtime || typeof runtime.interrupt !== "function") return false;
        try {
            await runtime.interrupt();
            return true;
        } catch {
            return false;
        }
    }

    function budget(operation) {
        if (!state.ready || busy || !runtime) throw new Error("The local model is not ready.");
        return runtime.budget(operation);
    }

    async function generateOperation(operation) {
        if (!state.ready || busy || !runtime) throw new Error("The local model is not ready.");
        busy = true;
        const context = {modelId: state.active, startedAt: Date.now(), stage: "generating", progress: null};
        try {
            return await runtime.operation(operation);
        } catch (error) {
            if (!["selection", "instruction", "length", "overflow", "context-unavailable", "cancelled"].includes(error?.code) &&
                state.phase !== "error") await reportFailure(error, context);
            throw error;
        } finally {
            busy = false;
        }
    }

    async function cacheStatus() {
        if (typeof readCacheStatus === "function") {
            try {
                const status = await readCacheStatus();
                if (status && Array.isArray(status.complete)) {
                    return {
                        complete: status.complete,
                        local: Array.isArray(status.local) ? status.local : status.complete,
                        unknown: Array.isArray(status.unknown) ? status.unknown : [],
                    };
                }
            } catch { /* Fall through to the basic check. */ }
        }
        const unknown = [];
        const cached = await Promise.all(models.map(async ({id}) => {
            try {
                return await checkCache(id) ? id : null;
            } catch {
                unknown.push(id);
                return null;
            }
        }));
        const complete = cached.filter(Boolean);
        return {complete, local: [...complete], unknown};
    }

    async function cachedModels() {
        return (await cacheStatus()).complete;
    }

    async function deleteModel(id) {
        if (!models.some(item => item.id === id) || busy) return false;
        busy = true;
        let temporary = false;
        try {
            if (state.ready && state.active === id) {
                if (runtime) await runtime.unload();
                update({phase: "idle", active: null, ready: false, progress: null, error: null, errorCode: null, errorTitle: null});
            }
            if (!runtime) {
                const next = createRuntime(error => { if (runtime === next) reportFailure(error, {modelId: id}); });
                runtime = next;
                temporary = true;
            }
            if (typeof runtime.deleteModel !== "function") return false;
            return await runtime.deleteModel(id);
        } catch {
            return false;
        } finally {
            if (temporary && runtime && !state.ready) {
                runtime.close?.();
                runtime = null;
            }
            busy = false;
        }
    }

    return {
        get state() { return state; },
        get busy() { return busy; },
        subscribe(listener) {
            listeners.add(listener);
            listener(state);
            return () => listeners.delete(listener);
        },
        save, budget, generateOperation, cancel, cachedModels, cacheStatus, deleteModel,
    };
}
