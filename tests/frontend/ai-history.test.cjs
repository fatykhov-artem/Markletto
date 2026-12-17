const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const test = require("node:test");

function memoryStorage(initial = {}) {
    const values = new Map(Object.entries(initial));
    return {
        values,
        getItem(key) { return values.has(key) ? values.get(key) : null; },
        setItem(key, value) { values.set(key, String(value)); },
        removeItem(key) { values.delete(key); },
    };
}

function withoutIds(messages) {
    return messages.map(({id, ...message}) => message);
}

function createEngine({window}) {
    const tokenizer = {encode: text => [...String(text)]};
    const config = {system_template: "{system_message}"};
    const pipeline = {
        contextWindowSize: window, slidingWindowSize: -1,
        getConversationObject: () => ({config}),
        getTokenizer: () => tokenizer,
    };
    return {
        getLLMStates: () => ["fixture", pipeline, {}],
        preparePrefillInput({messages}, facade) {
            const last = messages[messages.length - 1];
            const items = messages.slice(0, -1).map(message => `${message.role}:${message.content}`);
            facade.resetChat();
            facade.setConversation({
                config: {system_prefix_token_ids: []},
                appendMessage(role, text) { items.push(`${role}:${text}`); },
                appendReplyHeader() { items.push("<assistant>"); },
                appendEmptyThinkingReplyHeader() { items.push("<think>"); },
                getPromptArray() { return items; },
                getArtifactPromptSegments() { return items; },
            });
            return {
                inputStr: last.content,
                lastMsgRole: last.role === "assistant" ? "assistant" : "user",
                inputRoleStr: undefined,
            };
        },
    };
}

test("history is stored per article/draft scope and clear only removes its own key", async () => {
    const [{createHistoryStore, historyKey, historyScope}, {HISTORY_PREFIX}] = await Promise.all([
        import("../../app/editor/ai/history.mjs"), import("../../app/editor/ai/history.mjs"),
    ]);
    const storage = memoryStorage({
        "markletto.ai.model": "model-a",
        "markletto.editor.theme": "dark",
    });
    const first = createHistoryStore(storage, "draft-one");
    const second = createHistoryStore(storage, "draft-two");
    const saved = first.save([
        {role: "user", text: "Make it shorter", context: "Long sentence"},
        {role: "assistant", text: "Short sentence", inserted: true},
    ]);
    second.save([{role: "user", text: "Another article"}]);
    assert.equal(first.key, historyKey("draft-one"));
    assert.ok(first.key.startsWith(HISTORY_PREFIX));
    assert.deepEqual(withoutIds(saved), [
        {role: "user", text: "Make it shorter", context: "Long sentence"},
        {role: "assistant", text: "Short sentence", inserted: true},
    ]);
    assert.deepEqual(withoutIds(first.load()), withoutIds(saved));
    assert.deepEqual(withoutIds(second.load()), [{role: "user", text: "Another article"}]);
    first.clear();
    assert.deepEqual(first.load(), []);
    assert.deepEqual(withoutIds(second.load()), [{role: "user", text: "Another article"}]);
    assert.equal(storage.getItem("markletto.ai.model"), "model-a");
    assert.equal(storage.getItem("markletto.editor.theme"), "dark");
    assert.equal(storage.values.size, 3);

    assert.equal(historyScope({dataset: {aiScope: "draft-abc"}}), "draft-abc");
    assert.equal(historyScope({dataset: {articlePath: "/articles/1"}}), "article:/articles/1");
    assert.equal(historyScope({getAttribute: () => "/drafts/xyz/publish"}), "draft:xyz");
    assert.equal(historyScope(null), "new");
});

test("unsaved editors use isolated in-memory scopes and do not touch shared storage", async () => {
    const {createHistoryStore, ephemeralScope, isEphemeralScope} =
        await import("../../app/editor/ai/history.mjs");
    const storage = memoryStorage();
    const firstScope = ephemeralScope("new");
    const secondScope = ephemeralScope("new");
    assert.notEqual(firstScope, secondScope);
    assert.ok(isEphemeralScope("new") && isEphemeralScope(firstScope));
    assert.equal(isEphemeralScope("article:/articles/1"), false);
    const first = createHistoryStore(storage, firstScope, {persistent: false});
    const second = createHistoryStore(storage, secondScope, {persistent: false});
    first.append([{role: "user", text: "First tab"}, {role: "assistant", text: "Answer", inserted: true}]);
    assert.equal(storage.values.size, 0);
    assert.equal(first.key, null);
    assert.equal(first.load().length, 2);
    assert.equal(second.load().length, 0);
    second.append([{role: "user", text: "Second tab"}]);
    assert.equal(first.load().length, 2);
    assert.equal(second.load().length, 1);
});

