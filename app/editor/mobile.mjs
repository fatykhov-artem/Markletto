export const MOBILE_QUERY = "(max-width: 768px)";
// The AI sheet also covers landscape phones whose width exceeds 768px.
export const SHEET_QUERY = "(max-width: 768px), (max-width: 1024px) and (max-height: 480px) and (orientation: landscape)";

export function isMobileView(win) {
    try {
        return !!win?.matchMedia?.(MOBILE_QUERY).matches;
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

export function viewportMetrics(innerHeight, visualViewport) {
    const height = Number.isFinite(visualViewport?.height) ? visualViewport.height : innerHeight;
    const top = Number.isFinite(visualViewport?.offsetTop) ? visualViewport.offsetTop : 0;
    return {
        height,
        top,
        // Space covered by the on-screen keyboard below the visual viewport.
        keyboardOffset: Math.max(0, innerHeight - height - top),
    };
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
    if (event.shiftKey) {
        if (!container.contains(active) || active === first) {
            event.preventDefault();
            last.focus({preventScroll: true});
        }
    } else if (!container.contains(active) || active === last) {
        event.preventDefault();
        first.focus({preventScroll: true});
    }
}

export function mountMobileViewport(page) {
    const win = page.defaultView;
    const root = page.documentElement;
    const viewport = win.visualViewport;
    const listeners = new Set();
    let frame = null;
    let current = viewportMetrics(win.innerHeight, viewport);
    let lastStatusHeight = null;

    function visibleRect(element) {
        if (!element || element.hidden) return null;
        const style = win.getComputedStyle(element);
        if (style.display === "none" || style.visibility === "hidden") return null;
        const rect = element.getBoundingClientRect();
        return rect.width > 0 || rect.height > 0 ? rect : null;
    }

    function syncOverlays() {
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
        current = viewportMetrics(win.innerHeight, viewport);
        root.style.setProperty("--vv-height", `${current.height}px`);
        root.style.setProperty("--vv-top", `${current.top}px`);
        root.style.setProperty("--keyboard-offset", `${current.keyboardOffset}px`);
        syncOverlays();
        for (const listener of listeners) listener(current);
    }

    function schedule() {
        if (frame !== null) return;
        frame = win.requestAnimationFrame(apply);
    }

    apply();
    win.addEventListener("resize", schedule);
    win.addEventListener("orientationchange", schedule);
    viewport?.addEventListener("resize", schedule);
    viewport?.addEventListener("scroll", schedule);
    const overlayNodes = [
        page.getElementById("bottom-navigation") || page.querySelector(".bottom-navigation"),
        page.getElementById("editor-status"),
    ].filter(Boolean);
    for (const node of overlayNodes) {
        if (win.MutationObserver) {
            new win.MutationObserver(syncOverlays).observe(node, {
                subtree: true, childList: true, characterData: true,
                attributes: true, attributeFilter: ["hidden", "class", "style"],
            });
        }
        if (win.ResizeObserver) new win.ResizeObserver(syncOverlays).observe(node);
    }

    return {
        get metrics() { return current; },
        isMobile: () => isMobileView(win),
        subscribe(listener) {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        refresh: apply,
    };
}

export function keepCaretVisible(page, view) {
    const win = page.defaultView;
    if (!isMobileView(win) || !view?.dom) return;
    const active = page.activeElement;
    if (!active || !view.dom.contains(active)) return;
    if (page.querySelector("dialog[open]") || page.querySelector(".editor-modal-backdrop:not([hidden])") ||
        page.querySelector(".ai-backdrop:not([hidden])")) return;
    const metrics = viewportMetrics(win.innerHeight, win.visualViewport);
    let bottomLimit = metrics.top + metrics.height;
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
    const visibleTop = metrics.top + 12;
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
    if (rect.bottom > visibleBottom) {
        win.scrollBy(0, Math.ceil(rect.bottom - visibleBottom + 12));
    } else if (rect.top < visibleTop) {
        win.scrollBy(0, Math.floor(rect.top - visibleTop - 12));
    }
}
