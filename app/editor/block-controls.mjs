import {appendBlock, dispatchBlockChange, insertBlock, moveBlock, removeBlock} from "./blocks.mjs";
import {isMobileView} from "./mobile.mjs";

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

export function mountBlockControls(view, shell, showMovingBlock, openSelectedImage, generate) {
    const page = shell.ownerDocument;
    const win = page.defaultView;
    const handles = shell.querySelector(".block-controls");
    const add = handles.querySelector("[data-add-block]");
    const mobileAdd = page.querySelector("[data-mobile-add-block]");
    const grip = handles.querySelector("[data-drag-block]");
    const remove = handles.querySelector("[data-delete-block]");
    const menu = shell.querySelector(".add-menu");
    const backdrop = shell.querySelector("[data-add-menu-backdrop]");
    const indicator = shell.querySelector(".block-drop-indicator");
    const entries = () => [...menu.querySelectorAll("button:not(:disabled)")];
    const mobile = () => isMobileView(win);
    let hovered = null;
    let displayed = null;
    let menuAnchor = null;
    let menuTrigger = add;
    let lastActiveIndex = null;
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

    function topIndexAt(position) {
        let found = -1;
        let last = 0;
        view.state.doc.forEach((node, offset, index) => {
            last = index;
            if (position >= offset && position < offset + node.nodeSize) found = index;
        });
        return found >= 0 ? found : Math.max(0, last);
    }

    function activeBlock() {
        if (!view.hasFocus()) return null;
        const selection = view.state.selection;
        if (selection.node) {
            const index = topIndexAt(selection.from);
            return view.dom.children[index] || null;
        }
        const pos = selection.$head;
        return (pos.depth ? view.dom.children[pos.index(0)] : view.dom.children[topIndexAt(selection.head)]) || null;
    }

    function mobileBlock() {
        if (menuAnchor) return null;
        if (view.hasFocus()) {
            const block = activeBlock();
            if (block) lastActiveIndex = blockIndex(block);
            return block;
        }
        if (handles.contains(page.activeElement) && topBlock(displayed)) return topBlock(displayed);
        return null;
    }

    function targetBlock() {
        return (menuAnchor && view.dom.children[menuAnchor.index]) ||
            (drag && view.dom.children[drag.index]) ||
            topBlock(hovered) || activeBlock() ||
            (handles.contains(page.activeElement) && topBlock(displayed)) || null;
    }

    function setExpanded(expanded) {
        for (const trigger of [add, mobileAdd]) {
            if (trigger) trigger.setAttribute("aria-expanded", String(expanded));
        }
    }

    function placeMenu() {
        if (mobile()) {
            menu.style.removeProperty("top");
            menu.style.removeProperty("left");
            menu.style.removeProperty("max-height");
            return;
        }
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
        if (view.hasFocus()) {
            const block = activeBlock();
            if (block) lastActiveIndex = blockIndex(block);
        }
        const block = mobile() ? mobileBlock() : targetBlock();
        displayed = block;
        handles.hidden = !block;
        if (!handles.hidden) {
            const rect = block.getBoundingClientRect();
            handles.classList.toggle("block-controls-centered", block.tagName === "HR");
            const offset = block.tagName === "HR" ? rect.height / 2 : 0;
            handles.style.top = `${rect.top + offset - shell.getBoundingClientRect().top}px`;
        }
        if (backdrop) backdrop.hidden = !menuAnchor || !mobile();
        if (menuAnchor) placeMenu();
    }

    function closeMenu(restoreFocus) {
        if (!menuAnchor) return;
        if (restoreFocus && !mobile()) hovered = view.dom.children[menuAnchor.index] || null;
        menuAnchor = null;
        menu.hidden = true;
        if (backdrop) backdrop.hidden = true;
        setExpanded(false);
        if (restoreFocus) menuTrigger?.focus({preventScroll: true});
    }

    function openMenu(trigger, fromKeyboard = false) {
        if (menuAnchor) {
            closeMenu(true);
            return;
        }
        const isMobile = mobile();
        const active = lastActiveIndex !== null && lastActiveIndex >= 0 &&
            lastActiveIndex < view.state.doc.childCount;
        const index = isMobile ? (active ? lastActiveIndex : view.state.doc.childCount - 1) : blockIndex(targetBlock());
        if (index < 0 || index >= view.state.doc.childCount) return;
        menuTrigger = trigger;
        menuAnchor = {index, doc: view.state.doc, append: isMobile && !active};
        menu.hidden = false;
        setExpanded(true);
        if (backdrop) backdrop.hidden = !mobile();
        updateHandles();
        menu.scrollTop = 0;
        if (fromKeyboard) entries()[0]?.focus({preventScroll: true});
        else menu.focus({preventScroll: true});
    }

    menu.tabIndex = -1;
    for (const trigger of [add, mobileAdd]) {
        if (!trigger) continue;
        let keyboardActivation = false;
        trigger.addEventListener("keydown", event => {
            if (event.key === "Enter" || event.key === " ") keyboardActivation = true;
        });
        trigger.addEventListener("blur", () => { keyboardActivation = false; });
        trigger.addEventListener("click", event => {
            const fromKeyboard = keyboardActivation || (event.detail === 0 && event.pointerType === "");
            keyboardActivation = false;
            openMenu(trigger, fromKeyboard);
        });
    }

    menu.addEventListener("pointermove", event => {
        if (event.pointerType === "touch") return;
        const item = event.target.closest?.("button");
        if (item && item === page.activeElement) menu.focus({preventScroll: true});
    });

    menu.addEventListener("click", event => {
        const choice = event.target.closest("button[data-block-kind], button[data-ai-generate]");
        if (!menuAnchor || !choice || choice.disabled) return;
        if (choice.hasAttribute("data-ai-generate")) {
            const rect = choice.getBoundingClientRect();
            let at = view.state.doc.content.size;
            if (!menuAnchor.append) {
                at = 0;
                for (let i = 0; i <= menuAnchor.index; ++i) at += view.state.doc.child(i).nodeSize;
            }
            closeMenu(false);
            generate?.(at, rect);
            return;
        }
        const tr = menuAnchor.append
            ? appendBlock(view.state, choice.dataset.blockKind)
            : insertBlock(view.state, menuAnchor.index, choice.dataset.blockKind);
        closeMenu(false);
        hovered = null;
        dispatchBlockChange(view, tr);
        view.focus();
        updateHandles();
        if (tr && choice.dataset.blockKind === "image") openSelectedImage();
    });

    menu.addEventListener("keydown", event => {
        const choices = entries();
        const index = choices.indexOf(page.activeElement);
        const last = choices.length - 1;
        const next = ({
            Home: 0, End: last,
            ArrowUp: index <= 0 ? last : index - 1,
            ArrowDown: index >= last ? 0 : index + 1,
        })[event.key];
        if (Number.isInteger(next)) {
            event.preventDefault();
            choices[next].focus({preventScroll: true});
            choices[next].scrollIntoView({block: "nearest"});
        } else if (event.key === "Tab") {
            closeMenu(true);
        }
    });

    const stopBackdropScroll = event => event.preventDefault();
    backdrop?.addEventListener("wheel", stopBackdropScroll, {passive: false});
    backdrop?.addEventListener("touchmove", stopBackdropScroll, {passive: false});
    backdrop?.addEventListener("click", () => {
        if (!menuAnchor) return;
        closeMenu(true);
        updateHandles();
    });

    function hoverBlockAt(x, y) {
        const shellRect = shell.getBoundingClientRect();
        const gutter = parseFloat(win.getComputedStyle(shell).getPropertyValue("--block-gutter")) || 54;
        if (x < shellRect.left - gutter || x > shellRect.right + 1) return null;
        const blocks = [...view.dom.children];
        if (!blocks.length) return null;
        const rects = blocks.map(block => block.getBoundingClientRect());
        const pad = 6;
        if (y < rects[0].top - pad || y > rects[rects.length - 1].bottom + pad) return null;
        for (let i = 0; i < rects.length; ++i) {
            const top = i === 0 ? rects[i].top - pad : (rects[i - 1].bottom + rects[i].top) / 2;
            const bottom = i === rects.length - 1 ? rects[i].bottom + pad :
                (rects[i].bottom + rects[i + 1].top) / 2;
            if (y >= top && y <= bottom) return blocks[i];
        }
        return null;
    }

    function updateHover(event) {
        if (mobile() || drag || menuAnchor) return;
        if (handles.contains(event.target) || menu.contains(event.target)) return;
        if (hovered && !handles.hidden) {
            const rect = handles.getBoundingClientRect();
            if (event.clientX >= rect.left && event.clientX <= rect.right &&
                event.clientY >= rect.top && event.clientY <= rect.bottom) return;
        }
        const next = hoverBlockAt(event.clientX, event.clientY);
        if (next === hovered) return;
        hovered = next;
        updateHandles();
    }

    page.addEventListener("pointermove", updateHover, {passive: true});
    shell.addEventListener("pointerover", updateHover);
    page.documentElement.addEventListener("pointerleave", () => {
        if (mobile() || drag) return;
        hovered = null;
        updateHandles();
    });
    shell.addEventListener("focusin", updateHandles);
    shell.addEventListener("focusout", () => queueMicrotask(updateHandles));
    page.addEventListener("focusin", event => {
        if (event.target?.id === "draft-title" || event.target?.id === "author-name") lastActiveIndex = null;
    });
    page.addEventListener("pointerdown", event => {
        if (event.target === backdrop && menuAnchor) {
            event.preventDefault();
            closeMenu(true);
            updateHandles();
            return;
        }
        if (!handles.contains(event.target) && !menu.contains(event.target) &&
            !mobileAdd?.contains(event.target)) {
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

    handles.addEventListener("mousedown", event => {
        if (event.target.closest("button")) event.preventDefault();
    });
    remove?.addEventListener("click", () => {
        if (!mobile()) return;
        const block = topBlock(displayed);
        const index = blockIndex(block);
        if (index < 0) return;
        const tr = removeBlock(view.state, index);
        if (!tr) return;
        closeMenu(false);
        displayed = null;
        dispatchBlockChange(view, tr);
        view.focus();
        updateHandles();
    });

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
