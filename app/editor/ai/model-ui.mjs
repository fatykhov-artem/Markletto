import {models} from "./catalog.mjs";
import {getModelCacheStatus, hasCachedModel} from "./model-cache.mjs";
import {createModelService, ModelCompatibilityError} from "./model-service.mjs";
import {connectWorker} from "./worker-client.mjs";

import {createServerService} from "./server-service.mjs";

export function aiButtonState(state) {
    if (!state) return "idle";
    if (state.ready) return "ready";
    if (state.phase === "downloading" || state.phase === "initializing") return "loading";
    if (state.phase === "error") return "error";
    return "idle";
}

export async function assertWebGPU(window, model) {
    if (!window.isSecureContext || !window.Worker || !window.navigator.gpu) {
        throw new ModelCompatibilityError(
            "Local AI requires a secure context (HTTPS or localhost), WebGPU and Web Workers."
        );
    }
    let adapter;
    try { adapter = await window.navigator.gpu.requestAdapter(); } catch { /* Treat unavailable adapters uniformly. */ }
    if (!adapter) throw new ModelCompatibilityError("No compatible WebGPU adapter is available.");
    if (model.f16 && !adapter.features.has("shader-f16")) {
        throw new ModelCompatibilityError("This model requires WebGPU shader-f16 support.");
    }
    if (model.features?.some(feature => !adapter.features.has(feature))) {
        throw new ModelCompatibilityError("This model requires WebGPU features not supported by this device.");
    }
    // TVM bundled with WebLLM 0.2.89 requests either 1 GiB or its 128 MiB
    // fallback, not the adapter's intermediate limit.
    const binding = adapter.limits?.maxStorageBufferBindingSize ?? 0;
    const effectiveBinding = binding >= 2 ** 30 ? 2 ** 30 : Math.min(binding, 2 ** 27);
    if (model.bufferBytes && effectiveBinding < model.bufferBytes) {
        throw new ModelCompatibilityError("This GPU does not support the buffer size required by this model.");
    }
}

export function mountLocalAI(page) {
    const openButton = page.getElementById("editor-ai");
    const askPanel = page.getElementById("ask-ai");
    if (!openButton || !askPanel) return;
    const win = page.defaultView;
    const localAI = askPanel.dataset.aiMode === "server"
        ? createServerService(win, askPanel.dataset.modelName)
        : browserService(win, askPanel);
    localAI.subscribe(state => {
        openButton.dataset.aiState = aiButtonState(state);
    });
    openButton.disabled = false;
    openButton.addEventListener("click", () => {
        if (typeof localAI.togglePanel === "function") localAI.togglePanel();
        else localAI.openPanel?.();
    });
    return localAI;
}

function browserService(win, askPanel) {
    let storage;
    try { storage = win.localStorage; } catch { /* Allow restricted storage mode. */ }
    return createModelService({
        models, storage,
        checkCompatibility: model => assertWebGPU(win, model),
        checkCache: id => hasCachedModel(win.caches, id),
        readCacheStatus: () => getModelCacheStatus(win.caches),
        readStorageEstimate: () => {
            const storage = win.navigator?.storage;
            return typeof storage?.estimate === "function" ? storage.estimate() : null;
        },
        createRuntime: onFatal => connectWorker(new win.Worker(askPanel.dataset.workerUrl, {type: "module"}), onFatal),
    });

}
