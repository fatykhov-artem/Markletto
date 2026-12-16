import {models} from "./catalog.mjs";
import {hasCachedModel} from "./model-cache.mjs";
import {createModelService, ModelCompatibilityError} from "./model-service.mjs";
import {connectWorker} from "./worker-client.mjs";

let localAI = null;
export const getLocalAI = () => localAI;

function bytesLabel(bytes) {
    return bytes >= 1e9 ? `${(bytes / 1e9).toFixed(2)} GB` : `${Math.round(bytes / 1e6)} MB`;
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
}

export function mountLocalAI(page) {
    const openButton = page.getElementById("editor-ai");
    const dialog = page.getElementById("model-dialog");
    if (!openButton || !dialog || typeof dialog.showModal !== "function") return;
    const win = page.defaultView;
    const panel = page.getElementById("editor-ai-status");
    const picker = dialog.querySelector(".model-picker");
    const trigger = picker.querySelector("summary");
    const label = dialog.querySelector("[data-model-label]");
    const list = dialog.querySelector(".model-options");
    const save = dialog.querySelector("[data-save-model]");
    const retry = panel.querySelector("[data-ai-retry]");
    const message = panel.querySelector("[data-ai-status-text]");
    const percent = panel.querySelector("[data-ai-percent]");
    const track = panel.querySelector("[data-ai-progress]");
    const progressValue = track.firstElementChild;
    const featureGates = page.querySelectorAll("[data-local-ai-gate]");
    let storage;
    try { storage = win.localStorage; } catch { /* Allow restricted storage mode. */ }
    localAI = createModelService({
        models, storage,
        checkCompatibility: model => assertWebGPU(win, model),
        checkCache: id => hasCachedModel(win.caches, id),
        createRuntime: onFatal => connectWorker(new win.Worker(dialog.dataset.workerUrl, {type: "module"}), onFatal),
    });

    let draft;
    let cacheCheck = 0;
    const options = new Map();
    for (const model of models) {
        const button = page.createElement("button");
        button.type = "button";
        button.className = "model-option";
        const name = page.createElement("span");
        name.className = "model-name";
        name.textContent = model.name;
        const info = page.createElement("span");
        info.className = "model-meta";
        const downloaded = page.createElement("span");
        downloaded.className = "model-downloaded";
        downloaded.textContent = "Downloaded";
        downloaded.hidden = true;
        const size = page.createElement("span");
        size.className = "model-size";
        size.textContent = bytesLabel(model.bytes);
        info.append(downloaded, size);
        button.append(name, info);
        list.append(button);
        options.set(model.id, {button, downloaded});
        button.addEventListener("click", () => {
            choose(model.id);
            picker.open = false;
            trigger.focus();
        });
    }

    function choose(id) {
        draft = id;
        label.textContent = models.find(model => model.id === id).name;
        for (const [option, {button}] of options) {
            button.classList.toggle("is-selected", id === option);
            button.setAttribute("aria-pressed", String(id === option));
        }
    }

    async function refreshCache() {
        const check = ++cacheCheck;
        const downloaded = await localAI.cachedModels();
        if (check !== cacheCheck || !dialog.open) return;
        for (const [id, badge] of options) badge.downloaded.hidden = !downloaded.includes(id);
    }

    function open() {
        if (dialog.open) return;
        choose(localAI.state.selected);
        picker.open = false;
        for (const option of options.values()) option.downloaded.hidden = true;
        dialog.showModal();
        trigger.focus();
        refreshCache();
    }

    localAI.subscribe(state => {
        const loading = state.phase === "downloading" || state.phase === "initializing";
        save.disabled = loading;
        panel.hidden = state.phase === "idle";
        panel.dataset.state = state.phase;
        panel.classList.toggle("is-ready", state.ready);
        panel.classList.toggle("is-error", state.phase === "error");
        retry.hidden = state.phase !== "error";
        track.hidden = state.phase !== "downloading";
        const value = state.progress === null ? null : Math.floor(state.progress * 100);
        progressValue.style.width = `${value ?? 0}%`;
        percent.textContent = value === null ? "" : `${value}%`;
        if (value === null) track.removeAttribute("aria-valuenow");
        else track.setAttribute("aria-valuenow", String(value));
        const text = ({
            downloading: "Download model...",
            initializing: "Initializing model...",
            ready: "Model ready",
            error: state.error,
        })[state.phase] ?? "";
        if (message.textContent !== text) message.textContent = text;
        for (const gate of featureGates) gate.dataset.modelReady = String(state.ready);
        if ((state.ready || state.phase === "error") && dialog.open) refreshCache();
    });

    openButton.disabled = false;
    openButton.addEventListener("click", open);
    retry.addEventListener("click", open);
    for (const button of dialog.querySelectorAll("[data-close-model]")) {
        button.addEventListener("click", () => dialog.close());
    }
    save.addEventListener("click", () => {
        if (localAI.busy) return;
        dialog.close();
        void localAI.save(draft);
    });
    return localAI;
}
