export const MODEL_SETTING = "markletto.ai.model";

export class ModelCompatibilityError extends Error {}

function storedSelection(storage, models) {
    try {
        const saved = storage?.getItem(MODEL_SETTING);
        if (models.some(model => model.id === saved)) return saved;
    } catch { /* Storage restrictions should not prevent local inference. */ }
    return models[0].id;
}

export function createModelService({models, storage, createRuntime, checkCompatibility, checkCache}) {
    const listeners = new Set();
    let runtime = null;
    let busy = false;
    let state = Object.freeze({
        phase: "idle", selected: storedSelection(storage, models), active: null,
        ready: false, progress: null, error: null,
    });

    function update(changes) {
        state = Object.freeze({...state, ...changes});
        for (const listener of listeners) listener(state);
    }

    function reportFailure(error) {
        const previous = runtime;
        runtime = null;
        previous?.close();
        update({
            phase: "error", active: null, ready: false, progress: null,
            error: error instanceof ModelCompatibilityError ? error.message :
                error?.code === "gpu" ? "The GPU could not run this model. Try the smaller model." :
                    error?.code === "storage" ? "Browser storage is full. Free up space or choose a smaller model." :
                    error?.code === "integrity" ? "An invalid model file was removed from the cache. Save to retry." :
                    "Could not load or run the model. Check your connection, storage and GPU memory, then try again.",
        });
    }

    async function save(id) {
        const model = models.find(item => item.id === id);
        if (!model || busy) return false;
        if (state.ready && state.active === id) return true;
        busy = true;
        try {
            try { storage?.setItem(MODEL_SETTING, id); } catch { /* Selection still applies to this page. */ }
            update({selected: id, phase: "initializing", ready: false, progress: null, error: null});
            await checkCompatibility(model);
            if (runtime && state.active) await runtime.unload();
            if (state.active) update({active: null});
            if (!runtime) {
                const next = createRuntime(error => { if (runtime === next) reportFailure(error); });
                runtime = next;
            }
            await runtime.load(id, ({phase, progress}) => {
                if (phase === "downloading") {
                    update({phase, progress: Number.isFinite(progress) ? Math.min(1, Math.max(0, progress)) : null});
                } else if (phase === "initializing") {
                    update({phase, progress: null});
                }
            });
            update({phase: "ready", active: id, ready: true, progress: null});
            return true;
        } catch (error) {
            if (state.phase !== "error") reportFailure(error);
            return false;
        } finally {
            busy = false;
        }
    }

    async function generate(messages, options = {}) {
        if (!state.ready || busy || !runtime) throw new Error("The local model is not ready.");
        busy = true;
        try {
            return await runtime.generate(messages, options);
        } catch (error) {
            if (error?.code !== "cancelled" && state.phase !== "error") reportFailure(error);
            throw error;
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
        try {
            return await runtime.operation(operation);
        } catch (error) {
            if (!["selection", "instruction", "length", "overflow", "context-unavailable", "cancelled"].includes(error?.code) &&
                state.phase !== "error") reportFailure(error);
            throw error;
        } finally {
            busy = false;
        }
    }

    async function cachedModels() {
        const cached = await Promise.all(models.map(async ({id}) => {
            try {
                return await checkCache(id) ? id : null;
            } catch { return null; }
        }));
        return cached.filter(Boolean);
    }

    return {
        get state() { return state; },
        get busy() { return busy; },
        subscribe(listener) {
            listeners.add(listener);
            listener(state);
            return () => listeners.delete(listener);
        },
        save, generate, budget, generateOperation, cancel, cachedModels,
    };
}
