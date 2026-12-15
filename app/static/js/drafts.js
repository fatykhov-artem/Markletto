document.addEventListener("DOMContentLoaded", () => {
    const form = document.getElementById("draft-editor");
    if (!form) return;

    const title = document.getElementById("draft-title");
    const authorName = document.getElementById("author-name");
    const markdown = document.getElementById("content");
    const publishButton = document.getElementById("publish-button");
    const previewButton = document.getElementById("preview-button");
    const status = document.getElementById("editor-status");
    const previewContent = document.getElementById("preview-content");
    const previewPanel = document.getElementById("draft-preview");
    const imageButton = document.getElementById("image-button");
    const imageInput = document.getElementById("image-input");
    const imageStatus = document.getElementById("image-status");
    const authorLock = "markletto-create-draft";
    const headers = {"Content-Type": "application/json"};
    const writeHeaders = {...headers, "X-Markletto-Intent": "author-write"};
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
                document.getElementById("public-article-link").href =
                    new URL(path, form.dataset.publicOrigin).href;
                document.getElementById("article-sharing").hidden = false;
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

    imageButton?.addEventListener("click", () => imageInput.click());
    imageInput?.addEventListener("change", async () => {
        const file = imageInput.files[0];
        imageInput.value = "";
        if (!file || imageButton.disabled) return;
        if (publishButton.disabled) {
            imageStatus.textContent = "Wait for publishing to finish before adding an image.";
            return;
        }
        if (window.location.protocol !== "https:" || typeof navigator.locks?.request !== "function") {
            imageStatus.textContent = "Image uploads require HTTPS and a browser that supports Web Locks.";
            return;
        }
        if (!["image/png", "image/jpeg", "image/webp"].includes(file.type) || file.size > 5 * 1024 * 1024) {
            imageStatus.textContent = "Choose a PNG, JPEG or WebP image up to 5 MiB.";
            return;
        }
        imageButton.disabled = publishButton.disabled = true;
        imageStatus.textContent = "Uploading image…";
        const uploadPath = form.dataset.imageUploadPath;
        try {
            const response = await navigator.locks.request(authorLock, () => fetch(uploadPath, {
                ...fetchOptions,
                method: "POST",
                headers: {...writeHeaders, "Content-Type": file.type},
                body: file,
            }));
            if (response.status !== 201) {
                imageStatus.textContent = response.status === 413
                    ? "This image is too large."
                    : response.status === 415
                        ? "This file is not a supported image."
                        : "Could not upload the image.";
                return;
            }
            const path = response.headers.get("Location");
            const prefix = `${uploadPath}/`;
            if (!path?.startsWith(prefix) || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(path.slice(prefix.length))) {
                throw new Error("Invalid image location");
            }
            // Append as a separate block; the caret might be inside a fenced example.
            const end = markdown.value.length;
            const insertion = `${end > 0 ? "\n\n" : ""}![Image](${path})`;
            if (end + insertion.length > markdown.maxLength) {
                imageStatus.textContent = "The image link would exceed the 200,000 character limit. Shorten the article before adding an image.";
                return;
            }
            markdown.setRangeText(insertion, end, end, "end");
            markdown.dispatchEvent(new Event("input", {bubbles: true}));
            markdown.focus();
            imageStatus.textContent = "Image inserted. It stays private until you publish.";
        } catch {
            imageStatus.textContent = "Could not upload the image.";
        } finally {
            imageButton.disabled = publishButton.disabled = false;
        }
    });

    previewButton.addEventListener("click", async () => {
        previewButton.disabled = true;
        previewPanel.hidden = true;
        const source = markdown.value;
        try {
            const response = await fetch(form.dataset.previewUrl, {
                ...fetchOptions,
                method: "POST",
                headers,
                body: JSON.stringify({markdown: source}),
            });
            if (!response.ok) throw new Error("Preview unavailable");
            const html = await response.text();
            if (markdown.value !== source) {
                status.textContent = "Text changed. Preview again to see the latest version.";
                return;
            }
            // This sink accepts only the sanitized fragment from POST /preview.
            previewContent.innerHTML = html;
            previewPanel.hidden = false;
        } catch {
            status.textContent = "Could not render the preview.";
        } finally {
            previewButton.disabled = false;
        }
    });
});
