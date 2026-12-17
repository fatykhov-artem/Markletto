import {contextHistory, operationMessages, planContext, SYSTEM_PROMPT, trimOldestHistory} from "./context.mjs";

const emptyThinking = "<think>\n\n</think>\n\n";
export const thinkingOptions = model => model.thinking === "qwen" ? {enable_thinking: false} : undefined;

// Pinned WebLLM 0.2.89 text-only adapter. Its conversation template is
// evaluated on a disposable facade; never run prefill or mutate live KV here.
export function measureContext(engine, model, operation) {
    const [, pipeline, config] = engine.getLLMStates("Markletto context", model.id);
    const fixed = pipeline.contextWindowSize;
    const sliding = pipeline.slidingWindowSize;
    const window = fixed > 0 && sliding === -1 ? fixed : fixed === -1 && sliding > 0 ? sliding : 0;
    if (!Number.isSafeInteger(window) || window <= 0) throw new Error("Unknown WebLLM context window.");
    const tokenizer = pipeline.getTokenizer();
    const configTemplate = pipeline.getConversationObject().config.system_template;
    const extra_body = thinkingOptions(model);

    function build(op) {
        const messages = operationMessages(op);
        // A template without a system placeholder must get the same text once,
        // before the user instruction rather than in a silently ignored role.
        if (!configTemplate?.includes("{system_message}")) {
            const rest = messages.slice(1);
            const firstUser = rest.findIndex(message => message.role === "user");
            if (firstUser === -1) return [{role: "user", content: SYSTEM_PROMPT}];
            const content = `${SYSTEM_PROMPT}\n\n${rest[firstUser].content}`;
            return [
                ...rest.slice(0, firstUser),
                {role: "user", content},
                ...rest.slice(firstUser + 1),
            ];
        }
        return messages;
    }

    function prefillCount(messages) {
        let conv;
        const facade = {
            getConversationObject: () => pipeline.getConversationObject(),
            getFinishReason: () => null,
            resetChat() {},
            setConversation(value) { conv = value; },
        };
        const {inputStr, lastMsgRole, inputRoleStr} = engine.preparePrefillInput(
            {messages}, facade, config, false,
        );
        conv.appendMessage(lastMsgRole, inputStr, inputRoleStr);
        if (extra_body?.enable_thinking === false) conv.appendEmptyThinkingReplyHeader("assistant", emptyThinking);
        else conv.appendReplyHeader("assistant");
        const segments = model.packageManifest ? conv.getArtifactPromptSegments() : conv.getPromptArray(config);
        if (!segments.every(segment => typeof segment === "string")) throw new Error("Unexpected non-text prompt.");
        return segments.reduce((n, segment) => n + tokenizer.encode(segment).length,
            conv.config.system_prefix_token_ids?.length ?? 0);
    }

    const coreMessages = build({...operation, history: [], title: ""});
    const coreTotal = prefillCount(coreMessages);
    const baseline = operation.instruction === "" ? coreTotal :
        prefillCount(build({...operation, history: [], title: "", instruction: ""}));
    const selected = operation.mode === "edit" ? tokenizer.encode(operation.selection).length : 0;
    let budget = planContext(window, operation, {baseline, total: coreTotal, selected});
    let messages = coreMessages;
    let total = coreTotal;
    let historyCount = 0;
    let titleIncluded = false;

    if (!budget.issue) {
        const free = Math.max(0, budget.limit - budget.used);
        let history = contextHistory(operation.history);
        while (history.length && history[0].role !== "user") history.shift();
        const suffixes = [];
        for (let current = history; current.length; current = trimOldestHistory(current)) {
            suffixes.push(current);
        }
        let best = -1;
        let bestMessages = null;
        let bestTotal = coreTotal;
        let low = 0;
        let high = suffixes.length - 1;
        while (low <= high) {
            const middle = (low + high) >> 1;
            const candidate = build({...operation, history: suffixes[middle], title: ""});
            const measured = prefillCount(candidate);
            if (measured - coreTotal <= free) {
                best = middle;
                bestMessages = candidate;
                bestTotal = measured;
                high = middle - 1;
            } else {
                low = middle + 1;
            }
        }
        if (best >= 0) {
            history = suffixes[best];
            messages = bestMessages;
            total = bestTotal;
            historyCount = history.length;
        } else {
            history = [];
        }
        const title = operation.mode === "generate" && typeof operation.title === "string" ?
            operation.title.trim() : "";
        if (title) {
            const candidate = build({...operation, history, title});
            const measured = prefillCount(candidate);
            if (measured - coreTotal <= free) {
                messages = candidate;
                total = measured;
                titleIncluded = true;
            }
        }
        budget = planContext(window, operation, {baseline, total, selected});
    }

    return {
        messages, extra_body, budget: {
            ...budget, systemTokens: tokenizer.encode(SYSTEM_PROMPT).length,
            baseline, selected, sliding: fixed === -1, historyCount, titleIncluded,
        },
        // WebLLM 0.2.89 counts this prefilled header against max_tokens even
        // though it is already included in the counted input, not new output.
        prefix: extra_body?.enable_thinking === false ? tokenizer.encode(emptyThinking).length : 0,
    };
}
