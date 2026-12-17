const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const script = readFileSync(join(__dirname, "../../app/static/js/drafts.js"), "utf8");
const origin = "https://example.test";
const publicPath = "/articles/public-id";
const createResponse = (path = publicPath) => ({status: 201, headers: new Headers({Location: path})});

function openEditor({locks, fetch, articlePath = "", legacy = false, reader = false}) {
    const formListeners = new Map();
    const windowListeners = new Map();
    const location = {protocol: "https:", href: origin + (articlePath || "/"), origin};
    const createField = (value, maxLength) => {
        const listeners = new Map();
        return {
            value, maxLength, style: {}, scrollHeight: 24, scrollTop: 12, selectionStart: value.length,
            addEventListener(name, callback) { listeners.set(name, callback); },
            setSelectionRange(start) { this.selectionStart = start; },
            input(next) {
                this.value = next;
                this.selectionStart = next.length;
                listeners.get("input")?.();
            },
        };
    };
    const fields = {
        title: createField(articlePath ? "Existing" : "", 100),
        authorName: createField(articlePath ? "Author" : "", 50),
        markdown: {value: articlePath ? "# Text" : ""},
    };
    const elements = {
        "draft-editor": reader ? null : {
            dataset: {articlePath, newArticle: String(!articlePath && !legacy)},
            action: origin + (legacy ? "/drafts/old/publish" : "/articles"),
            addEventListener(name, callback) { formListeners.set(name, callback); },
        },
        "draft-title": fields.title,
        "author-name": fields.authorName,
        content: fields.markdown,
        "publish-button": {},
        "editor-status": {},
    };
    vm.runInNewContext(script, {
        document: {
            getElementById: (id) => elements[id],
            addEventListener: (_, callback) => callback(),
        },
        navigator: {locks},
        window: {
            location,
            history: {replaceState(_state, _title, path) { location.href = origin + path; }},
            addEventListener(name, callback) { windowListeners.set(name, callback); },
            removeEventListener(name, callback) {
                if (windowListeners.get(name) === callback) windowListeners.delete(name);
            },
        },
        URL,
        fetch,
    });
    return {
        publish: () => formListeners.get("submit")({preventDefault() {}}),
        change: (field, value) => { fields[field].value = value; formListeners.get("input")(); },
        warning: () => {
            let prevented = false;
            windowListeners.get("beforeunload")?.({preventDefault() { prevented = true; }});
            return prevented;
        },
        status: () => elements["editor-status"].textContent,
        href: () => location.href,
        fields,
        input: (field, value) => fields[field].input(value),
        resize: () => windowListeners.get("resize")?.(),
    };
}

test("title and author limits clamp input and resize textareas", () => {
    const editor = openEditor({});
    editor.input("title", "t".repeat(120));
    assert.equal(editor.fields.title.value.length, 100);
    assert.equal(editor.fields.title.scrollTop, 0);
    assert.equal(editor.fields.authorName.value, "");
    editor.input("authorName", "a".repeat(70));
    assert.equal(editor.fields.authorName.value.length, 50);
    assert.equal(editor.fields.authorName.scrollTop, 0);
    editor.fields.title.scrollHeight = 72;
    editor.input("title", "wrapped title ".repeat(10));
    assert.equal(editor.fields.title.value.length, 100);
    assert.equal(editor.fields.title.style.height, "72px");
    editor.fields.authorName.scrollHeight = 44;
    editor.input("authorName", "short");
    assert.equal(editor.fields.authorName.style.height, "44px");
    editor.input("title", "small");
    assert.equal(editor.fields.title.style.height, "72px");
    editor.fields.title.scrollHeight = 24;
    editor.input("title", "");
    assert.equal(editor.fields.title.style.height, "24px");
    // A viewport/width change recalculates both heights without another input event.
    editor.fields.title.scrollHeight = 96;
    editor.fields.authorName.scrollHeight = 60;
    editor.resize();
    assert.equal(editor.fields.title.style.height, "96px");
    assert.equal(editor.fields.authorName.style.height, "60px");
});

for (const articlePath of ["", publicPath]) {
    test(`changes and undo affect unload warning (${articlePath ? "existing" : "new"})`, () => {
        const editor = openEditor({articlePath});
        assert.equal(editor.warning(), false);
        for (const [field, initial] of Object.entries({
            title: articlePath ? "Existing" : "",
            authorName: articlePath ? "Author" : "",
            markdown: articlePath ? "# Text" : "",
        })) {
            editor.change(field, "different");
            assert.equal(editor.warning(), true);
            editor.change(field, initial);
            assert.equal(editor.warning(), false);
        }
    });
}

