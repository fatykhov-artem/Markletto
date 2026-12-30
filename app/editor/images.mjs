import {Fragment, Slice} from "prosemirror-model";
import {NodeSelection, Selection, TextSelection} from "prosemirror-state";
import {redo, undo} from "prosemirror-history";
import {createImagePlaceholder, dispatchBlockChange} from "./blocks.mjs";
import {createProgressAnimator} from "./ai/progress.mjs";
import {safeImage} from "./markdown.mjs";
import {ensureAuthorSession} from "./author-session.mjs";
import {
    DEFER_HISTORY_CLOSE, IMAGE_CAPTION_META, IMAGE_HISTORY_META, historyBoundary, historyShortcut,
} from "./undo-history.mjs";
import {isMobileView} from "./mobile.mjs";

const imagePath = /^\/media\/images\/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const allowedTypes = new Set(["image/png", "image/jpeg", "image/webp"]);
// Upload can create an author and set the same cookie as a first publication.
const authorLock = "markletto-create-draft";
const DEFAULT_ERROR = "Something went wrong. Please try again.";

function findSlot(doc, id) {
    let result = null;
    doc.forEach((node, at) => {
        if (node.type.name === "image_placeholder" && node.attrs.id === id) result = {node, at};
    });
    return result;
}

function isImageNode(node) {
    return node?.type?.name === "image";
}

export function completeImage(state, id, url) {
    const slot = findSlot(state.doc, id);
    if (!slot || typeof url !== "string" || !imagePath.test(url)) return null;
    const {paragraph, image} = state.schema.nodes;
    const tr = state.tr.replaceWith(slot.at, slot.at + slot.node.nodeSize,
        paragraph.create(null, image.create({src: url, alt: ""})));
    if (state.selection instanceof NodeSelection && state.selection.from === slot.at) {
        tr.setSelection(NodeSelection.create(tr.doc, slot.at + 1));
    }
    tr.setMeta(IMAGE_HISTORY_META, {id});
    return tr;
}

function captionDirection(previous, next) {
    const before = String(previous ?? "");
    const after = String(next ?? "");
    if (after.length > before.length && after.startsWith(before)) return "insert";
    if (after.length < before.length && before.startsWith(after)) return "delete";
    return "replace";
}

// Caption text is persisted in the standard Markdown image title. Empty
// captions use null so the serializer omits the title segment.
export function imageCaptionTransaction(state, pos, caption) {
    const node = state.doc.nodeAt(pos);
    if (!isImageNode(node)) return null;
    const value = String(caption ?? "") === "" ? null : String(caption);
    if ((node.attrs.title ?? null) === value) return null;
    const tr = state.tr.setNodeMarkup(pos, null, {...node.attrs, title: value});
    tr.setMeta(IMAGE_CAPTION_META, {direction: captionDirection(node.attrs.title, value)});
    return tr;
}

export function replaceImageTransaction(state, pos, url) {
    const node = state.doc.nodeAt(pos);
    if (!isImageNode(node) || typeof url !== "string" || !imagePath.test(url)) return null;
    return state.tr.setNodeMarkup(pos, null, {...node.attrs, src: url});
}

export function deleteImageBlock(state, dispatch) {
    const {selection, schema, doc} = state;
    if (!(selection instanceof NodeSelection)) return false;
    const {$from, node} = selection;
    let from = selection.from;
    let to = selection.to;
    if (node.type === schema.nodes.image && $from.depth === 1 &&
        $from.parent.type === schema.nodes.paragraph && $from.parent.childCount === 1) {
        from = $from.before();
        to = $from.after();
    } else if (node.type !== schema.nodes.image_placeholder && node.type !== schema.nodes.image) {
        return false;
    }
    if (dispatch) {
        const tr = state.tr.delete(from, to);
        tr.setSelection(Selection.near(tr.doc.resolve(Math.min(from, tr.doc.content.size))));
        dispatch(tr.scrollIntoView());
    }
    return true;
}

