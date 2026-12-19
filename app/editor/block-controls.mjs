import {appendBlock, dispatchBlockChange, insertBlock, moveBlock, removeBlock} from "./blocks.mjs";
import {resetDividerGuard} from "./divider-guard.mjs";
import {isMobileView, trapFocus} from "./mobile.mjs";

export function matchesBlockQuery(label, shortcut, query) {
    const needle = String(query || "").trim().toLowerCase();
    if (!needle) return true;
    return [label, shortcut].some(value => String(value || "").toLowerCase().includes(needle));
}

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
    const menu = shell.querySelector(".block-picker");
    const menuClose = menu.querySelector("[data-close-block-picker]");
    const filterInput = menu.querySelector(".block-filter input");
    const filterRows = [...menu.querySelectorAll(".block-option")];
    const filterGroups = [...menu.querySelectorAll(".block-group")];
    const emptyResults = menu.querySelector(".block-empty-results");
    const scrollBox = menu.querySelector(".block-scroll");
    const backdrop = shell.querySelector("[data-add-menu-backdrop]");
    const indicator = shell.querySelector(".block-drop-indicator");
    const mobile = () => isMobileView(win);
    const visibleRows = () => filterRows.filter(row => !row.hidden);
    const menuItems = () => {
        const ai = menu.querySelector("[data-ai-generate]:not(:disabled)");
        return [filterInput, ...visibleRows(), ...(ai ? [ai] : [])].filter(Boolean);
    };
    let hovered = null;
    let displayed = null;
    let menuAnchor = null;
    let menuTrigger = add;
    let lastActiveIndex = null;
    let drag = null;
    let frame = null;
    let previousFrame = null;
    let inertTargets = [];

    function setPickerBackgroundInert(inert) {
        if (inert) {
            inertTargets = [
                view.dom,
                page.querySelector(".article-header"),
                page.getElementById("bottom-navigation"),
                page.querySelector(".floating-toolbar"),
            ].filter(Boolean);
            for (const target of inertTargets) target.inert = true;
        } else {
            for (const target of inertTargets) target.inert = false;
            inertTargets = [];
        }
    }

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

    function hasEditorFocus() {
        const active = page.activeElement;
        return view.hasFocus() || !!active && view.dom.contains(active);
    }

    function activeBlock() {
        if (!hasEditorFocus()) return null;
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
        if (hasEditorFocus()) {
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
        if (!menuAnchor) return;
        if (mobile()) {
            for (const property of ["top", "left", "max-width", "max-height", "--picker-viewport-height"]) {
                menu.style.removeProperty(property);
            }
            return;
        }
        const margin = 12;
        const gap = 8;
        const visual = win.visualViewport;
        const viewport = {
            left: visual?.offsetLeft ?? 0,
            top: visual?.offsetTop ?? 0,
            width: visual?.width ?? page.documentElement.clientWidth,
            height: visual?.height ?? page.documentElement.clientHeight,
        };
        menu.style.setProperty("--picker-viewport-height", "420px");
        const naturalHeight = menu.offsetHeight;
        const trigger = (menuTrigger || handles).getBoundingClientRect();
        const below = Math.max(0, viewport.top + viewport.height - trigger.bottom - gap - margin);
        const above = Math.max(0, trigger.top - gap - margin - viewport.top);
        const useAbove = below < naturalHeight && above > below;
        const available = Math.max(0, Math.min(420, useAbove ? above : below));
        menu.style.setProperty("--picker-viewport-height", `${Math.floor(available)}px`);
        const height = menu.offsetHeight;
        const width = menu.offsetWidth;
        const x = Math.max(viewport.left + margin,
            Math.min(trigger.left, viewport.left + viewport.width - width - margin));
        const preferredY = useAbove ? trigger.top - gap - height : trigger.bottom + gap;
        const y = Math.max(viewport.top + margin,
            Math.min(preferredY, viewport.top + viewport.height - height - margin));
        menu.style.left = `${x}px`;
        menu.style.top = `${y}px`;
    }

    function filterBlocks() {
        if (!menuAnchor) return;
        const query = filterInput?.value || "";
        for (const row of filterRows) {
            const shortcut = row.querySelector(".block-shortcut")?.textContent || row.dataset.shortcut || "";
            row.hidden = !matchesBlockQuery(row.dataset.label, shortcut, query);
        }
        for (const group of filterGroups) {
            group.hidden = !group.querySelector(".block-option:not([hidden])");
        }
        if (emptyResults) emptyResults.hidden = filterRows.some(row => !row.hidden);
        if (scrollBox) scrollBox.scrollTop = 0;
        placeMenu();
    }

    function updateHandles() {
        if (menuAnchor && menuAnchor.doc !== view.state.doc) closeMenu(false);
        if (drag && drag.doc !== view.state.doc) finishDrag(false);
        if (hasEditorFocus()) {
            const block = activeBlock();
            if (block) lastActiveIndex = blockIndex(block);
        }
        const block = mobile() ? mobileBlock() : targetBlock();
        displayed = block;
        // Mobile uses More actions in the editing toolbar, not the old right-side handles.
        handles.hidden = mobile() || !block;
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
        const restoreEditor = menuAnchor.editorFocused;
        if (restoreFocus && !mobile()) hovered = view.dom.children[menuAnchor.index] || null;
        menuAnchor = null;
        menu.hidden = true;
        menu.setAttribute("aria-modal", "false");
        if (backdrop) backdrop.hidden = true;
        setPickerBackgroundInert(false);
        setExpanded(false);
        if (restoreFocus) {
            if (mobile() && restoreEditor) {
                // The toolbar is hidden while the modal sheet owns focus;
                // returning to the editor restores its toolbar as well.
                view.focus?.();
            } else {
                menuTrigger?.focus({preventScroll: true});
            }
        }
    }

    function openMenu(trigger, _fromKeyboard = false) {
        if (menuAnchor) {
            closeMenu(true);
            updateHandles();
            return;
        }
        const isMobile = mobile();
        const active = lastActiveIndex !== null && lastActiveIndex >= 0 &&
            lastActiveIndex < view.state.doc.childCount;
        const index = isMobile ? (active ? lastActiveIndex : view.state.doc.childCount - 1) : blockIndex(targetBlock());
        if (index < 0 || index >= view.state.doc.childCount) return;
        resetDividerGuard(view);
        menuTrigger = trigger;
        menuAnchor = {index, doc: view.state.doc, append: isMobile && !active,
            editorFocused: isMobile && hasEditorFocus()};
        menu.hidden = false;
        menu.setAttribute("aria-modal", String(isMobile));
        setExpanded(true);
        if (backdrop) backdrop.hidden = !isMobile;
        if (filterInput) filterInput.value = "";
        filterBlocks();
        updateHandles();
        if (scrollBox) scrollBox.scrollTop = 0;
        if (isMobile) {
            // Opening the block sheet must not summon the on-screen keyboard.
            const activeElement = page.activeElement;
            if (activeElement && activeElement !== menu &&
                (view.dom.contains(activeElement) || activeElement.closest?.(".cm-content"))) {
                activeElement.blur?.();
            }
            setPickerBackgroundInert(true);
            menu.focus({preventScroll: true});
        } else {
            filterInput?.focus({preventScroll: true});
        }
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

    filterInput?.addEventListener("input", filterBlocks);
    menu.addEventListener("keydown", event => {
        if (!menuAnchor) return;
        const items = menuItems();
        const index = items.indexOf(page.activeElement);
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            if (!items.length) return;
            const forward = event.key === "ArrowDown";
            let next;
            if (index < 0) next = forward ? Math.min(1, items.length - 1) : items.length - 1;
            else next = (index + (forward ? 1 : -1) + items.length) % items.length;
            items[next]?.focus({preventScroll: true});
            items[next]?.scrollIntoView({block: "nearest"});
        } else if (event.key === "Enter" && page.activeElement === filterInput) {
            const first = visibleRows()[0];
            if (first) {
                event.preventDefault();
                first.click();
            }
        } else if (event.key === "Tab") {
            if (mobile()) trapFocus(menu, event);
            else closeMenu(true);
        }
    });
    menuClose?.addEventListener("click", () => {
        if (!menuAnchor) return;
        closeMenu(true);
        updateHandles();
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

    function visibleViewport() {
        const visual = win.visualViewport;
        const height = Number.isFinite(visual?.height) && visual.height > 0
            ? visual.height : page.documentElement.clientHeight;
        const top = Number.isFinite(visual?.offsetTop) ? visual.offsetTop : 0;
        const width = Number.isFinite(visual?.width) && visual.width > 0
            ? visual.width : page.documentElement.clientWidth;
        return {top, height, width};
    }

    function tick(now) {
        frame = null;
        if (!drag?.started) return;
        const viewport = visibleViewport();
        const velocity = edgeVelocity(drag.y - viewport.top, viewport.height);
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
        if (frame === null && edgeVelocity(drag.y - visibleViewport().top, visibleViewport().height)) {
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
        const viewport = visibleViewport();
        finishDrag(event.clientX >= 0 && event.clientX < viewport.width &&
            event.clientY >= viewport.top && event.clientY <= viewport.top + viewport.height);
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
