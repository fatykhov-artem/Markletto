import {MLCEngine, prebuiltAppConfig} from "@mlc-ai/web-llm";
import {models} from "./catalog.mjs";
import {evictRejectedArtifact, hasCachedModel} from "./model-cache.mjs";
import {finalModelText} from "./model-answer.mjs";
import {measureContext, thinkingOptions} from "./webllm-context.mjs";

const appConfig = {
    cacheBackend: "cache",
    model_list: models.map(model => {
        const upstream = prebuiltAppConfig.model_list.find(item => item.model_id === model.id);
        if (!upstream) throw new Error(`Missing release record for ${model.id}`);
        return {...upstream, model: model.base, model_lib: model.library, integrity: model.integrity};
    }),
};
let active = null;
let busy = false;
let cancelled = false;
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
    // An interrupt must reach a running generation, so it bypasses the busy queue.
    if (type === "interrupt") {
        cancelled = true;
        try {
            await engine.interruptGenerate();
            send("result");
        } catch {
            send("error");
        }
        return;
    }
    if (busy) {
        send("error");
        return;
    }
    busy = true;
    cancelled = false;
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
            active = models.find(item => item.id === model);
        } else if (type === "unload") {
            active = null;
            await engine.unload();
        } else if ((type === "budget" || type === "operation") && active) {
            const [operation] = args;
            let measured;
            try {
                measured = measureContext(engine, active, operation);
            } catch {
                value = "context-unavailable";
                return;
            }
            if (type === "budget") value = measured.budget;
            else {
                if (measured.budget.issue) {
                    value = measured.budget.issue;
                    return;
                }
                const result = await engine.chat.completions.create({
                    model: active.id, messages: measured.messages, extra_body: measured.extra_body,
                    max_tokens: measured.budget.output + measured.prefix, temperature: 0, stream: false,
                });
                const choice = result.choices[0];
                if (cancelled || choice?.finish_reason === "abort") {
                    value = "cancelled";
                    return;
                }
                if (choice?.finish_reason !== "stop") {
                    value = choice?.finish_reason === "length" ? "length" : "worker";
                    return;
                }
                value = finalModelText(choice.message.content, active.thinking);
            }
        } else if (type === "generate" && active) {
            const [messages, options] = args;
            const result = await engine.chat.completions.create({
                model: active.id, messages,
                max_tokens: options.max_tokens ?? 256,
                temperature: options.temperature ?? 0,
                extra_body: thinkingOptions(active),
                stream: false,
            });
            const choice = result.choices[0];
            if (cancelled || choice?.finish_reason === "abort") {
                value = "cancelled";
                return;
            }
            value = options.requireComplete && choice?.finish_reason !== "stop" ? "" :
                finalModelText(choice?.message.content, active.thinking);
        } else {
            throw new Error("Unsupported worker operation.");
        }
        success = true;
    } catch (error) {
        // Detailed errors contain artifact URLs; expose only a category to UI.
        if (cancelled && type !== "load") {
            value = "cancelled";
        } else if (type === "load" && error?.name === "IntegrityError") {
            const removed = await evictRejectedArtifact(self.caches, args[0], error.url).catch(() => false);
            value = removed ? "integrity" : "worker";
        } else if (error?.name === "ContextWindowSizeExceededError") {
            value = "overflow";
        } else if (error?.name === "QuotaExceededError") {
            value = "storage";
        } else if (/devicelost|outofmemory|insufficient memory|devicelimit/i.test(error?.name + " " + error?.message)) {
            value = "gpu";
        }
    } finally {
        busy = false;
        send(success ? "result" : "error", value);
    }
});
