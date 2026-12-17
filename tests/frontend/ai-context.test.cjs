const test = require("node:test");
const assert = require("node:assert/strict");

test("the budget scales with the loaded context and accounts for selection only in Edit", async () => {
    const {planContext} = await import("../../app/editor/ai/context.mjs");
    for (const window of [1024, 2048, 4096, 8192]) {
        const request = {mode: "edit", selection: "text", instruction: "edit"};
        const short = planContext(window, request, {baseline: 170, total: 180, selected: 4});
        const long = planContext(window, request, {baseline: 490, total: 500, selected: 324});
        const generated = planContext(window, {...request, mode: "generate"}, {baseline: 166, total: 176, selected: 0});
        assert.ok(short.limit > long.limit);
        assert.ok(long.output > short.output);
        assert.ok(generated.output > short.output);
        assert.ok(short.total + short.output < window);
        assert.equal(short.used, 10);
    }
});

test("the pinned adapter counts segmented template tokens and avoids a duplicate system override", async () => {
    const [{measureContext}, {SYSTEM_PROMPT}] = await Promise.all([
        import("../../app/editor/ai/webllm-context.mjs"), import("../../app/editor/ai/context.mjs"),
    ]);
    const tokenizer = {encode: text => [...text]};
    const liveConfig = {system_template: "ignored", system_prefix_token_ids: [1, 2]};
    const pipeline = {
        contextWindowSize: -1, slidingWindowSize: 2048,
        getConversationObject: () => ({config: liveConfig}), getTokenizer: () => tokenizer,
    };
    const engine = {
        getLLMStates: () => ["fixture", pipeline, {}],
        preparePrefillInput({messages}, facade, _config, reuse) {
            assert.equal(reuse, false);
            assert.equal(messages.length, 1);
            const segments = [];
            facade.setConversation({
                config: liveConfig,
                appendMessage: (_, text) => segments.push(text),
                appendEmptyThinkingReplyHeader: (_, prefix) => segments.push(prefix),
                getArtifactPromptSegments: () => ["begin", ...segments],
            });
            return {inputStr: messages[0].content, lastMsgRole: "user"};
        },
    };
    const result = measureContext(engine, {id: "fixture", thinking: "qwen", packageManifest: "fixture"}, {
        mode: "generate", instruction: "你好",
    });
    assert.equal(result.messages[0].content.split(SYSTEM_PROMPT).length, 2);
    assert.equal(result.budget.total, result.messages[0].content.length + result.prefix + 7);
    assert.equal(result.budget.used, 2);
    assert.equal(result.budget.sliding, true);
    assert.equal(result.budget.window, 2048);
});

test("context errors distinguish selections from instructions; only valid message history is formatted", async () => {
    const {planContext, operationMessages, SYSTEM_PROMPT} = await import("../../app/editor/ai/context.mjs");
    const edit = {mode: "edit", selection: "**old**", instruction: "Fix it", article: "SECRET", history: ["SECRET"]};
    assert.deepEqual(operationMessages(edit), [
        {role: "system", content: SYSTEM_PROMPT},
        {role: "user", content: "Instruction: Fix it\n\nSelected text:\n**old**"},
    ]);
    assert.deepEqual(operationMessages({...edit, mode: "generate"})[1], {role: "user", content: "Create new content: Fix it"});
    const withHistory = operationMessages({
        ...edit, history: [{role: "user", text: "Earlier ask"}, {role: "assistant", text: "Earlier answer"}],
    });
    assert.deepEqual(withHistory.slice(1).map(message => [message.role, message.content]), [
        ["user", "Earlier ask"], ["assistant", "Earlier answer"],
        ["user", "Instruction: Fix it\n\nSelected text:\n**old**"],
    ]);
    assert.ok(!withHistory.some(message => message.content.includes("SECRET")));
    assert.equal(planContext(1024, edit, {baseline: 1020, total: 1025, selected: 900}).issue, "selection");
    assert.equal(planContext(1024, edit, {baseline: 170, total: 1010, selected: 4}).issue, "instruction");
});
