export async function ensureAuthorSession(win, signal) {
    const fetchFn = typeof win.fetch === "function" ? win.fetch.bind(win) : globalThis.fetch;
    let response;
    try {
        response = await fetchFn("/author", {
            method: "POST", mode: "same-origin", redirect: "error", credentials: "same-origin",
            headers: {"X-Markletto-Intent": "author-write"},
            signal,
        });
    } catch { /* Report only the session failure, not network details. */ }
    if (response?.status !== 204) {
        throw Object.assign(new Error("session"), {code: "session", status: response?.status});
    }
}
