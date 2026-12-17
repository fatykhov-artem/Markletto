import {models} from "./catalog.mjs";
import {hasCachedModel} from "./model-cache.mjs";
import {createModelService, ModelCompatibilityError} from "./model-service.mjs";
import {connectWorker} from "./worker-client.mjs";

let localAI = null;
export const getLocalAI = () => localAI;

export function aiButtonState(state) {
    if (!state) return "idle";
    if (state.ready) return "ready";
    if (state.phase === "downloading" || state.phase === "initializing") return "loading";
    if (state.phase === "error") return "error";
    return "idle";
}

export async function assertWebGPU(window, model) {
    if (!window.isSecureContext || !window.Worker || !window.navigator.gpu) {
        throw new ModelCompatibilityError("Local AI requires HTTPS, WebGPU and Web Workers.");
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
    const statusPanel = page.getElementById("editor-ai-status");
    const retry = statusPanel?.querySelector("[data-ai-retry]");
    const message = statusPanel?.querySelector("[data-ai-status-text]");
    const percent = statusPanel?.querySelector("[data-ai-percent]");
    const track = statusPanel?.querySelector("[data-ai-progress]");
    const progressValue = track?.firstElementChild;
    const featureGates = page.querySelectorAll("[data-local-ai-gate]");
    let storage;
    try { storage = win.localStorage; } catch { /* Allow restricted storage mode. */ }
    localAI = createModelService({
        models, storage,
        checkCompatibility: model => assertWebGPU(win, model),
        checkCache: id => hasCachedModel(win.caches, id),
        createRuntime: onFatal => connectWorker(new win.Worker(askPanel.dataset.workerUrl, {type: "module"}), onFatal),
    });

    localAI.subscribe(state => {
        const loading = state.phase === "downloading" || state.phase === "initializing";
        openButton.dataset.aiState = aiButtonState(state);
        if (statusPanel) {
            statusPanel.hidden = !loading && state.phase !== "error";
            statusPanel.dataset.state = state.phase;
            statusPanel.classList.toggle("is-error", state.phase === "error");
            if (retry) retry.hidden = state.phase !== "error";
            if (track) track.hidden = state.phase !== "downloading";
        }
        const value = state.progress === null ? null : Math.floor(state.progress * 100);
        if (progressValue) progressValue.style.width = `${value ?? 0}%`;
        if (percent) percent.textContent = value === null ? "" : `${value}%`;
        if (track) {
            if (value === null) track.removeAttribute("aria-valuenow");
            else track.setAttribute("aria-valuenow", String(value));
        }
        const text = ({
            downloading: "Download model...",
            initializing: "Initializing model...",
            error: state.error,
        })[state.phase] ?? "";
        if (message && message.textContent !== text) message.textContent = text;
        for (const gate of featureGates) gate.dataset.modelReady = String(state.ready);
    });

    const openPanel = () => {
        if (typeof localAI.openPanel === "function") localAI.openPanel();
    };
    localAI.openSettings = openPanel;
    openButton.disabled = false;
    openButton.addEventListener("click", openPanel);
    retry?.addEventListener("click", openPanel);
    return localAI;
}
