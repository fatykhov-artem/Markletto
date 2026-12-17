import {operationMessages, planContext, SYSTEM_PROMPT} from "./context.mjs";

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
            return [{role: "user", content: `${SYSTEM_PROMPT}\n\n${messages[1].content}`}];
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

    const messages = build(operation);
    const total = prefillCount(messages);
    const baseline = operation.instruction === "" ? total : prefillCount(build({...operation, instruction: ""}));
    const selected = operation.mode === "edit" ? tokenizer.encode(operation.selection).length : 0;
    const budget = planContext(window, operation, {baseline, total, selected});
    return {
        messages, extra_body, budget: {
            ...budget, systemTokens: tokenizer.encode(SYSTEM_PROMPT).length,
            baseline, selected, sliding: fixed === -1,
        },
        // WebLLM 0.2.89 counts this prefilled header against max_tokens even
        // though it is already included in the counted input, not new output.
        prefix: extra_body?.enable_thinking === false ? tokenizer.encode(emptyThinking).length : 0,
    };
}
