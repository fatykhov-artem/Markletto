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
    const fields = {
        title: {value: articlePath ? "Existing" : ""},
        authorName: {value: articlePath ? "Author" : ""},
        markdown: {value: articlePath ? "# Text" : ""},
    };
    const imageListeners = new Map();
    fields.markdown.maxLength = 200_000;
    Object.assign(fields.markdown, {
        setRangeText(value, start, end) {
            this.value = this.value.slice(0, start) + value + this.value.slice(end);
        },
        dispatchEvent() { formListeners.get("input")(); },
        focus() {},
    });
    const elements = {
        "draft-editor": reader ? null : {
            dataset: {
                articlePath, newArticle: String(!articlePath && !legacy), previewUrl: "/preview",
                publicOrigin: origin, imageUploadPath: "/media/images",
            },
            action: origin + (legacy ? "/drafts/old/publish" : "/articles"),
            addEventListener(name, callback) { formListeners.set(name, callback); },
        },
        "draft-title": fields.title,
        "author-name": fields.authorName,
        content: fields.markdown,
        "publish-button": {},
        "preview-button": {addEventListener() {}},
        "editor-status": {},
        "public-article-link": {},
        "article-sharing": {hidden: !articlePath},
        "image-input": {addEventListener(name, callback) { imageListeners.set(name, callback); }},
        "image-button": {addEventListener() {}},
        "image-status": {},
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
        Event,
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
        sharing: () => elements["public-article-link"].href,
        upload: (file) => {
            elements["image-input"].files = [file];
            return imageListeners.get("change")();
        },
        markdown: () => fields.markdown.value,
        uploadStatus: () => elements["image-status"].textContent,
    };
}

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
    assert.equal(editor.sharing(), origin + publicPath);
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
    assert.equal(editor.sharing(), undefined);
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

test("upload inserts a private Markdown image and a subsequent Publish includes it", async () => {
    const path = "/media/images/123e4567-e89b-42d3-a456-426614174000";
    const file = {type: "image/png", size: 125};
    let payload;
    const editor = openEditor({
        locks: {request: (key, run) => {
            assert.equal(key, "markletto-create-draft");
            return run();
        }},
        fetch: async (url, options) => {
            if (url === "/media/images") {
                assert.equal(options.body, file);
                assert.equal(options.headers["Content-Type"], "image/png");
                assert.equal(options.headers["X-Markletto-Intent"], "author-write");
                return createResponse(path);
            }
            payload = JSON.parse(options.body);
            return createResponse();
        },
    });
    await editor.upload(file);
    assert.equal(editor.warning(), true);
    assert.equal(editor.markdown(), `![Image](${path})`);
    await editor.publish();
    assert.equal(payload.markdown, editor.markdown());
    assert.equal(editor.warning(), false);
});

test("rejected upload does not insert a link or mark the editor dirty", async () => {
    const editor = openEditor({
        articlePath: publicPath,
        locks: {request: (_key, run) => run()},
        fetch: async () => ({status: 415}),
    });
    await editor.upload({type: "image/png", size: 125});
    assert.match(editor.uploadStatus(), /not a supported image/);
    assert.equal(editor.markdown(), "# Text");
    assert.equal(editor.warning(), false);
});

test("insertion at the Markdown limit succeeds, but newer text cannot exceed it", async () => {
    const path = "/media/images/123e4567-e89b-42d3-a456-426614174000";
    const insertion = `\n\n![Image](${path})`;
    const fits = "x".repeat(200_000 - insertion.length);
    const file = {type: "image/png", size: 125};
    let complete;
    const buffer = new Promise((resolve) => { complete = resolve; });
    const editor = openEditor({locks: {request: (_key, run) => run()}, fetch: () => buffer});
    editor.change("markdown", fits);
    const uploading = editor.upload(file);
    editor.change("markdown", fits + "x");
    complete(createResponse(path));
    await uploading;
    assert.ok(editor.markdown() === fits + "x", "existing Markdown must not change");
    assert.match(editor.uploadStatus(), /200,000/);

    editor.change("markdown", fits);
    await editor.upload(file);
    assert.equal(editor.markdown().length, 200_000);
    assert.ok(editor.markdown().endsWith(insertion));
});

test("the image goes at the end of the document rather than into a fenced example", async () => {
    const example = "```text\nexample\n```\n";
    const path = "/media/images/123e4567-e89b-42d3-a456-426614174000";
    const editor = openEditor({
        locks: {request: (_key, run) => run()},
        fetch: async () => createResponse(path),
    });
    editor.change("markdown", example);
    await editor.upload({type: "image/png", size: 125});
    assert.equal(editor.markdown(), `${example}\n\n![Image](${path})`);
});