export function deleteImageAt(state, pos, dispatch) {
    const node = state.doc.nodeAt(pos);
    if (!isImageNode(node)) return false;
    const $pos = state.doc.resolve(pos);
    let from = pos;
    let to = pos + node.nodeSize;
    if ($pos.depth === 1 && $pos.parent.type === state.schema.nodes.paragraph &&
        $pos.parent.childCount === 1) {
        from = $pos.before();
        to = $pos.after();
    }
    if (dispatch) {
        const tr = state.tr.delete(from, to);
        tr.setSelection(Selection.near(tr.doc.resolve(Math.min(from, tr.doc.content.size))));
        dispatch(tr.scrollIntoView());
    }
    return true;
}

function hasDraggedFiles(dataTransfer) {
    if (!dataTransfer) return false;
    const types = Array.from(dataTransfer.types || []);
    if (types.includes("Files")) return true;
    return Array.from(dataTransfer.files || []).length > 0;
}

export function insertPastedImages(state, files) {
    const list = Array.from(files || []);
    if (!list.length) return null;
    const nodes = list.map(() => createImagePlaceholder());
    const tr = state.tr.replaceSelection(new Slice(Fragment.fromArray(nodes), 0, 0));
    for (const node of nodes) {
        if (!findSlot(tr.doc, node.attrs.id)) return null;
    }
    if (tr.doc.lastChild?.type === nodes[0].type) {
        const {paragraph} = state.schema.nodes;
        tr.insert(tr.doc.content.size, paragraph.create());
        tr.setSelection(TextSelection.atEnd(tr.doc));
    }
    tr.setMeta(DEFER_HISTORY_CLOSE, true);
    return {tr, slots: nodes.map((node, index) => ({id: node.attrs.id, file: list[index]}))};
}

function autoHeightCaption(field) {
    if (!field?.style) return;
    field.style.height = "0px";
    const height = field.scrollHeight;
    field.style.height = Number.isFinite(height) && height > 0 ? `${height}px` : "auto";
    if (typeof field.scrollTop === "number") field.scrollTop = 0;
}

export function uploadErrorMessage(error) {
    if (error?.retryWithPicker) return "Choose a PNG, JPEG or WebP image.";
    if (error?.code === "unsupported-environment") return error.message;
    if (error?.status === 413) return "The image is too large.";
    if (error?.status === 415) return "The image is invalid or unsupported.";
    if (error?.status === 429) return "Too many requests. Wait a moment and try again.";
    if (error?.code === "session") {
        return "Could not confirm your editing session. Reload the page and try again.";
    }
    return DEFAULT_ERROR;
}

function beginImageUpload({win, uploadUrl, file, onPercent}) {
    const animator = createProgressAnimator({
        requestFrame: typeof win.requestAnimationFrame === "function"
            ? callback => win.requestAnimationFrame(callback) : undefined,
        cancelFrame: typeof win.cancelAnimationFrame === "function"
            ? handle => win.cancelAnimationFrame(handle) : undefined,
        reducedMotion: () => !!win.matchMedia?.("(prefers-reduced-motion: reduce)").matches,
        onChange: state => onPercent(state.percent),
    });
    animator.setActive(true);
    let xhr = null;
    let cancelled = false;
    const promise = new Promise((resolve, reject) => {
        const fail = error => {
            if (!cancelled) reject(error);
        };
        if (!allowedTypes.has(file.type)) {
            const error = new Error("unsupported-type");
            error.retryWithPicker = true;
            fail(error);
            return;
        }
        const secureContext = win.isSecureContext === undefined
            ? win.location.protocol === "https:"
            : win.isSecureContext;
        if (!secureContext || typeof win.navigator?.locks?.request !== "function") {
            fail(Object.assign(
                new Error(
                    "Image upload requires a secure context (HTTPS or localhost) and a browser that supports Web Locks."
                ),
                {code: "unsupported-environment"},
            ));
            return;
        }
        win.navigator.locks.request(authorLock, async () => {
            if (cancelled) return null;
            await ensureAuthorSession(win);
            if (cancelled) return null;
            return new Promise((resolveRequest, rejectRequest) => {
                xhr = new win.XMLHttpRequest();
                xhr.open("POST", uploadUrl, true);
                xhr.withCredentials = true;
                xhr.setRequestHeader("Content-Type", file.type);
                xhr.setRequestHeader("X-Markletto-Intent", "author-write");
                xhr.upload?.addEventListener("progress", event => {
                    if (cancelled || !event.lengthComputable || !(event.total > 0)) return;
                    const ratio = Math.max(0, Math.min(1, event.loaded / event.total));
                    animator.setTarget(ratio >= 1 ? 99 : Math.floor(ratio * 100));
                });
                xhr.addEventListener("load", () => resolveRequest({
                    status: xhr.status, location: xhr.getResponseHeader("Location"),
                }));
                xhr.addEventListener("error", () => rejectRequest(new Error("network")));
                xhr.addEventListener("timeout", () => rejectRequest(new Error("timeout")));
                xhr.addEventListener("abort", () => rejectRequest(new Error("aborted")));
                xhr.send(file);
            });
        }).then(response => {
            if (cancelled) return;
            if (!response) throw new Error("aborted");
            if (response.status !== 201) {
                const error = new Error("http");
                error.status = response.status;
                throw error;
            }
            if (!imagePath.test(response.location)) throw new Error("invalid-url");
            animator.setTarget(100);
            animator.snap();
            resolve(response.location);
        }).catch(fail);
    });
    return {
        promise,
        get percent() { return animator.state.percent; },
        abort() {
            cancelled = true;
            animator.destroy();
            try { xhr?.abort(); } catch { /* The request may not have started yet. */ }
        },
        destroy() {
            cancelled = true;
            animator.destroy();
        },
    };
}

