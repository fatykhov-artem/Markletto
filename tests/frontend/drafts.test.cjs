const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const script = readFileSync(join(__dirname, "../../app/static/js/drafts.js"), "utf8");
const origin = "https://example.test";
const publicPath = "/articles/public-id";
const createResponse = (path = publicPath, status = 201, version) => ({
    status,
    headers: new Headers({
        Location: path,
        ...(version === undefined ? {} : {ETag: `"${version}"`}),
    }),
});
const jsonResponse = (status, headers = {}) => ({status, headers: new Headers(headers)});

function openEditor({locks, fetch, articlePath = "", legacy = false, reader = false, version = ""}) {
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
            dataset: {
                articlePath, articleVersion: version, newArticle: String(!articlePath && !legacy),
                aiScope: articlePath ? `article:${articlePath}` : legacy ? "draft:old" : "new",
            },
            events: [],
            action: origin + (legacy ? "/drafts/old/publish" : "/articles"),
            addEventListener(name, callback) { formListeners.set(name, callback); },
            dispatchEvent(event) { this.events.push(event.type); return true; },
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
        crypto: {
            getRandomValues(bytes) {
                for (let index = 0; index < bytes.length; index++) bytes[index] = (index * 37 + 11) % 256;
                return bytes;
            },
        },
        CustomEvent: class { constructor(type, init) { this.type = type; this.bubbles = !!init?.bubbles; } },
    });
    return {
        scope: () => elements["draft-editor"]?.dataset.aiScope,
        events: () => elements["draft-editor"]?.events ?? [],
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
            return options.method === "POST" ? createResponse(publicPath, 201, 1) : createResponse(publicPath, 204, 2);
        },
    });
    editor.change("title", "New");
    await editor.publish();
    assert.equal(calls.length, 1);
    assert.equal(calls[0][1].method, "POST");
    assert.equal(calls[0][1].headers["X-Markletto-Intent"], "author-write");
    assert.match(calls[0][1].headers["X-Markletto-Publish-Key"], /^[0-9a-f]{64}$/);
    assert.equal(editor.href(), origin + publicPath);
    assert.equal(editor.warning(), false);
    editor.change("markdown", "# Updated");
    await editor.publish();
    assert.equal(calls[1][0], publicPath);
    assert.equal(calls[1][1].method, "PUT");
    assert.equal(calls[1][1].headers["If-Match"], '"1"');
    assert.deepEqual(JSON.parse(calls[1][1].body), {markdown: "# Updated"});
    assert.equal(editor.href(), origin + publicPath);
    assert.equal(editor.warning(), false);
    editor.change("markdown", "# Again");
    await editor.publish();
    assert.equal(calls[2][1].headers["If-Match"], '"2"');
});

test("successful first publication moves the AI history scope to the article", async () => {
    for (const [legacy, expected] of [[false, "new"], [true, "draft:old"]]) {
        const editor = openEditor({
            legacy,
            locks: {request: (_name, run) => run()},
            fetch: async () => createResponse(),
        });
        assert.equal(editor.scope(), expected);
        await editor.publish();
        assert.equal(editor.scope(), `article:${publicPath}`);
        assert.deepEqual(editor.events(), ["markletto-ai-scope-change"]);
    }
    const existing = openEditor({
        articlePath: publicPath,
        fetch: async () => ({status: 204}),
    });
    await existing.publish();
    assert.equal(existing.scope(), `article:${publicPath}`);
    assert.deepEqual(existing.events(), []);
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

test("legacy publish conflict with Location recovers into a versioned PUT", async () => {
    const calls = [];
    let attempts = 0;
    const editor = openEditor({legacy: true, fetch: async (_url, options) => {
        calls.push(options);
        if (++attempts === 1) throw Error("response lost after commit");
        if (attempts === 2) return jsonResponse(409, {Location: publicPath, ETag: '"2"'});
        return createResponse(publicPath, 204, 3);
    }});
    editor.change("title", "Newer title");
    await editor.publish();
    editor.change("markdown", "# Newer body");
    await editor.publish();
    assert.equal(editor.href(), origin + publicPath);
    assert.equal(editor.warning(), true);
    assert.match(editor.status(), /already published/);
    await editor.publish();
    assert.equal(calls[2].method, "PUT");
    assert.equal(calls[2].headers["If-Match"], '"2"');
    assert.deepEqual(JSON.parse(calls[2].body), {
        title: "Newer title", author_name: "", markdown: "# Newer body",
    });
    assert.equal(editor.warning(), false);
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

test("first publish retries reuse one idempotency key after a lost response", async () => {
    const calls = [];
    let attempts = 0;
    const editor = openEditor({
        locks: {request: (_name, run) => run()},
        fetch: async (url, options) => {
            calls.push([url, options]);
            if (++attempts === 1) throw Error("response lost after commit");
            return createResponse(publicPath, 200, 1);
        },
    });
    editor.change("markdown", "First text");
    await editor.publish();
    assert.equal(editor.warning(), true);
    assert.match(editor.status(), /Could not confirm publication/);
    await editor.publish();
    assert.equal(calls.length, 2);
    assert.ok(calls.every(([, options]) => options.method === "POST"));
    assert.equal(calls[0][1].headers["X-Markletto-Publish-Key"], calls[1][1].headers["X-Markletto-Publish-Key"]);
    assert.equal(editor.href(), origin + publicPath);
    assert.equal(editor.warning(), false);
    assert.equal(editor.status(), "Published.");
});

test("a replay with different content updates the path and address but keeps edits dirty until PUT", async () => {
    const calls = [];
    let attempts = 0;
    const editor = openEditor({
        locks: {request: (_name, run) => run()},
        fetch: async (url, options) => {
            calls.push([url, options]);
            if (++attempts <= 2) {
                if (attempts === 1) throw Error("response lost after commit");
                return jsonResponse(409, {Location: publicPath, ETag: '"1"'});
            }
            return createResponse(publicPath, 204, 2);
        },
    });
    editor.change("markdown", "Published before edit");
    await editor.publish();
    editor.change("markdown", "Newer edit kept locally");
    await editor.publish();
    assert.equal(editor.href(), origin + publicPath);
    assert.equal(editor.warning(), true);
    assert.match(editor.status(), /already published/);
    await editor.publish();
    assert.equal(calls[2][1].method, "PUT");
    assert.equal(calls[2][1].headers["If-Match"], '"1"');
    assert.deepEqual(JSON.parse(calls[2][1].body), {
        title: "", author_name: "", markdown: "Newer edit kept locally",
    });
    assert.equal(editor.warning(), false);
});

test("an article version conflict is reported, preserved and resolved with the latest version", async () => {
    const calls = [];
    let attempts = 0;
    const editor = openEditor({
        articlePath: publicPath,
        version: "1",
        fetch: async (_url, options) => {
            calls.push(options);
            if (++attempts === 1) return jsonResponse(409, {ETag: '"3"'});
            return createResponse(publicPath, 204, 4);
        },
    });
    editor.change("title", "Local title");
    await editor.publish();
    assert.equal(calls[0].headers["If-Match"], '"1"');
    assert.equal(editor.warning(), true);
    assert.equal(editor.fields.title.value, "Local title");
    assert.match(editor.status(), /changed in another tab/);
    await editor.publish();
    assert.equal(calls[1].headers["If-Match"], '"3"');
    assert.deepEqual(JSON.parse(calls[1].body), {title: "Local title"});
    assert.equal(editor.warning(), false);
    assert.equal(editor.status(), "Published.");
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
