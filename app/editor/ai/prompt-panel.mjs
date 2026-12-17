import {isSheetView, SHEET_QUERY, trapFocus} from "../mobile.mjs";
import {modelTags, orderedModels} from "./catalog.mjs";
import {normalizeHistory} from "./history.mjs";
import {bytesLabel, freeSpaceValue, modelSpaceWarning, storageFreeBytes} from "./storage.mjs";

export const PANEL_HEIGHT_KEY = "markletto.ai.panel-height";
export const PANEL_HEIGHT_RATIO = 0.8;

export function clampPanelHeight(value, viewportHeight, minimum = 0) {
    const height = Number(value);
    const wanted = Number.isFinite(height) ? height : minimum;
    if (!(Number(viewportHeight) > 0)) return Math.max(minimum, wanted);
    const max = Number(viewportHeight) * PANEL_HEIGHT_RATIO;
    const lower = Math.min(minimum, max);
    return Math.max(lower, Math.min(max, wanted));
}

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
export function mountPromptPanel(panel, {service, onSubmit, onStop, onClose, onInput, onClear, onRemoveContext} = {}) {
    const page = panel.ownerDocument;
    const win = page.defaultView;
    const field = panel.querySelector("#prompt") || panel.querySelector("textarea");
    const form = panel.querySelector("#composer") || panel.querySelector("form");
    const send = panel.querySelector("#send") || form?.querySelector('button[type="submit"]');
    const sendIcon = panel.querySelector("#send-icon") || send?.querySelector("img");
    const sendIconSource = sendIcon?.getAttribute?.("src") || "";
    const stopIconSource = sendIcon?.dataset?.stopIcon ||
        sendIconSource.replace(/send\.svg(?=$|[?#])/, "stop.svg");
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
    const removeContextButton = panel.querySelector("#remove-context");
    const resizeHandle = panel.querySelector("#resize-handle");
    const hint = panel.querySelector("#hint");
    const shortcut = panel.querySelector("#shortcut");
    const picker = panel.querySelector("#picker");
    const freeSpaceNode = panel.querySelector("#free-space");
    const spaceWarning = panel.querySelector("#space-warning");
    const pickerError = panel.querySelector("#picker-error");
    const deleteConfirm = page.getElementById("delete-confirm");
    const deleteDescription = deleteConfirm?.querySelector("#delete-description");
    const deleteCancel = deleteConfirm?.querySelector('button[value="cancel"]');
    const deleteConfirmButton = deleteConfirm?.querySelector('button[value="delete"]');
    const modelList = panel.querySelector("#model-list");
    const installButton = panel.querySelector("#install");
    const cancelButton = panel.querySelector("#cancel-change");
    const backdrop = page.querySelector("#ai-backdrop");
    const formLayer = page.getElementById("draft-editor");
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
    let localIds = new Set();
    let unknownIds = new Set();
    let freeBytes = null;
    let storageRequest = 0;
    let pendingDelete = null;
    let deleting = false;
    let pickerMessage = "";
    let cacheRequest = 0;
    let cachePromise = Promise.resolve();
    let cachePending = false;
    let changingModel = false;
    let downloadObserved = false;
    let entries = [];
    const scroller = panel.querySelector(".ai-scroll");
    let resizeHeight = readStoredHeight();
    let drag = null;
    let layoutMinimum = 200;

    function readStoredHeight() {
        try {
            const raw = win?.localStorage?.getItem?.(PANEL_HEIGHT_KEY);
            if (raw === null || raw === undefined || raw === "") return null;
            const value = Number(raw);
            return Number.isFinite(value) && value > 0 ? Math.round(value) : null;
        } catch { return null; }
    }

    function viewportHeight() {
        const visual = win?.visualViewport?.height;
        if (Number.isFinite(visual) && visual > 0) return visual;
        const inner = win?.innerHeight;
        return Number.isFinite(inner) && inner > 0 ? inner : 0;
    }

    function measureMinimum() {
        const computed = win?.getComputedStyle?.(panel);
        if (computed) {
            const px = value => {
                const number = parseFloat(value);
                return Number.isFinite(number) ? number : 0;
            };
            const children = [...(panel.children || [])];
            let pinned = 0;
            let flowCount = 0;
            for (const child of children) {
                if (child === resizeHandle || child.hidden) continue;
                const childStyle = win?.getComputedStyle?.(child);
                if (childStyle?.display === "none") continue;
                flowCount++;
                if (child === scroller) continue;
                const rect = child.getBoundingClientRect?.();
                if (Number.isFinite(rect?.height) && rect.height > 0) pinned += rect.height;
            }
            const gap = px(computed.rowGap || computed.gap);
            const frame = px(computed.paddingTop) + px(computed.paddingBottom) +
                px(computed.borderTopWidth) + px(computed.borderBottomWidth);
            const chrome = pinned + frame + Math.max(0, flowCount - 1) * gap;
            if (chrome > 0) layoutMinimum = Math.max(180, Math.ceil(chrome));
            return layoutMinimum;
        }
        const rect = panel.getBoundingClientRect?.();
        const current = Number.isFinite(rect?.height) && rect.height > 0 ? rect.height : 0;
        if (current > 0) {
            const scrollRect = scroller?.getBoundingClientRect?.();
            const scrollPart = Number.isFinite(scrollRect?.height) && scrollRect.height > 0 ?
                scrollRect.height : 0;
            const fixed = Math.max(0, current - scrollPart);
            if (fixed > 0) layoutMinimum = Math.max(180, Math.ceil(fixed));
        }
        return layoutMinimum;
    }

    function boundedHeight(value, minimum = layoutMinimum) {
        const viewport = viewportHeight();
        return viewport > 0 ? clampPanelHeight(value, viewport, minimum) : Math.max(minimum, value);
    }

    function applyPanelHeight() {
        if (!Number.isFinite(resizeHeight) || resizeHeight <= 0) return;
        const minimum = drag ? drag.minimum :
            (!panel.hidden && computeView().readyView ? measureMinimum() : layoutMinimum);
        panel.style.setProperty("--ai-panel-height", `${Math.round(boundedHeight(resizeHeight, minimum))}px`);
    }

    function persistPanelHeight() {
        if (!Number.isFinite(resizeHeight) || resizeHeight <= 0) return;
        try { win?.localStorage?.setItem?.(PANEL_HEIGHT_KEY, String(Math.round(resizeHeight))); }
        catch { /* Storage restrictions must not affect resizing. */ }
    }

    function finishDrag(event) {
        if (!drag) return;
        if (event?.pointerId !== undefined && drag.pointerId !== undefined &&
            event.pointerId !== drag.pointerId) return;
        const pointer = drag.pointerId;
        drag = null;
        panel.classList.remove("is-resizing");
        try { resizeHandle?.releasePointerCapture?.(pointer); } catch { /* Capture is optional. */ }
        persistPanelHeight();
    }

    function span(className, text) {
        const node = page.createElement("span");
        if (className) node.className = className;
        node.textContent = text;
        return node;
    }

    function scrollToLatest() {
        if (scroller && typeof scroller.scrollHeight === "number") scroller.scrollTop = scroller.scrollHeight;
        history?.lastElementChild?.scrollIntoView?.({block: "nearest"});
    }

    function renderHistory() {
        if (!history) return;
        history.replaceChildren();
        for (const entry of entries) {
            const row = page.createElement("div");
            row.className = `ai-message ${entry.role}`;
            const label = span("message-label", entry.role === "user" ? "You" : "AI");
            const body = page.createElement("p");
            body.className = "message-text";
            body.textContent = entry.text;
            row.append(label, body);
            if (entry.role === "assistant" && entry.inserted === true) {
                row.append(span("message-status", "Inserted into article"));
            }
            history.append(row);
        }
    }

    const deleteButtonTemplate = page.getElementById("model-delete-button");
    function createDeleteButton() {
        const cloned = deleteButtonTemplate?.content?.firstElementChild?.cloneNode?.(true);
        if (cloned) return cloned;
        const button = page.createElement("button");
        button.type = "button";
        button.className = "ai-icon ai-model-trash";
        button.setAttribute("title", "Delete model");
        button.setAttribute("aria-label", "Delete model");
        return button;
    }

    const pickerOptions = orderedModels.map((model, index) => {
        const row = page.createElement("div");
        row.className = "ai-model-row";
        row.dataset.downloaded = "false";
        const label = page.createElement("label");
        label.className = "ai-model-option";
        const radio = page.createElement("input");
        radio.type = "radio";
        radio.name = "ai-panel-model";
        radio.value = model.id;
        radio.id = `ai-panel-model-${index}`;
        const info = span("ai-option-info", "");
        const name = span("ai-option-name", model.name);
        name.title = model.name;
        const meta = span("ai-option-meta", "");
        const downloaded = span("ai-option-tag downloaded", "Downloaded");
        downloaded.hidden = true;
        const size = span("ai-option-size", bytesLabel(model.bytes));
        const tags = modelTags(model).map(tag => {
            const node = span(`ai-option-tag ${tag.tone}`, tag.label);
            node.setAttribute("data-optional-tag", "");
            return node;
        });
        meta.append(downloaded, size, ...tags);
        info.append(name, meta);
        label.append(radio, info);
        const remove = createDeleteButton();
        remove.setAttribute("aria-label", `Delete ${model.name}`);
        remove.setAttribute("title", "Delete model");
        remove.setAttribute("data-delete-model", model.id);
        remove.hidden = true;
        remove.disabled = true;
        remove.addEventListener("pointerdown", event => event.stopPropagation?.());
        remove.addEventListener("click", event => {
            event.preventDefault();
            event.stopPropagation?.();
            if (running || deleting || !service || service.busy) return;
            openDeleteConfirm(model.id);
        });
        row.append(label, remove);
        radio.addEventListener("change", () => {
            if (!radio.checked) return;
            picked = model.id;
            pendingDelete = null;
            pickerMessage = "";
            syncView();
        });
        return {model, row, label, radio, downloaded, meta, tags, remove};
    });
    modelList?.replaceChildren(...pickerOptions.map(option => option.row));

    function setText(node, value) {
        if (node && node.textContent !== value) node.textContent = value;
    }

    function isSheet() {
        return isSheetView(win);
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
                contextValue ? "selection" : entries.length ? "history" : "empty")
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
        send.type = running ? "button" : "submit";
        send.classList?.toggle("is-stop", running);
        send.setAttribute("aria-label", running ? "Stop generation" : "Send prompt");
        if (sendIcon) {
            const source = running ? stopIconSource : sendIconSource;
            if (source && sendIcon.getAttribute?.("src") !== source) sendIcon.setAttribute("src", source);
        }
        send.disabled = running ? false : (!able || !canSubmit || !(field?.value.trim() ?? ""));
    }

    function syncModalState() {
        const modal = isSheet() && !panel.hidden;
        panel.setAttribute("role", "dialog");
        panel.setAttribute("aria-modal", String(modal));
        if (backdrop) backdrop.hidden = !modal;
        if (formLayer && formLayer.inert !== modal) formLayer.inert = modal;
    }

    function refreshCache() {
        if (!service || (typeof service.cacheStatus !== "function" &&
            typeof service.cachedModels !== "function")) return cachePromise;
        const request = ++cacheRequest;
        cachePending = true;
        const run = (async () => {
            try {
                let complete = [], local = [], unknown = [];
                if (typeof service.cacheStatus === "function") {
                    const status = await service.cacheStatus();
                    complete = Array.isArray(status?.complete) ? status.complete : [];
                    local = Array.isArray(status?.local) ? status.local : complete;
                    unknown = Array.isArray(status?.unknown) ? status.unknown : [];
                } else {
                    complete = await service.cachedModels();
                    local = complete;
                }
                if (request !== cacheRequest) return;
                cachedIds = new Set(Array.isArray(complete) ? complete : []);
                localIds = new Set(Array.isArray(local) ? local : complete);
                unknownIds = new Set(Array.isArray(unknown) ? unknown : []);
                if (!panel.hidden) syncView();
            } catch { /* Cache inspection is best effort. */ }
            finally {
                if (request === cacheRequest) cachePending = false;
            }
        })();
        cachePromise = run;
        return run;
    }

    async function refreshStorage() {
        const request = ++storageRequest;
        let bytes = null;
        try {
            const storage = win?.navigator?.storage;
            if (storage && typeof storage.estimate === "function") {
                bytes = storageFreeBytes(await storage.estimate());
            }
        } catch { bytes = null; }
        if (request !== storageRequest) return;
        freeBytes = bytes;
        if (!panel.hidden) syncView();
    }

    function closeDeleteDialog() {
        if (!deleteConfirm) return;
        if (typeof deleteConfirm.close === "function") {
            if (deleteConfirm.open) deleteConfirm.close();
        } else deleteConfirm.hidden = true;
    }

    function openDeleteConfirm(modelId) {
        const model = orderedModels.find(item => item.id === modelId);
        if (!model || !deleteConfirm) return;
        pendingDelete = modelId;
        pickerMessage = "";
        if (deleteDescription) {
            setText(deleteDescription,
                `Remove ${model.name} from local storage? You can download it again later.`);
        }
        syncView();
        if (typeof deleteConfirm.showModal === "function") {
            if (!deleteConfirm.open) {
                deleteConfirm.returnValue = "cancel";
                deleteConfirm.showModal();
            }
        } else deleteConfirm.hidden = false;
        deleteCancel?.focus?.({preventScroll: true});
    }

    function cancelDelete() {
        if (deleting) return;
        pendingDelete = null;
        pickerMessage = "";
        closeDeleteDialog();
        syncView();
    }

    async function confirmDelete() {
        if (!pendingDelete || deleting || !service || running || service.busy) return;
        const id = pendingDelete;
        deleting = true;
        pickerMessage = "";
        syncView();
        let deleted = false;
        try {
            deleted = typeof service.deleteModel === "function" ? await service.deleteModel(id) : false;
        } catch { deleted = false; }
        deleting = false;
        pendingDelete = null;
        closeDeleteDialog();
        if (!deleted) pickerMessage = "Could not delete this model. Try again.";
        await refreshCache();
        await refreshStorage();
        if (!panel.hidden) syncView();
    }

    function fitModelTags() {
        if (panel.hidden || !picker || picker.hidden) return;
        for (const option of pickerOptions) {
            const {meta, tags} = option;
            if (!meta || !tags?.length) continue;
            for (const tag of tags) tag.hidden = false;
            if (typeof meta.scrollWidth !== "number" || typeof meta.clientWidth !== "number") continue;
            for (let i = tags.length - 1; i >= 0 && meta.scrollWidth > meta.clientWidth + 1; --i) {
                tags[i].hidden = true;
            }
        }
    }

    function visibleState() {
        const view = computeView();
        return view.state;
    }

    function focusPicker() {
        const option = pickerOptions.find(item => item.model.id === picked) || pickerOptions[0];
        (option?.radio || closeButton)?.focus?.({preventScroll: true});
    }

    function ensureModalFocus() {
        if (panel.hidden || !isSheet() || deleteConfirm?.open) return;
        const active = page.activeElement;
        if (active && panel.contains(active)) return;
        const {readyView, state} = computeView();
        if (readyView) field?.focus?.({preventScroll: true});
        else if (state === "change-model" || state === "no-model" || state === "error") focusPicker();
        else closeButton?.focus?.({preventScroll: true});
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
            clearButton.disabled = running || (!contextValue && !entries.length);
        }
        if (removeContextButton) removeContextButton.disabled = running;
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
            if (freeSpaceNode) setText(freeSpaceNode, freeSpaceValue(freeBytes));
            for (const option of pickerOptions) {
                const cached = cachedIds.has(option.model.id);
                const local = localIds.has(option.model.id);
                const checked = option.model.id === picked;
                if (option.radio.checked !== checked) option.radio.checked = checked;
                option.row.dataset.downloaded = String(cached);
                option.downloaded.hidden = !cached;
                option.remove.hidden = !local;
                option.remove.disabled = running || deleting || !!service?.busy;
                option.remove.tabIndex = local ? 0 : -1;
            }
            const pickedModel = picked ? orderedModels.find(item => item.id === picked) : null;
            const warning = pickedModel && !cachedIds.has(pickedModel.id) ?
                modelSpaceWarning(pickedModel, freeBytes) : "";
            if (spaceWarning) {
                spaceWarning.hidden = !warning;
                setText(spaceWarning, warning);
            }
            const deleteModel = pendingDelete ? orderedModels.find(item => item.id === pendingDelete) : null;
            if (deleteConfirm) {
                if (typeof deleteConfirm.showModal === "function") {
                    if (!deleteModel && deleteConfirm.open) deleteConfirm.close();
                } else deleteConfirm.hidden = !deleteModel;
                if (deleteModel && deleteDescription) {
                    setText(deleteDescription,
                        `Remove ${deleteModel.name} from local storage? You can download it again later.`);
                }
            }
            if (deleteConfirmButton) deleteConfirmButton.disabled = deleting || !!service?.busy;
            if (deleteCancel) deleteCancel.disabled = deleting;
            if (pickerError) {
                const cacheMessage = pickerMessage ||
                    (unknownIds.size ? "Could not check some downloaded models. Try again later." : "");
                pickerError.hidden = !cacheMessage;
                setText(pickerError, cacheMessage);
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
            fitModelTags();
        } else {
            pendingDelete = null;
            pickerMessage = "";
            if (deleteConfirm) {
                if (typeof deleteConfirm.showModal === "function") {
                    if (deleteConfirm.open) deleteConfirm.close();
                } else deleteConfirm.hidden = true;
            }
            if (spaceWarning) spaceWarning.hidden = true;
            if (pickerError) pickerError.hidden = true;
        }
        if (cancelButton) cancelButton.hidden = !pickerVisible || state !== "change-model";

        const composerVisible = readyView;
        if (form) form.hidden = !composerVisible;
        if (field) {
            field.disabled = !composerVisible;
            field.readOnly = false;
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

        const previousState = panel.dataset.state;
        if (previousState !== state) {
            if (previousState && !panel.hidden && typeof panel.classList?.add === "function") {
                panel.classList.remove("ai-state-enter");
                void panel.offsetWidth;
                panel.classList.add("ai-state-enter");
            }
            panel.dataset.state = state;
        }
        applyPanelHeight();
        if (composerVisible && field) resize();
        ensureModalFocus();
    }

    function updateCacheAndSync() {
        void refreshCache();
        void refreshStorage();
        syncView();
    }

    function open(nextMode = "general", nextContext = "") {
        contextValue = typeof nextContext === "string" ? nextContext : "";
        statusMessage = "";
        statusError = false;
        budget = null;
        canSubmit = false;
        changingModel = false;
        pendingDelete = null;
        pickerMessage = "";
        closeDeleteDialog();
        picked = modelState?.phase === "error" ? (modelState.selected || null) : null;
        if (field) field.value = "";
        panel.hidden = false;
        syncModalState();
        syncView();
        scrollToLatest();
        resize();
        updateCacheAndSync();
        if (computeView().readyView) field?.focus?.({preventScroll: true});
        else closeButton?.focus?.({preventScroll: true});
    }

    function close() {
        pendingDelete = null;
        closeDeleteDialog();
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
        if ("history" in state) {
            entries = normalizeHistory(state.history);
            renderHistory();
        }
        syncView();
        if ("history" in state && !panel.hidden) scrollToLatest();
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
        if (state.ready || state.phase === "error") {
            void refreshCache();
            void refreshStorage();
        }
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
        if (!running && send && !send.disabled) form?.requestSubmit?.();
    });
    send?.addEventListener("click", () => {
        if (running) onStop?.();
    });
    changeModel?.addEventListener("click", () => {
        if (!service || running || changingModel || !readyNow() || service.busy) return;
        changingModel = true;
        picked = modelState?.active || null;
        pendingDelete = null;
        pickerMessage = "";
        updateCacheAndSync();
        focusPicker();
    });
    cancelButton?.addEventListener("click", () => {
        if (!changingModel) return;
        changingModel = false;
        picked = null;
        pendingDelete = null;
        pickerMessage = "";
        syncView();
        field?.focus?.({preventScroll: true});
    });
    installButton?.addEventListener("click", async () => {
        if (!service || !picked || service.busy || deleting) return;
        const active = modelState?.active || null;
        const id = picked;
        if (visibleState() === "change-model" && id === active) return;
        pendingDelete = null;
        pickerMessage = "";
        downloadObserved = false;
        if (cachePending) await cachePromise.catch(() => {});
        if (!service || service.busy || picked !== id) return;
        changingModel = false;
        const result = service.save?.(id);
        if (result && typeof result.catch === "function") result.catch(() => {});
    });
    deleteConfirm?.addEventListener("close", () => {
        if (deleting) return;
        pendingDelete = null;
        syncView();
    });
    deleteCancel?.addEventListener("click", event => {
        event.preventDefault?.();
        cancelDelete();
    });
    deleteConfirmButton?.addEventListener("click", event => {
        event.preventDefault?.();
        void confirmDelete();
    });
    closeButton?.addEventListener("click", () => onClose?.(true));
    backdrop?.addEventListener("click", () => onClose?.(true));
    const stopBackdropScroll = event => event.preventDefault();
    backdrop?.addEventListener("wheel", stopBackdropScroll, {passive: false});
    backdrop?.addEventListener("touchmove", stopBackdropScroll, {passive: false});
    resizeHandle?.addEventListener("pointerdown", event => {
        if (event.button !== undefined && event.button !== 0) return;
        if (panel.hidden || !computeView().readyView) return;
        const rect = panel.getBoundingClientRect?.();
        const current = Number.isFinite(rect?.height) && rect.height > 0 ? rect.height :
            (resizeHeight || 320);
        const minimum = Math.min(current, measureMinimum());
        drag = {pointerId: event.pointerId, startY: event.clientY, startHeight: current, minimum};
        panel.classList.add("is-resizing");
        try { resizeHandle.setPointerCapture?.(event.pointerId); } catch { /* Capture is optional. */ }
        event.preventDefault?.();
    });
    resizeHandle?.addEventListener("pointermove", event => {
        if (!drag) return;
        if (drag.pointerId !== undefined && event.pointerId !== undefined &&
            drag.pointerId !== event.pointerId) return;
        event.preventDefault?.();
        const raw = drag.startHeight + (drag.startY - event.clientY);
        resizeHeight = Math.round(boundedHeight(raw, drag.minimum));
        applyPanelHeight();
    });
    resizeHandle?.addEventListener("pointerup", finishDrag);
    resizeHandle?.addEventListener("pointercancel", finishDrag);
    resizeHandle?.addEventListener("lostpointercapture", finishDrag);
    resizeHandle?.addEventListener("keydown", event => {
        if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
        if (panel.hidden || !computeView().readyView) return;
        event.preventDefault?.();
        const current = resizeHeight || panel.getBoundingClientRect?.().height || 320;
        const step = event.shiftKey ? 64 : 16;
        const minimum = measureMinimum();
        resizeHeight = Math.round(boundedHeight(current + (event.key === "ArrowUp" ? step : -step), minimum));
        applyPanelHeight();
        persistPanelHeight();
    });
    panel.addEventListener("animationend", event => {
        if (!event?.animationName || event.animationName === "ai-state-settle") {
            panel.classList.remove("ai-state-enter");
        }
    });
    clearButton?.addEventListener("click", () => {
        if (running) return;
        contextValue = "";
        entries = [];
        renderHistory();
        onClear?.();
        syncView();
    });
    removeContextButton?.addEventListener("click", () => {
        if (running) return;
        contextValue = "";
        onRemoveContext?.();
        syncView();
    });
    panel.addEventListener("keydown", event => {
        if (isSheet()) trapFocus(panel, event);
    });
    page.addEventListener("keydown", event => {
        if (event.key !== "Escape" || !pendingDelete) return;
        if (deleteConfirm?.open) return;
        event.preventDefault();
        event.stopImmediatePropagation?.();
        cancelDelete();
    }, true);
    page.addEventListener("keydown", event => {
        if (event.key !== "Escape" || panel.hidden || event.defaultPrevented ||
            page.querySelector("dialog[open]")) return;
        event.preventDefault();
        onClose?.(true);
    }, true);
    const syncResponsive = () => {
        syncModalState();
        applyPanelHeight();
        fitModelTags();
    };
    win?.addEventListener?.("resize", syncResponsive);
    win?.addEventListener?.("orientationchange", syncResponsive);
    win?.visualViewport?.addEventListener?.("resize", syncResponsive);
    try { win?.matchMedia?.(SHEET_QUERY).addEventListener?.("change", syncResponsive); } catch { /* Older browsers. */ }
    try {
        if (win?.ResizeObserver && modelList) new win.ResizeObserver(fitModelTags).observe(modelList);
    } catch { /* Older browsers. */ }
    try { page.fonts?.ready?.then?.(fitModelTags); } catch { /* Font loading is best effort. */ }

    return {
        open,
        close,
        focus,
        render,
        setHistory(next) {
            entries = normalizeHistory(next);
            renderHistory();
            if (!panel.hidden) {
                syncView();
                scrollToLatest();
            }
        },
        setValue(next) {
            if (!field) return;
            field.value = typeof next === "string" ? next : "";
            resize();
            if (!panel.hidden) syncView();
        },
        setContext(next) {
            contextValue = typeof next === "string" ? next : "";
            if (!panel.hidden) syncView();
        },
        get value() { return field?.value ?? ""; },
        get isOpen() { return !panel.hidden; },
    };
}
