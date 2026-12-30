const test = require("node:test");
const assert = require("node:assert/strict");

test("server AI requires consent before any transfer, reuses context, and aborts", async () => {
    const {createServerService} = await import("../../app/editor/ai/server-service.mjs");
    const calls = [];
    let confirmed = false, prompts = 0;
    const service = createServerService({
        confirm(text) {
            assert.match(text, /ИИ обрабатывает текст на сервере/);
            prompts++;
            return confirmed;
        },
        async fetch(url, options) {
            calls.push(url);
            if (url === "/author") return {status: 204};
            assert.equal(options.headers["X-Markletto-Intent"], "author-write");
            const body = JSON.parse(options.body);
            assert.deepEqual(Object.keys(body), ["messages"]);
            assert.equal(body.messages[1].content, "previous");
            assert.match(body.messages.at(-1).content, /Selected text:\nprivate/);
            return {ok: true, json: async () => ({content: "done"})};
        },
    }, "Owner model");
    const input = {mode: "edit", instruction: "rewrite", selection: "private",
        history: [{role: "user", text: "previous"}]};
    assert.equal(service.state.active, "Owner model");
    await service.budget(input);
    assert.equal(prompts, 0);
    await assert.rejects(service.generateOperation(input), {code: "cancelled"});
    assert.equal(calls.length, 0);
    confirmed = true;
    assert.equal(await service.generateOperation(input), "done");
    assert.deepEqual(calls, ["/author", "/ai/generate"]);
    const next = service.generateOperation(input);
    assert.ok(service.cancel());
    await assert.rejects(next, {code: "cancelled"});
    assert.equal(prompts, 2);
    assert.equal(service.busy, false);
});
