const INACTIVITY_MS = 5 * 60 * 1000;
// WebLLM 0.2.89 only reports download progress after a whole shard finishes,
// and large models use shards that can take much longer than one operation.
const LOAD_INACTIVITY_MS = 30 * 60 * 1000;

function workerError(code, details) {
    return Object.assign(new Error("The model worker could not complete its operation."), {code, details});
}

function timeoutError(type) {
    if (type === "load") {
        return Object.assign(new Error("The model download stalled (worker timed out)."), {code: "stalled"});
    }
    return Object.assign(new Error("The model worker timed out."), {code: "worker"});
}

export function connectWorker(worker, onFatal = () => {}, inactivityMs = INACTIVITY_MS, options = {}) {
    let id = 0;
    let failure = null;
    const pending = new Map();
    const loadInactivityMs = options.loadInactivityMs ??
        (inactivityMs === INACTIVITY_MS ? LOAD_INACTIVITY_MS : inactivityMs);
    function close(error = new Error("The model worker stopped.")) {
        if (failure) return;
        failure = error;
        worker.terminate();
        for (const {reject, timer} of pending.values()) {
            clearTimeout(timer);
            reject(error);
        }
        pending.clear();
    }
    function fail(error) {
        if (failure) return;
        close(error);
        onFatal(error);
    }
    worker.addEventListener("error", event => {
        event.preventDefault();
        fail(workerError("worker"));
    });
    worker.addEventListener("messageerror", () => fail(workerError("worker")));
    worker.addEventListener("message", ({data}) => {
        if (data.type === "fatal") {
            fail(workerError(data.value));
            return;
        }
        const request = pending.get(data.id);
        if (!request) return;
        clearTimeout(request.timer);
        if (data.type === "progress") {
            request.timer = waitForWorker(request.type);
            request.progress?.(data.value);
            return;
        }
        pending.delete(data.id);
        if (data.type === "result") request.resolve(data.value);
        else request.reject(workerError(data.value, data.meta));
    });
    const waitForWorker = type => setTimeout(
        () => fail(timeoutError(type)),
        type === "load" ? loadInactivityMs : inactivityMs,
    );
    function call(type, args = [], progress) {
        if (failure) return Promise.reject(failure);
        return new Promise((resolve, reject) => {
            const key = ++id;
            const timer = waitForWorker(type);
            pending.set(key, {resolve, reject, progress, timer, type});
            try { worker.postMessage({id: key, type, args}); } catch (error) {
                clearTimeout(timer);
                pending.delete(key);
                reject(error);
            }
        });
    }
    return {
        load: (id, progress) => call("load", [id], progress),
        unload: () => call("unload"),
        budget: operation => call("budget", [operation]),
        operation: operation => call("operation", [operation]),
        interrupt: () => call("interrupt"),
        deleteModel: id => call("deleteModel", [id]),
        close,
    };
}
