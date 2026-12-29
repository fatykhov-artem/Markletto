document.addEventListener("DOMContentLoaded", () => {
    const form = document.getElementById("draft-editor");
    if (!form) return;

    const title = document.getElementById("draft-title");
    const authorName = document.getElementById("author-name");
    const markdown = document.getElementById("content");
    const codeSettings = document.getElementById("code-settings");
    const tableSettings = document.getElementById("table-settings");
    const publishButton = document.getElementById("publish-button");
    const publishLabel = document.getElementById("publish-label");
    const publishIcon = document.getElementById("publish-icon");
    const dock = document.getElementById("bottom-navigation");
    const status = document.getElementById("editor-status");
    const overLimitFields = new WeakSet();
    const SUCCESS_STATUS_TIMEOUT = 5000;
    let statusTimer = null;

    function cancelStatusTimer() {
        if (statusTimer === null) return;
        clearTimeout(statusTimer);
        statusTimer = null;
    }

    function updateStatus(message, timeout = null) {
        cancelStatusTimer();
        status.textContent = message;
        if (timeout !== null && message) {
            statusTimer = setTimeout(() => {
                statusTimer = null;
                status.textContent = "";
            }, timeout);
        }
    }

    function showSuccessStatus(message) {
        updateStatus(message, SUCCESS_STATUS_TIMEOUT);
    }

    function fieldLimit(field) {
        const max = field?.maxLength;
        return Number.isFinite(max) && max > 0 ? max : null;
    }

    function resizeField(field) {
        if (!field?.style) return;
        // Resetting to zero makes scrollHeight independent of the previous inline height.
        field.style.height = "0px";
        const height = field.scrollHeight;
        if (Number.isFinite(height) && height > 0) {
            field.style.height = `${height}px`;
        } else {
            field.style.height = "auto";
        }
        if (typeof field.scrollTop === "number") field.scrollTop = 0;
    }

    function enforceLimit(field) {
        const max = fieldLimit(field);
        if (!max) return;
        if (field.value.length <= max) {
            overLimitFields.delete(field);
            return;
        }
        if (overLimitFields.has(field)) return;
        const caret = typeof field.selectionStart === "number" ? field.selectionStart : null;
        field.value = field.value.slice(0, max);
        if (caret !== null && typeof field.setSelectionRange === "function") {
            const position = Math.min(caret, max);
            field.setSelectionRange(position, position);
        }
    }

    let resizeFrame = null;
    const resizeFields = () => {
        resizeField(title);
        resizeField(authorName);
    };
    const scheduleResize = () => {
        if (resizeFrame !== null) return;
        if (typeof window.requestAnimationFrame !== "function") {
            resizeFields();
            return;
        }
        resizeFrame = window.requestAnimationFrame(() => {
            resizeFrame = null;
            resizeFields();
        });
    };

    function prepareField(field) {
        const max = fieldLimit(field);
        if (max && field.value.length > max) overLimitFields.add(field);
        field?.addEventListener?.("input", () => {
            enforceLimit(field);
            resizeField(field);
            scheduleResize();
        });
        field?.addEventListener?.("change", () => resizeField(field));
        field?.addEventListener?.("compositionend", () => {
            resizeField(field);
            scheduleResize();
        });
        field?.addEventListener?.("focus", scheduleResize);
        resizeField(field);
    }

    prepareField(title);
    prepareField(authorName);
    window.addEventListener("resize", () => {
        resizeFields();
        scheduleResize();
    });
    window.addEventListener("orientationchange", scheduleResize);
    window.addEventListener("load", scheduleResize);
    window.addEventListener("pageshow", scheduleResize);
    document.fonts?.addEventListener?.("loadingdone", scheduleResize);
    document.fonts?.ready?.then?.(() => {
        resizeFields();
        scheduleResize();
    });
    if (typeof ResizeObserver === "function") {
        const widths = new WeakMap();
        const observer = new ResizeObserver(entries => {
            for (const entry of entries) {
                const width = entry.contentRect.width;
                if (widths.get(entry.target) === width) continue;
                widths.set(entry.target, width);
                resizeField(entry.target);
            }
        });
        for (const field of [title, authorName]) if (field) observer.observe(field);
    }
    const authorLock = "markletto-create-draft";
    const writeHeaders = {"Content-Type": "application/json", "X-Markletto-Intent": "author-write"};
    const fetchOptions = {mode: "same-origin", redirect: "error"};
    let articlePath = form.dataset.articlePath;
    let version = form.dataset.articleVersion || "";
    let published = !!articlePath;
    let publishing = false;
    let editorReady = publishButton?.dataset && "editorReady" in publishButton.dataset
        ? publishButton.dataset.editorReady === "true"
        : publishButton?.disabled !== true;
    function makePublishKey() {
        if (typeof globalThis.crypto?.getRandomValues !== "function") return null;
        const bytes = new Uint8Array(32);
        globalThis.crypto.getRandomValues(bytes);
        return [...bytes].map(byte => byte.toString(16).padStart(2, "0")).join("");
    }
    const publishKey = makePublishKey();
    async function ensureSession() {
        let response;
        try {
            response = await fetch("/author", {
                ...fetchOptions,
                method: "POST",
                headers: {"X-Markletto-Intent": "author-write"},
            });
        } catch {
            const error = new Error("session");
            error.session = true;
            throw error;
        }
        if (response.status !== 204) {
            const error = new Error("session");
            error.session = true;
            error.status = response.status;
            throw error;
        }
    }
    function responseVersion(response) {
        const raw = response.headers?.get?.("etag");
        if (!raw) return null;
        const match = /"(\d+)"/.exec(raw.trim()) || /^(\d+)$/.exec(raw.trim());
        return match ? match[1] : null;
    }
    function updatePath(path) {
        if (!path) return "";
        return path.startsWith("/articles/") ? path : `/articles${path}`;
    }
    function applyLocation(response) {
        const path = response.headers?.get?.("location");
        if (!path?.startsWith("/") || new URL(path, window.location.href).origin !== window.location.origin) {
            throw new Error("Invalid article location");
        }
        window.history.replaceState(null, "", path);
        articlePath = path;
        published = true;
        if (form.dataset) form.dataset.aiScope = `article:${path}`;
        if (typeof form.dispatchEvent === "function" && typeof CustomEvent === "function") {
            form.dispatchEvent(new CustomEvent("markletto-ai-scope-change", {bubbles: true}));
        }
    }

    function parseCodeSettings() {
        if (!codeSettings || !codeSettings.value) return [];
        try {
            const parsed = JSON.parse(codeSettings.value);
            return Array.isArray(parsed) ? parsed : [];
        } catch {
            return [];
        }
    }
    function parseTableSettings() {
        if (!tableSettings || !tableSettings.value) return [];
        try {
            const parsed = JSON.parse(tableSettings.value);
            return Array.isArray(parsed) ? parsed : [];
        } catch {
            return [];
        }
    }
    const snapshot = () => {
        const result = {title: title.value, author_name: authorName.value, markdown: markdown.value};
        if (codeSettings) result.code_settings = parseCodeSettings();
        if (tableSettings) result.table_settings = parseTableSettings();
        return result;
    };
    let baseline = snapshot();
    const unconfirmed = new Set();
    let warningActive = false;

    function sameValue(left, right) {
        if (left === right) return true;
        return typeof left === "object" && typeof right === "object" &&
            JSON.stringify(left) === JSON.stringify(right);
    }
    function changedFromBaseline(field, value) {
        return !sameValue(value, baseline[field]);
    }
    function isDirty() {
        return Object.entries(snapshot()).some(([field, value]) => changedFromBaseline(field, value));
    }
    function hasUnsavedChanges() {
        return isDirty() || (published && unconfirmed.size > 0);
    }
    function syncPublishButton() {
        const pending = hasUnsavedChanges();
        const state = !published ? "draft" : pending ? "dirty" : "clean";
        if (dock?.dataset) dock.dataset.state = state;
        if (publishButton?.dataset) publishButton.dataset.state = state;
        if (publishLabel) publishLabel.textContent = published ? "Save" : "Publish";
        publishIcon?.setAttribute?.("href", published ? "#i-save" : "#i-publish");
        if (publishButton) {
            const disabled = !editorReady || publishing || (published && !pending);
            if (publishButton.disabled !== disabled) publishButton.disabled = disabled;
            publishButton.setAttribute?.("title", !published ? "Publish article" :
                pending ? "Save changes" : "No unsaved changes");
        }
    }

    function warnBeforeLeaving(event) {
        event.preventDefault();
        event.returnValue = true;
    }

    function trackChanges() {
        const dirty = isDirty();
        if (dirty !== warningActive) {
            warningActive = dirty;
            if (dirty) window.addEventListener("beforeunload", warnBeforeLeaving);
            else window.removeEventListener("beforeunload", warnBeforeLeaving);
        }
        syncPublishButton();
    }

    form.addEventListener("input", trackChanges);
    syncPublishButton();

    form.addEventListener("submit", async (event) => {
        event.preventDefault();
        if (publishButton.disabled || publishing) return;
        const secureContext = window.isSecureContext === undefined
            ? window.location.protocol === "https:"
            : window.isSecureContext;
        if (!secureContext) {
            updateStatus("Publishing requires a secure context (HTTPS or localhost).");
            return;
        }
        const needsLock = !articlePath && form.dataset.newArticle === "true";
        if (needsLock && typeof navigator.locks?.request !== "function") {
            updateStatus("Publishing a new article requires a browser that supports Web Locks.");
            return;
        }
        if (!articlePath && !publishKey) {
            updateStatus("Publishing requires a browser with a secure random generator.");
            return;
        }
        publishing = true;
        syncPublishButton();
        updateStatus("Publishing…");
        const sent = snapshot();
        const payload = needsLock ? sent : Object.fromEntries(
            Object.entries(sent).filter(([field, value]) =>
                changedFromBaseline(field, value) || unconfirmed.has(field))
        );
        function rememberUnconfirmed() {
            for (const field of Object.keys(payload)) unconfirmed.add(field);
        }
        const wasUpdate = !!articlePath;
        const request = async () => {
            if (!articlePath) await ensureSession();
            const method = articlePath ? "PUT" : "POST";
            const headers = {...writeHeaders};
            if (method === "POST" && needsLock) headers["X-Markletto-Publish-Key"] = publishKey;
            if (method === "PUT" && version) headers["If-Match"] = `"${version}"`;
            return fetch(method === "PUT" ? updatePath(articlePath) : form.action, {
                ...fetchOptions,
                method,
                headers,
                body: JSON.stringify(payload),
            });
        };
        try {
            // Serialize first publications that may set the author's cookie.
            const response = needsLock
                ? await navigator.locks.request(authorLock, request)
                : await request();
            const etagVersion = responseVersion(response);
            if (!wasUpdate && (response.status === 201 || response.status === 200)) {
                applyLocation(response);
            } else if (!wasUpdate && response.status === 409 && response.headers?.get?.("location")) {
                applyLocation(response);
                if (etagVersion) version = etagVersion;
                for (const field of Object.keys(sent)) unconfirmed.add(field);
                updateStatus(
                    "This article was already published. Your newer edits are still here; publish again to update it."
                );
                return;
            } else if (wasUpdate && response.status === 204) {
                // A successful response saves exactly what was sent, not text
                // typed while the request was in flight.
                if (etagVersion) version = etagVersion;
            } else {
                if (response.status >= 500) rememberUnconfirmed();
                if (response.status === 409 && wasUpdate) {
                    if (etagVersion) version = etagVersion;
                    updateStatus(
                        "This article changed in another tab. Your edits are still here. " +
                        "Publish again to replace the other version, or reload to get the latest version."
                    );
                } else if (response.status === 429) {
                    updateStatus("Too many requests. Wait a moment and try again. Your text is still in the editor.");
                } else {
                    updateStatus(response.status >= 500
                        ? "Could not confirm publication. Your text is still in the editor."
                        : response.status === 404
                        ? "This article cannot be edited in this browser."
                        : response.status === 409
                            ? "This draft is already public. Your changes were not published."
                            : "Could not publish. Your changes were not saved.");
                }
                return;
            }
            if (etagVersion) version = etagVersion;
            baseline = sent;
            unconfirmed.clear();
            trackChanges();
            showSuccessStatus(warningActive ? "Published. Newer edits are not published." : "Published.");
        } catch (error) {
            // A lost response doesn't prove the database rolled back. Retry
            // these fields even if the user has since reverted their values.
            rememberUnconfirmed();
            if (error?.status === 429) {
                updateStatus("Too many requests. Wait a moment and try again. Your text is still in the editor.");
            } else if (error?.session) {
                updateStatus("Could not confirm this browser's editing session. Your text is still in the editor.");
            } else {
                updateStatus("Could not confirm publication. Your text is still in the editor.");
            }
        } finally {
            publishing = false;
            syncPublishButton();
        }
    });
});