export function mountImageUploads(shell, getView) {
    const page = shell.ownerDocument;
    const win = page.defaultView;
    const fileInput = shell.querySelector("[data-image-file]");
    const slotTemplate = page.querySelector("[data-image-slot-template]");
    const uploadTemplate = page.querySelector("[data-image-upload-template]");
    const errorTemplate = page.querySelector("[data-image-error-template]");
    const imageTemplate = page.querySelector("[data-image-block-template]");
    const attempts = new Map();
    const listeners = new Map();
    // Cell slots live only in the UI, never in the article's block schema.
    const inlineSlots = new Map();
    const hasSlot = id => inlineSlots.has(id) || !!findSlot(getView().state.doc, id);
    const imageViews = new Set();
    let pickedFor = null;

    function notify(id) {
        for (const listener of listeners.get(id) || []) listener(attempts.get(id) || null);
    }

    function openPlaceholder(id) {
        if (attempts.get(id)?.phase === "uploading" || !hasSlot(id)) return false;
        pickedFor = {kind: "placeholder", id};
        fileInput.value = "";
        // Stay in the same user gesture as the Image menu entry or dropzone click.
        fileInput.click();
        return true;
    }

    function openSelected() {
        const {selection} = getView().state;
        if (selection instanceof NodeSelection && selection.node.type.name === "image_placeholder") {
            openPlaceholder(selection.node.attrs.id);
        }
    }

    function cancelPlaceholder(id) {
        const attempt = attempts.get(id);
        if (!attempt) return;
        attempt.cancelled = true;
        attempt.controller?.abort?.();
        attempt.controller?.destroy?.();
        attempts.delete(id);
        notify(id);
    }

    function failPlaceholder(id, attempt, error) {
        if (attempts.get(id) !== attempt) return;
        attempt.phase = "error";
        attempt.error = uploadErrorMessage(error);
        attempt.retryWithPicker = !!error?.retryWithPicker;
        attempt.percent = attempt.controller?.percent ?? attempt.percent;
        attempt.controller?.destroy?.();
        attempt.controller = null;
        notify(id);
    }

    function startPlaceholderUpload(id, file) {
        if (!file || !hasSlot(id)) return;
        const previous = attempts.get(id);
        if (previous) {
            previous.cancelled = true;
            previous.controller?.abort?.();
            previous.controller?.destroy?.();
        }
        const attempt = {
            phase: "uploading", fileName: file.name || "image", file, percent: 0,
            error: null, retryWithPicker: false, controller: null, cancelled: false,
        };
        attempts.set(id, attempt);
        notify(id);
        const controller = beginImageUpload({
            win, uploadUrl: shell.dataset.uploadUrl, file,
            onPercent: percent => {
                if (attempts.get(id) !== attempt) return;
                attempt.percent = percent;
                notify(id);
            },
        });
        attempt.controller = controller;
        controller.promise.then(url => {
            if (attempts.get(id) !== attempt) return;
            const insertInline = inlineSlots.get(id);
            const view = getView();
            const tr = insertInline ? null : completeImage(view.state, id, url);
            if (!insertInline && !tr) throw new Error("invalid-url");
            attempt.cancelled = true;
            controller.destroy();
            attempts.delete(id);
            if (insertInline) insertInline(url);
            else dispatchBlockChange(view, tr);
        }).catch(error => {
            if (attempts.get(id) !== attempt || attempt.cancelled) return;
            failPlaceholder(id, attempt, error);
        });
    }

    function retryPlaceholder(id) {
        const attempt = attempts.get(id);
        if (!attempt || attempt.phase !== "error") return;
        if (attempt.retryWithPicker) {
            attempts.delete(id);
            notify(id);
            openPlaceholder(id);
            return;
        }
        startPlaceholderUpload(id, attempt.file);
    }

    function update() {
        for (const [id, attempt] of attempts) {
            if (!hasSlot(id)) {
                attempt.cancelled = true;
                attempt.controller?.abort?.();
                attempt.controller?.destroy?.();
                attempts.delete(id);
                listeners.delete(id);
            }
        }
        for (const imageView of imageViews) imageView.refresh?.();
    }

    function insertImages(files) {
        const view = getView();
        const result = insertPastedImages(view.state, files);
        if (!result) return false;
        dispatchBlockChange(view, result.tr);
        for (const slot of result.slots) startPlaceholderUpload(slot.id, slot.file);
        return true;
    }

    function bindDropzone(dropzone, id) {
        dropzone.addEventListener("dragover", event => {
            if (!hasDraggedFiles(event.dataTransfer)) return;
            event.preventDefault();
            event.stopPropagation();
            if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
            dropzone.classList.add("is-dragging");
        });
        dropzone.addEventListener("dragenter", event => {
            if (!hasDraggedFiles(event.dataTransfer)) return;
            event.preventDefault();
            event.stopPropagation();
            dropzone.classList.add("is-dragging");
        });
        dropzone.addEventListener("dragleave", event => {
            if (event.relatedTarget && dropzone.contains(event.relatedTarget)) return;
            dropzone.classList.remove("is-dragging");
        });
        dropzone.addEventListener("drop", event => {
            if (!hasDraggedFiles(event.dataTransfer)) return;
            event.preventDefault();
            event.stopPropagation();
            dropzone.classList.remove("is-dragging");
            const file = event.dataTransfer?.files?.[0];
            if (file) startPlaceholderUpload(id, file);
        });
    }

    function buildUploadCard(attempt, onCancel) {
        const card = uploadTemplate.content.firstElementChild.cloneNode(true);
        const fileName = card.querySelector(".file-name");
        const percent = card.querySelector(".percent");
        const track = card.querySelector(".progress-track");
        const value = card.querySelector(".progress-value");
        const cancel = card.querySelector('[data-action="cancel"]');
        if (fileName) fileName.textContent = attempt.fileName;
        cancel?.addEventListener("click", onCancel);
        const updateCard = current => {
            const shown = Math.max(0, Math.min(100, Math.round(current?.percent ?? 0)));
            if (percent) percent.textContent = `${shown}%`;
            if (track) track.setAttribute("aria-valuenow", String(shown));
            if (value) value.style.width = `${shown}%`;
        };
        updateCard(attempt);
        return {card, updateCard};
    }

    function buildErrorCard(attempt, onCancel, onRetry) {
        const card = errorTemplate.content.firstElementChild.cloneNode(true);
        const message = card.querySelector("[data-error-message]");
        if (message) message.textContent = attempt.error || DEFAULT_ERROR;
        card.querySelector('[data-action="cancel"]')?.addEventListener("click", onCancel);
        card.querySelector('[data-action="retry"]')?.addEventListener("click", onRetry);
        return card;
    }

    function mountPlaceholder(id, select, remove, cancelAttempt = remove) {
        const dom = slotTemplate.content.firstElementChild.cloneNode(true);
        const dropzone = dom.querySelector(".dropzone");
        bindDropzone(dropzone, id);
        dropzone.addEventListener("click", event => {
            if (event.target.closest('[data-action="cancel"]')) remove();
            else if (select()) openPlaceholder(id);
        });
        let currentMode = "empty";
        let updateCard = () => {};
        const subscribers = listeners.get(id) || new Set();
        const updateStatus = attempt => {
            const phase = attempt?.phase;
            if (phase === "uploading") {
                if (currentMode !== "uploading") {
                    currentMode = "uploading";
                    dom.dataset.state = "uploading";
                    dom.setAttribute("aria-busy", "true");
                    const built = buildUploadCard(attempt, cancelAttempt);
                    updateCard = built.updateCard;
                    dom.replaceChildren(built.card);
                } else {
                    updateCard(attempt);
                }
            } else if (phase === "error") {
                if (currentMode !== "error") {
                    currentMode = "error";
                    dom.dataset.state = "error";
                    dom.removeAttribute("aria-busy");
                    const card = buildErrorCard(attempt, cancelAttempt, () => retryPlaceholder(id));
                    dom.replaceChildren(card);
                }
            } else if (currentMode !== "empty") {
                currentMode = "empty";
                dom.dataset.state = "empty";
                dom.removeAttribute("aria-busy");
                dom.replaceChildren(dropzone);
            }
        };
        subscribers.add(updateStatus);
        listeners.set(id, subscribers);
        updateStatus(attempts.get(id));
        return {
            dom,
            destroy() {
                subscribers.delete(updateStatus);
                if (!subscribers.size) listeners.delete(id);
            },
        };
    }

    function mountInline(onInsert, onCancel) {
        const id = Symbol("inline image");
        inlineSlots.set(id, onInsert);
        const slot = mountPlaceholder(id, () => inlineSlots.has(id), onCancel);
        slot.dom.classList.add("image-cell-upload");
        return {
            dom: slot.dom,
            open: () => openPlaceholder(id),
            destroy() {
                if (pickedFor?.id === id) pickedFor = null;
                inlineSlots.delete(id);
                slot.destroy();
                cancelPlaceholder(id);
                slot.dom.remove();
            },
        };
    }

    function placeholderNodeView(node, view, getPos) {
        function select() {
            const at = getPos();
            if (typeof at !== "number" || view.state.doc.nodeAt(at)?.attrs.id !== node.attrs.id) return false;
            view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, at)));
            if (!isMobileView(win)) view.focus();
            return true;
        }
        function remove() {
            if (select()) deleteImageBlock(view.state, tr => dispatchBlockChange(view, tr));
        }
        const slot = mountPlaceholder(node.attrs.id, select, remove, () => cancelPlaceholder(node.attrs.id));
        const {dom} = slot;
        dom.addEventListener("keydown", event => {
            if (!["Backspace", "Delete"].includes(event.key)) return;
            event.preventDefault();
            remove();
        });
        dom.addEventListener("keydown", event => {
            if (event.defaultPrevented || event.isComposing) return;
            const action = historyShortcut(event);
            if (!action) return;
            event.preventDefault();
            event.stopPropagation();
            if (action === "undo") undo(view.state, view.dispatch);
            else redo(view.state, view.dispatch);
        });
        return {
            ...slot,
            stopEvent: event => !!event.target?.closest?.(
                "button, textarea, .dropzone, .upload-card, .error-card",
            ),
            ignoreMutation: () => true,
        };
    }

    function isStandaloneImage(view, getPos) {
        let at;
        try { at = getPos(); } catch { return false; }
        if (typeof at !== "number" || view.state.doc.nodeAt(at)?.type.name !== "image") return false;
        const $pos = view.state.doc.resolve(at);
        return $pos.depth === 1 && $pos.parent.type.name === "paragraph" && $pos.parent.childCount === 1;
    }

    function imageNodeView(node, view, getPos) {
        const root = imageTemplate.content.firstElementChild.cloneNode(true);
        const figure = root.querySelector(".image-figure");
        const surface = root.querySelector(".image-surface");
        const picture = root.querySelector(".article-image");
        const menu = root.querySelector(".image-menu");
        const menuButton = root.querySelector('[data-action="menu"]');
        const replaceButton = root.querySelector('[data-action="replace"]');
        const caption = root.querySelector(".caption-input");
        let currentNode = node;
        let destroyed = false;
        let menuOpen = false;
        let standalone = null;
        let activeUpload = null;
        let uploadingView = null;
        let resizeObserver = null;

        function position() {
            const at = getPos();
            return typeof at === "number" ? at : null;
        }

        function alive() {
            if (destroyed) return false;
            const at = position();
            return at !== null && view.state.doc.nodeAt(at)?.type.name === "image";
        }

        function selectImage() {
            const at = position();
            if (at === null) return false;
            if (!(view.state.selection instanceof NodeSelection) || view.state.selection.from !== at) {
                view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, at)));
            }
            return true;
        }

        function updateImageDom(current) {
            if (!picture) return;
            const src = safeImage(current.attrs.src || "");
            if (src) {
                if (picture.getAttribute("src") !== src) picture.setAttribute("src", src);
            } else {
                picture.removeAttribute("src");
            }
            picture.setAttribute("alt", current.attrs.alt || "");
            const captionText = current.attrs.title || "";
            if (caption && caption.value !== captionText) {
                const start = caption.selectionStart;
                caption.value = captionText;
                if (page.activeElement === caption && typeof caption.setSelectionRange === "function") {
                    const position = Math.min(
                        Number.isFinite(start) ? start : captionText.length, captionText.length,
                    );
                    caption.setSelectionRange(position, position);
                }
                autoHeightCaption(caption);
            } else if (caption) {
                autoHeightCaption(caption);
            }
            if (standalone) {
                picture.removeAttribute("title");
            } else if (current.attrs.title) {
                picture.setAttribute("title", current.attrs.title);
            } else {
                picture.removeAttribute("title");
            }
        }

        function setMenuOpen(open) {
            if (menuOpen === open) return;
            menuOpen = open;
            if (menu) menu.hidden = !open;
            menuButton?.setAttribute("aria-expanded", String(open));
            if (open) {
                root.dataset.active = "true";
                page.addEventListener("pointerdown", onOutsidePointer, true);
                page.addEventListener("keydown", onMenuKeydown, true);
            } else {
                page.removeEventListener("pointerdown", onOutsidePointer, true);
                page.removeEventListener("keydown", onMenuKeydown, true);
            }
        }

        function onOutsidePointer(event) {
            if (menu?.contains(event.target) || menuButton?.contains(event.target)) return;
            setMenuOpen(false);
            if (!root.contains(event.target)) root.dataset.active = "false";
        }

        function onMenuKeydown(event) {
            if (event.key !== "Escape") return;
            event.preventDefault();
            event.stopPropagation();
            setMenuOpen(false);
            menuButton?.focus?.({preventScroll: true});
        }

        function showReady() {
            setMenuOpen(false);
            root.classList.remove("image-compact");
            root.setAttribute("tabindex", "0");
            root.setAttribute("role", "group");
            root.setAttribute("aria-label", "Image");
            root.dataset.state = "ready";
            root.removeAttribute("aria-busy");
            uploadingView = null;
            if (picture && surface && picture.parentNode !== surface) {
                surface.insertBefore(picture, surface.firstChild);
            }
            if (figure && root.firstElementChild !== figure) {
                root.replaceChildren(figure);
            }
            updateImageDom(currentNode);
            autoHeightCaption(caption);
        }

        function showCompact() {
            setMenuOpen(false);
            if (activeUpload) {
                activeUpload.cancelled = true;
                activeUpload.controller?.abort?.();
                activeUpload.controller?.destroy?.();
                activeUpload = null;
            }
            uploadingView = null;
            root.classList.add("image-compact");
            root.removeAttribute("tabindex");
            root.removeAttribute("role");
            root.removeAttribute("aria-label");
            root.removeAttribute("aria-busy");
            delete root.dataset.active;
            root.dataset.state = "compact";
            if (picture && picture.parentNode !== root) root.replaceChildren(picture);
            updateImageDom(currentNode);
        }

        function applyStandalone(next, force = false) {
            if (!force && next === standalone) return;
            standalone = next;
            if (standalone) showReady();
            else showCompact();
        }

        function showUploading(attempt) {
            setMenuOpen(false);
            root.dataset.state = "uploading";
            root.setAttribute("aria-busy", "true");
            const built = buildUploadCard(attempt, () => cancelReplace());
            uploadingView = built.card;
            built.updateCard(attempt);
            root.replaceChildren(built.card);
            return built.updateCard;
        }

        function showError(attempt) {
            setMenuOpen(false);
            root.dataset.state = "error";
            root.removeAttribute("aria-busy");
            uploadingView = null;
            const card = buildErrorCard(attempt, () => cancelReplace(), () => retryReplace());
            root.replaceChildren(card);
        }

        function cancelReplace() {
            if (!activeUpload) return;
            const upload = activeUpload;
            activeUpload = null;
            upload.cancelled = true;
            upload.controller?.abort?.();
            upload.controller?.destroy?.();
            showReady();
        }

        function retryReplace() {
            if (!activeUpload || activeUpload.phase !== "error") return;
            if (activeUpload.retryWithPicker) {
                activeUpload = null;
                showReady();
                openReplace();
                return;
            }
            startReplace(activeUpload.file);
        }

        function startReplace(file) {
            if (!file || destroyed || !alive()) return;
            if (activeUpload) {
                activeUpload.cancelled = true;
                activeUpload.controller?.abort?.();
                activeUpload.controller?.destroy?.();
            }
            const state = {
                phase: "uploading", fileName: file.name || "image", file,
                percent: 0, error: null, retryWithPicker: false,
                baseSrc: currentNode.attrs.src, controller: null, cancelled: false,
            };
            activeUpload = state;
            const updateCard = showUploading(state);
            const controller = beginImageUpload({
                win, uploadUrl: shell.dataset.uploadUrl, file,
                onPercent: percent => {
                    if (activeUpload !== state || destroyed) return;
                    state.percent = percent;
                    if (uploadingView && updateCard) updateCard(state);
                },
            });
            state.controller = controller;
            controller.promise.then(url => {
                if (activeUpload !== state || destroyed) return;
                const at = position();
                const current = at === null ? null : view.state.doc.nodeAt(at);
                if (!current || current.type.name !== "image" || current.attrs.src !== state.baseSrc) {
                    throw new Error("stale-image");
                }
                const tr = replaceImageTransaction(view.state, at, url);
                if (!tr) throw new Error("invalid-url");
                state.cancelled = true;
                controller.destroy();
                activeUpload = null;
                dispatchBlockChange(view, tr);
                showReady();
            }).catch(error => {
                if (activeUpload !== state || destroyed || state.cancelled) return;
                if (error?.message === "stale-image") {
                    activeUpload = null;
                    showReady();
                    return;
                }
                state.phase = "error";
                state.error = uploadErrorMessage(error);
                state.retryWithPicker = !!error?.retryWithPicker;
                state.percent = controller.percent;
                controller.destroy();
                state.controller = null;
                showError(state);
            });
        }

        function openReplace() {
            if (!alive() || activeUpload?.phase === "uploading") return;
            setMenuOpen(false);
            pickedFor = {
                kind: "image",
                target: {alive},
                open: file => startReplace(file),
            };
            fileInput.value = "";
            fileInput.click();
        }

        function deleteCurrent() {
            const at = position();
            if (at === null) return;
            setMenuOpen(false);
            const deleted = deleteImageAt(view.state, at, candidate => dispatchBlockChange(view, candidate));
            if (deleted) root.dataset.active = "false";
        }

        root.addEventListener("click", event => {
            if (!standalone) return;
            const action = event.target?.closest?.("[data-action]")?.dataset.action;
            if (action === "replace") {
                event.preventDefault();
                event.stopPropagation();
                openReplace();
                return;
            }
            if (action === "menu") {
                event.preventDefault();
                event.stopPropagation();
                setMenuOpen(!menuOpen);
                return;
            }
            if (action === "delete") {
                event.preventDefault();
                event.stopPropagation();
                deleteCurrent();
                return;
            }
            if (event.target === picture || event.target?.closest?.(".image-surface") && !event.target.closest(".image-actions, .image-menu")) {
                if (isMobileView(win) || !win.matchMedia?.("(hover: hover)").matches) {
                    const next = root.dataset.active !== "true";
                    root.dataset.active = String(next);
                    if (!next) setMenuOpen(false);
                } else {
                    root.dataset.active = "true";
                }
                selectImage();
            }
        });
        replaceButton?.addEventListener("keydown", event => {
            if (event.key === "Enter" || event.key === " ") event.stopPropagation();
        });

        caption?.addEventListener("input", event => {
            autoHeightCaption(caption);
            const at = position();
            if (at === null) return;
            const tr = imageCaptionTransaction(view.state, at, caption.value);
            if (!tr) return;
            if (event.isComposing) tr.setMeta("composition", true);
            view.dispatch(tr);
        });
        root.addEventListener("focusin", () => {
            if (!destroyed) root.dataset.active = "true";
        });
        root.addEventListener("focusout", event => {
            if (!destroyed && !root.contains(event.relatedTarget) && !menuOpen) {
                root.dataset.active = "false";
            }
        });
        caption?.addEventListener("keydown", event => {
            if (event.defaultPrevented || event.isComposing) return;
            const action = historyShortcut(event);
            if (!action) return;
            event.preventDefault();
            event.stopPropagation();
            if (action === "undo") undo(view.state, view.dispatch);
            else redo(view.state, view.dispatch);
        });
        caption?.addEventListener("beforeinput", event => {
            const type = event.inputType;
            if (type !== "historyUndo" && type !== "historyRedo") return;
            if (view.composing) return;
            event.preventDefault();
            if (type === "historyUndo") undo(view.state, view.dispatch);
            else redo(view.state, view.dispatch);
        });
        caption?.addEventListener("focusout", () => {
            if (!destroyed) view.dispatch(historyBoundary(view.state));
        });

        function resizeCaption() {
            if (!destroyed) autoHeightCaption(caption);
        }
        win.addEventListener("resize", resizeCaption);
        win.addEventListener("orientationchange", resizeCaption);
        page.fonts?.addEventListener?.("loadingdone", resizeCaption);
        page.fonts?.ready?.then?.(() => resizeCaption());
        if (typeof win.ResizeObserver === "function" && caption) {
            resizeObserver = new win.ResizeObserver(resizeCaption);
            resizeObserver.observe(caption);
        }

        applyStandalone(isStandaloneImage(view, getPos), true);
        const imageView = {
            dom: root,
            refresh() {
                if (!destroyed) applyStandalone(isStandaloneImage(view, getPos));
            },
            update(nextNode) {
                currentNode = nextNode;
                if (activeUpload && activeUpload.phase === "uploading") return true;
                updateImageDom(nextNode);
                return true;
            },
            stopEvent: event => standalone && !!event.target?.closest?.(
                "button, textarea, .image-menu, .article-image, .image-surface, .upload-card, .error-card",
            ),
            ignoreMutation: () => true,
            destroy() {
                destroyed = true;
                if (activeUpload) {
                    activeUpload.cancelled = true;
                    activeUpload.controller?.abort?.();
                    activeUpload.controller?.destroy?.();
                    activeUpload = null;
                }
                setMenuOpen(false);
                win.removeEventListener("resize", resizeCaption);
                win.removeEventListener("orientationchange", resizeCaption);
                page.fonts?.removeEventListener?.("loadingdone", resizeCaption);
                resizeObserver?.disconnect?.();
                if (pickedFor?.kind === "image" && pickedFor.target?.alive === alive) pickedFor = null;
                imageViews.delete(imageView);
            },
        };
        imageViews.add(imageView);
        return imageView;
    }

    fileInput.addEventListener("cancel", () => { pickedFor = null; });
    fileInput.addEventListener("change", () => {
        const selection = pickedFor;
        pickedFor = null;
        const file = fileInput.files?.[0];
        fileInput.value = "";
        if (!file || !selection) return;
        if (selection.kind === "placeholder") {
            startPlaceholderUpload(selection.id, file);
        } else if (selection.kind === "image") {
            if (selection.target?.alive?.()) selection.open(file);
        }
    });
    return {nodeView: placeholderNodeView, imageNodeView, openSelected, mountInline, update, insertImages};
}
