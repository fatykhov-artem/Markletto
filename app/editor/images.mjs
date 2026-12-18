import {NodeSelection, Selection} from "prosemirror-state";
import {redo, undo} from "prosemirror-history";
import {dispatchBlockChange} from "./blocks.mjs";
import {IMAGE_HISTORY_META, historyShortcut} from "./undo-history.mjs";

const imagePath = /^\/media\/images\/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const allowedTypes = new Set(["image/png", "image/jpeg", "image/webp"]);
// Upload can create an author and set the same cookie as a first publication.
const authorLock = "markletto-create-draft";

function findSlot(doc, id) {
    let result = null;
    doc.forEach((node, at) => {
        if (node.type.name === "image_placeholder" && node.attrs.id === id) result = {node, at};
    });
    return result;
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
    } else if (node.type !== schema.nodes.image_placeholder) {
        return false;
    }
    if (dispatch) {
        const tr = state.tr.delete(from, to);
        tr.setSelection(Selection.near(tr.doc.resolve(Math.min(from, tr.doc.content.size))));
        dispatch(tr.scrollIntoView());
    }
    return true;
}

export function mountImageUploads(shell, getView) {
    const fileInput = shell.querySelector("[data-image-file]");
    const template = shell.querySelector("[data-image-slot-template]");
    const win = shell.ownerDocument.defaultView;
    const attempts = new Map();
    const listeners = new Map();
    let pickedFor = null;

    function render(id) {
        for (const listener of listeners.get(id) || []) listener(attempts.get(id));
    }

    function open(id) {
        if (attempts.get(id)?.loading || !findSlot(getView().state.doc, id)) return;
        pickedFor = id;
        fileInput.value = "";
        // Stay in the same user gesture as the Image menu entry or retry button.
        fileInput.click();
    }

    function openSelected() {
        const {selection} = getView().state;
        if (selection instanceof NodeSelection && selection.node.type.name === "image_placeholder") {
            open(selection.node.attrs.id);
        }
    }

    function update() {
        const {doc} = getView().state;
        for (const id of attempts.keys()) {
            if (!findSlot(doc, id)) attempts.delete(id);
        }
    }

    function nodeView(node, view, getPos) {
        const id = node.attrs.id;
        const dom = template.content.firstElementChild.cloneNode(true);
        const button = dom.querySelector("[data-pick-image]");
        const status = dom.querySelector("[data-image-status]");
        const remove = dom.querySelector("[data-delete-image]");
        const updateStatus = attempt => {
            button.disabled = !!attempt?.loading;
            button.textContent = attempt?.loading ? "Uploading…" : "Add image";
            dom.setAttribute("aria-busy", String(!!attempt?.loading));
            status.textContent = attempt?.error || (attempt?.loading ? "Uploading image…" : "");
        };
        const subscribers = listeners.get(id) || new Set();
        subscribers.add(updateStatus);
        listeners.set(id, subscribers);
        updateStatus(attempts.get(id));
        function select() {
            const at = getPos();
            if (typeof at !== "number") return false;
            view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, at)));
            view.focus();
            return true;
        }
        button.addEventListener("click", () => { if (select()) open(id); });
        remove.addEventListener("click", () => {
            if (select()) deleteImageBlock(view.state, tr => dispatchBlockChange(view, tr));
        });
        dom.addEventListener("keydown", event => {
            if (!["Backspace", "Delete"].includes(event.key)) return;
            event.preventDefault();
            if (select()) deleteImageBlock(view.state, tr => dispatchBlockChange(view, tr));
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
            dom,
            stopEvent: event => !!event.target.closest?.("button"),
            ignoreMutation: () => true,
            destroy() {
                subscribers.delete(updateStatus);
                if (!subscribers.size) listeners.delete(id);
            },
        };
    }

    fileInput.addEventListener("cancel", () => { pickedFor = null; });
    fileInput.addEventListener("change", async () => {
        const id = pickedFor;
        pickedFor = null;
        const file = fileInput.files?.[0];
        fileInput.value = "";
        if (!file || id === null || !findSlot(getView().state.doc, id)) return;
        const attempt = {loading: true};
        attempts.set(id, attempt);
        const fail = error => {
            if (attempts.get(id) !== attempt) return;
            attempts.set(id, {error});
            render(id);
        };
        if (!allowedTypes.has(file.type)) return fail("Choose a PNG, JPEG or WebP image.");
        if (win.location.protocol !== "https:" || typeof win.navigator.locks?.request !== "function") {
            return fail("Image upload requires HTTPS and a browser that supports Web Locks.");
        }
        render(id);
        try {
            const response = await win.navigator.locks.request(authorLock, () => {
                if (attempts.get(id) !== attempt) return null;
                return win.fetch(shell.dataset.uploadUrl, {
                    method: "POST", mode: "same-origin", credentials: "same-origin", redirect: "error",
                    headers: {"Content-Type": file.type, "X-Markletto-Intent": "author-write"},
                    body: file,
                });
            });
            if (!response || attempts.get(id) !== attempt) return;
            if (response.status !== 201) {
                const message = response.status === 413 ? "The image is too large."
                    : response.status === 415 ? "The image is invalid or unsupported." : "Could not upload the image.";
                return fail(`${message} Choose a file to retry.`);
            }
            const view = getView();
            const tr = completeImage(view.state, id, response.headers.get("Location"));
            if (!tr) return fail("Could not confirm the uploaded image. Choose a file to retry.");
            attempts.delete(id);
            dispatchBlockChange(view, tr);
        } catch {
            fail("Could not upload the image. Choose a file to retry.");
        }
    });
    return {nodeView, openSelected, update};
}
