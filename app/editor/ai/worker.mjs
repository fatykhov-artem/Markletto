import {MLCEngine, prebuiltAppConfig} from "@mlc-ai/web-llm";
import {models} from "./catalog.mjs";
import {evictRejectedArtifact, hasCachedModel} from "./model-cache.mjs";

const appConfig = {
    cacheBackend: "cache",
    model_list: models.map(model => ({
        ...prebuiltAppConfig.model_list.find(item => item.model_id === model.id),
        model_id: model.id, model: model.base, model_lib: model.library, integrity: model.integrity,
    })),
};
let active = null;
let busy = false;
class LocalEngine extends MLCEngine {
    async unload() {
        // WebLLM 0.2.89 calls unload() itself when the device is lost.
        // Requested unloads clear `active` before calling this method.
        if (active) {
            active = null;
            self.postMessage({type: "fatal", value: "gpu"});
        }
        await super.unload();
    }
}
const engine = new LocalEngine({appConfig, logLevel: "WARN"});

self.addEventListener("message", async ({data}) => {
    const {id, type, args} = data;
    const send = (type, value) => self.postMessage({id, type, value});
    if (busy) {
        send("error");
        return;
    }
    busy = true;
    let value;
    let success = false;
    try {
        if (type === "load") {
            const [model] = args;
            if (active || !models.some(item => item.id === model)) throw new Error("Invalid model selection.");
            // TVM 0.28.0-dev2 reports cache preparation progress, then resets
            // it when loading the prepared tensors onto WebGPU.
            const cached = await hasCachedModel(self.caches, model).catch(() => false);
            send("progress", {phase: cached ? "initializing" : "downloading"});
            engine.setInitProgressCallback(({progress, text}) => {
                if (text.startsWith("Fetching param cache[")) {
                    send("progress", {phase: "downloading", progress});
                } else if (text.startsWith("Loading model from cache[") || text.startsWith("Finish loading on ")) {
                    send("progress", {phase: "initializing"});
                }
            });
            await engine.reload(model);
            active = model;
        } else if (type === "unload") {
            active = null;
            await engine.unload();
        } else if (type === "generate" && active) {
            const [messages, options] = args;
            const result = await engine.chat.completions.create({
                model: active, messages,
                max_tokens: options.max_tokens ?? 256,
                temperature: options.temperature ?? 0,
                stream: false,
            });
            const choice = result.choices[0];
            value = options.requireComplete && choice?.finish_reason !== "stop" ? "" :
                choice?.message.content ?? "";
        } else {
            throw new Error("Unsupported worker operation.");
        }
        success = true;
    } catch (error) {
        // Detailed errors contain artifact URLs; expose only a category to UI.
        if (type === "load" && error?.name === "IntegrityError") {
            const removed = await evictRejectedArtifact(self.caches, args[0], error.url).catch(() => false);
            value = removed ? "integrity" : "worker";
        } else if (/devicelost|outofmemory|insufficient memory|devicelimit/i.test(error?.name + " " + error?.message)) {
            value = "gpu";
        }
    } finally {
        busy = false;
        send(success ? "result" : "error", value);
    }
});
