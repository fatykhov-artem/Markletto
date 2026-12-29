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

function createTimers() {
    let now = 0;
    let nextId = 1;
    const tasks = new Map();
    return {
        setTimeout(callback, delay = 0) {
            const id = nextId++;
            tasks.set(id, {at: now + Math.max(0, Number(delay) || 0), callback});
            return id;
        },
        clearTimeout(id) { tasks.delete(id); },
        advance(ms) {
            now += ms;
            const due = [...tasks.entries()]
                .filter(([, task]) => task.at <= now)
                .sort((left, right) => left[1].at - right[1].at || left[0] - right[0]);
            for (const [id, task] of due) {
                if (!tasks.has(id)) continue;
                tasks.delete(id);
                task.callback();
            }
        },
    };
}

function openEditor({locks, fetch, author, articlePath = "", legacy = false, reader = false, version = "", codeSettings, tableSettings, editorReady = true, isSecureContext, locationProtocol = "https:", crypto = {
    getRandomValues(bytes) {
        for (let index = 0; index < bytes.length; index++) bytes[index] = (index * 37 + 11) % 256;
        return bytes;
    },
}}) {
    const formListeners = new Map();
    const windowListeners = new Map();
    const timers = createTimers();
    const location = {protocol: locationProtocol, href: origin + (articlePath || "/"), origin};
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
    const publishButton = {
        disabled: !editorReady,
        dataset: {editorReady: String(editorReady)},
        attributes: {},
        setAttribute(name, value) { this.attributes[name] = value; },
    };
    const publishIcon = {
        attributes: {},
        setAttribute(name, value) { this.attributes[name] = value; },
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
        "publish-button": publishButton,
        "publish-label": {textContent: articlePath ? "Save" : "Publish"},
        "publish-icon": publishIcon,
        "bottom-navigation": {dataset: {state: articlePath ? "clean" : "draft"}},
        "editor-status": {},
    };
    if (codeSettings !== undefined) elements["code-settings"] = {value: codeSettings};
    if (tableSettings !== undefined) elements["table-settings"] = {value: tableSettings};
    const publicationFetch = fetch;
    const sessionFetch = author || (async () => ({status: 204}));
    const wrappedFetch = async (url, options) => {
        if (url === "/author" && options?.method === "POST") return sessionFetch(url, options);
        return publicationFetch(url, options);
    };
    vm.runInNewContext(script, {
        document: {
            getElementById: (id) => elements[id],
            addEventListener: (_, callback) => callback(),
        },
        navigator: {locks},
        window: {
            location,
            ...(isSecureContext === undefined ? {} : {isSecureContext}),
            history: {replaceState(_state, _title, path) { location.href = origin + path; }},
            addEventListener(name, callback) { windowListeners.set(name, callback); },
            removeEventListener(name, callback) {
                if (windowListeners.get(name) === callback) windowListeners.delete(name);
            },
        },
        URL,
        fetch: wrappedFetch,
        setTimeout: timers.setTimeout,
        clearTimeout: timers.clearTimeout,
        crypto,
        CustomEvent: class { constructor(type, init) { this.type = type; this.bubbles = !!init?.bubbles; } },
    });
    return {
        scope: () => elements["draft-editor"]?.dataset.aiScope,
        events: () => elements["draft-editor"]?.events ?? [],
        publish: () => formListeners.get("submit")({preventDefault() {}}),
        change: (field, value) => { fields[field].value = value; formListeners.get("input")(); },
        setCodeSettings: (value) => { elements["code-settings"].value = value; formListeners.get("input")(); },
        setTableSettings: (value) => { elements["table-settings"].value = value; formListeners.get("input")(); },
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
        label: () => elements["publish-label"].textContent,
        icon: () => elements["publish-icon"].attributes.href,
        buttonTitle: () => elements["publish-button"].attributes.title,
        disabled: () => elements["publish-button"].disabled,
        state: () => elements["bottom-navigation"].dataset.state,
        advance: (ms) => timers.advance(ms),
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
    assert.equal(editor.status(), "Published. Newer edits are not published.");
    editor.advance(5000);
    assert.equal(editor.status(), "");
    editor.change("title", "sent");
    assert.equal(editor.warning(), false);
});

