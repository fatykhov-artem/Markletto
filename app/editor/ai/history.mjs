// Local-only conversation history. Bounded history lives only in this tab's
// sessionStorage, namespaced with a per-tab token kept in window.name so a new
// tab opened through window.opener does not inherit the conversation. Unsaved
// editors use a tab-local in-memory scope. Legacy localStorage history keys
// are removed once on startup without touching other browser data.
export const HISTORY_PREFIX = "markletto.ai.history.v1:";
export const HISTORY_LIMIT = 40;
export const TAB_NAME_PREFIX = "markletto-tab:";
export const TAB_STORAGE_PREFIX = "markletto.tab.";

let idCounter = 0;

function createId() {
    const random = globalThis.crypto?.randomUUID?.();
    if (random) return random;
    const bytes = new Uint8Array(16);
    if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(bytes);
    else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
    idCounter += 1;
    return `${Date.now().toString(36)}-${idCounter.toString(36)}-${[...bytes].map(b => b.toString(16).padStart(2, "0")).join("")}`;
}

export function tabToken(win) {
    const existing = typeof win?.name === "string" ? win.name : "";
    if (existing.startsWith(TAB_NAME_PREFIX) && existing.length > TAB_NAME_PREFIX.length) {
        return existing.slice(TAB_NAME_PREFIX.length);
    }
    const token = createId();
    try { win.name = TAB_NAME_PREFIX + token; } catch { /* window.name may be restricted. */ }
    return token;
}

export function tabSessionStorage(win, token = tabToken(win)) {
    let raw;
    try { raw = win?.sessionStorage; } catch { return null; }
    if (!raw) return null;
    return {
        getItem(key) {
            const value = raw.getItem(key);
            if (typeof value !== "string") return value;
            try {
                const parsed = JSON.parse(value);
                if (parsed && typeof parsed === "object" && typeof parsed.tab === "string" && parsed.tab !== token) {
                    return null;
                }
            } catch { /* Non-JSON values are handled by the caller. */ }
            return value;
        },
        setItem(key, value) {
            let stored = String(value);
            try {
                const parsed = JSON.parse(stored);
                if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
                    stored = JSON.stringify({...parsed, tab: token});
                }
            } catch { /* Store raw value when it is not JSON. */ }
            raw.setItem(key, stored);
        },
        removeItem(key) { raw.removeItem(key); },
    };
}

export function purgeLegacyHistory(storage) {
    if (!storage?.removeItem) return 0;
    let removed = 0;
    try {
        const keys = [];
        for (let index = 0; index < (storage.length || 0); index += 1) {
            const key = storage.key?.(index);
            if (typeof key === "string" && key.startsWith(HISTORY_PREFIX)) keys.push(key);
        }
        for (const key of keys) {
            try {
                storage.removeItem(key);
                removed += 1;
            } catch { /* Keep clearing other known keys. */ }
        }
    } catch { /* Storage access can be blocked. */ }
    return removed;
}

export function historyScope(form) {
    const scope = form?.dataset?.aiScope;
    if (typeof scope === "string" && scope.trim()) return scope.trim();
    const articlePath = form?.dataset?.articlePath;
    if (typeof articlePath === "string" && articlePath.trim()) return `article:${articlePath.trim()}`;
    const action = typeof form?.getAttribute === "function" ? form.getAttribute("action") || "" : "";
    const draft = /\/drafts\/([^/]+)\/publish(?:\?|$)/.exec(action);
    if (draft) return `draft:${draft[1]}`;
    return "new";
}

export function historyKey(scope) {
    return `${HISTORY_PREFIX}${scope || "new"}`;
}

export function isEphemeralScope(scope) {
    return !scope || scope === "new" || scope.startsWith("new:");
}

export function ephemeralScope(prefix = "new") {
    return `${prefix}:${createId()}`;
}

