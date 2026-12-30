// Central keyboard-shortcut matching for the visual editor. The same matcher
// drives the document listener, tooltip labels and the plain-paste modifier,
// so layout handling and OS conventions live in one place.

const CYRILLIC_LETTERS = {
    "и": "B", "ш": "I", "г": "U", "ы": "S", "л": "K", "я": "Z", "н": "Y", "с": "C",
    "й": "Q", "ц": "W", "у": "E", "к": "R", "е": "T", "щ": "O", "з": "P", "х": "[",
    "ъ": "]", "ф": "A", "п": "G", "р": "H", "о": "J", "д": "L", "ж": ";", "э": "'",
    "б": ",", "м": "V", "т": "N", "ь": "M", "ю": ".", "ч": "X",
};

export function isMacPlatform(win) {
    const nav = win?.navigator || (typeof navigator !== "undefined" ? navigator : null);
    if (!nav) return false;
    const platform = nav.userAgentData?.platform || nav.platform || "";
    if (/mac|iphone|ipad|ipod/i.test(platform)) return true;
    return /Macintosh|Mac OS X/i.test(nav.userAgent || "");
}

function keyOf(event) {
    const code = typeof event.code === "string" ? event.code : "";
    if (/^Key[A-Z]$/.test(code)) return code.slice(3);
    if (/^Digit[0-9]$/.test(code)) return code.slice(5);
    if (/^Numpad[0-9]$/.test(code)) return code.slice(6);
    const key = typeof event.key === "string" ? event.key : "";
    if (key.length === 1) {
        const upper = key.toUpperCase();
        if (/^[A-Z]$/.test(upper)) return upper;
        if (CYRILLIC_LETTERS[key.toLowerCase()]) return CYRILLIC_LETTERS[key.toLowerCase()];
        if (/^[0-9]$/.test(key)) return key;
    }
    const keyCode = event.keyCode || event.which;
    if (keyCode >= 65 && keyCode <= 90) return String.fromCharCode(keyCode);
    if (keyCode >= 48 && keyCode <= 57) return String.fromCharCode(keyCode);
    if (keyCode >= 96 && keyCode <= 105) return String.fromCharCode(keyCode - 48);
    return null;
}

function composing(event) {
    return !event || event.isComposing || event.keyCode === 229 || event.which === 229;
}

function primaryModifier(event, mac) {
    if (mac) return !!event.metaKey && !event.ctrlKey;
    return !!event.ctrlKey && !event.metaKey;
}

// Returns the canonical shortcut action for a keyboard event or null.
// Undo/redo are matched here for completeness; the existing history plugin
// owns their execution (including mobile beforeinput and CodeMirror).
export function matchShortcut(event, {mac = false} = {}) {
    if (composing(event)) return null;
    const key = keyOf(event);
    if (!key) return null;
    const ctrl = !!event.ctrlKey, meta = !!event.metaKey;
    const alt = !!event.altKey, shift = !!event.shiftKey;

    if (mac) {
        if (ctrl && !meta && !alt && !shift && key === "L") return "ai";
    } else if (alt && !ctrl && !meta && !shift && key === "I") {
        return "ai";
    }

    if (!primaryModifier(event, mac)) return null;
    if (alt && shift) return null;
    if (alt) {
        if (key === "0") return "paragraph";
        if (["1", "2", "3", "4"].includes(key)) return `heading-${key}`;
        if (key === "C") return "code-block";
        return null;
    }
    if (shift) {
        if (key === "S") return "strikethrough";
        if (key === "Z") return "redo";
        if (key === "7") return "numbered-list";
        if (key === "8") return "bulleted-list";
        return null;
    }
    switch (key) {
        case "B": return "bold";
        case "I": return "italic";
        case "U": return "underline";
        case "K": return "link";
        case "Z": return "undo";
        case "Y": return "redo";
        default: return null;
    }
}

export function isPlainPasteShortcut(event, {mac = false} = {}) {
    if (composing(event) || event.repeat) return false;
    return primaryModifier(event, mac) && !!event.shiftKey && !event.altKey &&
        keyOf(event) === "V";
}

const SHORTCUT_LABELS = {
    bold: {primary: true, key: "B"},
    italic: {primary: true, key: "I"},
    underline: {primary: true, key: "U"},
    strikethrough: {primary: true, shift: true, key: "S"},
    link: {primary: true, key: "K"},
    paragraph: {primary: true, alt: true, key: "0"},
    "heading-1": {primary: true, alt: true, key: "1"},
    "heading-2": {primary: true, alt: true, key: "2"},
    "heading-3": {primary: true, alt: true, key: "3"},
    "heading-4": {primary: true, alt: true, key: "4"},
    "numbered-list": {primary: true, shift: true, key: "7"},
    "bulleted-list": {primary: true, shift: true, key: "8"},
    "code-block": {primary: true, alt: true, key: "C"},
    undo: {primary: true, key: "Z"},
    redo: {primary: true, shift: true, key: "Z"},
    ai: {ai: true},
};