test("successful status hides after five seconds and a repeat save restarts the timer", async () => {
    const editor = openEditor({articlePath: publicPath, fetch: async () => ({status: 204})});
    editor.change("title", "First");
    await editor.publish();
    assert.equal(editor.status(), "Published.");
    editor.advance(4999);
    assert.equal(editor.status(), "Published.");
    editor.advance(1);
    assert.equal(editor.status(), "");

    editor.change("title", "Second");
    await editor.publish();
    editor.advance(3000);
    assert.equal(editor.status(), "Published.");
    editor.change("title", "Third");
    await editor.publish();
    editor.advance(3000);
    assert.equal(editor.status(), "Published.", "the first timer must not hide the newer success");
    editor.advance(1999);
    assert.equal(editor.status(), "Published.");
    editor.advance(1);
    assert.equal(editor.status(), "");
});

test("errors stay visible, cancel a previous success timer and keep working with later timers", async () => {
    const responses = [{status: 422}, {status: 204}, {status: 422}, {status: 204}];
    const editor = openEditor({articlePath: publicPath, fetch: async () => responses.shift()});
    editor.change("title", "First");
    await editor.publish();
    const failure = editor.status();
    assert.match(failure, /Could not publish/);
    editor.advance(60000);
    assert.equal(editor.status(), failure);

    editor.change("title", "Second");
    await editor.publish();
    assert.equal(editor.status(), "Published.");
    editor.advance(3000);
    editor.change("title", "Third");
    await editor.publish();
    assert.equal(editor.status(), failure);
    editor.advance(60000);
    assert.equal(editor.status(), failure, "the previous success timer cannot clear a later error");

    await editor.publish();
    assert.equal(editor.status(), "Published.");
    editor.advance(5000);
    assert.equal(editor.status(), "");
});

