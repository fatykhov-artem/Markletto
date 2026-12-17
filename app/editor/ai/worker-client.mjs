const INACTIVITY_MS = 5 * 60 * 1000;

function workerError(code) {
    return Object.assign(new Error("The model worker could not complete its operation."), {code});
}

export function connectWorker(worker, onFatal = () => {}, inactivityMs = INACTIVITY_MS) {
    let id = 0;
    let failure = null;
    const pending = new Map();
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
            request.timer = waitForWorker();
            request.progress?.(data.value);
            return;
        }
        pending.delete(data.id);
        if (data.type === "result") request.resolve(data.value);
        else request.reject(workerError(data.value));
    });
    const waitForWorker = () => setTimeout(
        () => fail(new Error("The model worker timed out.")), inactivityMs,
    );
    function call(type, args = [], progress) {
        if (failure) return Promise.reject(failure);
        return new Promise((resolve, reject) => {
            const key = ++id;
            const timer = waitForWorker();
            pending.set(key, {resolve, reject, progress, timer});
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
