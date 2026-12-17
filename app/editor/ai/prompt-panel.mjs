import {isMobileView, MOBILE_QUERY, trapFocus} from "../mobile.mjs";
import {modelTags, orderedModels} from "./catalog.mjs";
import {bytesLabel} from "./model-picker.mjs";

export function describeModelState(state) {
    if (!state) return {
        visual: "no-model", name: "No model selected", status: "idle",
        statusText: "", notice: "", progress: null, error: false,
    };
    const preferred = state.ready ? (state.active || state.selected) : (state.selected || state.active);
    const model = orderedModels.find(item => item.id === preferred);
    const name = model?.name || preferred || "No model selected";
    if (state.ready) return {
        visual: "ready", name, status: "ready", statusText: "", notice: "",
        progress: null, error: false,
    };
    if (state.phase === "downloading") {
        const percent = Number.isFinite(state.progress)
            ? Math.max(0, Math.min(100, Math.floor(state.progress * 100))) : 0;
        return {
            visual: "loading", name, status: "loading", statusText: `Loading · ${percent}%`,
            notice: `Loading model… ${percent}%`, progress: percent, error: false,
        };
    }
    if (state.phase === "initializing") return {
        visual: "installing", name, status: "installing", statusText: "Installing",
        notice: "Installing model…", progress: 100, error: false,
    };
    if (state.phase === "error") return {
        visual: "error", name, status: "error", statusText: "Unavailable",
        notice: state.error || "Model loading failed. Choose a model to try again.",
        progress: null, error: true,
    };
    return {
        visual: "no-model", name, status: "idle", statusText: "", notice: "",
        progress: null, error: false,
    };
}

export function catalogAction({state, picked, active, cached = false, busy = false}) {
    const current = state === "change-model" && !!picked && picked === active;
    return {
        disabled: busy || !picked || current,
        label: current ? "Current model" : cached ? "Use model" : "Install",
    };
}

