import {dispatchBlockChange, insertBlock, moveBlock} from "./blocks.mjs";

export function edgeVelocity(y, height) {
    if (y < 0 || y > height || height <= 0) return 0;
    const band = Math.min(80, height / 3);
    const depth = Math.max(0, band - Math.min(y, height - y));
    if (!depth) return 0;
    return (y < height / 2 ? -1 : 1) * 950 * (depth / band) ** 2;
}

export function findDropSlot(count, rectAt, y) {
    let start = 0, end = count;
    while (start < end) {
        const mid = (start + end) >>> 1;
        const rect = rectAt(mid);
        if (y < (rect.top + rect.bottom) / 2) end = mid;
        else start = mid + 1;
    }
    return start;
}

export function mountBlockControls(view, shell, showMovingBlock, openSelectedImage) {
    const page = shell.ownerDocument;
    const win = page.defaultView;
    const handles = shell.querySelector(".block-controls");
    const add = handles.querySelector("[data-add-block]");
    const grip = handles.querySelector("[data-drag-block]");
    const menu = shell.querySelector(".add-menu");
    const indicator = shell.querySelector(".block-drop-indicator");
    const entries = Array.from(menu.querySelectorAll("button[data-block-kind]:not(:disabled)"));
    let hovered = null;
    let displayed = null;
    let menuAnchor = null;
    let drag = null;
    let frame = null;
    let previousFrame = null;

    function topBlock(node) {
        if (!node || !view.dom.contains(node) || node === view.dom) return null;
        while (node.parentNode !== view.dom) node = node.parentNode;
        return node instanceof win.HTMLElement ? node : null;
    }

    function blockIndex(block) {
        return block ? Array.prototype.indexOf.call(view.dom.children, block) : -1;
    }

    function activeBlock() {
        if (!view.hasFocus()) return null;
        const selection = view.state.selection;
        const pos = selection.node ? selection.$from : selection.$head;
        return view.dom.children[pos.index(0)] || null;
    }

    function targetBlock() {
        return (menuAnchor && view.dom.children[menuAnchor.index]) ||
            (drag && view.dom.children[drag.index]) ||
            topBlock(hovered) || activeBlock() ||
            (handles.contains(page.activeElement) && topBlock(displayed)) || null;
    }

    function placeMenu() {
        const margin = 12;
        const {clientWidth, clientHeight} = page.documentElement;
        const anchor = handles.getBoundingClientRect();
        const shellRect = shell.getBoundingClientRect();
        const after = anchor.bottom + 5;
        const below = Math.max(0, clientHeight - margin - after);
        const above = Math.max(0, anchor.top - 8 - margin);
        const naturalHeight = menu.scrollHeight + 2;
        const useBelow = below >= naturalHeight || below >= above;
        menu.style.maxHeight = `${Math.max(0, Math.min(clientHeight - 2 * margin, useBelow ? below : above))}px`;
        const height = menu.offsetHeight;
        const y = Math.max(margin, Math.min(clientHeight - height - margin, useBelow ? after : anchor.top - height - 8));
        const x = Math.max(margin, Math.min(anchor.left, clientWidth - menu.offsetWidth - margin));
        menu.style.top = `${y - shellRect.top}px`;
        menu.style.left = `${x - shellRect.left}px`;
    }

    function updateHandles() {
        if (menuAnchor && menuAnchor.doc !== view.state.doc) closeMenu(false);
        if (drag && drag.doc !== view.state.doc) finishDrag(false);
        const block = targetBlock();
        displayed = block;
        handles.hidden = !block;
        if (!handles.hidden) {
            const rect = block.getBoundingClientRect();
            handles.classList.toggle("block-controls-centered", block.tagName === "HR");
            const offset = block.tagName === "HR" ? rect.height / 2 : 0;
            handles.style.top = `${rect.top + offset - shell.getBoundingClientRect().top}px`;
        }
        if (menuAnchor) placeMenu();
    }

    function closeMenu(restoreFocus) {
        if (!menuAnchor) return;
        if (restoreFocus) hovered = view.dom.children[menuAnchor.index] || null;
        menuAnchor = null;
        menu.hidden = true;
        add.setAttribute("aria-expanded", "false");
        if (restoreFocus) add.focus({preventScroll: true});
    }

    add.addEventListener("click", () => {
        if (menuAnchor) {
            closeMenu(true);
            return;
        }
        const index = blockIndex(targetBlock());
        if (index < 0 || index >= view.state.doc.childCount) return;
        menuAnchor = {index, doc: view.state.doc};
        menu.hidden = false;
        add.setAttribute("aria-expanded", "true");
        updateHandles();
        menu.scrollTop = 0;
        entries[0].focus({preventScroll: true});
    });

    menu.addEventListener("click", event => {
        const choice = event.target.closest("button[data-block-kind]");
        if (!menuAnchor || !choice || choice.disabled) return;
        const tr = insertBlock(view.state, menuAnchor.index, choice.dataset.blockKind);
        closeMenu(false);
        hovered = null;
        dispatchBlockChange(view, tr);
        view.focus();
        updateHandles();
        if (tr && choice.dataset.blockKind === "image") openSelectedImage();
    });

    menu.addEventListener("keydown", event => {
        const index = entries.indexOf(page.activeElement);
        const last = entries.length - 1;
        const next = ({
            Home: 0, End: last,
            ArrowUp: index <= 0 ? last : index - 1,
            ArrowDown: index >= last ? 0 : index + 1,
        })[event.key];
        if (Number.isInteger(next)) {
            event.preventDefault();
            entries[next].focus({preventScroll: true});
            entries[next].scrollIntoView({block: "nearest"});
        } else if (event.key === "Tab") {
            closeMenu(true);
        }
    });

    shell.addEventListener("pointerover", event => {
        if (handles.contains(event.target) || menu.contains(event.target) || drag || menuAnchor) return;
        hovered = topBlock(event.target);
        updateHandles();
    });
    shell.addEventListener("pointerleave", () => {
        hovered = null;
        updateHandles();
    });
    shell.addEventListener("focusin", updateHandles);
    shell.addEventListener("focusout", () => queueMicrotask(updateHandles));
    page.addEventListener("pointerdown", event => {
        if (!handles.contains(event.target) && !menu.contains(event.target)) {
            closeMenu(false);
            updateHandles();
        }
    }, true);
    page.addEventListener("keydown", event => {
        if (event.key !== "Escape" || (!menuAnchor && !drag)) return;
        event.preventDefault();
        event.stopPropagation();
        if (drag) finishDrag(false);
        else closeMenu(true);
        updateHandles();
    }, true);

    function updateDrop() {
        if (!drag?.started) return;
        const count = view.state.doc.childCount;
        const rectAt = index => view.dom.children[index].getBoundingClientRect();
        const slot = findDropSlot(count, rectAt, drag.y);
        const y = slot === 0 ? rectAt(0).top : slot === count ? rectAt(count - 1).bottom :
            (rectAt(slot - 1).bottom + rectAt(slot).top) / 2;
        drag.slot = slot;
        indicator.style.top = `${y - shell.getBoundingClientRect().top}px`;
        indicator.hidden = false;
    }

    function tick(now) {
        frame = null;
        if (!drag?.started) return;
        const velocity = edgeVelocity(drag.y, page.documentElement.clientHeight);
        if (!velocity) {
            previousFrame = null;
            return;
        }
        const elapsed = previousFrame === null ? 16 : Math.min(now - previousFrame, 32);
        previousFrame = now;
        win.scrollBy(0, velocity * elapsed / 1000);
        updateDrop();
        frame = win.requestAnimationFrame(tick);
    }

    function scheduleScroll() {
        if (frame === null && edgeVelocity(drag.y, page.documentElement.clientHeight)) {
            frame = win.requestAnimationFrame(tick);
        }
    }

    function finishDrag(commit) {
        if (!drag) return;
        const current = drag;
        if (commit && current.started) updateDrop();
        drag = null;
        if (frame !== null) win.cancelAnimationFrame(frame);
        frame = previousFrame = null;
        if (current.started) showMovingBlock(null);
        shell.classList.remove("block-dragging");
        indicator.hidden = true;
        if (grip.hasPointerCapture(current.id)) grip.releasePointerCapture(current.id);
        hovered = null;
        if (commit && current.started && current.doc === view.state.doc) {
            dispatchBlockChange(view, moveBlock(view.state, current.index, current.slot));
            view.focus();
        }
        updateHandles();
    }

    grip.addEventListener("pointerdown", event => {
        if (!event.isPrimary || event.button !== 0 || drag) return;
        const element = targetBlock();
        const index = blockIndex(element);
        if (index < 0 || index >= view.state.doc.childCount) return;
        closeMenu(false);
        event.preventDefault();
        grip.setPointerCapture(event.pointerId);
        drag = {id: event.pointerId, index, doc: view.state.doc,
            startX: event.clientX, startY: event.clientY, y: event.clientY, started: false, slot: index};
    });
    grip.addEventListener("pointermove", event => {
        if (!drag || drag.id !== event.pointerId) return;
        drag.y = event.clientY;
        if (!drag.started) {
            if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < 4) return;
            drag.started = true;
            shell.classList.add("block-dragging");
            showMovingBlock(drag.index);
            // Keep the captured grip mounted and hit-testable until pointerup.
        }
        updateDrop();
        scheduleScroll();
    });
    grip.addEventListener("pointerup", event => {
        if (!drag || drag.id !== event.pointerId) return;
        drag.y = event.clientY;
        finishDrag(event.clientX >= 0 && event.clientX < page.documentElement.clientWidth &&
            event.clientY >= 0 && event.clientY <= page.documentElement.clientHeight);
    });
    for (const type of ["pointercancel", "lostpointercapture"]) {
        grip.addEventListener(type, event => {
            if (drag?.id === event.pointerId) finishDrag(false);
        });
    }
    win.addEventListener("blur", () => finishDrag(false));
    win.addEventListener("scroll", () => {
        if (menuAnchor) placeMenu();
        updateDrop();
    }, {passive: true});
    win.addEventListener("resize", updateHandles);
    new ResizeObserver(updateHandles).observe(view.dom);
    return updateHandles;
}
