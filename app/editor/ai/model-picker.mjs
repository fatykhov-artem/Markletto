import {modelTags} from "./catalog.mjs";

const edge = 8;
const gap = 6;

export function listGeometry(anchor, viewport) {
    if (anchor.top < viewport.top || anchor.bottom > viewport.bottom) return null;
    const below = Math.max(0, viewport.bottom - edge - anchor.bottom - gap);
    const above = Math.max(0, anchor.top - gap - viewport.top - edge);
    const up = below < 320 && above > below;
    const width = Math.min(anchor.width, Math.max(0, viewport.right - viewport.left - 2 * edge));
    if (!width || !(up ? above : below)) return null;
    return {
        left: Math.max(viewport.left + edge, Math.min(anchor.left, viewport.right - width - edge)),
        width, maxHeight: Math.min(320, up ? above : below),
        top: up ? null : anchor.bottom + gap,
        bottom: up ? viewport.layoutHeight - anchor.top + gap : null,
    };
}

export function bytesLabel(bytes) {
    return bytes >= 1e9 ? `${(bytes / 1e9).toFixed(2)} GB` : `${Math.round(bytes / 1e6)} MB`;
}

export function mountModelPicker(dialog, models) {
    const page = dialog.ownerDocument;
    const win = page.defaultView;
    const viewport = win.visualViewport;
    const picker = dialog.querySelector(".model-picker");
    const trigger = picker.querySelector("[role=combobox]");
    const label = picker.querySelector("[data-model-label]");
    const list = picker.querySelector("[role=listbox]");
    const vram = picker.querySelector("[data-model-vram]");
    const card = picker.querySelector("[data-model-card]");
    const native = typeof list.showPopover === "function";
    list.hidden = !native;
    let active = -1;
    let draft;

    function span(className, text) {
        const node = page.createElement("span");
        node.className = className;
        node.textContent = text;
        return node;
    }

    const options = models.map((model, index) => {
        const row = page.createElement("div");
        row.id = `model-option-${index}`;
        row.className = "model-option";
        row.setAttribute("role", "option");
        const tags = span("model-tags", "");
        tags.append(...modelTags(model).map(tag => span(`model-tag ${tag.tone}`, tag.label)));
        const info = span("model-meta", "");
        const downloaded = span("model-downloaded", "Downloaded");
        downloaded.hidden = true;
        info.append(downloaded, span("model-size", bytesLabel(model.bytes)));
        row.append(span("model-name", model.name), tags, info);
        row.addEventListener("click", () => select(index));
        list.append(row);
        return {row, downloaded};
    });

    function choose(id) {
        const model = models.find(item => item.id === id);
        draft = model.id;
        label.textContent = model.name;
        vram.textContent = `Estimated VRAM: ${Math.round(model.vramMB).toLocaleString("en-US")} MB`;
        vram.title = `${model.parameters} parameters · ${model.license} · WebGPU${model.f16 ? ", shader-f16" : ""}` +
            (model.bufferBytes ? `, ${model.bufferBytes / 2 ** 20} MiB storage buffer binding` : "");
        card.href = model.card;
        for (const [i, {row}] of options.entries()) row.setAttribute("aria-selected", String(models[i].id === id));
    }

    function position() {
        const root = page.documentElement;
        const left = viewport?.offsetLeft ?? 0;
        const top = viewport?.offsetTop ?? 0;
        const size = listGeometry(trigger.getBoundingClientRect(), {
            left, top, right: left + (viewport?.width ?? root.clientWidth),
            bottom: top + (viewport?.height ?? root.clientHeight), layoutHeight: root.clientHeight,
        });
        if (!size) return false;
        for (const [key, val] of Object.entries(size)) list.style[key] = val === null ? "auto" : `${val}px`;
        return true;
    }

    const isOpen = () => native ? list.matches(":popover-open") : !list.hidden;
    function highlight(index) {
        if (active >= 0) options[active].row.classList.remove("is-active");
        active = index;
        const {row} = options[index];
        row.classList.add("is-active");
        trigger.setAttribute("aria-activedescendant", row.id);
        reveal();
    }
    function reveal() {
        if (!isOpen() || active < 0) return;
        const box = options[active].row.getBoundingClientRect();
        const frame = list.getBoundingClientRect();
        if (box.top < frame.top) list.scrollTop += box.top - frame.top;
        else if (box.bottom > frame.bottom) list.scrollTop += box.bottom - frame.bottom;
    }
    function setExpanded(open) {
        trigger.setAttribute("aria-expanded", String(open));
        if (open) {
            highlight(models.findIndex(model => model.id === draft));
        } else {
            trigger.removeAttribute("aria-activedescendant");
            if (active >= 0) options[active].row.classList.remove("is-active");
            active = -1;
        }
    }
    function open() {
        if (native) list.showPopover();
        else if (position()) {
            list.hidden = false;
            setExpanded(true);
        }
    }
    function close() {
        if (!isOpen()) return;
        if (native) list.hidePopover();
        else {
            list.hidden = true;
            setExpanded(false);
        }
    }
    function select(index) {
        choose(models[index].id);
        close();
        trigger.focus({preventScroll: true});
    }
    function showDownloaded(ids) {
        const cached = new Set(ids);
        for (const [i, {downloaded}] of options.entries()) downloaded.hidden = !cached.has(models[i].id);
    }

    if (native) {
        list.addEventListener("beforetoggle", event => {
            const opening = event.newState === "open";
            if (opening && !position()) event.preventDefault();
            else setExpanded(opening);
        });
        list.addEventListener("toggle", reveal);
    } else {
        trigger.addEventListener("click", () => isOpen() ? close() : open());
        page.addEventListener("pointerdown", event => {
            if (!list.contains(event.target) && !trigger.contains(event.target)) close();
        }, true);
    }
    dialog.addEventListener("cancel", event => {
        if (isOpen()) {
            event.preventDefault();
            close();
        }
    });
    dialog.addEventListener("close", close);
    dialog.addEventListener("scroll", close, {passive: true});
    function reposition() {
        if (!isOpen()) return;
        if (position()) reveal();
        else close();
    }
    for (const target of [win, viewport]) target?.addEventListener("resize", reposition);
    viewport?.addEventListener("scroll", reposition);
    trigger.addEventListener("keydown", event => {
        const key = event.key;
        if (key === "Tab") { close(); return; }
        if (key === "Escape" && isOpen()) {
            event.preventDefault();
            close();
            return;
        }
        if (key === "Enter" || key === " ") {
            if (isOpen()) {
                event.preventDefault();
                select(active);
            }
            return;
        }
        if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(key)) return;
        event.preventDefault();
        const wasOpen = isOpen();
        if (!wasOpen) open();
        if (!isOpen()) return;
        if (key === "Home") highlight(0);
        else if (key === "End") highlight(models.length - 1);
        else if (wasOpen) highlight(Math.max(0, Math.min(models.length - 1, active + (key === "ArrowDown" ? 1 : -1))));
    });
    return {
        get draft() { return draft; },
        reset(id) { close(); choose(id); showDownloaded([]); },
        focus: () => trigger.focus({preventScroll: true}),
        showDownloaded, close,
    };
}