test("first publish takes one POST, updates the current URL and clears the warning", async () => {
    const calls = [];
    const editor = openEditor({
        locks: {request: (_name, run) => run()},
        fetch: async (url, options) => {
            calls.push([url, options]);
            return options.method === "POST" ? createResponse() : {status: 204};
        },
    });
    editor.change("title", "New");
    await editor.publish();
    assert.equal(calls.length, 1);
    assert.equal(calls[0][1].method, "POST");
    assert.equal(calls[0][1].headers["X-Markletto-Intent"], "author-write");
    assert.equal(editor.href(), origin + publicPath);
    assert.equal(editor.warning(), false);
    editor.change("markdown", "# Updated");
    await editor.publish();
    assert.equal(calls[1][0], publicPath);
    assert.equal(calls[1][1].method, "PUT");
    assert.deepEqual(JSON.parse(calls[1][1].body), {markdown: "# Updated"});
    assert.equal(editor.href(), origin + publicPath);
    assert.equal(editor.warning(), false);
});

test("on HTTP failure or network error, the editor remains dirty until success", async () => {
    let attempts = 0;
    const editor = openEditor({articlePath: publicPath, fetch: async () => {
        if (++attempts === 1) return {status: 422};
        if (attempts === 2) throw Error("offline");
        return {status: 204};
    }});
    editor.change("title", "not published");
    await editor.publish();
    assert.equal(editor.warning(), true);
    await editor.publish();
    assert.equal(editor.warning(), true);
    await editor.publish();
    assert.equal(editor.warning(), false);
});

test("after a lost response and undo, retry sends the original value explicitly", async () => {
    let serverTitle = "Existing";
    let attempts = 0;
    const editor = openEditor({articlePath: publicPath, fetch: async (_url, options) => {
        const payload = JSON.parse(options.body);
        if ("title" in payload) serverTitle = payload.title;
        if (++attempts === 1) throw Error("response lost after commit");
        return {status: 204};
    }});
    editor.change("title", "Sent but unconfirmed");
    await editor.publish();
    assert.equal(serverTitle, "Sent but unconfirmed");
    editor.change("title", "Existing");
    assert.equal(editor.warning(), false);
    await editor.publish();
    assert.equal(serverTitle, "Existing");
    assert.equal(editor.status(), "Published.");
});

test("legacy publish reports a conflict rather than treating a reverted retry as published", async () => {
    let attempts = 0;
    const editor = openEditor({legacy: true, fetch: async (_url, options) => {
        const payload = JSON.parse(options.body);
        if (++attempts === 1) {
            assert.deepEqual(payload, {title: "Sent but unconfirmed"});
            throw Error("response lost after commit");
        }
        assert.deepEqual(payload, {title: ""});
        return {status: 409};
    }});
    editor.change("title", "Sent but unconfirmed");
    await editor.publish();
    editor.change("title", "");
    await editor.publish();
    assert.match(editor.status(), /already public/);
    assert.equal(editor.href(), origin + "/");
});

test("edits made during publication remain dirty; the sent snapshot becomes the baseline", async () => {
    let complete;
    const result = new Promise((resolve) => { complete = resolve; });
    const editor = openEditor({articlePath: publicPath, fetch: () => result});
    editor.change("title", "sent");
    const pending = editor.publish();
    editor.change("title", "newer");
    complete({status: 204});
    await pending;
    assert.equal(editor.warning(), true);
    editor.change("title", "sent");
    assert.equal(editor.warning(), false);
});

test("republishing a change to the author leaves displayed title and Markdown out of the request", async () => {
    let payload;
    const editor = openEditor({articlePath: publicPath, fetch: async (_url, options) => {
        payload = JSON.parse(options.body);
        return {status: 204};
    }});
    editor.change("authorName", "");
    await editor.publish();
    assert.deepEqual(payload, {author_name: ""});
    assert.equal(editor.warning(), false);
});

test("reading never registers a beforeunload handler", () => {
    assert.equal(openEditor({reader: true}).warning(), false);
});

test("first publications serialize across tabs and fail closed without Web Locks", async () => {
    let tail = Promise.resolve();
    let count = 0;
    let releaseFirst;
    let signalStarted;
    const firstStarted = new Promise((resolve) => { signalStarted = resolve; });
    const gate = new Promise((resolve) => { releaseFirst = resolve; });
    const locks = {
        request(name, callback) {
            assert.equal(name, "markletto-create-draft");
            tail = tail.then(callback);
            return tail;
        },
    };
    const fetch = async () => {
        const id = ++count;
        if (id === 1) { signalStarted(); await gate; }
        return createResponse(`/articles/${id}`);
    };
    const first = openEditor({locks, fetch}).publish();
    const second = openEditor({locks, fetch}).publish();
    await firstStarted;
    assert.equal(count, 1);
    releaseFirst();
    await Promise.all([first, second]);
    assert.equal(count, 2);
    const unsupported = openEditor({fetch});
    unsupported.change("markdown", "keep this");
    await unsupported.publish();
    assert.equal(count, 2);
    assert.equal(unsupported.warning(), true);
    assert.match(unsupported.status(), /supports Web Locks/);
});