// Unified Ask AI panel: desktop fixed bottom panel, mobile bottom sheet.
// The caller owns the target, request and model service.
export function mountPromptPanel(panel, {service, onSubmit, onClose, onInput, onClear, onRemoveContext} = {}) {
    const page = panel.ownerDocument;
    const win = page.defaultView;
    const field = panel.querySelector("#prompt") || panel.querySelector("textarea");
    const form = panel.querySelector("#composer") || panel.querySelector("form");
    const send = panel.querySelector("#send") || form?.querySelector('button[type="submit"]');
    const contextBox = panel.querySelector("#context");
    const contextText = panel.querySelector("#context-text");
    const clearButton = panel.querySelector("#clear");
    const closeButton = panel.querySelector("#close");
    const changeModel = panel.querySelector("#change-model");
    const modelLabel = panel.querySelector("#model-label");
    const modelName = panel.querySelector("#model-name");
    const modelStatus = panel.querySelector("#model-status");
    const history = panel.querySelector("#history");
    const notice = panel.querySelector("#notice");
    const noticeText = panel.querySelector("#notice-text");
    const progress = panel.querySelector("#progress");
    const generatingLabel = panel.querySelector("#generating-label");
    const hint = panel.querySelector("#hint");
    const shortcut = panel.querySelector("#shortcut");
    const picker = panel.querySelector("#picker");
    const modelList = panel.querySelector("#model-list");
    const installButton = panel.querySelector("#install");
    const cancelButton = panel.querySelector("#cancel-change");
    const backdrop = page.querySelector("#ai-backdrop");
    const formLayer = page.getElementById("draft-editor");
    let anchor = null;
    let mode = "general";
    let contextValue = "";
    let ready = false;
    let canSubmit = false;
    let running = false;
    let budget = null;
    let statusMessage = "";
    let statusError = false;
    let modelState = service?.state ?? null;
    let picked = null;
    let cachedIds = new Set();
    let cacheRequest = 0;
    let cachePromise = Promise.resolve();
    let cachePending = false;
    let changingModel = false;
    let downloadObserved = false;

    function span(className, text) {
        const node = page.createElement("span");
        if (className) node.className = className;
        node.textContent = text;
        return node;
    }

    const pickerOptions = orderedModels.map((model, index) => {
        const label = page.createElement("label");
        label.className = "ai-model-option";
        const radio = page.createElement("input");
        radio.type = "radio";
        radio.name = "ai-panel-model";
        radio.value = model.id;
        radio.id = `ai-panel-model-${index}`;
        const info = span("ai-option-info", "");
        const name = span("ai-option-name", model.name);
        const meta = span("ai-option-meta", "");
        const downloaded = span("ai-option-tag downloaded", "Downloaded");
        downloaded.hidden = true;
        const tags = modelTags(model).map(tag => span(`ai-option-tag ${tag.tone}`, tag.label));
        meta.append(downloaded, span("", bytesLabel(model.bytes)), ...tags);
        info.append(name, meta);
        label.append(radio, info);
        radio.addEventListener("change", () => {
            if (!radio.checked) return;
            picked = model.id;
            syncView();
        });
        return {model, label, radio, downloaded};
    });
    modelList?.replaceChildren(...pickerOptions.map(option => option.label));

    function setText(node, value) {
        if (node && node.textContent !== value) node.textContent = value;
    }

    function isSheet() {
        return isMobileView(win);
    }

    function readyNow() {
        if (service) return !!modelState?.ready;
        return ready;
    }

    function description() {
        if (service) {
            const info = describeModelState(modelState);
            // Service sets phase=initializing before the worker knows whether the
            // model is cached. Until the cache list arrives or a download starts,
            // treat that first instant as the start of Loading model… for a model
            // that is not known to be cached.
            if (modelState?.phase === "initializing" && !downloadObserved &&
                !cachedIds.has(modelState.selected)) {
                return {
                    ...info, visual: "loading", status: "loading",
                    statusText: "Loading · 0%", notice: "Loading model… 0%",
                    progress: 0, error: false,
                };
            }
            return info;
        }
        if (ready) return {
            visual: "ready", name: null, status: "ready", statusText: "", notice: "",
            progress: null, error: false,
        };
        return {
            visual: "no-model", name: null, status: "idle", statusText: "", notice: "",
            progress: null, error: false,
        };
    }

    function computeView() {
        const info = description();
        const modelReady = info.visual === "ready";
        const readyView = modelReady && !changingModel;
        const state = modelReady
            ? (changingModel ? "change-model" : running ? "generating" :
                contextValue ? "selection" : "empty")
            : info.visual;
        return {info, modelReady, readyView, state};
    }

    function resize() {
        if (!field) return;
        field.style.height = "auto";
        const height = Math.min(108, Math.max(40, field.scrollHeight || 40));
        field.style.height = `${height}px`;
    }

    function updateSend(able = computeView().readyView) {
        if (!send) return;
        send.disabled = !able || !canSubmit || running || !(field?.value.trim() ?? "");
    }

    function syncModalState() {
        const modal = isSheet() && !panel.hidden;
        panel.setAttribute("role", "dialog");
        panel.setAttribute("aria-modal", String(modal));
        if (backdrop) backdrop.hidden = !modal;
        if (formLayer && formLayer.inert !== modal) formLayer.inert = modal;
    }

    function refreshCache() {
        if (!service || typeof service.cachedModels !== "function") return cachePromise;
        const request = ++cacheRequest;
        cachePending = true;
        const run = (async () => {
            try {
                const ids = await service.cachedModels();
                if (request !== cacheRequest) return;
                cachedIds = new Set(Array.isArray(ids) ? ids : []);
                if (!panel.hidden) syncView();
            } catch { /* Cache inspection is best effort. */ }
            finally {
                if (request === cacheRequest) cachePending = false;
            }
        })();
        cachePromise = run;
        return run;
    }

    function visibleState() {
        const view = computeView();
        return view.state;
    }

    function focusPicker() {
        const option = pickerOptions.find(item => item.model.id === picked) || pickerOptions[0];
        (option?.radio || closeButton)?.focus?.({preventScroll: true});
    }

    function syncView() {
        const {info, readyView, state} = computeView();
        const active = modelState?.active || null;
        if (modelName && info.name !== null) setText(modelName, info.name);
        if (modelLabel) {
            modelLabel.hidden = state === "no-model";
            modelLabel.dataset.status = readyView ? "ready" : state;
        }
        if (modelStatus) {
            const text = state === "no-model" || readyView || state === "change-model" ?
                "" : info.statusText;
            setText(modelStatus, text);
            modelStatus.hidden = !text;
        }
        if (changeModel) changeModel.hidden = !readyView || running;
        if (clearButton) {
            clearButton.hidden = !readyView;
            clearButton.disabled = running || !contextValue;
        }
        const showContext = !!contextValue && readyView;
        if (contextBox) contextBox.hidden = !showContext;
        if (contextText) setText(contextText, contextValue);
        if (history) history.hidden = !readyView;

        let noticeVisible = false, noticeValue = "", noticeError = false, progressValue = null;
        if (state === "loading" || state === "installing") {
            noticeVisible = true;
            noticeValue = info.notice;
            progressValue = info.progress;
        } else if (state === "error") {
            noticeVisible = true;
            noticeValue = info.notice;
            noticeError = true;
        } else if (readyView) {
            if (statusMessage && (!running || statusError)) {
                noticeVisible = true;
                noticeValue = statusMessage;
                noticeError = statusError;
            }
        }
        if (notice) {
            notice.hidden = !noticeVisible;
            notice.dataset.error = String(!!noticeError);
        }
        if (noticeText) setText(noticeText, noticeValue);
        if (progress) {
            progress.hidden = progressValue === null;
            if (progressValue === null) {
                progress.removeAttribute("aria-valuenow");
            } else {
                const percent = Math.max(0, Math.min(100, Math.round(progressValue)));
                progress.setAttribute("aria-valuenow", String(percent));
                progress.style.setProperty("--progress", `${percent}%`);
            }
        }
        if (generatingLabel) generatingLabel.hidden = !running;

        const pickerVisible = state === "no-model" || state === "error" || state === "change-model";
        if (picker) picker.hidden = !pickerVisible;
        if (pickerVisible) {
            for (const option of pickerOptions) {
                const checked = option.model.id === picked;
                if (option.radio.checked !== checked) option.radio.checked = checked;
                option.downloaded.hidden = !cachedIds.has(option.model.id);
            }
            const action = catalogAction({
                state, picked, active,
                cached: picked ? cachedIds.has(picked) : false,
                busy: !!service?.busy,
            });
            if (installButton) {
                installButton.disabled = action.disabled;
                setText(installButton, action.label);
            }
        }
        if (cancelButton) cancelButton.hidden = !pickerVisible || state !== "change-model";

        const composerVisible = readyView;
        if (form) form.hidden = !composerVisible;
        if (field) {
            field.disabled = !composerVisible;
            field.readOnly = running;
            const placeholder = contextValue ? "How should I change this text?" : "What would you like to write?";
            if (field.placeholder !== placeholder) field.placeholder = placeholder;
        }
        updateSend(composerVisible);
        if (hint) {
            setText(hint, budget ? `${budget.used} / ${budget.limit} tokens` :
                readyView ? "Runs locally in your browser" : "Requires a ready local model");
            hint.dataset.tone = budget
                ? (budget.issue ? "over" : budget.used >= 0.9 * budget.limit ? "near" : "") : "";
        }
        if (shortcut) setText(shortcut, running ? "" : readyView ? "Enter to send" : "");

        if (panel.dataset.state !== state) panel.dataset.state = state;
        if (composerVisible && field) resize();
    }

    function updateCacheAndSync() {
        void refreshCache();
        syncView();
    }

    function open(rect, nextMode = "general", nextContext = "") {
        anchor = rect;
        mode = nextMode;
        contextValue = typeof nextContext === "string" ? nextContext : "";
        statusMessage = "";
        statusError = false;
        budget = null;
        canSubmit = false;
        changingModel = false;
        picked = modelState?.phase === "error" ? (modelState.selected || null) : null;
        if (field) field.value = "";
        panel.hidden = false;
        syncModalState();
        syncView();
        resize();
        updateCacheAndSync();
        if (computeView().readyView) field?.focus?.({preventScroll: true});
        else closeButton?.focus?.({preventScroll: true});
    }

    function close() {
        panel.hidden = true;
        syncModalState();
    }

    function focus() {
        const {readyView, state} = computeView();
        if (readyView) field?.focus?.({preventScroll: true});
        else if (state === "change-model" || state === "no-model" || state === "error") focusPicker();
        else closeButton?.focus?.({preventScroll: true});
    }

    function render(state = {}) {
        if ("ready" in state) ready = !!state.ready;
        if ("canSubmit" in state) canSubmit = !!state.canSubmit;
        else if ("ready" in state) canSubmit = !!state.ready;
        running = !!state.running;
        budget = state.budget || null;
        statusMessage = state.message || "";
        statusError = !!(state.error || budget?.issue);
        syncView();
    }

    function handleServiceState(state) {
        const previous = modelState;
        const wasReady = !!previous?.ready;
        modelState = state;
        if (state.phase === "downloading") downloadObserved = true;
        if (state.phase === "initializing" && previous?.phase === "initializing" &&
            previous.selected === state.selected && !downloadObserved) {
            // The worker repeats initializing when the model is already cached.
            downloadObserved = true;
        }
        if (state.ready) {
            downloadObserved = false;
            changingModel = false;
            picked = null;
        }
        if (state.phase === "error" && (previous?.phase !== "error" || picked === null)) {
            downloadObserved = false;
            changingModel = false;
            picked = state.selected || null;
        }
        if (!panel.hidden) {
            syncView();
            if (state.ready && !wasReady && computeView().readyView) {
                field?.focus?.({preventScroll: true});
            }
        }
        if (state.ready || state.phase === "error") void refreshCache();
    }
    service?.subscribe?.(handleServiceState);

    form?.addEventListener("submit", event => {
        event.preventDefault();
        if (!send || send.disabled || running || !readyNow()) return;
        if (page.activeElement === send) field?.focus({preventScroll: true});
        onSubmit?.(field?.value ?? "");
    });
    field?.addEventListener("input", () => {
        resize();
        onInput?.(field.value);
        updateSend();
    });
    field?.addEventListener("keydown", event => {
        if (event.key !== "Enter" || event.shiftKey || event.isComposing || event.keyCode === 229) return;
        event.preventDefault();
        if (send && !send.disabled) form?.requestSubmit?.();
    });
    changeModel?.addEventListener("click", () => {
        if (!service || running || changingModel || !readyNow() || service.busy) return;
        changingModel = true;
        picked = modelState?.active || null;
        updateCacheAndSync();
        focusPicker();
    });
    cancelButton?.addEventListener("click", () => {
        if (!changingModel) return;
        changingModel = false;
        picked = null;
        syncView();
        field?.focus?.({preventScroll: true});
    });
    installButton?.addEventListener("click", async () => {
        if (!service || !picked || service.busy) return;
        const active = modelState?.active || null;
        const id = picked;
        if (visibleState() === "change-model" && id === active) return;
        downloadObserved = false;
        if (cachePending) await cachePromise.catch(() => {});
        if (!service || service.busy || picked !== id) return;
        changingModel = false;
        const result = service.save?.(id);
        if (result && typeof result.catch === "function") result.catch(() => {});
    });
    closeButton?.addEventListener("click", () => onClose?.(true));
    backdrop?.addEventListener("click", () => onClose?.(true));
    const stopBackdropScroll = event => event.preventDefault();
    backdrop?.addEventListener("wheel", stopBackdropScroll, {passive: false});
    backdrop?.addEventListener("touchmove", stopBackdropScroll, {passive: false});
    clearButton?.addEventListener("click", () => {
        contextValue = "";
        onClear?.();
        syncView();
    });
    panel.querySelector("#remove-context")?.addEventListener("click", () => {
        contextValue = "";
        onRemoveContext?.();
        syncView();
    });
    panel.addEventListener("keydown", event => {
        if (isSheet()) trapFocus(panel, event);
    });
    page.addEventListener("keydown", event => {
        if (event.key !== "Escape" || panel.hidden || event.defaultPrevented ||
            page.querySelector("dialog[open]")) return;
        event.preventDefault();
        onClose?.(true);
    }, true);
    win?.addEventListener?.("resize", syncModalState);
    try { win?.matchMedia?.(MOBILE_QUERY).addEventListener?.("change", syncModalState); } catch { /* Older browsers. */ }

    return {
        open,
        close,
        focus,
        render,
        move(rect) { anchor = rect; },
        get value() { return field?.value ?? ""; },
        get mode() { return mode; },
        get isOpen() { return !panel.hidden; },
        get anchor() { return anchor; },
    };
}