export function normalizeHistory(history) {
    if (!Array.isArray(history)) return [];
    const messages = [];
    for (const entry of history) {
        if (!entry || typeof entry !== "object") continue;
        const role = entry.role === "user" || entry.role === "assistant" ? entry.role : null;
        if (!role) continue;
        const text = typeof entry.text === "string" ? entry.text : typeof entry.content === "string" ? entry.content : "";
        if (!text) continue;
        const message = {role, text};
        if (typeof entry.id === "string" && entry.id.trim()) message.id = entry.id.trim();
        if (typeof entry.inserted === "boolean") message.inserted = entry.inserted;
        if (typeof entry.context === "string" && entry.context) message.context = entry.context;
        messages.push(message);
    }
    return messages;
}

function withIds(history) {
    return normalizeHistory(history).map(entry => entry.id ? entry : {id: createId(), ...entry});
}

function limitHistory(history) {
    return history.length > HISTORY_LIMIT ? history.slice(-HISTORY_LIMIT) : history;
}

function mergeHistory(first, second) {
    const seen = new Set();
    const merged = [];
    for (const entry of [...first, ...second]) {
        if (seen.has(entry.id)) continue;
        seen.add(entry.id);
        merged.push(entry);
    }
    return limitHistory(merged);
}

export function createHistoryStore(storage, scope, {persistent = !isEphemeralScope(scope)} = {}) {
    const key = historyKey(scope);
    let memory = [];
    let fallback = [];
    let dirty = false;
    let lastSaved = true;

    function read() {
        if (!persistent) return withIds(memory);
        if (dirty) return withIds(fallback);
        try {
            const raw = storage?.getItem?.(key);
            if (!raw) return [];
            const parsed = JSON.parse(raw);
            return limitHistory(withIds(Array.isArray(parsed) ? parsed : parsed?.messages));
        } catch {
            // Corrupt or unavailable storage behaves like an empty history.
            return [];
        }
    }

    function write(messages) {
        const clean = limitHistory(withIds(messages));
        memory = clean;
        if (!persistent) {
            lastSaved = true;
            return clean;
        }
        try {
            if (!clean.length) storage?.removeItem?.(key);
            else storage?.setItem?.(key, JSON.stringify({version: 2, messages: clean}));
            fallback = [];
            dirty = false;
            lastSaved = true;
        } catch {
            // Quota or security errors must not affect the editor; keep the
            // current conversation in memory and report persistence failure.
            fallback = clean;
            dirty = true;
            lastSaved = false;
        }
        return clean;
    }

    function load() {
        return read();
    }

    function save(messages) {
        return write(messages);
    }

    function append(entries) {
        return write(mergeHistory(read(), withIds(entries)));
    }

    function clear() {
        memory = [];
        fallback = [];
        if (!persistent) {
            lastSaved = true;
            return [];
        }
        try {
            storage?.removeItem?.(key);
            dirty = false;
            lastSaved = true;
        } catch {
            dirty = true;
            lastSaved = false;
        }
        return [];
    }

    return {
        key: persistent ? key : null,
        get persistent() { return persistent; },
        get lastSaved() { return lastSaved; },
        load, save, append, clear,
    };
}

// Move the current conversation to the article scope after publishing. Only
// the conversation of the publishing editor is migrated; saved source history
// is cleared once the target has been written successfully.
export function migrateHistory(storage, fromScope, toScope, messages = []) {
    const current = limitHistory(withIds(messages));
    if (!fromScope || !toScope || fromScope === toScope) return current;
    const target = createHistoryStore(storage, toScope, {persistent: !isEphemeralScope(toScope)});
    const existing = target.load();
    const saved = target.save(mergeHistory(existing, current));
    const written = target.persistent ? target.lastSaved && JSON.stringify(target.load()) === JSON.stringify(saved) : true;
    if (written && !isEphemeralScope(fromScope)) {
        createHistoryStore(storage, fromScope, {persistent: true}).clear();
    }
    return saved;
}
