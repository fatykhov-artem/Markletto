import {isSheetView, SHEET_QUERY, trapFocus} from "../mobile.mjs";
import {modelTags, orderedModels} from "./catalog.mjs";
import {normalizeHistory} from "./history.mjs";
import {createProgressAnimator, progressPercent, REDUCED_MOTION_QUERY} from "./progress.mjs";
import {bytesLabel, freeSpaceValue, modelSpaceWarning, storageFreeBytes} from "./storage.mjs";

export const PANEL_HEIGHT_KEY = "markletto.ai.panel-height";
export const PANEL_HEIGHT_RATIO = 0.8;
export const EDITOR_RESERVE_GAP = 48;
export const HISTORY_MIN_HEIGHT = 200;

export function editorReserveHeight(panelHeight, metrics = {}) {
    const height = Number.isFinite(panelHeight) && panelHeight > 0 ? panelHeight : 0;
    if (height <= 0) return 0;
    let bottomOffset = Number(metrics.bottomOffset);
    if (!Number.isFinite(bottomOffset) || bottomOffset < 0) {
        const dockHeight = Number.isFinite(metrics.dockHeight) && metrics.dockHeight > 0 ? metrics.dockHeight : 0;
        const gap = Number.isFinite(metrics.dockGap) && metrics.dockGap > 0 ? metrics.dockGap : 0;
        const bottom = Number.isFinite(metrics.dockBottom) && metrics.dockBottom > 0 ? metrics.dockBottom : 0;
        bottomOffset = dockHeight + gap + bottom;
    }
    return Math.round(height + bottomOffset + EDITOR_RESERVE_GAP);
}

export function clampPanelHeight(value, viewportHeight, minimum = 0) {
    const height = Number(value);
    const wanted = Number.isFinite(height) ? height : minimum;
    if (!(Number(viewportHeight) > 0)) return Math.max(minimum, wanted);
    const max = Number(viewportHeight) * PANEL_HEIGHT_RATIO;
    const lower = Math.min(minimum, max);
    return Math.max(lower, Math.min(max, wanted));
}

export function describeModelState(state, {downloadObserved = false} = {}) {
    if (!state) return {
        visual: "no-model", name: "No model selected", status: "idle",
        statusText: "", notice: "", progress: null, indeterminate: false, error: false,
    };
    const preferred = state.ready ? (state.active || state.selected) : (state.selected || state.active);
    const model = orderedModels.find(item => item.id === preferred);
    const name = state.server ? preferred : model?.name || preferred || "No model selected";
    if (state.ready) return {
        visual: "ready", name, status: "ready", statusText: "", notice: "",
        progress: null, indeterminate: false, error: false,
    };
    if (state.phase === "downloading") {
        const percent = progressPercent(state.progress);
        if (percent === null) return {
            visual: "loading", name, status: "loading", statusText: "Loading",
            notice: "Loading model…", progress: null, indeterminate: true, error: false,
        };
        return {
            visual: "loading", name, status: "loading", statusText: `Loading · ${percent}%`,
            notice: `Loading model… ${percent}%`, progress: percent, indeterminate: false, error: false,
        };
    }
    if (state.phase === "initializing") return {
        visual: "installing", name, status: "installing", statusText: "Installing",
        notice: "Installing model…",
        progress: downloadObserved ? 100 : null,
        indeterminate: !downloadObserved, error: false,
    };
    if (state.phase === "error") return {
        visual: "error", name, status: "error", statusText: "Unavailable",
        notice: state.error || "Model loading failed. Choose a model to try again.",
        progress: null, indeterminate: false, error: true,
    };
    return {
        visual: "no-model", name, status: "idle", statusText: "", notice: "",
        progress: null, indeterminate: false, error: false,
    };
}

export function catalogAction({state, picked, active, cached = false, busy = false}) {
    const current = state === "change-model" && !!picked && picked === active;
    return {
        disabled: busy || !picked || current,
        label: current ? "Current model" : cached ? "Use model" : "Install",
    };
}