export function shortcutLabel(action, {mac = false} = {}) {
    const spec = SHORTCUT_LABELS[action];
    if (!spec) return "";
    if (spec.ai) return mac ? "Control+L" : "Alt+I";
    const parts = [];
    parts.push(mac ? "Cmd" : "Ctrl");
    if (spec.alt) parts.push(mac ? "Option" : "Alt");
    if (spec.shift) parts.push("Shift");
    parts.push(spec.key);
    return parts.join("+");
}

const TOOLTIP_ACTIONS = [
    ["strong", "Bold", "bold"],
    ["em", "Italic", "italic"],
    ["underline", "Underline", "underline"],
    ["link", "Link", "link"],
];

export function applyShortcutTooltips(page, {mac = isMacPlatform(page?.defaultView), aiEnabled = true} = {}) {
    if (!page?.querySelector) return;
    for (const [mark, label, action] of TOOLTIP_ACTIONS) {
        const button = page.querySelector(`[data-mark="${mark}"]`);
        if (button?.setAttribute) button.setAttribute("title", `${label} (${shortcutLabel(action, {mac})})`);
    }
    if (!aiEnabled) return;
    const aiButton = page.getElementById?.("editor-ai");
    if (aiButton?.setAttribute) {
        aiButton.setAttribute("title", `Ask AI (${shortcutLabel("ai", {mac})})`);
    }
}

export const MARK_ACTIONS = {
    bold: "strong", italic: "em", underline: "underline", strikethrough: "strike",
};
const STYLE_ACTIONS = {
    paragraph: "paragraph", "heading-1": "h1", "heading-2": "h2",
    "heading-3": "h3", "heading-4": "h4",
};
const LIST_ACTIONS = { "numbered-list": "ordered", "bulleted-list": "bullet" };

// Maps canonical shortcut actions to the same formatting commands used by the
// floating toolbar and AI panel. Missing handlers (for example AI disabled in
// configuration) leave the corresponding shortcut completely unhandled.
export function createShortcutHandlers({formatting, ai} = {}) {
    const handlers = {};
    for (const [action, mark] of Object.entries(MARK_ACTIONS)) {
        handlers[action] = () => formatting?.mark?.(mark, {silent: true});
    }
    for (const [action, style] of Object.entries(STYLE_ACTIONS)) {
        handlers[action] = () => formatting?.style?.(style, {silent: true});
    }
    for (const [action, kind] of Object.entries(LIST_ACTIONS)) {
        handlers[action] = () => formatting?.list?.(kind);
    }
    handlers["code-block"] = () => formatting?.codeBlock?.();
    handlers.link = () => formatting?.link?.();
    if (typeof ai === "function") handlers.ai = () => ai();
    return handlers;
}

const EDITOR_ACTIONS = new Set([
    ...Object.keys(MARK_ACTIONS), ...Object.keys(STYLE_ACTIONS),
    ...Object.keys(LIST_ACTIONS), "code-block", "link",
]);

const mountedListeners = new WeakMap();

function blockedEditorTarget(target, action) {
    if (!target?.closest) return false;
    if (target.closest("input, textarea, select")) return true;
    // The rich table cell editor owns its own marks, links and shortcuts.
    if (target.closest(".cell-input")) return true;
    // CodeMirror owns editing inside code blocks. Only the code-block toggle
    // remains meaningful there; it converts the selected code block back.
    if (target.closest(".cm-content, .code-block-editor")) return action !== "code-block";
    return !!target.closest("[contenteditable='false']");
}

export function mountEditorShortcuts({
    view, page = view?.dom?.ownerDocument, win = page?.defaultView,
    handlers = {}, mac = isMacPlatform(win), panel = null,
} = {}) {
    if (!view?.dom || !page?.addEventListener) return {mac, dispose() {}};
    const previous = mountedListeners.get(page);
    if (previous) previous();

    const listener = event => {
        if (event.defaultPrevented || composing(event)) return;
        const action = matchShortcut(event, {mac});
        if (!action || action === "undo" || action === "redo") return;
        const target = event.target;
        if (action === "ai") {
            const handler = handlers.ai;
            if (typeof handler !== "function") return;
            const inEditor = target === view.dom || !!view.dom.contains?.(target);
            const inPanel = !!panel?.contains?.(target);
            if (!inEditor && !inPanel) return;
            event.preventDefault?.();
            event.stopPropagation?.();
            if (event.repeat) return;
            handler();
            return;
        }
        if (!EDITOR_ACTIONS.has(action)) return;
        const handler = handlers[action];
        if (typeof handler !== "function") return;
        if (target !== view.dom && !view.dom.contains?.(target)) return;
        if (view.editable === false || blockedEditorTarget(target, action) || view.composing) return;
        event.preventDefault?.();
        event.stopPropagation?.();
        if (event.repeat) return;
        handler(action);
    };

    // Capture phase: ProseMirror's own keydown capture consumes some
    // Mod+letter chords (for example Mod-B/Mod-I) before they bubble.
    page.addEventListener("keydown", listener, true);
    const dispose = () => page.removeEventListener?.("keydown", listener, true);
    mountedListeners.set(page, dispose);
    return {mac, dispose};
}
