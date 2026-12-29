export const MOBILE_QUERY = "(max-width: 768px)";
export const LANDSCAPE_PHONE_QUERY = "(max-width: 1024px) and (max-height: 480px) and (orientation: landscape)";
// Editor and AI share one mobile mode, including landscape phones wider than 768px.
export const MOBILE_UI_QUERY = `${MOBILE_QUERY}, ${LANDSCAPE_PHONE_QUERY}`;
export const SHEET_QUERY = MOBILE_UI_QUERY;
export const KEYBOARD_MIN_OVERLAP = 60;
const ZOOM_EPSILON = 0.01;
const NON_TEXT_INPUTS = new Set([
    "button", "checkbox", "radio", "submit", "reset", "file", "range", "color", "hidden", "image",
]);

export function isMobileView(win) {
    try {
        return !!win?.matchMedia?.(MOBILE_UI_QUERY).matches;
    } catch {
        return false;
    }
}

export function isSheetView(win) {
    try {
        return !!win?.matchMedia?.(SHEET_QUERY).matches;
    } catch {
        return false;
    }
}

// Shared geometry for editor and AI. A smaller visual viewport is treated as an
// on-screen keyboard only when a text field is focused, the page is not
// pinched-zoomed and the visible area really overlaps the layout viewport.
export function viewportMetrics(innerHeight, visualViewport, {editableFocused = true} = {}) {
    const layoutHeight = Number.isFinite(innerHeight) ? innerHeight : 0;
    const height = Number.isFinite(visualViewport?.height) ? visualViewport.height : layoutHeight;
    const top = Number.isFinite(visualViewport?.offsetTop) ? visualViewport.offsetTop : 0;
    const scale = Number.isFinite(visualViewport?.scale) && visualViewport.scale > 0
        ? visualViewport.scale : 1;
    const zoomed = Math.abs(scale - 1) > ZOOM_EPSILON;
    const overlap = Math.max(0, layoutHeight - height - top);
    const keyboardOffset = !zoomed && editableFocused && overlap >= KEYBOARD_MIN_OVERLAP
        ? overlap : 0;
    return {
        height,
        top,
        keyboardOffset,
        scale,
        zoomed,
        overlap,
        keyboardVisible: keyboardOffset > 0,
    };
}

function isTextControl(element) {
    const tag = String(element?.tagName || "").toUpperCase();
    if (tag === "TEXTAREA") return true;
    if (tag === "INPUT") {
        const type = String(element.type || "text").toLowerCase();
        return !NON_TEXT_INPUTS.has(type);
    }
    return false;
}

function contentEditable(node) {
    if (!node) return false;
    if (node.isContentEditable === true) return true;
    if (typeof node.getAttribute !== "function") return false;
    const value = node.getAttribute("contenteditable");
    return value === "" || value === "true" || value === "plaintext-only";
}

// True when the active element asks the browser for the on-screen keyboard.
export function isEditableTarget(page) {
    const active = page?.activeElement;
    if (!active) return false;
    if (isTextControl(active) || contentEditable(active)) return true;
    if (typeof active.closest === "function") {
        const editable = active.closest("[contenteditable]");
        if (editable && contentEditable(editable)) return true;
    }
    for (let node = active.parentElement; node; node = node.parentElement) {
        if (contentEditable(node)) return true;
    }
    return false;
}

// True for the article body and its inline controls (not Title/Your name).
export function isEditorContentTarget(page) {
    const active = page?.activeElement;
    if (!active) return false;
    const root = page.getElementById?.("visual-editor");
    const shell = page.querySelector?.(".visual-editor-shell");
    if (root && (active === root || root.contains?.(active))) return true;
    if (shell && (active === shell || shell.contains?.(active))) return true;
    if (typeof active.closest === "function" && active.closest(".visual-editor-shell, #visual-editor")) return true;
    return false;
}

export function focusableWithin(container) {
    if (!container) return [];
    return [...container.querySelectorAll(
        'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), ' +
        'select:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
    )].filter(element => !element.hidden && element.tabIndex >= 0 &&
        element.getClientRects().length > 0 &&
        container.ownerDocument.defaultView.getComputedStyle(element).visibility !== "hidden");
}