test("article tabs merge appended exchanges and bound stored history", async () => {
    const [{createHistoryStore, HISTORY_LIMIT}] = await Promise.all([
        import("../../app/editor/ai/history.mjs"),
    ]);
    const storage = memoryStorage();
    const scope = "article:/articles/shared";
    const first = createHistoryStore(storage, scope);
    const second = createHistoryStore(storage, scope);
    first.append([{role: "user", text: "Tab A"}, {role: "assistant", text: "Answer A", inserted: true}]);
    second.append([{role: "user", text: "Tab B"}, {role: "assistant", text: "Answer B", inserted: true}]);
    const loaded = first.load();
    assert.deepEqual(withoutIds(loaded).map(entry => entry.text), ["Tab A", "Answer A", "Tab B", "Answer B"]);

    for (let index = 0; index < HISTORY_LIMIT; index++) {
        first.append([{role: "user", text: `Question ${index}`}, {role: "assistant", text: `Reply ${index}`}]);
    }
    const bounded = second.load();
    assert.equal(bounded.length, HISTORY_LIMIT);
    assert.equal(bounded.at(-1).text, `Reply ${HISTORY_LIMIT - 1}`);
});

test("article, draft and new scopes stay separate and publishing migrates only the current conversation", async () => {
    const {createHistoryStore, historyKey, migrateHistory, historyScope} = await import("../../app/editor/ai/history.mjs");
    const template = readFileSync(join(__dirname, "../../app/templates/index.html"), "utf8");
    assert.ok(template.includes(
        'data-ai-scope="{% if article_path %}article:{{ article_path }}{% elif draft %}draft:{{ draft.id }}{% else %}new{% endif %}"',
    ));
    const articleScope = historyScope({dataset: {aiScope: "article:/articles/public-id"}});
    const draftScope = historyScope({dataset: {aiScope: "draft:draft-id"}});
    const newScope = historyScope({dataset: {aiScope: "new"}});
    assert.equal(new Set([articleScope, draftScope, newScope]).size, 3);

    const storage = memoryStorage({"markletto.ai.model": "model-a"});
    const draft = createHistoryStore(storage, draftScope);
    draft.save([{role: "user", text: "Draft ask"}]);
    migrateHistory(storage, draftScope, articleScope, [
        {role: "user", text: "Published ask"},
        {role: "assistant", text: "Published answer", inserted: true},
    ]);
    assert.equal(storage.getItem(historyKey(draftScope)), null);
    assert.deepEqual(withoutIds(createHistoryStore(storage, articleScope).load()), [
        {role: "user", text: "Published ask"},
        {role: "assistant", text: "Published answer", inserted: true},
    ]);
    assert.equal(storage.getItem("markletto.ai.model"), "model-a");

    // An unsaved tab's in-memory conversation moves to the published article
    // without creating or reading the old shared "new" key.
    const ephemeral = "new:tab-1";
    storage.setItem(historyKey("new"), JSON.stringify({version: 1, messages: [{role: "user", text: "Old shared"}]}));
    migrateHistory(storage, ephemeral, "article:/articles/fresh", [
        {role: "user", text: "Fresh ask"},
    ]);
    assert.deepEqual(withoutIds(createHistoryStore(storage, "article:/articles/fresh").load()), [
        {role: "user", text: "Fresh ask"},
    ]);
    assert.deepEqual(JSON.parse(storage.getItem(historyKey("new"))).messages, [{role: "user", text: "Old shared"}]);

    const full = memoryStorage();
    const source = createHistoryStore(full, draftScope);
    source.save([{role: "user", text: "Keep me"}]);
    const failing = {
        getItem: key => full.getItem(key),
        setItem: () => { throw new Error("QuotaExceededError"); },
        removeItem: key => full.removeItem(key),
    };
    migrateHistory(failing, draftScope, "article:/articles/full", [{role: "user", text: "Keep me"}]);
    assert.deepEqual(withoutIds(source.load()), [{role: "user", text: "Keep me"}]);
});

test("corrupt or unavailable localStorage behaves like an empty history without breaking the editor", async () => {
    const {createHistoryStore} = await import("../../app/editor/ai/history.mjs");
    const corrupt = memoryStorage();
    const store = createHistoryStore(corrupt, "draft-corrupt");
    corrupt.setItem(store.key, "{not json");
    assert.deepEqual(store.load(), []);
    corrupt.setItem(store.key, JSON.stringify({messages: [{role: "tool", text: "bad"}, {role: "user", text: 4}]}));
    assert.deepEqual(store.load(), []);

    const blocked = {
        getItem() { throw new Error("blocked"); },
        setItem() { throw new Error("blocked"); },
        removeItem() { throw new Error("blocked"); },
    };
    const restricted = createHistoryStore(blocked, "draft-blocked");
    assert.deepEqual(restricted.load(), []);
    assert.deepEqual(withoutIds(restricted.save([{role: "user", text: "Keep working"}])),
        [{role: "user", text: "Keep working"}]);
    assert.equal(restricted.lastSaved, false);
    assert.deepEqual(withoutIds(restricted.load()), [{role: "user", text: "Keep working"}]);
    assert.doesNotThrow(() => restricted.clear());
});

