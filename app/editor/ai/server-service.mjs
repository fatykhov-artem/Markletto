import {ensureAuthorSession} from "../author-session.mjs";
import {operationMessages} from "./context.mjs";

const notice = "ИИ обрабатывает текст на сервере. Данные могут передаваться внешнему AI-провайдеру." +
    "\n\nБудут отправлены запрос, заголовок, выделенный текст и история этого диалога. Продолжить?";

function failure(code) {
    return Object.assign(new Error("AI request failed"), {code});
}

export function createServerService(win, name) {
    const state = {server: true, active: name, ready: true};
    let approved = false;
    let controller = null;
    return {
        state,
        get busy() { return !!controller; },
        subscribe(listener) { listener(state); return () => {}; },
        // Called on every keystroke. Only the server knows the actual limits.
        budget() { return {issue: null}; },
        cancel() {
            if (!controller) return false;
            controller.abort();
            return true;
        },
        async generateOperation(operation) {
            if (controller) throw failure("rate");
            if (!approved && !win.confirm(notice)) throw failure("cancelled");
            approved = true;
            controller = new AbortController();
            const {signal} = controller;
            try {
                await ensureAuthorSession(win, signal);
                signal.throwIfAborted();
                const response = await win.fetch("/ai/generate", {
                    method: "POST", mode: "same-origin", redirect: "error", credentials: "same-origin",
                    headers: {"Content-Type": "application/json", "X-Markletto-Intent": "author-write"},
                    body: JSON.stringify({messages: operationMessages(operation)}), signal,
                });
                const data = await response.json();
                signal.throwIfAborted();
                if (!response.ok) throw failure(data.detail);
                if (typeof data.content !== "string") throw failure("unavailable");
                return data.content;
            } catch (error) {
                if (signal.aborted) throw failure("cancelled");
                throw error;
            } finally {
                controller = null;
            }
        },
    };
}
