// Local-only conversation history. Saved articles and drafts keep bounded
// history in localStorage; unsaved editors use a tab-local in-memory scope.
export const HISTORY_PREFIX = "markletto.ai.history.v1:";
export const HISTORY_LIMIT = 40;

let idCounter = 0;

function createId() {
    const random = globalThis.crypto?.randomUUID?.();
    if (random) return random;
    idCounter += 1;
    return `${Date.now().toString(36)}-${idCounter.toString(36)}-${Math.random().toString(36).slice(2)}`;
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