// Downloaded or partial local rows stay manageable regardless of free space;
// only undownloaded models that are known not to fit are hidden from the catalog.
export function catalogModelVisible(model, {freeBytes = null, cached = false, local = false} = {}) {
    if (cached || local) return true;
    if (!Number.isFinite(freeBytes) || !model || !Number.isFinite(model.bytes) || model.bytes <= 0) return true;
    return model.bytes <= freeBytes;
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
        sendIconSource.replace(/(?:send|arrow-up)\.svg(?=$|[?#])/, "stop.svg");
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
    const picker = panel.querySelector("#picker");
    const noSpace = panel.querySelector("#no-space");
    const checkSpace = panel.querySelector("#check-space");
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
    const pickerActions = picker?.querySelector(".ai-picker-actions");
    const backdrop = page.querySelector("#ai-backdrop");
    const formLayer = page.getElementById("draft-editor");
    const titleNode = panel.querySelector("#panel-title");
    const titleInput = page.getElementById("draft-title");
    const intro = panel.querySelector("#intro");
    const historyScroll = panel.querySelector("#history-scroll") ||
        panel.querySelector(".ai-scroll");
    const lifecycle = panel.querySelector("#lifecycle");
    const loadingModel = panel.querySelector("#loading-model");
    const loadingLabel = panel.querySelector("#loading-label");
    const backgroundNote = panel.querySelector("#background-note");
    const percent = panel.querySelector("#percent");
    const errorBox = panel.querySelector("#error-box");
    const errorTitle = panel.querySelector("#error-title");
    const errorDescription = panel.querySelector("#error-description");
    const chatFooter = panel.querySelector("#chat-footer");
    const copyTemplate = page.getElementById("message-copy-button");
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
    const STORAGE_RETRY_DELAYS = [250, 1000];
    let storageRequest = 0;
    let pendingDelete = null;
    let deleting = false;
    let pickerMessage = "";
    let cacheRequest = 0;
    let cachePromise = Promise.resolve();
    let cachePending = false;
    let changingModel = false;
    let downloadObserved = false;
    let installConfirmed = false;
    let entries = [];
    const scroller = historyScroll;
    let resizeHeight = readStoredHeight();
    let drag = null;
    let layoutMinimum = 200;
    let currentAttempt = Number.isFinite(modelState?.attempt) ? modelState.attempt : null;
    let progressMode = "hidden";
    let progressOperation = false;
    let suppressAutoFocus = false;
    let destroyed = false;
    let unsubscribeService = null;
    const prefersReducedMotion = () => {
        try { return !!win?.matchMedia?.(REDUCED_MOTION_QUERY)?.matches; }
        catch { return false; }
    };
    const progressAnimator = createProgressAnimator({
        requestFrame: typeof win?.requestAnimationFrame === "function"
            ? callback => win.requestAnimationFrame(callback) : undefined,
        cancelFrame: typeof win?.cancelAnimationFrame === "function"
            ? handle => win.cancelAnimationFrame(handle) : undefined,
        now: () => (typeof win?.performance?.now === "function" ? win.performance.now() : Date.now()),
        reducedMotion: prefersReducedMotion,
        onChange: frame => applyProgressFrame(frame),
    });
    let reducedMotionMedia = null;
    const onReducedMotionChange = event => {
        if (!event?.matches) return;
        progressAnimator.snap();
    };
    try {
        reducedMotionMedia = win?.matchMedia?.(REDUCED_MOTION_QUERY) || null;
        reducedMotionMedia?.addEventListener?.("change", onReducedMotionChange);
    } catch { /* Media query support is optional in tests and older browsers. */ }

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
            const verticalMargins = child => {
                try {
                    const map = child?.computedStyleMap?.();
                    if (typeof map?.get === "function") {
                        const read = name => {
                            const value = map.get(name);
                            if (!value || value.value === "auto") return 0;
                            if (value.unit === "px" && Number.isFinite(value.value)) return value.value;
                            return px(value.value ?? value);
                        };
                        return read("margin-top") + read("margin-bottom");
                    }
                } catch { /* Fall back to computed styles below. */ }
                // The chat footer keeps itself at the bottom with margin-top: auto;
                // that free-space margin is not part of the content minimum.
                if (child === chatFooter) return 0;
                const childStyle = win?.getComputedStyle?.(child);
                return px(childStyle?.marginTop) + px(childStyle?.marginBottom);
            };
            const children = [...(panel.children || [])];
            let pinned = 0;
            let flowCount = 0;
            let historyVisible = false;
            for (const child of children) {
                if (child === resizeHandle || child.hidden) continue;
                const childStyle = win?.getComputedStyle?.(child);
                if (childStyle?.display === "none") continue;
                flowCount++;
                const margins = verticalMargins(child);
                if (child === scroller) {
                    historyVisible = true;
                    pinned += margins;
                    continue;
                }
                const rect = child.getBoundingClientRect?.();
                if (Number.isFinite(rect?.height) && rect.height > 0) {
                    pinned += rect.height + margins;
                } else {
                    pinned += margins;
                }
            }
            const gap = px(computed.rowGap || computed.gap);
            const frame = px(computed.paddingTop) + px(computed.paddingBottom) +
                px(computed.borderTopWidth) + px(computed.borderBottomWidth);
            const cssHistoryMin = px(computed.getPropertyValue?.("--ai-history-min-height"));
            const history = historyVisible ? (cssHistoryMin > 0 ? cssHistoryMin : HISTORY_MIN_HEIGHT) : 0;
            const chrome = pinned + frame + Math.max(0, flowCount - 1) * gap + history;
            if (chrome > 0) layoutMinimum = Math.max(1, Math.ceil(chrome));
            return layoutMinimum;
        }
        const rect = panel.getBoundingClientRect?.();
        const current = Number.isFinite(rect?.height) && rect.height > 0 ? rect.height : 0;
        if (current > 0) {
            const scrollVisible = !!scroller && !scroller.hidden;
            const scrollRect = scrollVisible ? scroller.getBoundingClientRect?.() : null;
            const scrollPart = Number.isFinite(scrollRect?.height) && scrollRect.height > 0 ?
                scrollRect.height : 0;
            const fixed = Math.max(0, current - scrollPart);
            const needed = fixed + (scrollVisible ? HISTORY_MIN_HEIGHT : 0);
            if (needed > 0) layoutMinimum = Math.max(1, Math.ceil(needed));
        }
        return layoutMinimum;
    }

    function renderHeight() {
        const rect = panel.getBoundingClientRect?.();
        return Number.isFinite(rect?.height) && rect.height > 0 ? rect.height : 0;
    }

    function boundedHeight(value, minimum = layoutMinimum) {
        const viewport = viewportHeight();
        return viewport > 0 ? clampPanelHeight(value, viewport, minimum) : Math.max(minimum, value);
    }

    function applyPanelHeight() {
        if (isSheet()) {
            // Mobile panel geometry is defined only by the visible browser area.
            panel.dataset.resized = "false";
            panel.dataset.compactHeight = String(viewportHeight() > 0 && viewportHeight() < 380);
            panel.style.removeProperty?.("--ai-panel-height");
            panel.style.removeProperty?.("--ai-panel-min-height");
            updateReserve();
            return;
        }
        delete panel.dataset.compactHeight;
        const hasHeight = Number.isFinite(resizeHeight) && resizeHeight > 0;
        panel.dataset.resized = String(hasHeight);
        const chatActive = !panel.hidden && computeView().readyView;
        if (!chatActive) {
            if (hasHeight) {
                panel.style.setProperty(
                    "--ai-panel-height", `${Math.round(boundedHeight(resizeHeight, layoutMinimum))}px`);
            } else {
                panel.style.removeProperty?.("--ai-panel-height");
            }
            updateReserve();
            return;
        }
        const minimum = drag ? drag.minimum : measureMinimum();
        panel.style.setProperty("--ai-panel-min-height", `${Math.round(minimum)}px`);
        if (hasHeight) {
            panel.style.setProperty(
                "--ai-panel-height", `${Math.round(boundedHeight(resizeHeight, minimum))}px`);
        } else {
            panel.style.removeProperty?.("--ai-panel-height");
        }
        updateReserve();
    }

    function persistPanelHeight() {
        if (isSheet()) return;
        if (!Number.isFinite(resizeHeight) || resizeHeight <= 0) return;
        try { win?.localStorage?.setItem?.(PANEL_HEIGHT_KEY, String(Math.round(resizeHeight))); }
        catch { /* Storage restrictions must not affect resizing. */ }
    }

    function dockMetrics() {
        const dock = page.getElementById?.("bottom-navigation") || page.querySelector?.(".bottom-navigation");
        if (!dock) return null;
        const rect = dock.getBoundingClientRect?.();
        let height = Number.isFinite(rect?.height) && rect.height > 0 ? rect.height : 0;
        let gap = 12;
        let bottom = 0;
        try {
            const style = win?.getComputedStyle?.(dock);
            const px = value => {
                const number = parseFloat(value);
                return Number.isFinite(number) ? number : 0;
            };
            if (!height) {
                height = px(style?.height) ||
                    (Number.isFinite(dock.offsetHeight) ? dock.offsetHeight : 0) || 56;
            }
            const customGap = px(style?.getPropertyValue?.("--dock-gap"));
            if (customGap > 0) gap = customGap;
            const computedBottom = px(style?.bottom);
            if (computedBottom > 0) bottom = computedBottom;
            else if (Number.isFinite(rect?.bottom) && Number.isFinite(win?.innerHeight)) {
                bottom = Math.max(0, win.innerHeight - rect.bottom);
            }
        } catch { /* Fall back to the reference dock metrics. */ }
        return {dockHeight: height || 56, dockGap: gap, dockBottom: bottom};
    }

    function updateReserve() {
        if (destroyed) return;
        const root = page.documentElement;
        if (!root?.style?.setProperty) return;
        if (panel.hidden || isSheet()) {
            root.style.setProperty("--ai-panel-reserve", "0px");
            return;
        }
        const rect = panel.getBoundingClientRect?.();
        const height = Number.isFinite(rect?.height) && rect.height > 0 ? rect.height :
            (Number.isFinite(panel.offsetHeight) ? panel.offsetHeight : 0);
        if (height > 0) {
            const layoutHeight = Number.isFinite(win?.innerHeight) && win.innerHeight > 0 ?
                win.innerHeight : viewportHeight();
            const bottomOffset = Number.isFinite(rect?.bottom) && layoutHeight > 0 ?
                Math.max(0, layoutHeight - rect.bottom) : null;
            const metrics = bottomOffset === null ? (dockMetrics() || {}) : {bottomOffset};
            const reserve = editorReserveHeight(height, metrics);
            const value = `${reserve}px`;
            if (root.style.getPropertyValue?.("--ai-panel-reserve") !== value) {
                root.style.setProperty("--ai-panel-reserve", value);
            }
        }
    }

    function currentTitle() {
        const value = titleInput?.value;
        return typeof value === "string" ? value.trim() : "";
    }

    async function copyText(text) {
        const navigator = win?.navigator;
        if (navigator?.clipboard && typeof navigator.clipboard.writeText === "function") {
            await navigator.clipboard.writeText(text);
            return;
        }
        const temporary = page.createElement("textarea");
        temporary.value = text;
        temporary.style.position = "fixed";
        temporary.style.opacity = "0";
        page.body?.append?.(temporary);
        temporary.select?.();
        temporary.setSelectionRange?.(0, text.length);
        const copied = page.execCommand?.("copy");
        temporary.remove?.();
        if (!copied) throw new Error("copy failed");
    }

    function createCopyButton(entry) {
        const template = copyTemplate?.content?.firstElementChild;
        let button = template?.cloneNode?.(true);
        if (!button) {
            button = page.createElement("button");
            button.type = "button";
            button.className = "icon-button message-copy";
            button.title = "Copy";
            button.setAttribute("aria-label", "Copy response");
            button.textContent = "Copy";
        }
        let timer;
        button.addEventListener?.("click", async () => {
            try {
                await copyText(entry.text);
                const use = button.querySelector?.("use");
                const label = button.querySelector?.(".copy-label");
                if (use) use.setAttribute("href", "#ai-i-check");
                if (label) label.hidden = false;
                else if (!use) button.textContent = "Copied";
                win?.clearTimeout?.(timer);
                timer = win?.setTimeout?.(() => {
                    if (use) use.setAttribute("href", "#ai-i-copy");
                    if (label) label.hidden = true;
                    else if (!use) button.textContent = "Copy";
                }, 1200);
            } catch { /* Clipboard restrictions must not affect the conversation. */ }
        });
        return button;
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
            const body = page.createElement("p");
            body.className = "message-text";
            body.textContent = entry.text;
            row.append(body);
            if (entry.role === "assistant") {
                const actions = page.createElement("div");
                actions.className = "message-actions";
                actions.append(createCopyButton(entry));
                row.append(actions);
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
        button.className = "icon-button ai-model-trash";
        button.setAttribute("title", "Delete model");
        button.setAttribute("aria-label", "Delete model");
        return button;
    }

    const pickerOptions = (service?.state?.server ? [] : orderedModels).map((model, index) => {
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
        const info = span("ai-model-info", "");
        const name = span("ai-model-name", model.name);
        name.title = model.name;
        const meta = span("ai-model-meta", "");
        const downloaded = span("model-tag downloaded", "Downloaded");
        downloaded.hidden = true;
        const size = span("ai-model-size", bytesLabel(model.bytes));
        const tags = modelTags(model).map(tag => {
            const node = span(`model-tag ${tag.tone}`, tag.label);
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

    function applyProgressFrame(frame) {
        if (destroyed || progressMode !== "determinate") return;
        const pct = Math.max(0, Math.min(100, Math.round(frame.percent)));
        if (percent) {
            percent.hidden = false;
            setText(percent, `${pct}%`);
        }
        if (!progress) return;
        progress.hidden = false;
        progress.setAttribute("aria-valuenow", String(pct));
        progress.removeAttribute("aria-busy");
        progress.classList?.remove?.("is-indeterminate");
        progress.style?.setProperty?.("--progress", `${pct}%`);
        progress.classList?.toggle?.("is-active", !!frame.settled && progressOperation);
    }

    function hideProgressAnimation() {
        progressMode = "hidden";
        progressOperation = false;
        progressAnimator.stop();
        if (progress) {
            progress.hidden = true;
            progress.classList?.remove?.("is-active", "is-indeterminate");
            progress.removeAttribute("aria-valuenow");
            progress.removeAttribute("aria-busy");
            progress.style?.removeProperty?.("--progress");
        }
    }

    function pauseProgressAnimation() {
        progressAnimator.setActive(false);
        progress?.classList?.remove?.("is-active", "is-indeterminate");
    }

    function syncProgress(info) {
        if (destroyed) return;
        if (panel.hidden) {
            progressMode = "hidden";
            progressOperation = false;
            progressAnimator.stop();
            progress?.classList?.remove?.("is-active", "is-indeterminate");
            return;
        }
        const visible = !!info && (info.visual === "loading" || info.visual === "installing");
        if (!visible) {
            hideProgressAnimation();
            return;
        }
        if (info.indeterminate || !Number.isFinite(info.progress)) {
            progressMode = "indeterminate";
            progressOperation = true;
            progressAnimator.stop();
            if (progress) {
                progress.hidden = false;
                progress.classList?.add?.("is-indeterminate");
                progress.classList?.remove?.("is-active");
                progress.removeAttribute("aria-valuenow");
                progress.setAttribute("aria-busy", "true");
                progress.style?.removeProperty?.("--progress");
            }
            if (percent) percent.hidden = true;
            return;
        }
        progressMode = "determinate";
        progressOperation = true;
        if (progress) {
            progress.hidden = false;
            progress.classList?.remove?.("is-indeterminate");
            progress.removeAttribute("aria-busy");
        }
        if (percent) percent.hidden = false;
        progressAnimator.setTarget(info.progress);
        progressAnimator.setActive(true);
        applyProgressFrame(progressAnimator.state);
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
            const info = describeModelState(modelState, {downloadObserved});
            // The service enters initializing before the worker knows whether the
            // model is cached. Until that is confirmed, do not claim installation:
            // show an indeterminate download without inventing a percentage.
            if (modelState?.phase === "initializing" && !downloadObserved && !installConfirmed &&
                !cachedIds.has(modelState.selected)) {
                return {
                    ...info, visual: "loading", status: "loading",
                    statusText: "Loading", notice: "Loading model…",
                    progress: null, indeterminate: true, error: false,
                };
            }
            return info;
        }
        if (ready) return {
            visual: "ready", name: null, status: "ready", statusText: "", notice: "",
            progress: null, indeterminate: false, error: false,
        };
        return {
            visual: "no-model", name: null, status: "idle", statusText: "", notice: "",
            progress: null, indeterminate: false, error: false,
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
        const aiToggle = page.getElementById?.("editor-ai");
        if (aiToggle && typeof aiToggle.setAttribute === "function") {
            aiToggle.setAttribute("aria-expanded", String(!panel.hidden));
        }
        if (backdrop) backdrop.hidden = !modal;
        if (formLayer && formLayer.inert !== modal) formLayer.inert = modal;
        const root = page.documentElement;
        if (root?.dataset) {
            if (modal) root.dataset.aiLocked = "true";
            else if (root.dataset.aiLocked !== undefined) delete root.dataset.aiLocked;
        }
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
                cachePending = false;
                if (!panel.hidden) syncView();
            } catch { /* Cache inspection is best effort. */ }
            finally {
                if (request === cacheRequest) cachePending = false;
            }
        })();
        cachePromise = run;
        return run;
    }

    async function readStorageEstimate() {
        const storage = win?.navigator?.storage;
        if (!storage || typeof storage.estimate !== "function") {
            return {available: false, free: null, quota: null, usage: null};
        }
        try {
            const estimate = await storage.estimate();
            const quota = Number(estimate?.quota);
            const usage = Number(estimate?.usage);
            return {
                available: true,
                free: storageFreeBytes(estimate),
                quota: Number.isFinite(quota) && quota >= 0 ? quota : null,
                usage: Number.isFinite(usage) && usage >= 0 ? usage : null,
            };
        } catch {
            return {available: true, free: null, quota: null, usage: null};
        }
    }

    function waitStorageDelay(milliseconds) {
        return new Promise(resolve => {
            if (typeof win?.setTimeout === "function") win.setTimeout(resolve, milliseconds);
            else setTimeout(resolve, milliseconds);
        });
    }

    async function refreshStorage({retries = 0} = {}) {
        if (service?.state?.server) return;
        const request = ++storageRequest;
        let result = null;
        for (let attempt = 0; attempt <= retries; attempt++) {
            if (attempt > 0) {
                const delay = STORAGE_RETRY_DELAYS[Math.min(attempt - 1, STORAGE_RETRY_DELAYS.length - 1)];
                await waitStorageDelay(delay);
                if (request !== storageRequest) return result;
            }
            const next = await readStorageEstimate();
            if (request !== storageRequest) return result;
            result = next;
            freeBytes = next.free;
            if (!panel.hidden) syncView();
            if (!next.available) break;
        }
        return result;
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
        await refreshStorage({retries: STORAGE_RETRY_DELAYS.length});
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
        const visible = pickerOptions.filter(item => !item.row.hidden && !item.radio.disabled);
        const option = visible.find(item => item.model.id === picked) || visible[0];
        const target = option?.radio || (noSpace && !noSpace.hidden ? checkSpace : closeButton);
        target?.focus?.({preventScroll: true});
    }

    function focusInitial() {
        const {readyView, state} = computeView();
        if (readyView) {
            if (isSheet()) closeButton?.focus?.({preventScroll: true});
            else field?.focus?.({preventScroll: true});
        } else if (state === "change-model" || state === "no-model" || state === "error") focusPicker();
        else closeButton?.focus?.({preventScroll: true});
    }

    function ensureModalFocus() {
        if (panel.hidden || !isSheet() || deleteConfirm?.open) return;
        const active = page.activeElement;
        if (active && panel.contains(active)) return;
        const {readyView, state} = computeView();
        if (readyView) {
            // Focusing the textarea on a phone opens the on-screen keyboard.
            (isSheet() ? closeButton : field)?.focus?.({preventScroll: true});
        } else if (state === "change-model" || state === "no-model" || state === "error") focusPicker();
        else closeButton?.focus?.({preventScroll: true});
    }

    function syncView({ensureFocus = false} = {}) {
        if (destroyed) return;
        const {info, readyView, state} = computeView();
        const active = modelState?.active || null;
        const chatActive = readyView;
        const hasEntries = entries.length > 0;
        const showContext = !!contextValue && readyView;
        const storageFull = state === "error" &&
            (modelState?.errorCode === "storage" || /storage is full|quota/i.test(info.notice || ""));
        const chatTitle = chatActive && (contextValue || hasEntries) ? currentTitle() : "";
        if (titleNode) {
            setText(titleNode, chatTitle);
            titleNode.hidden = !chatTitle;
        }
        if (intro) intro.hidden = !chatActive || hasEntries || running;
        if (scroller) scroller.hidden = !chatActive || !hasEntries;
        if (history) history.hidden = !chatActive;
        if (chatFooter) chatFooter.hidden = !chatActive;
        panel.dataset.chat = String(chatActive);
        panel.dataset.hasHistory = String(chatActive && hasEntries);
        if (modelName && info.name !== null) setText(modelName, info.name);
        if (modelLabel) {
            modelLabel.hidden = !chatActive;
            modelLabel.dataset.status = chatActive ? "ready" : state;
        }
        if (modelStatus) {
            const text = chatActive ? "" : info.statusText;
            setText(modelStatus, text);
            modelStatus.hidden = !text;
        }
        if (changeModel) {
            changeModel.hidden = !chatActive;
            changeModel.disabled = running || !!service?.busy;
        }
        if (clearButton) {
            clearButton.hidden = !chatActive || !hasEntries;
            clearButton.disabled = running || !hasEntries;
        }
        if (removeContextButton) removeContextButton.disabled = running;
        if (contextBox) contextBox.hidden = !showContext;
        if (contextText) setText(contextText, contextValue);

        const lifecycleVisible = state === "loading" || state === "installing";
        if (lifecycle) lifecycle.hidden = !lifecycleVisible;
        if (lifecycleVisible) {
            setText(loadingModel, info.name || "");
            setText(loadingLabel, state === "loading" ? "Downloading model…" : "Installing model…");
        }
        if (backgroundNote) {
            if (lifecycleVisible) {
                setText(backgroundNote, state === "loading"
                    ? "You can close this panel. The download will continue in the background."
                    : "You can close this panel. Installation will continue in the background.");
                backgroundNote.hidden = false;
            } else {
                backgroundNote.hidden = true;
            }
        }
        syncProgress(lifecycleVisible ? info : null);
        if (errorBox) {
            errorBox.hidden = state !== "error";
            if (state === "error") {
                setText(errorTitle, modelState?.errorTitle ||
                    (storageFull ? "Browser storage is full" : "Couldn't load this model"));
                let description = info.notice || "";
                if (storageFull) {
                    description = description.replace(/^Browser storage is full\.?\s*/i, "").trim();
                    if (!description) description = "Delete a downloaded model or choose a smaller one.";
                } else if (!description) description = "Choose another model or try again.";
                setText(errorDescription, description);
            }
        }

        let noticeVisible = false, noticeValue = "", noticeError = false;
        if (readyView && statusMessage && (!running || statusError)) {
            noticeVisible = true;
            noticeValue = statusMessage;
            noticeError = statusError;
        }
        if (notice) {
            notice.hidden = !noticeVisible;
            notice.dataset.error = String(!!noticeError);
        }
        if (noticeText) setText(noticeText, noticeValue);
        if (generatingLabel) generatingLabel.hidden = !running;

        const pickerVisible = state === "no-model" || state === "error" || state === "change-model";
        if (picker) picker.hidden = !pickerVisible;
        if (freeSpaceNode) setText(freeSpaceNode, freeSpaceValue(freeBytes));
        if (pickerVisible) {
            for (const option of pickerOptions) {
                const cached = cachedIds.has(option.model.id);
                const local = localIds.has(option.model.id);
                const quota = cachePending ? null : freeBytes;
                option.row.hidden = !catalogModelVisible(option.model, {freeBytes: quota, cached, local});
                option.row.dataset.downloaded = String(cached);
                option.downloaded.hidden = !cached;
                option.remove.hidden = !local;
                option.remove.disabled = running || deleting || !!service?.busy;
                option.remove.tabIndex = local ? 0 : -1;
            }
            const visibleOptions = pickerOptions.filter(option => !option.row.hidden);
            if (picked && !visibleOptions.some(option => option.model.id === picked)) {
                picked = visibleOptions[0]?.model.id || null;
            }
            const noCatalogModels = visibleOptions.length === 0;
            for (const option of pickerOptions) {
                const checked = option.model.id === picked;
                if (option.radio.checked !== checked) option.radio.checked = checked;
                option.radio.disabled = option.row.hidden;
            }
            if (noSpace) noSpace.hidden = !noCatalogModels;
            if (modelList) modelList.hidden = noCatalogModels;
            if (pickerActions) pickerActions.hidden = noCatalogModels;
            if (!panel.hidden && pickerOptions.some(option =>
                option.radio === page.activeElement && (option.row.hidden || option.radio.disabled))) {
                focusPicker();
            }
            const pickedModel = picked ? orderedModels.find(item => item.id === picked) : null;
            const warning = !noCatalogModels && pickedModel && !cachedIds.has(pickedModel.id) ?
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
            const placeholder = contextValue ? "How should I change this text?" : "Ask AI anything...";
            if (field.placeholder !== placeholder) field.placeholder = placeholder;
        }
        updateSend(composerVisible);

        const visualState = storageFull ? "storage-full" : state;
        const previousState = panel.dataset.state;
        if (previousState !== visualState) {
            if (previousState && !panel.hidden && typeof panel.classList?.add === "function") {
                panel.classList.remove("ai-state-enter");
                void panel.offsetWidth;
                panel.classList.add("ai-state-enter");
            }
            panel.dataset.state = visualState;
        }
        if (composerVisible && field) resize();
        applyPanelHeight();
        updateReserve();
        if (ensureFocus && !suppressAutoFocus) ensureModalFocus();
    }

    function updateCacheAndSync() {
        void refreshCache();
        void refreshStorage();
        syncView();
    }

    function open(nextMode = "general", nextContext = "", {focus: shouldFocus = true, scroll: shouldScroll = true} = {}) {
        if (destroyed) return;
        suppressAutoFocus = !shouldFocus;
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
        panel.hidden = false;
        syncModalState();
        syncView({ensureFocus: false});
        if (shouldScroll) scrollToLatest();
        resize();
        applyPanelHeight();
        updateCacheAndSync();
        if (!shouldFocus) return;
        // The draft, context, history and model selection survive close/open.
        focusInitial();
    }

    function close() {
        if (destroyed) return;
        suppressAutoFocus = false;
        pendingDelete = null;
        closeDeleteDialog();
        pauseProgressAnimation();
        if (page.activeElement && panel.contains(page.activeElement)) page.activeElement.blur?.();
        panel.hidden = true;
        syncModalState();
        updateReserve();
    }

    function focus() {
        if (destroyed) return;
        suppressAutoFocus = false;
        focusInitial();
    }

    function render(state = {}) {
        if (destroyed) return;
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
        if (destroyed) return;
        const previous = modelState;
        const previousAttempt = Number.isFinite(previous?.attempt) ? previous.attempt : null;
        const nextAttempt = Number.isFinite(state?.attempt) ? state.attempt : null;
        if (nextAttempt !== null && currentAttempt !== null && nextAttempt < currentAttempt) return;
        const attemptChanged = nextAttempt !== null && previousAttempt !== null &&
            nextAttempt !== previousAttempt;
        if (nextAttempt !== null) currentAttempt = nextAttempt;
        const wasReady = !!previous?.ready;
        const loading = state.phase === "downloading" || state.phase === "initializing";
        const wasLoading = previous?.phase === "downloading" || previous?.phase === "initializing";
        const newAttempt = loading &&
            (!wasLoading || previous?.selected !== state?.selected || attemptChanged);
        modelState = state;
        if (newAttempt) {
            downloadObserved = false;
            installConfirmed = false;
            progressAnimator.reset();
        }
        if (state.phase === "downloading") downloadObserved = true;
        if (state.phase === "initializing" && !downloadObserved && previous?.phase === "initializing" &&
            previous.selected === state.selected && !previous.retrying && !state.retrying) {
            // The worker repeats initializing when the model was already cached.
            installConfirmed = true;
        }
        if (state.ready) {
            downloadObserved = false;
            installConfirmed = false;
            changingModel = false;
            picked = null;
        }
        if (state.phase === "error" && (previous?.phase !== "error" || picked === null)) {
            downloadObserved = false;
            installConfirmed = false;
            changingModel = false;
            picked = state.selected || null;
        }
        const progressOnly = !newAttempt && loading && wasLoading &&
            state.phase === "downloading" && previous?.phase === "downloading" &&
            previous?.selected === state.selected && !state.ready && !state.error &&
            Number.isFinite(previous?.progress) && Number.isFinite(state.progress);
        if (progressOnly) {
            if (!panel.hidden) syncProgress(description());
            return;
        }
        if (!panel.hidden) {
            const completed = state.ready && !wasReady;
            if (completed) suppressAutoFocus = true;
            // Asynchronous WebLLM state changes must never move the user's focus.
            syncView({ensureFocus: false});
        } else if (!loading) {
            progressAnimator.stop();
        }
        if (state.ready || state.phase === "error" || (wasLoading && !loading)) {
            void refreshCache();
            void refreshStorage({retries: STORAGE_RETRY_DELAYS.length});
        }
    }
    unsubscribeService = service?.subscribe?.(handleServiceState) || null;

    form?.addEventListener("submit", event => {
        event.preventDefault();
        if (!send || send.disabled || running || !readyNow()) return;
        if (page.activeElement === send) field?.focus({preventScroll: true});
        onSubmit?.(field?.value ?? "");
    });
    field?.addEventListener("input", () => {
        resize();
        applyPanelHeight();
        onInput?.(field.value);
        updateSend();
    });
    field?.addEventListener("keydown", event => {
        if (event.key !== "Enter" || event.shiftKey || event.isComposing || event.keyCode === 229) return;
        event.preventDefault();
        if (!running && send && !send.disabled) form?.requestSubmit?.();
    });
    titleInput?.addEventListener?.("input", () => {
        if (!panel.hidden) syncView();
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
        if (isSheet()) closeButton?.focus?.({preventScroll: true});
        else field?.focus?.({preventScroll: true});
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
        await refreshStorage();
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
    checkSpace?.addEventListener("click", () => {
        pickerMessage = "";
        updateCacheAndSync();
    });
    closeButton?.addEventListener("click", () => onClose?.(true));
    const stopBackdropScroll = event => event.preventDefault();
    backdrop?.addEventListener("wheel", stopBackdropScroll, {passive: false});
    backdrop?.addEventListener("touchmove", stopBackdropScroll, {passive: false});
    resizeHandle?.addEventListener("pointerdown", event => {
        if (isSheet()) return;
        if (event.button !== undefined && event.button !== 0) return;
        if (panel.hidden || !computeView().readyView) return;
        const rect = panel.getBoundingClientRect?.();
        const current = Number.isFinite(rect?.height) && rect.height > 0 ? rect.height :
            (resizeHeight || 320);
        const minimum = measureMinimum();
        drag = {pointerId: event.pointerId, startY: event.clientY, startHeight: current, minimum};
        panel.classList.add("is-resizing");
        try { resizeHandle.setPointerCapture?.(event.pointerId); } catch { /* Capture is optional. */ }
        event.preventDefault?.();
    });
    resizeHandle?.addEventListener("pointermove", event => {
        if (!drag || isSheet()) return;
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
        if (isSheet()) return;
        if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
        if (panel.hidden || !computeView().readyView) return;
        event.preventDefault?.();
        const rendered = renderHeight();
        const stored = Number.isFinite(resizeHeight) && resizeHeight > 0 ? resizeHeight : 0;
        const current = rendered || stored || 320;
        const step = event.shiftKey ? 64 : 16;
        const minimum = measureMinimum();
        const applied = stored ? Math.round(boundedHeight(stored, minimum)) : Math.round(rendered);
        const next = Math.round(boundedHeight(current + (event.key === "ArrowUp" ? step : -step), minimum));
        if (rendered > 0 && stored > 0 && next === applied && next === Math.round(rendered)) {
            // The viewport already limits the panel to this height. Keep the
            // remembered user height instead of overwriting it with a no-op.
            return;
        }
        resizeHeight = next;
        applyPanelHeight();
        persistPanelHeight();
    });
    panel.addEventListener("animationend", event => {
        if (!event?.animationName || event.animationName === "ai-state-settle") {
            panel.classList.remove("ai-state-enter");
            if (!panel.hidden) updateReserve();
        }
    });
    clearButton?.addEventListener("click", () => {
        if (running) return;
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
        if (event.key === "Escape" && running && !event.isComposing && event.keyCode !== 229) {
            event.preventDefault?.();
            event.stopPropagation?.();
            onStop?.();
        }
    });
    let refocusTimer = null;
    panel.addEventListener("focusout", event => {
        const related = event?.relatedTarget;
        if (related && panel.contains(related)) return;
        if (refocusTimer !== null) {
            win?.clearTimeout?.(refocusTimer);
            refocusTimer = null;
        }
        const schedule = typeof win?.setTimeout === "function"
            ? callback => win.setTimeout(callback, 0)
            : callback => setTimeout(callback, 0);
        refocusTimer = schedule(() => {
            refocusTimer = null;
            if (destroyed || panel.hidden || !isSheet() || deleteConfirm?.open) return;
            const active = page.activeElement;
            if (active && (panel.contains(active) || deleteConfirm?.contains?.(active))) return;
            closeButton?.focus?.({preventScroll: true});
        });
    });
    page.addEventListener("keydown", event => {
        if (event.key !== "Escape" || !pendingDelete) return;
        if (deleteConfirm?.open) return;
        event.preventDefault();
        event.stopImmediatePropagation?.();
        cancelDelete();
    }, true);
    let reserveFrame = null;
    function scheduleReserveUpdate() {
        if (destroyed) return;
        if (typeof win?.requestAnimationFrame === "function") {
            if (reserveFrame !== null) win.cancelAnimationFrame?.(reserveFrame);
            reserveFrame = win.requestAnimationFrame(() => {
                reserveFrame = null;
                if (!panel.hidden) updateReserve();
            });
        } else {
            updateReserve();
        }
    }
    function destroy() {
        if (destroyed) return;
        destroyed = true;
        suppressAutoFocus = false;
        if (refocusTimer !== null) win?.clearTimeout?.(refocusTimer);
        refocusTimer = null;
        if (reserveFrame !== null) win?.cancelAnimationFrame?.(reserveFrame);
        reserveFrame = null;
        try { unsubscribeService?.(); } catch { /* The service may already be gone. */ }
        unsubscribeService = null;
        progressAnimator.destroy();
        progressMode = "hidden";
        progressOperation = false;
        progress?.classList?.remove?.("is-active", "is-indeterminate");
        if (page.documentElement?.dataset) delete page.documentElement.dataset.aiLocked;
        try { page.removeEventListener?.("pagehide", onPageHide); }
        catch { /* Page lifecycle listeners may be unavailable. */ }
        try { reducedMotionMedia?.removeEventListener?.("change", onReducedMotionChange); }
        catch { /* Media queries may not support listener removal. */ }
    }
    const onPageHide = event => {
        // A bfcache-preserved document keeps its panel and service alive.
        if (event?.persisted === true) return;
        destroy();
    };
    page.addEventListener?.("pagehide", onPageHide);
    const syncResponsive = () => {
        if (destroyed) return;
        syncModalState();
        applyPanelHeight();
        fitModelTags();
        updateReserve();
        scheduleReserveUpdate();
    };
    win?.addEventListener?.("resize", syncResponsive);
    win?.addEventListener?.("orientationchange", syncResponsive);
    win?.visualViewport?.addEventListener?.("resize", syncResponsive);
    const refreshStorageOnReturn = () => {
        if (destroyed || page.visibilityState === "hidden" || page.hidden === true) return;
        void refreshStorage({retries: STORAGE_RETRY_DELAYS.length});
    };
    page.addEventListener?.("visibilitychange", refreshStorageOnReturn);
    win?.addEventListener?.("focus", refreshStorageOnReturn);
    try { win?.matchMedia?.(SHEET_QUERY).addEventListener?.("change", syncResponsive); } catch { /* Older browsers. */ }
    try {
        if (win?.ResizeObserver && modelList) new win.ResizeObserver(fitModelTags).observe(modelList);
    } catch { /* Older browsers. */ }
    try {
        if (win?.ResizeObserver && typeof win.ResizeObserver === "function") {
            new win.ResizeObserver(() => { if (!panel.hidden) updateReserve(); }).observe(panel);
        }
    } catch { /* Older browsers. */ }
    try { page.fonts?.ready?.then?.(fitModelTags); } catch { /* Font loading is best effort. */ }

    return {
        open,
        close,
        focus,
        render,
        setHistory(next) {
            if (destroyed) return;
            entries = normalizeHistory(next);
            renderHistory();
            if (!panel.hidden) {
                syncView();
                scrollToLatest();
            }
        },
        setValue(next) {
            if (destroyed || !field) return;
            field.value = typeof next === "string" ? next : "";
            resize();
            if (!panel.hidden) syncView();
        },
        setContext(next) {
            if (destroyed) return;
            contextValue = typeof next === "string" ? next : "";
            if (!panel.hidden) syncView();
        },
        get value() { return field?.value ?? ""; },
        get isOpen() { return !panel.hidden; },
        destroy,
    };
}
