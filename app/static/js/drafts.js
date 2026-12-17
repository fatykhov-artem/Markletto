document.addEventListener("DOMContentLoaded", () => {
    const form = document.getElementById("draft-editor");
    if (!form) return;

    const title = document.getElementById("draft-title");
    const authorName = document.getElementById("author-name");
    const markdown = document.getElementById("content");
    const publishButton = document.getElementById("publish-button");
    const status = document.getElementById("editor-status");
    const overLimitFields = new WeakSet();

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

    const snapshot = () => ({
        title: title.value,
        author_name: authorName.value,
        markdown: markdown.value,
    });
    let baseline = snapshot();
    const unconfirmed = new Set();
    let warningActive = false;

    function warnBeforeLeaving(event) {
        event.preventDefault();
        event.returnValue = true;
    }

    function trackChanges() {
        const dirty = Object.entries(snapshot()).some(([field, value]) => value !== baseline[field]);
        if (dirty === warningActive) return;
        warningActive = dirty;
        if (dirty) window.addEventListener("beforeunload", warnBeforeLeaving);
        else window.removeEventListener("beforeunload", warnBeforeLeaving);
    }

    form.addEventListener("input", trackChanges);

    form.addEventListener("submit", async (event) => {
        event.preventDefault();
        if (publishButton.disabled) return;
        if (window.location.protocol !== "https:") {
            status.textContent = "Publishing requires HTTPS.";
            return;
        }
        const needsLock = !articlePath && form.dataset.newArticle === "true";
        if (needsLock && typeof navigator.locks?.request !== "function") {
            status.textContent = "Publishing a new article requires a browser that supports Web Locks.";
            return;
        }
        publishButton.disabled = true;
        status.textContent = "Publishing…";
        const sent = snapshot();
        const payload = needsLock ? sent : Object.fromEntries(
            Object.entries(sent).filter(([field, value]) => value !== baseline[field] || unconfirmed.has(field))
        );
        function rememberUnconfirmed() {
            for (const field of Object.keys(payload)) unconfirmed.add(field);
        }
        const request = () => fetch(articlePath || form.action, {
            ...fetchOptions,
            method: articlePath ? "PUT" : "POST",
            headers: writeHeaders,
            body: JSON.stringify(payload),
        });
        try {
            // Serialize first publications that may set the author's cookie.
            const response = needsLock
                ? await navigator.locks.request(authorLock, request)
                : await request();
            if (!articlePath && (response.status === 201 || (!needsLock && response.status === 200))) {
                const path = response.headers.get("Location");
                if (!path?.startsWith("/") || new URL(path, window.location.href).origin !== window.location.origin) {
                    throw new Error("Invalid article location");
                }
                window.history.replaceState(null, "", path);
                articlePath = path;
            } else if (!articlePath || response.status !== 204) {
                if (response.status >= 500) rememberUnconfirmed();
                status.textContent = response.status >= 500
                    ? "Could not confirm publication. Your text is still in the editor."
                    : response.status === 404
                    ? "This article cannot be edited in this browser."
                    : response.status === 409
                        ? "This draft is already public. Your changes were not published."
                        : "Could not publish. Your changes were not saved.";
                return;
            }
            // A successful response saves exactly what was sent, not text typed
            // while the request was in flight.
            baseline = sent;
            unconfirmed.clear();
            trackChanges();
            status.textContent = warningActive ? "Published. Newer edits are not published." : "Published.";
        } catch {
            // A lost response doesn't prove the database rolled back. Retry
            // these fields even if the user has since reverted their values.
            rememberUnconfirmed();
            status.textContent = "Could not confirm publication. Your text is still in the editor.";
        } finally {
            publishButton.disabled = false;
        }
    });
});