export function trapFocus(container, event) {
    if (event.key !== "Tab") return;
    const items = focusableWithin(container);
    if (!items.length) {
        event.preventDefault();
        return;
    }
    const active = container.ownerDocument.activeElement;
    const first = items[0], last = items[items.length - 1];
    // A tabindex=-1 dialog container is a valid initial focus position but is
    // not part of the sequential tab order, so both Tab directions wrap.
    const inside = container.contains(active) && items.includes(active);
    if (event.shiftKey) {
        if (!inside || active === first) {
            event.preventDefault();
            last.focus({preventScroll: true});
        }
    } else if (!inside || active === last) {
        event.preventDefault();
        first.focus({preventScroll: true});
    }
}

export function mountMobileViewport(page) {
    const win = page.defaultView;
    const root = page.documentElement;
    const viewport = win?.visualViewport;
    const listeners = new Set();
    const cleanups = [];
    let frame = null;
    let current = viewportMetrics(win?.innerHeight, viewport, {editableFocused: false});
    let lastStatusHeight = null;

    function listen(target, type, handler, options) {
        if (!target?.addEventListener) return;
        target.addEventListener(type, handler, options);
        cleanups.push(() => target.removeEventListener?.(type, handler, options));
    }

    function visibleRect(element) {
        if (!element || element.hidden) return null;
        const style = win.getComputedStyle(element);
        if (style.display === "none" || style.visibility === "hidden") return null;
        const rect = element.getBoundingClientRect();
        return rect.width > 0 || rect.height > 0 ? rect : null;
    }

    function syncOverlays() {
        if (!root?.style?.setProperty) return;
        const host = page.getElementById("bottom-navigation") || page.querySelector(".bottom-navigation");
        if (!host) return;
        const barRect = host.getBoundingClientRect();
        let top = barRect.top;
        const statusNodes = [page.getElementById("editor-status")];
        if (typeof page.querySelectorAll === "function") {
            statusNodes.push(...page.querySelectorAll(".editor-publish-status"));
        }
        for (const element of statusNodes) {
            if (!element) continue;
            const rect = visibleRect(element);
            if (rect && rect.top < top) top = rect.top;
        }
        const height = Math.max(0, Math.ceil(barRect.top - top));
        const value = `${height}px`;
        if (root.style.getPropertyValue("--editor-status-height") !== value) {
            root.style.setProperty("--editor-status-height", value);
            if (lastStatusHeight !== null) {
                for (const listener of listeners) listener(current);
            }
        }
        lastStatusHeight = height;
    }

    function apply() {
        frame = null;
        const editableFocused = isEditableTarget(page);
        const metrics = viewportMetrics(win?.innerHeight, viewport, {editableFocused});
        const editorKeyboard = metrics.keyboardOffset > 0 && isEditorContentTarget(page);
        current = {...metrics, editableFocused, keyboardVisible: metrics.keyboardOffset > 0, editorKeyboard};
        if (root?.style?.setProperty) {
            root.style.setProperty("--vv-height", `${current.height}px`);
            root.style.setProperty("--vv-top", `${current.top}px`);
            root.style.setProperty("--keyboard-offset", `${current.keyboardOffset}px`);
        }
        if (root?.dataset) {
            root.dataset.keyboardOpen = current.keyboardVisible ? "true" : "false";
            root.dataset.editorKeyboard = editorKeyboard ? "true" : "false";
        }
        syncOverlays();
        for (const listener of listeners) listener(current);
    }

    function schedule() {
        if (frame !== null) return;
        if (typeof win?.requestAnimationFrame === "function") {
            frame = win.requestAnimationFrame(apply);
        } else {
            apply();
        }
    }

    apply();
    listen(win, "resize", schedule);
    listen(win, "orientationchange", schedule);
    listen(viewport, "resize", schedule);
    listen(viewport, "scroll", schedule);
    listen(page, "focusin", schedule, true);
    listen(page, "focusout", schedule, true);
    const overlayNodes = [
        page.getElementById("bottom-navigation") || page.querySelector(".bottom-navigation"),
        page.getElementById("editor-status"),
    ].filter(Boolean);
    for (const node of overlayNodes) {
        if (win?.MutationObserver) {
            const observer = new win.MutationObserver(syncOverlays);
            observer.observe(node, {
                subtree: true, childList: true, characterData: true,
                attributes: true, attributeFilter: ["hidden", "class", "style"],
            });
            cleanups.push(() => observer.disconnect());
        }
        if (win?.ResizeObserver) {
            const observer = new win.ResizeObserver(syncOverlays);
            observer.observe(node);
            cleanups.push(() => observer.disconnect());
        }
    }

    return {
        get metrics() { return current; },
        isMobile: () => isMobileView(win),
        subscribe(listener) {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        refresh: apply,
        destroy() {
            if (frame !== null) win?.cancelAnimationFrame?.(frame);
            frame = null;
            for (const cleanup of cleanups.splice(0)) {
                try { cleanup(); } catch { /* The document may already be gone. */ }
            }
            listeners.clear();
            if (root?.style?.removeProperty) {
                for (const property of [
                    "--vv-height", "--vv-top", "--keyboard-offset", "--editor-status-height",
                ]) {
                    root.style.removeProperty(property);
                }
            }
            if (root?.dataset) {
                delete root.dataset.keyboardOpen;
                delete root.dataset.editorKeyboard;
            }
        },
    };
}

function visibleBounds(page, win) {
    const viewport = win.visualViewport;
    if (Number.isFinite(viewport?.height) && viewport.height > 0) {
        return {
            top: Number.isFinite(viewport.offsetTop) ? viewport.offsetTop : 0,
            height: viewport.height,
            left: Number.isFinite(viewport.offsetLeft) ? viewport.offsetLeft : 0,
            width: Number.isFinite(viewport.width) && viewport.width > 0
                ? viewport.width : page.documentElement.clientWidth,
        };
    }
    return {
        top: 0,
        height: win.innerHeight,
        left: 0,
        width: page.documentElement.clientWidth,
    };
}

export function keepCaretVisible(page, view) {
    const win = page.defaultView;
    if (!isMobileView(win) || !view?.dom) return;
    const active = page.activeElement;
    if (!active || !view.dom.contains(active)) return;
    if (active.closest?.(".table-node, .mk-table-ui")) return;
    if (page.querySelector("dialog[open]") || page.querySelector(".editor-modal-backdrop:not([hidden])") ||
        page.querySelector(".ai-backdrop:not([hidden])") || page.querySelector(".link-popover:not([hidden])")) return;
    const metrics = viewportMetrics(win.innerHeight, win.visualViewport, {editableFocused: true});
    const visible = visibleBounds(page, win);
    let bottomLimit = visible.top + visible.height;
    const overlays = [
        page.getElementById("bottom-navigation") || page.querySelector(".bottom-navigation"),
        page.getElementById("editor-format-toolbar"),
        page.getElementById("editor-status"),
    ];
    for (const element of overlays) {
        if (!element || element.hidden) continue;
        const style = win.getComputedStyle(element);
        if (style.display === "none" || style.visibility === "hidden") continue;
        const rect = element.getBoundingClientRect();
        if (rect.height > 0) bottomLimit = Math.min(bottomLimit, rect.top);
    }
    const visibleTop = visible.top + 12;
    const visibleBottom = bottomLimit - 12;
    let rect = null;
    try {
        const selection = win.getSelection();
        if (selection?.rangeCount) {
            const range = selection.getRangeAt(0).cloneRange();
            range.collapse(true);
            rect = range.getBoundingClientRect();
        }
    } catch { /* Fall back to the ProseMirror position below. */ }
    if (!rect || (!rect.width && !rect.height)) {
        const {from, head} = view.state.selection;
        const coords = view.coordsAtPos(Number.isInteger(head) ? head : from);
        rect = {top: coords.top, bottom: coords.bottom};
    }
    if (!rect || !Number.isFinite(rect.top) || !Number.isFinite(rect.bottom)) return;
    if (typeof win.scrollBy !== "function") return;
    if (rect.bottom > visibleBottom) {
        win.scrollBy(0, Math.ceil(rect.bottom - visibleBottom + 12));
    } else if (rect.top < visibleTop) {
        win.scrollBy(0, Math.floor(rect.top - visibleTop - 12));
    }
}