test("Publishing… stays until the request settles and then becomes a timed success", async () => {
    let complete;
    const result = new Promise((resolve) => { complete = resolve; });
    const editor = openEditor({articlePath: publicPath, fetch: async () => result});
    editor.change("title", "Slow");
    const pending = editor.publish();
    await Promise.resolve();
    assert.equal(editor.status(), "Publishing…");
    editor.advance(10000);
    assert.equal(editor.status(), "Publishing…");
    complete({status: 204});
    await pending;
    assert.equal(editor.status(), "Published.");
    editor.advance(5000);
    assert.equal(editor.status(), "");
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

test("code settings are persisted separately and sent only when changed", async () => {
    const payloads = [];
    const editor = openEditor({
        articlePath: publicPath,
        codeSettings: '[{"language":"python","collapse":true}]',
        fetch: async (_url, options) => {
            payloads.push(JSON.parse(options.body));
            return {status: 204};
        },
    });
    editor.change("title", "Renamed");
    await editor.publish();
    assert.deepEqual(payloads[0], {title: "Renamed"});
    editor.setCodeSettings('[{"language":"python","collapse":false}]');
    await editor.publish();
    assert.deepEqual(payloads[1], {code_settings: [{language: "python", collapse: false}]});
    assert.equal(editor.warning(), false);
});


test("table settings are persisted separately, track dirty state and are sent only when changed", async () => {
    const payloads = [];
    const editor = openEditor({
        articlePath: publicPath,
        tableSettings: '[{"fills":[[0,5],[0,0]]}]',
        fetch: async (_url, options) => {
            payloads.push(JSON.parse(options.body));
            return {status: 204};
        },
    });
    assert.equal(editor.warning(), false);
    editor.setTableSettings('[{"fills":[[0,6],[0,0]]}]');
    assert.equal(editor.warning(), true);
    await editor.publish();
    assert.deepEqual(payloads[0], {table_settings: [{fills: [[0, 6], [0, 0]]}]});
    assert.equal(editor.warning(), false);
    editor.change("title", "Renamed");
    await editor.publish();
    assert.deepEqual(payloads[1], {title: "Renamed"});
    editor.setTableSettings("not json");
    assert.equal(editor.warning(), true);
});


test("publishing accepts localhost HTTP secure context and rejects insecure contexts", async () => {
    const requests = [];
    const fetch = async (url, options) => {
        requests.push({url, options});
        return createResponse("/public-id", 201, "1");
    };
    const httpEditor = openEditor({
        fetch, isSecureContext: true, locationProtocol: "http:",
        locks: {request: (_name, callback) => callback()},
    });
    httpEditor.change("title", "Localhost");
    httpEditor.change("authorName", "Author");
    httpEditor.change("markdown", "# Local");
    await httpEditor.publish();
    assert.equal(requests.length, 1);
    assert.equal(httpEditor.state(), "clean");
    const insecureEditor = openEditor({fetch, isSecureContext: false, locationProtocol: "http:"});
    insecureEditor.change("title", "Insecure");
    insecureEditor.change("markdown", "# Insecure");
    await insecureEditor.publish();
    assert.equal(requests.length, 1);
    assert.equal(insecureEditor.status(), "Publishing requires a secure context (HTTPS or localhost).");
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

test("the bottom dock switches Publish and Save with real dirty state", async () => {
    let attempts = 0;
    const editor = openEditor({
        locks: {request: (_name, run) => run()},
        fetch: async () => {
            attempts++;
            if (attempts === 1) return createResponse(publicPath, 201, 1);
            if (attempts === 2) return {status: 422};
            return createResponse(publicPath, 204, 3);
        },
    });
    assert.equal(editor.label(), "Publish");
    assert.equal(editor.icon(), "#i-publish");
    assert.equal(editor.state(), "draft");
    assert.equal(editor.disabled(), false);
    assert.equal(editor.buttonTitle(), "Publish article");

    editor.change("title", "First title");
    await editor.publish();
    assert.equal(editor.label(), "Save");
    assert.equal(editor.icon(), "#i-save");
    assert.equal(editor.state(), "clean");
    assert.equal(editor.disabled(), true);
    assert.equal(editor.buttonTitle(), "No unsaved changes");

    editor.change("title", "Second title");
    assert.equal(editor.state(), "dirty");
    assert.equal(editor.disabled(), false);
    assert.equal(editor.buttonTitle(), "Save changes");
    await editor.publish();
    assert.equal(attempts, 2);
    assert.equal(editor.state(), "dirty");
    assert.equal(editor.disabled(), false, "a failed save keeps Save active");

    await editor.publish();
    assert.equal(attempts, 3);
    assert.equal(editor.state(), "clean");
    assert.equal(editor.disabled(), true, "a successful save disables Save");
});

test("Undo back to the saved snapshot disables Save", () => {
    const editor = openEditor({articlePath: publicPath, codeSettings: "", fetch: async () => ({status: 204})});
    assert.equal(editor.label(), "Save");
    assert.equal(editor.icon(), "#i-save");
    assert.equal(editor.disabled(), true);
    assert.equal(editor.state(), "clean");

    editor.change("markdown", "# Edited");
    assert.equal(editor.disabled(), false);
    assert.equal(editor.state(), "dirty");
    editor.change("markdown", "# Text");
    assert.equal(editor.disabled(), true);
    assert.equal(editor.state(), "clean");

    editor.change("authorName", "Other");
    assert.equal(editor.disabled(), false);
    editor.change("authorName", "Author");
    assert.equal(editor.disabled(), true);

    editor.setCodeSettings('[{"language":"python","collapse":true}]');
    assert.equal(editor.disabled(), false);
    editor.setCodeSettings("");
    assert.equal(editor.disabled(), true);
});

test("a published editor opens with an inactive Save action", () => {
    const editor = openEditor({articlePath: publicPath, fetch: async () => ({status: 204})});
    assert.equal(editor.disabled(), true);
    assert.equal(editor.warning(), false);
    // Calling publish while clean is a no-op rather than a duplicate request.
    assert.doesNotThrow(() => editor.publish());
});

test("Publish and Save stay disabled until the visual editor is ready", async () => {
    let calls = 0;
    const editor = openEditor({
        editorReady: false,
        locks: {request: (_name, run) => run()},
        fetch: async () => { calls++; return createResponse(publicPath, 201, 1); },
    });
    assert.equal(editor.disabled(), true);
    editor.change("title", "Not ready");
    assert.equal(editor.disabled(), true);
    await editor.publish();
    assert.equal(calls, 0);

    const published = openEditor({
        articlePath: publicPath, editorReady: false,
        fetch: async () => { calls++; return createResponse(publicPath, 204, 2); },
    });
    assert.equal(published.label(), "Save");
    assert.equal(published.disabled(), true);
    published.change("title", "Still not ready");
    await published.publish();
    assert.equal(calls, 0);
});

test("an in-flight save blocks duplicate submissions", async () => {
    let calls = 0;
    let complete;
    const result = new Promise(resolve => { complete = resolve; });
    const editor = openEditor({
        articlePath: publicPath,
        fetch: async () => { calls++; return result; },
    });
    editor.change("title", "Saving");
    const first = editor.publish();
    assert.equal(editor.disabled(), true);
    await editor.publish();
    assert.equal(calls, 1);
    complete({status: 204});
    await first;
    assert.equal(editor.disabled(), true);
});

test("short public URLs update the address while saves use the articles API", async () => {
    const calls = [];
    const shortPath = "/public-id";
    const editor = openEditor({
        locks: {request: (_name, run) => run()},
        fetch: async (url, options) => {
            calls.push([url, options]);
            return options.method === "POST"
                ? createResponse(shortPath, 201, 1)
                : createResponse(shortPath, 204, 2);
        },
    });
    editor.change("title", "New");
    await editor.publish();
    assert.equal(editor.href(), origin + shortPath);
    assert.equal(editor.scope(), `article:${shortPath}`);
    assert.equal(calls[0][1].method, "POST");
    editor.change("markdown", "# Updated");
    await editor.publish();
    assert.equal(calls[1][0], "/articles/public-id");
    assert.equal(calls[1][1].method, "PUT");
    assert.equal(calls[1][1].headers["If-Match"], '"1"');
    assert.deepEqual(JSON.parse(calls[1][1].body), {markdown: "# Updated"});
    assert.equal(editor.href(), origin + shortPath);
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


test("first publish confirms the browser session before the write and explains session failures", async () => {
    const events = [];
    const editor = openEditor({
        locks: {request: (_name, run) => run()},
        author: async (_url, options) => {
            events.push(`author:${options.method}`);
            assert.equal(options.headers["X-Markletto-Intent"], "author-write");
            return {status: 204};
        },
        fetch: async (_url, options) => {
            events.push(`publish:${options.method}`);
            return createResponse(publicPath, 201, 1);
        },
    });
    editor.change("title", "Session first");
    await editor.publish();
    assert.deepEqual(events, ["author:POST", "publish:POST"]);
    assert.equal(editor.state(), "clean");

    // Existing articles save directly with PUT and do not confirm a new session.
    const saveEvents = [];
    const existing = openEditor({
        articlePath: publicPath,
        author: async () => { saveEvents.push("author"); return {status: 204}; },
        fetch: async (_url, options) => { saveEvents.push(options.method); return {status: 204}; },
    });
    existing.change("title", "Save");
    await existing.publish();
    assert.deepEqual(saveEvents, ["PUT"]);

    const rateLimited = openEditor({
        locks: {request: (_name, run) => run()},
        author: async () => ({status: 429}),
        fetch: async () => { throw new Error("must not publish without confirmed session"); },
    });
    rateLimited.change("markdown", "Keep this text");
    await rateLimited.publish();
    assert.equal(rateLimited.warning(), true);
    assert.match(rateLimited.status(), /Too many requests/);
    assert.equal(rateLimited.fields.markdown.value, "Keep this text");

    const failedSession = openEditor({
        locks: {request: (_name, run) => run()},
        author: async () => ({status: 503}),
        fetch: async () => { throw new Error("must not publish without confirmed session"); },
    });
    failedSession.change("markdown", "Still here");
    await failedSession.publish();
    assert.equal(failedSession.warning(), true);
    assert.match(failedSession.status(), /Could not confirm this browser's editing session/);
    assert.equal(failedSession.fields.markdown.value, "Still here");
});

test("publishing fails closed without a cryptographic random generator and on 429 saves", async () => {
    let fetched = 0;
    const noCrypto = openEditor({
        locks: {request: (_name, run) => run()},
        crypto: null,
        fetch: async () => { fetched++; return createResponse(); },
    });
    noCrypto.change("title", "No randomness");
    await noCrypto.publish();
    assert.equal(fetched, 0);
    assert.equal(noCrypto.warning(), true);
    assert.match(noCrypto.status(), /secure random generator/);

    const limited = openEditor({
        articlePath: publicPath,
        fetch: async () => jsonResponse(429, {"Retry-After": "30"}),
    });
    limited.change("title", "Keep edits");
    await limited.publish();
    assert.equal(limited.warning(), true);
    assert.match(limited.status(), /Too many requests/);
    assert.equal(limited.fields.title.value, "Keep edits");
});