test("failed writes keep unsaved exchanges and failed clear does not resurrect old history", async () => {
    const {createHistoryStore} = await import("../../app/editor/ai/history.mjs");
    const backing = memoryStorage();
    const scope = "article:/articles/storage-failure";
    createHistoryStore(backing, scope).save([{role: "user", text: "Saved"}]);
    const storage = {
        getItem: key => backing.getItem(key),
        setItem(key, value) {
            if (storage.failSet) throw new Error("QuotaExceededError");
            backing.setItem(key, value);
        },
        removeItem(key) {
            if (storage.failRemove) throw new Error("SecurityError");
            backing.removeItem(key);
        },
        failSet: true,
        failRemove: true,
    };
    const store = createHistoryStore(storage, scope);
    store.append([{role: "user", text: "First A"}, {role: "assistant", text: "First B"}]);
    assert.equal(store.lastSaved, false);
    store.append([{role: "user", text: "Second A"}, {role: "assistant", text: "Second B"}]);
    assert.deepEqual(store.load().map(entry => entry.text), [
        "Saved", "First A", "First B", "Second A", "Second B",
    ]);

    store.clear();
    assert.equal(store.lastSaved, false);
    assert.deepEqual(store.load(), []);
    store.append([{role: "user", text: "After clear"}]);
    assert.deepEqual(store.load().map(entry => entry.text), ["After clear"]);

    storage.failSet = false;
    storage.failRemove = false;
    store.append([{role: "assistant", text: "Final"}]);
    assert.equal(store.lastSaved, true);
    assert.deepEqual(createHistoryStore(backing, scope).load().map(entry => entry.text), [
        "After clear", "Final",
    ]);
});

test("the context budget keeps the newest history suffix, fits title only when free, and never truncates the request", async () => {
    const {measureContext} = await import("../../app/editor/ai/webllm-context.mjs");
    const model = {id: "fixture"};
    const history = Array.from({length: 8}, (_, index) => [
        {role: "user", text: `Question ${index} ` + "x".repeat(80)},
        {role: "assistant", text: `Answer ${index} ` + "y".repeat(80)},
    ]).flat();
    const savedHistory = JSON.stringify(history);
    const instruction = "Write a short closing paragraph.";
    const operation = {
        mode: "generate", instruction, history, title: "Article title",
        article: "Article body that must never be sent", selection: "",
    };

    const small = measureContext(createEngine({window: 2048}), model, operation);
    const large = measureContext(createEngine({window: 8192}), model, operation);
    assert.equal(small.budget.issue, null);
    assert.equal(large.budget.issue, null);
    assert.ok(small.budget.historyCount > 0 && small.budget.historyCount < history.length);
    assert.equal(large.budget.historyCount, history.length);
    assert.ok(small.messages.some(message => message.content.includes("Question 7")));
    assert.ok(!small.messages.some(message => message.content.includes("Question 0")));
    assert.ok(small.messages.at(-1).content.endsWith(`Create new content: ${instruction}`));
    assert.ok(!small.messages.some(message => message.content.includes(operation.article)));
    const kept = small.messages.slice(1, -1);
    assert.equal(kept[0].role, "user");
    assert.ok(kept.every((message, index) => index === 0 || kept[index - 1].role !== message.role));
    assert.deepEqual(JSON.parse(savedHistory), history);
    assert.ok(!JSON.stringify(small.messages).includes(operation.article));
    assert.equal(large.budget.titleIncluded, true);

    const edit = measureContext(createEngine({window: 8192}), model, {
        mode: "edit", selection: "Old text", instruction: "Fix it", history: [], title: "Article title",
    });
    assert.ok(!edit.messages.some(message => message.content.includes("Article title")));
    assert.equal(edit.budget.titleIncluded, false);
    assert.equal(edit.budget.output > 0, true);

    const generatedTitle = measureContext(createEngine({window: 8192}), model, {
        mode: "generate", instruction: "Write", history: [], title: "Article title",
    });
    assert.ok(generatedTitle.messages.some(message => message.content.includes("Article title: Article title")));
    assert.equal(generatedTitle.budget.titleIncluded, true);

    const tight = measureContext(createEngine({window: 1024}), model, {
        mode: "generate", instruction: "W".repeat(100), history: [], title: "Article title",
    });
    assert.equal(tight.budget.issue, null);
    assert.equal(tight.budget.titleIncluded, false);
    assert.ok(!tight.messages.some(message => message.content.includes("Article title")));

    const tooLong = "Z".repeat(3000);
    const overflow = measureContext(createEngine({window: 1024}), model, {
        mode: "generate", instruction: tooLong, history, title: "Article title",
    });
    assert.equal(overflow.budget.issue, "instruction");
    assert.equal(overflow.messages.length, 2);
    assert.ok(overflow.messages[1].content.includes(tooLong));
    assert.ok(!overflow.messages.some(message => message.content.includes("Question")));
    assert.ok(!overflow.messages.some(message => message.content.includes("Article title")));
});
