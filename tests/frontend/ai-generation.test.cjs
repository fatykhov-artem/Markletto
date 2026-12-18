const assert = require("node:assert/strict");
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

class FakeClassList {
    constructor(element) { this.element = element; }
    list() { return this.element.className.split(/\s+/).filter(Boolean); }
    contains(name) { return this.list().includes(name); }
    add(...names) {
        const set = new Set(this.list());
        for (const name of names) set.add(name);
        this.element.className = [...set].join(" ");
    }
    remove(...names) {
        const remove = new Set(names);
        this.element.className = this.list().filter(name => !remove.has(name)).join(" ");
    }
    toggle(name, force) {
        const next = force === undefined ? !this.contains(name) : !!force;
        if (next) this.add(name); else this.remove(name);
        return next;
    }
}

function selectorMatches(element, selector) {
    if (selector.includes(",")) return selector.split(",").some(part => selectorMatches(element, part.trim()));
    if (selector === "dialog[open]") return element.tagName === "DIALOG" && element.hasAttribute("open");
    if (selector.startsWith("#")) return element.id === selector.slice(1);
    if (selector.startsWith(".")) return element.classList.contains(selector.slice(1));
    const attr = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(selector);
    if (attr) {
        if (!element.hasAttribute(attr[1])) return false;
        return attr[2] === undefined || element.getAttribute(attr[1]) === attr[2];
    }
    const compound = /^([a-z]+)(?:\.([\w-]+))?\[([^=\]]+)(?:="([^"]*)")?\]$/i.exec(selector);
    if (compound) {
        if (element.tagName !== compound[1].toUpperCase()) return false;
        if (compound[2] && !element.classList.contains(compound[2])) return false;
        if (!element.hasAttribute(compound[3])) return false;
        return compound[4] === undefined || element.getAttribute(compound[3]) === compound[4];
    }
    if (/^[a-z]+$/i.test(selector)) return element.tagName === selector.toUpperCase();
    return false;
}

class FakeElement {
    constructor(tag, doc) {
        this.tagName = tag.toUpperCase();
        this.ownerDocument = doc;
        this.parentElement = null;
        this.children = [];
        this.listeners = new Map();
        this.id = "";
        this.className = "";
        this._attrs = new Map();
        this._text = "";
        this.dataset = {};
        this.style = {height: "", props: {}, setProperty(name, value) { this.props[name] = value; }};
        this.classList = new FakeClassList(this);
        this.hidden = false;
        this.disabled = false;
        this.value = "";
        this.type = "";
        this.placeholder = "";
        this.checked = false;
        this.name = "";
        this.scrollHeight = 40;
        this.scrollTop = 0;
    }
    get textContent() {
        if (this.children.length) return this.children.map(child => child.textContent).join("");
        return this._text;
    }
    set textContent(value) { this._text = String(value); }
    get lastElementChild() { return this.children.at(-1) || null; }
    setAttribute(name, value) {
        const text = String(value);
        this._attrs.set(name, text);
        if (name === "id") this.id = text;
        else if (name === "class") this.className = text;
        else if (name.startsWith("data-")) {
            const key = name.slice(5).replace(/-([a-z])/g, (_, char) => char.toUpperCase());
            this.dataset[key] = text;
        }
        if (name === "hidden") this.hidden = true;
    }
    getAttribute(name) {
        if (name === "id") return this.id;
        if (name === "class") return this.className;
        if (this._attrs.has(name)) return this._attrs.get(name);
        return null;
    }
    hasAttribute(name) { return this._attrs.has(name); }
    removeAttribute(name) { this._attrs.delete(name); }
    append(...nodes) {
        for (const node of nodes) {
            if (node.parentElement) {
                const index = node.parentElement.children.indexOf(node);
                if (index >= 0) node.parentElement.children.splice(index, 1);
            }
            node.parentElement = this;
            this.children.push(node);
        }
    }
    replaceChildren(...nodes) {
        for (const child of this.children) child.parentElement = null;
        this.children = [];
        this.append(...nodes);
    }
    addEventListener(type, callback) {
        if (!this.listeners.has(type)) this.listeners.set(type, []);
        this.listeners.get(type).push(callback);
    }
    emit(event) {
        event.target ??= this;
        event.currentTarget = this;
        for (const callback of this.listeners.get(event.type) || []) callback.call(this, event);
        if (event.bubbles !== false && this.parentElement) this.parentElement.emit(event);
        else if (event.bubbles !== false) this.ownerDocument.emit(event);
    }
    closest(selector) {
        for (let node = this; node; node = node.parentElement) {
            if (selectorMatches(node, selector)) return node;
        }
        return null;
    }
    contains(node) {
        for (let current = node; current; current = current.parentElement) {
            if (current === this) return true;
        }
        return false;
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
    querySelectorAll(selector) {
        const found = [];
        const visit = node => {
            for (const child of node.children) {
                if (selectorMatches(child, selector)) found.push(child);
                visit(child);
            }
        };
        visit(this);
        return found;
    }
    focus() { this.ownerDocument.activeElement = this; }
    cloneNode(deep = false) {
        const clone = new FakeElement(this.tagName.toLowerCase(), this.ownerDocument);
        clone.id = this.id;
        clone.className = this.className;
        clone._text = this._text;
        clone._attrs = new Map(this._attrs);
        clone.dataset = {...this.dataset};
        clone.hidden = this.hidden;
        clone.disabled = this.disabled;
        clone.value = this.value;
        clone.type = this.type;
        clone.name = this.name;
        clone.checked = this.checked;
        clone.placeholder = this.placeholder;
        if (deep) for (const child of this.children) clone.append(child.cloneNode(true));
        return clone;
    }
    getBoundingClientRect() { return {top: 0, left: 0, bottom: 0, right: 0, width: 0, height: 0}; }
    scrollIntoView() {}
}

class FakeDocument {
    constructor() {
        this.roots = [];
        this.listeners = new Map();
        this.activeElement = null;
        this.defaultView = null;
    }
    createElement(tag) { return new FakeElement(tag, this); }
    addEventListener(type, callback) {
        if (!this.listeners.has(type)) this.listeners.set(type, []);
        this.listeners.get(type).push(callback);
    }
    emit(event) {
        for (const callback of this.listeners.get(event.type) || []) callback.call(this, event);
    }
    getElementById(id) {
        const lookup = `#${id}`;
        for (const root of this.roots) {
            if (selectorMatches(root, lookup)) return root;
            const found = root.querySelector(lookup);
            if (found) return found;
        }
        return null;
    }
    querySelector(selector) {
        for (const root of this.roots) {
            if (selectorMatches(root, selector)) return root;
            const found = root.querySelector(selector);
            if (found) return found;
        }
        return null;
    }
}

function fire(element, type, properties = {}) {
    const event = {
        type, bubbles: true, defaultPrevented: false,
        preventDefault() { this.defaultPrevented = true; },
        ...properties,
    };
    element.emit(event);
    return event;
}

function deferred() {
    let resolve, reject;
    const promise = new Promise((done, fail) => { resolve = done; reject = fail; });
    return {promise, resolve, reject};
}

function buildPanel(doc) {
    const make = (tag, options = {}) => {
        const element = doc.createElement(tag);
        if (options.id) element.id = options.id;
        if (options.className) element.className = options.className;
        if (options.text) element._text = options.text;
        if (options.hidden) element.hidden = true;
        for (const [name, value] of Object.entries(options.attrs || {})) element.setAttribute(name, value);
        Object.assign(element.dataset, options.dataset || {});
        return element;
    };
    const panel = make("section", {id: "ask-ai", className: "ask-ai", hidden: true});
    const resizeHandle = make("div", {id: "resize-handle", className: "ai-resize-handle"});
    resizeHandle.append(make("span"));
    const backdrop = make("div", {id: "ai-backdrop", hidden: true});
    const header = make("header", {className: "ai-header"});
    const titleNode = make("span", {id: "panel-title", hidden: true});
    const clearButton = make("button", {id: "clear", hidden: true, text: "Clear"});
    const closeButton = make("button", {id: "close"});
    header.append(titleNode, clearButton, closeButton);
    const contextBox = make("div", {id: "context", hidden: true});
    const contextText = make("blockquote", {id: "context-text"});
    const removeContext = make("button", {id: "remove-context"});
    contextBox.append(contextText, removeContext);
    const intro = make("p", {id: "intro", hidden: true, text: "Hey! I'm your writing companion in Markletto.\nI can help you find the right words, refine your writing\nstyle, or turn a rough idea into something great.\nLet's create something worth reading! ✨"});
    const scroller = make("div", {id: "history-scroll", className: "ai-scroll", hidden: true});
    const history = make("div", {id: "history"});
    scroller.append(history);
    const notice = make("div", {id: "notice", hidden: true});
    const noticeText = make("p", {id: "notice-text"});
    notice.append(noticeText);
    const lifecycle = make("section", {id: "lifecycle", hidden: true});
    const loadingModel = make("p", {id: "loading-model"});
    const loadingLabel = make("p", {id: "loading-label"});
    const percent = make("span", {id: "percent"});
    const progress = make("div", {id: "progress", hidden: true});
    lifecycle.append(loadingModel, loadingLabel, percent, progress);
    const errorBox = make("section", {id: "error-box", hidden: true});
    const errorTitle = make("strong", {id: "error-title"});
    const errorDescription = make("p", {id: "error-description"});
    errorBox.append(errorTitle, errorDescription);
    const picker = make("section", {id: "picker", hidden: true});
    const pickerHead = make("div", {className: "picker-heading ai-picker-heading"});
    const pickerTitle = make("h2", {id: "picker-title", text: "Choose a model"});
    const freeSpaceWrap = make("span", {className: "free-space ai-free-space"});
    const freeSpace = make("strong", {id: "free-space", text: "Unknown"});
    freeSpaceWrap.append(freeSpace);
    pickerHead.append(pickerTitle, freeSpaceWrap);
    const modelList = make("div", {id: "model-list"});
    const spaceWarning = make("p", {id: "space-warning", hidden: true});
    const pickerError = make("p", {id: "picker-error", hidden: true});
    const cancelChange = make("button", {id: "cancel-change", hidden: true});
    const install = make("button", {id: "install"});
    picker.append(pickerHead, modelList, spaceWarning, pickerError, cancelChange, install);
    const deleteConfirm = make("dialog", {id: "delete-confirm", hidden: true});
    const deleteDescription = make("p", {id: "delete-description"});
    const deleteCancel = make("button", {attrs: {value: "cancel"}, text: "Cancel"});
    deleteCancel.value = "cancel";
    const deleteConfirmButton = make("button", {attrs: {value: "delete"}, text: "Delete"});
    deleteConfirmButton.value = "delete";
    deleteConfirm.append(deleteDescription, deleteCancel, deleteConfirmButton);
    const chatFooter = make("footer", {id: "chat-footer"});
    const modelLabel = make("div", {id: "model-label", className: "composer-toolbar"});
    const modelName = make("span", {id: "model-name"});
    const modelStatus = make("span", {id: "model-status", hidden: true});
    const changeModel = make("button", {id: "change-model", className: "model-chip"});
    changeModel.append(modelName, modelStatus);
    const generatingLabel = make("div", {id: "generating-label", className: "generating-label", hidden: true, text: "Generating…"});
    modelLabel.append(changeModel, generatingLabel);
    const form = make("form", {id: "composer", className: "ai-composer"});
    const field = make("textarea", {id: "prompt"});
    const send = make("button", {id: "send", className: "send-button ai-submit"});
    send.type = "submit";
    send.disabled = true;
    send.setAttribute("aria-label", "Send prompt");
    const sendIcon = make("img", {
        id: "send-icon",
        attrs: {src: "/static/icons/markletto/arrow-up.svg"},
        dataset: {stopIcon: "/static/icons/markletto/stop.svg"},
    });
    send.append(sendIcon);
    form.append(field, send);
    chatFooter.append(modelLabel, form);
    panel.append(resizeHandle, header, contextBox, intro, scroller, notice, lifecycle, errorBox, picker, chatFooter);
    const copyTemplate = make("template", {id: "message-copy-button"});
    const copyButton = make("button", {className: "icon-button message-copy"});
    copyButton.setAttribute("title", "Copy");
    copyButton.setAttribute("aria-label", "Copy response");
    const copyUse = make("use");
    copyUse.setAttribute("href", "#ai-i-copy");
    const copyLabel = make("span", {className: "copy-label", hidden: true, text: "Copied"});
    copyButton.append(copyUse, copyLabel);
    copyTemplate.content = {firstElementChild: copyButton};
    return {
        panel, resizeHandle, backdrop, field, form, send, sendIcon, clearButton, changeModel, closeButton,
        modelLabel, modelName, modelStatus, header, history, notice, noticeText, progress, picker,
        generatingLabel, contextBox, contextText, removeContext, cancelChange, install, scroller, historyScroll: scroller,
        modelList, freeSpace, freeSpaceWrap, spaceWarning, pickerError, deleteConfirm, deleteDescription,
        deleteCancel, deleteConfirmButton, titleNode, intro, lifecycle, loadingModel, loadingLabel, percent,
        errorBox, errorTitle, errorDescription, chatFooter, copyTemplate,
    };
}

async function createFixture({
    source, from, to, storage, sheet = false, ready = true, scope = "new",
    cache = null, estimate = {quota: 4e9, usage: 0.8e9}, deleteFails = false,
}) {
    const [{openMarkdown}, {createEditorState}, {TextSelection}, ai] = await Promise.all([
        import("../../app/editor/markdown.mjs"),
        import("../../app/editor/behavior.mjs"),
        import("prosemirror-state"),
        import("../../app/editor/ai/selection-edit.mjs"),
    ]);
    const doc = new FakeDocument();
    const elements = buildPanel(doc);
    const editorForm = doc.createElement("form");
    editorForm.id = "draft-editor";
    editorForm.dataset = {aiScope: scope};
    const title = doc.createElement("textarea");
    title.id = "draft-title";
    title.value = "Article title";
    const toolbar = doc.createElement("div");
    const editButton = doc.createElement("button");
    editButton.setAttribute("data-ai-edit", "");
    toolbar.append(editButton);
    const generateButton = doc.createElement("button");
    generateButton.setAttribute("data-ai-generate", "");
    const aiToggle = doc.createElement("button");
    aiToggle.id = "editor-ai";
    aiToggle.setAttribute("aria-expanded", "false");
    doc.roots.push(elements.panel, elements.backdrop, elements.deleteConfirm, elements.copyTemplate,
        editorForm, title, toolbar, generateButton, aiToggle);

    let estimateValue = estimate;
    const win = {
        localStorage: storage || memoryStorage(),
        navigator: {storage: {estimate: async () => estimateValue}},
        matchMedia: () => ({matches: sheet, addEventListener() {}}),
        innerHeight: 900,
        addEventListener() {}, removeEventListener() {},
        setTimeout: (callback, ms) => setTimeout(callback, ms),
        clearTimeout: id => clearTimeout(id),
    };
    doc.defaultView = win;

    let state = createEditorState(openMarkdown(source).doc);
    state = state.reconfigure({plugins: [...state.plugins, ai.aiResultHighlight()]});
    if (typeof from === "number" && typeof to === "number") {
        state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, from, to)));
    }
    const calls = [];
    const budgets = [];
    const pending = [];
    const deleteCalls = [];
    let cacheState = cache || {complete: ["model"], local: ["model"], unknown: []};
    const service = {
        state: ready
            ? {phase: "ready", selected: "model", active: "model", ready: true, progress: null, error: null}
            : {phase: "idle", selected: "model", active: null, ready: false, progress: null, error: null},
        busy: false,
        listeners: new Set(),
        subscribe(listener) { this.listeners.add(listener); listener(this.state); return () => this.listeners.delete(listener); },
        emitState(changes) {
            this.state = {...this.state, ...changes};
            for (const listener of this.listeners) listener(this.state);
        },
        async cacheStatus() {
            return {
                complete: [...cacheState.complete], local: [...cacheState.local],
                unknown: [...(cacheState.unknown || [])],
            };
        },
        async cachedModels() { return [...cacheState.complete]; },
        async deleteModel(id) {
            deleteCalls.push(id);
            if (deleteFails) return false;
            cacheState = {
                complete: cacheState.complete.filter(item => item !== id),
                local: cacheState.local.filter(item => item !== id),
                unknown: (cacheState.unknown || []).filter(item => item !== id),
            };
            return true;
        },
        async budget(operation) { budgets.push(operation); return {used: 10, limit: 100, issue: null, total: 10, output: 90}; },
        generateOperation(operation) {
            calls.push(operation);
            const request = deferred();
            pending.push(request);
            return request.promise;
        },
        cancel() { return Promise.resolve(true); },
    };
    let updateEditor = () => {};
    const view = {
        get state() { return state; },
        dispatch(tr) {
            state = state.apply(tr);
            updateEditor(tr);
        },
        focus() { doc.activeElement = null; },
    };
    const mounted = ai.mountSelectionEdit(view, toolbar, elements.panel, service);
    aiToggle.addEventListener("click", () => service.togglePanel?.());
    updateEditor = mounted.update;
    return {
        ...elements, doc, win, view, service, calls, budgets, pending, deleteCalls, editButton, editorForm, aiToggle, ai, TextSelection,
        get cacheState() { return cacheState; },
        setEstimate(next) { estimateValue = next; },
        get state() { return state; },
        markdown() { return openMarkdown("").toMarkdown(state.doc); },
        toMarkdown: openMarkdown("").toMarkdown,
        async settle(ms = 120) { await new Promise(resolve => setTimeout(resolve, ms)); },
        openPanel() { service.openPanel(); },
        togglePanel() { service.togglePanel(); },
        openGenerate(at) { mounted.openGenerate(at); },
        async submit(value) {
            this.typeDraft(value);
            await this.settle(120);
            elements.form.emit({type: "submit", bubbles: true, defaultPrevented: false, preventDefault() {}});
        },
        typeDraft(value) {
            elements.field.value = value;
            elements.field.emit({type: "input", bubbles: true, defaultPrevented: false, preventDefault() {}});
        },
    };
}

test("resultTarget keeps inline edits editable and anchors block/generated results after the output", async () => {
    const [{openMarkdown}, {createEditorState}, {TextSelection}, {resultTarget, selectionTarget, rewriteSelection, insertGenerated}] =
        await Promise.all([
            import("../../app/editor/markdown.mjs"), import("../../app/editor/behavior.mjs"),
            import("prosemirror-state"), import("../../app/editor/ai/selection-edit.mjs"),
        ]);
    const {doc} = openMarkdown("Before old after.");
    let state = createEditorState(doc);
    state = state.apply(state.tr.setSelection(TextSelection.create(doc, 8, 11)));
    const target = selectionTarget(state);
    const inline = rewriteSelection(state, target, "***new***");
    let from = 0, end = 0;
    inline.mapping.maps[0].forEach((_a, _b, start, stop) => { from = start; end = stop; });
    const nextInline = resultTarget(inline.doc, from, end);
    assert.equal(nextInline.mode, "edit");
    assert.equal(nextInline.text, "***new***");
    assert.equal(nextInline.doc, inline.doc);

    const blockSource = openMarkdown("old").doc;
    let blockState = createEditorState(blockSource);
    blockState = blockState.apply(blockState.tr.setSelection(TextSelection.create(blockSource, 1, 4)));
    const block = rewriteSelection(blockState, selectionTarget(blockState), "## New");
    from = 0; end = 0;
    block.mapping.maps[0].forEach((_a, _b, start, stop) => { from = start; end = stop; });
    const nextBlock = resultTarget(block.doc, from, end);
    assert.equal(nextBlock.mode, "generate");
    assert.equal(nextBlock.doc, block.doc);
    assert.equal(nextBlock.at <= block.doc.content.size, true);

    const generated = insertGenerated(state, state.doc.firstChild.nodeSize, "## Heading\n\nText");
    from = 0; end = 0;
    generated.mapping.maps[0].forEach((_a, _b, start, stop) => { from = start; end = stop; });
    const nextGenerated = resultTarget(generated.doc, from, end);
    assert.equal(nextGenerated.mode, "generate");
    assert.deepEqual(generated.doc.child(1).type.name, "heading");
});

test("generation state replaces Send with Stop while keeping the field editable and preserving the next draft", async () => {
    const fixture = await createFixture({source: "Before old after.", from: 8, to: 11});
    fixture.openPanel();
    await fixture.settle(20);
    await fixture.submit("Make it new");
    assert.equal(fixture.calls.length, 1);
    assert.deepEqual(fixture.calls[0], {
        mode: "edit", instruction: "Make it new", selection: "old", history: [], title: "Article title",
    });
    assert.equal(fixture.panel.dataset.state, "generating");
    assert.equal(fixture.generatingLabel.hidden, false);
    assert.equal(fixture.field.disabled, false);
    assert.equal(fixture.send.type, "button");
    assert.equal(fixture.send.classList.contains("is-stop"), true);
    assert.equal(fixture.send.getAttribute("aria-label"), "Stop generation");
    assert.equal(fixture.sendIcon.getAttribute("src"), "/static/icons/markletto/stop.svg");
    assert.equal(fixture.send.disabled, false);
    assert.equal(fixture.changeModel.hidden, false);
    assert.equal(fixture.changeModel.disabled, true);
    assert.equal(fixture.clearButton.disabled, true);
    assert.equal(fixture.field.value, "");

    fixture.typeDraft("Next prompt");
    assert.equal(fixture.field.value, "Next prompt");
    assert.equal(fixture.send.classList.contains("is-stop"), true);
    fixture.form.emit({type: "submit", bubbles: true, defaultPrevented: false, preventDefault() {}});
    assert.equal(fixture.calls.length, 1, "parallel generation must not start");

    fixture.pending[0].resolve("***new***");
    await fixture.settle(120);
    assert.equal(fixture.toMarkdown(fixture.state.doc), "Before ***new*** after.");
    assert.equal(fixture.panel.hidden, false);
    assert.notEqual(fixture.panel.dataset.state, "generating");
    assert.equal(fixture.generatingLabel.hidden, true);
    assert.equal(fixture.send.type, "submit");
    assert.equal(fixture.send.classList.contains("is-stop"), false);
    assert.equal(fixture.send.getAttribute("aria-label"), "Send prompt");
    assert.equal(fixture.sendIcon.getAttribute("src"), "/static/icons/markletto/arrow-up.svg");
    assert.equal(fixture.field.value, "Next prompt");
    assert.equal(fixture.changeModel.hidden, false);
    assert.equal(fixture.changeModel.disabled, false);
    assert.equal(fixture.clearButton.disabled, false);
    assert.equal(fixture.send.disabled, false);
    assert.equal(fixture.win.localStorage.getItem("markletto.ai.history.v1:new"), null);
    assert.equal(fixture.history.children.length, 2);
    assert.match(fixture.history.children[0].textContent, /Make it new/);
    assert.match(fixture.history.children[1].textContent, /\*\*\*new\*\*\*/);

    fixture.form.emit({type: "submit", bubbles: true, defaultPrevented: false, preventDefault() {}});
    await fixture.settle(20);
    assert.equal(fixture.calls.length, 2);
    assert.equal(fixture.calls[1].mode, "edit");
    assert.equal(fixture.calls[1].selection, "***new***");
    assert.equal(fixture.calls[1].history.length, 2);
});

test("Stop interrupts generation, preserves history and draft, ignores late results and restores Send", async () => {
    const scope = "article:/articles/test";
    const storage = memoryStorage({
        [`markletto.ai.history.v1:${scope}`]: JSON.stringify({
            version: 1,
            messages: [{role: "user", text: "Earlier"},{role: "assistant", text: "Answer", inserted: true}],
        }),
    });
    const fixture = await createFixture({source: "Before old after.", from: 8, to: 11, storage, scope});
    let cancelCalls = 0;
    fixture.service.cancel = async () => {
        cancelCalls++;
        fixture.pending[0].reject(Object.assign(new Error("cancelled"), {code: "cancelled"}));
        return true;
    };
    fixture.openPanel();
    await fixture.settle(20);
    await fixture.submit("Replace it");
    fixture.typeDraft("Keep this next ask");
    fire(fixture.send, "click");
    await fixture.settle(120);
    assert.equal(cancelCalls, 1);
    assert.equal(fixture.toMarkdown(fixture.state.doc), "Before old after.");
    assert.equal(fixture.panel.hidden, false);
    assert.notEqual(fixture.panel.dataset.state, "generating");
    assert.equal(fixture.generatingLabel.hidden, true);
    assert.equal(fixture.send.type, "submit");
    assert.equal(fixture.send.classList.contains("is-stop"), false);
    assert.equal(fixture.send.getAttribute("aria-label"), "Send prompt");
    assert.equal(fixture.field.value, "Keep this next ask");
    assert.equal(fixture.notice.hidden, false);
    assert.equal(fixture.noticeText.textContent, "Generation cancelled.");
    const saved = JSON.parse(storage.getItem(`markletto.ai.history.v1:${scope}`)).messages;
    assert.deepEqual(saved, [
        {role: "user", text: "Earlier"},
        {role: "assistant", text: "Answer", inserted: true},
    ]);
    assert.equal(fixture.history.children.length, 2);

    const late = await createFixture({source: "Before old after.", from: 8, to: 11});
    late.service.cancel = async () => true;
    late.openPanel();
    await late.settle(20);
    await late.submit("Replace it");
    late.typeDraft("Next draft survives");
    fire(late.send, "click");
    late.pending[0].resolve("late output");
    await late.settle(120);
    assert.equal(late.toMarkdown(late.state.doc), "Before old after.");
    assert.equal(late.field.value, "Next draft survives");
    assert.equal(late.send.type, "submit");
    assert.equal(late.send.classList.contains("is-stop"), false);
    assert.equal(late.send.disabled, false);
});

test("generation errors stay in the panel, leave the article unchanged and allow a manual retry", async () => {
    const fixture = await createFixture({source: "Before old after.", from: 8, to: 11});
    fixture.openPanel();
    await fixture.settle(20);
    await fixture.submit("Replace it");
    fixture.pending[0].reject(new Error("model failure"));
    await fixture.settle(120);
    assert.equal(fixture.toMarkdown(fixture.state.doc), "Before old after.");
    assert.equal(fixture.panel.hidden, false);
    assert.equal(fixture.notice.hidden, false);
    assert.equal(fixture.notice.dataset.error, "true");
    assert.equal(fixture.noticeText.textContent, "Generation failed. Try again.");
    assert.equal(fixture.field.value, "Replace it");
    assert.equal(fixture.send.type, "submit");
    assert.equal(fixture.send.disabled, false);
    assert.equal(fixture.calls.length, 1);
    fixture.form.emit({type: "submit", bubbles: true, defaultPrevented: false, preventDefault() {}});
    assert.equal(fixture.calls.length, 2);
});

test("an invalid source range is never overwritten and reports the problem", async () => {
    const fixture = await createFixture({source: "Before old after.", from: 8, to: 11});
    fixture.openPanel();
    await fixture.settle(20);
    await fixture.submit("Replace it");
    fixture.view.dispatch(fixture.state.tr.insertText("X", 9));
    fixture.pending[0].resolve("replacement");
    await fixture.settle(120);
    assert.equal(fixture.toMarkdown(fixture.state.doc), "Before oXld after.");
    assert.equal(fixture.notice.hidden, false);
    assert.equal(fixture.noticeText.textContent,
        "The selected text changed. Close this panel and select it again.");
    assert.equal(fixture.notice.dataset.error, "true");
    assert.equal(fixture.history.children.length, 2);
    assert.match(fixture.history.lastElementChild.textContent, /replacement/);
});

test("context removal is blocked while generating so the active edit target stays intact", async () => {
    const fixture = await createFixture({source: "Before old after.", from: 8, to: 11});
    fixture.openPanel();
    await fixture.settle(20);
    await fixture.submit("Replace it");
    assert.equal(fixture.removeContext.disabled, true);
    fire(fixture.removeContext, "click");
    assert.equal(fixture.contextBox.hidden, false);
    fixture.pending[0].resolve("**new**");
    await fixture.settle(120);
    assert.equal(fixture.toMarkdown(fixture.state.doc), "Before **new** after.");
    assert.equal(fixture.history.children.length, 2);
    assert.match(fixture.history.children[1].textContent, /\*\*new\*\*/);
});

test("Delete context removes selected text without touching article, history, draft or later edit target", async () => {
    const selected = "Long selected text with details ".repeat(8).trim();
    const source = `Before ${selected} after.`;
    const scope = "article:/articles/test";
    const storage = memoryStorage({
        [`markletto.ai.history.v1:${scope}`]: JSON.stringify({
            version: 1,
            messages: [
                {role: "user", text: "Earlier"},
                {role: "assistant", text: "Answer", inserted: true},
                {role: "user", text: "Follow-up"},
                {role: "assistant", text: "Second answer", inserted: true},
            ],
        }),
    });
    const fixture = await createFixture({source, from: 8, to: 8 + selected.length, storage, scope});
    fixture.openPanel();
    await fixture.settle(20);
    assert.equal(fixture.contextBox.hidden, false);
    assert.equal(fixture.contextText.textContent, selected);
    assert.equal(fixture.history.children.length, 4);
    assert.equal(fixture.contextBox.parentElement, fixture.panel);
    assert.equal(fixture.scroller.contains(fixture.contextBox), false);
    fixture.typeDraft("Write a closing note");
    await fixture.settle(120);
    assert.ok(fixture.budgets.some(operation =>
        operation.mode === "edit" && operation.selection === selected &&
        operation.instruction === "Write a closing note"));
    const callsBefore = fixture.calls.length;
    const articleBefore = fixture.toMarkdown(fixture.state.doc);
    fire(fixture.removeContext, "click");
    await fixture.settle(120);
    assert.equal(fixture.contextBox.hidden, true);
    assert.equal(fixture.contextText.textContent, "");
    assert.equal(fixture.field.value, "Write a closing note");
    assert.equal(fixture.history.children.length, 4);
    assert.equal(fixture.toMarkdown(fixture.state.doc), articleBefore);
    const lastBudget = fixture.budgets.at(-1);
    assert.equal(lastBudget.mode, "generate");
    assert.equal(lastBudget.instruction, "Write a closing note");
    assert.equal("selection" in lastBudget, false);
    assert.equal(lastBudget.history.length, 4);
    await fixture.submit("Write a closing note");
    assert.equal(fixture.calls.length, callsBefore + 1);
    assert.equal(fixture.calls.at(-1).mode, "generate");
    assert.equal("selection" in fixture.calls.at(-1), false);
    assert.equal(fixture.calls.at(-1).history.length, 4);
    fixture.pending.at(-1).resolve("Closing note");
    await fixture.settle(120);
    assert.ok(fixture.toMarkdown(fixture.state.doc).includes(selected));
    assert.ok(fixture.toMarkdown(fixture.state.doc).includes("Closing note"));
});

test("Clear removes only conversation history and keeps selected text, target, model and panel settings", async () => {
    const selected = "old";
    const source = "Before old after.";
    const scope = "article:/articles/test";
    const historyKey = `markletto.ai.history.v1:${scope}`;
    const storage = memoryStorage({
        [historyKey]: JSON.stringify({
            version: 1,
            messages: [{role: "user", text: "Earlier"}, {role: "assistant", text: "Answer", inserted: true}],
        }),
        "markletto.ai.model": "model",
        "markletto.ai.panel-height": "360",
    });
    const fixture = await createFixture({source, from: 8, to: 11, storage, scope});
    fixture.openPanel();
    await fixture.settle(20);
    assert.equal(fixture.contextBox.hidden, false);
    assert.equal(fixture.contextText.textContent, selected);
    assert.equal(fixture.history.children.length, 2);
    assert.equal(fixture.clearButton.disabled, false);

    fire(fixture.clearButton, "click");
    await fixture.settle(120);
    assert.equal(fixture.history.children.length, 0);
    assert.equal(fixture.contextBox.hidden, false);
    assert.equal(fixture.contextText.textContent, selected);
    assert.equal(fixture.toMarkdown(fixture.state.doc), source);
    assert.equal(storage.getItem(historyKey), null);
    assert.equal(storage.getItem("markletto.ai.model"), "model");
    assert.equal(storage.getItem("markletto.ai.panel-height"), "360");
    assert.equal(fixture.service.state.active, "model");
    assert.equal(fixture.clearButton.disabled, true);

    await fixture.submit("Rewrite it");
    assert.equal(fixture.calls.length, 1);
    assert.deepEqual(fixture.calls[0], {
        mode: "edit", instruction: "Rewrite it", selection: selected, history: [], title: "Article title",
    });
    fixture.pending[0].resolve("new");
    await fixture.settle(120);
    assert.equal(fixture.toMarkdown(fixture.state.doc), "Before new after.");

    const reopened = await createFixture({source, from: 8, to: 11, storage, scope});
    reopened.openPanel();
    await reopened.settle(20);
    assert.equal(reopened.history.children.length, 2, "new exchange is persisted after clear");
    fire(reopened.clearButton, "click");
    await reopened.settle(120);
    assert.equal(storage.getItem(historyKey), null);

    const reloaded = await createFixture({source, from: 8, to: 11, storage, scope});
    reloaded.openPanel();
    await reloaded.settle(20);
    assert.equal(reloaded.history.children.length, 0, "cleared history must not return after reload");
    assert.equal(reloaded.contextBox.hidden, false);
    assert.equal(reloaded.contextText.textContent, selected);
    assert.equal(reloaded.panel.dataset.state, "selection");
    fire(reloaded.removeContext, "click");
    await reloaded.settle(120);
    assert.equal(reloaded.contextBox.hidden, true);
    assert.equal(reloaded.history.children.length, 0);
    assert.equal(storage.getItem(historyKey), null);
});

test("resize handle changes only height, clamps to 80% viewport and persists across reopen and reload", async () => {
    const storage = memoryStorage();
    const fixture = await createFixture({source: "Before old after.", from: 8, to: 11, storage});
    fixture.panel.getBoundingClientRect = () => ({top: 0, left: 0, bottom: 360, right: 560, width: 560, height: 360});
    fixture.scroller.getBoundingClientRect = () => ({top: 100, left: 0, bottom: 220, right: 560, width: 560, height: 120});
    fixture.openPanel();
    await fixture.settle(20);
    assert.equal(fixture.panel.dataset.state, "selection");
    assert.ok(fixture.panel.classList.contains("ai-state-enter"));
    if (fixture.contextBox) assert.equal(fixture.contextBox.hidden, false);

    fire(fixture.resizeHandle, "pointerdown", {clientY: 100, pointerId: 1, button: 0});
    assert.equal(fixture.panel.classList.contains("is-resizing"), true);
    fire(fixture.resizeHandle, "pointermove", {clientY: 20, pointerId: 1});
    assert.equal(fixture.panel.style.props["--ai-panel-height"], "440px");
    assert.equal(fixture.panel.style.props.width, undefined);
    fire(fixture.resizeHandle, "pointerup", {clientY: 20, pointerId: 1});
    assert.equal(fixture.panel.classList.contains("is-resizing"), false);
    assert.equal(storage.getItem("markletto.ai.panel-height"), "440");

    fire(fixture.resizeHandle, "pointerdown", {clientY: 100, pointerId: 2, button: 0});
    fire(fixture.resizeHandle, "pointermove", {clientY: -1000, pointerId: 2});
    fire(fixture.resizeHandle, "pointerup", {clientY: -1000, pointerId: 2});
    assert.equal(fixture.panel.style.props["--ai-panel-height"], "720px");
    assert.equal(storage.getItem("markletto.ai.panel-height"), "720");
    assert.equal(fixture.panel.getBoundingClientRect().width, 560);

    fire(fixture.closeButton, "click");
    fixture.openPanel();
    await fixture.settle(20);
    assert.equal(fixture.panel.style.props["--ai-panel-height"], "720px");

    fire(fixture.changeModel, "click");
    assert.equal(fixture.panel.dataset.state, "change-model");
    assert.equal(fixture.panel.style.props["--ai-panel-height"], "720px");
    fire(fixture.cancelChange, "click");
    assert.equal(fixture.panel.dataset.state, "selection");

    const reloaded = await createFixture({source: "Before old after.", from: 8, to: 11, storage});
    reloaded.win.visualViewport = {height: 700, addEventListener() {}};
    reloaded.openPanel();
    await reloaded.settle(20);
    assert.equal(reloaded.panel.style.props["--ai-panel-height"], "560px");
});

test("keyboard resize and empty history honor pinned elements and keep stored height equal to the applied height", async () => {
    const storage = memoryStorage({
        "markletto.ai.panel-height": "480",
    });
    const fixture = await createFixture({source: "Before old after.", from: 8, to: 11, storage});
    fixture.panel.getBoundingClientRect = () => ({top: 0, left: 0, bottom: 480, right: 560, width: 560, height: 480});
    fixture.scroller.getBoundingClientRect = () => ({top: 100, left: 0, bottom: 300, right: 560, width: 560, height: 200});
    fixture.header.getBoundingClientRect = () => ({height: 100});
    fixture.contextBox.getBoundingClientRect = () => ({height: 80});
    fixture.chatFooter.getBoundingClientRect = () => ({height: 90});
    fixture.win.getComputedStyle = () => ({
        paddingTop: "18px", paddingBottom: "18px", borderTopWidth: "1px",
        borderBottomWidth: "1px", rowGap: "14px", gap: "14px", display: "flex",
    });
    fixture.openPanel();
    await fixture.settle(20);
    assert.equal(fixture.panel.dataset.state, "selection");
    assert.equal(fixture.contextBox.hidden, false);
    assert.equal(fixture.history.children.length, 0);
    assert.equal(fixture.panel.style.props["--ai-panel-height"], "480px");

    fire(fixture.resizeHandle, "pointerdown", {clientY: 100, pointerId: 3, button: 0});
    fire(fixture.resizeHandle, "pointermove", {clientY: 160, pointerId: 3});
    fire(fixture.resizeHandle, "pointerup", {clientY: 160, pointerId: 3});
    assert.equal(fixture.panel.style.props["--ai-panel-height"], "420px");
    assert.equal(storage.getItem("markletto.ai.panel-height"), "420");

    for (let i = 0; i < 10; i++) {
        fire(fixture.resizeHandle, "keydown", {key: "ArrowDown", shiftKey: true});
    }
    const applied = fixture.panel.style.props["--ai-panel-height"];
    assert.ok(parseInt(applied, 10) >= 350, applied);
    assert.equal(applied, `${storage.getItem("markletto.ai.panel-height")}px`);
    fire(fixture.resizeHandle, "keydown", {key: "ArrowUp", shiftKey: true});
    assert.equal(fixture.panel.style.props["--ai-panel-height"],
        `${storage.getItem("markletto.ai.panel-height")}px`);
    assert.ok(parseInt(fixture.panel.style.props["--ai-panel-height"], 10) >= 350);
});

test("small resize does not ratchet the minimum in auto-height empty and selection chat states", async () => {
    const storage = memoryStorage();
    const fixture = await createFixture({source: "Before old after.", from: 8, to: 11, storage});
    fixture.panel.getBoundingClientRect = () => ({top: 0, left: 0, bottom: 280, right: 560, width: 560, height: 280});
    fixture.scroller.getBoundingClientRect = () => ({top: 100, left: 0, bottom: 100, right: 560, width: 560, height: 0});
    fixture.header.getBoundingClientRect = () => ({height: 60});
    fixture.contextBox.getBoundingClientRect = () => ({height: 80});
    fixture.chatFooter.getBoundingClientRect = () => ({height: 60});
    fixture.win.getComputedStyle = () => ({
        paddingTop: "18px", paddingBottom: "18px", borderTopWidth: "1px",
        borderBottomWidth: "1px", rowGap: "14px", gap: "14px", display: "flex",
    });
    fixture.openPanel();
    await fixture.settle(20);
    // selection + context (no history): header 60 + context 80 + footer 60
    // + intro slot 0 + padding 36 + border 2 + 3 gaps * 14 = 280.
    fire(fixture.resizeHandle, "keydown", {key: "ArrowUp"});
    assert.equal(fixture.panel.style.props["--ai-panel-height"], "296px");
    fire(fixture.resizeHandle, "keydown", {key: "ArrowDown"});
    assert.equal(fixture.panel.style.props["--ai-panel-height"], "280px");
    assert.equal(storage.getItem("markletto.ai.panel-height"), "280");

    // Pointer: up 20 and back down in the same gesture returns to the stable minimum.
    fire(fixture.resizeHandle, "pointerdown", {clientY: 100, pointerId: 7, button: 0});
    fire(fixture.resizeHandle, "pointermove", {clientY: 80, pointerId: 7});
    assert.equal(fixture.panel.style.props["--ai-panel-height"], "300px");
    fire(fixture.resizeHandle, "pointermove", {clientY: 100, pointerId: 7});
    assert.equal(fixture.panel.style.props["--ai-panel-height"], "280px");
    fire(fixture.resizeHandle, "pointerup", {clientY: 100, pointerId: 7});
    assert.equal(storage.getItem("markletto.ai.panel-height"), "280");
});

function aiPanelGeometry(fixture, heights = {}) {
    const rect = (value) => ({top: 0, left: 0, bottom: value, right: 560, width: 560, height: value});
    const sizes = {header: 40, intro: 26, footer: 93, context: 0, ...heights};
    fixture.header.getBoundingClientRect = () => rect(sizes.header);
    fixture.intro.getBoundingClientRect = () => rect(sizes.intro);
    fixture.chatFooter.getBoundingClientRect = () => rect(sizes.footer);
    fixture.contextBox.getBoundingClientRect = () => rect(sizes.context);
    fixture.scroller.getBoundingClientRect = () => rect(0);
    fixture.panel.getBoundingClientRect = () => {
        const applied = parseInt(fixture.panel.style.props["--ai-panel-height"] || "", 10);
        const height = Number.isFinite(applied) ? applied :
            sizes.header + sizes.intro + sizes.context + sizes.footer;
        return rect(height);
    };
    fixture.win.getComputedStyle = element => {
        if (element === fixture.panel) return {
            display: "flex", paddingTop: "17px", paddingBottom: "18px",
            borderTopWidth: "1px", borderBottomWidth: "1px", rowGap: "16px", gap: "16px",
        };
        if (element === fixture.intro) return {display: "block", marginTop: "10px", marginBottom: "13px"};
        return {display: "flex", marginTop: "0px", marginBottom: "0px"};
    };
    return sizes;
}

test("empty chat minimum follows content including margins and textarea growth", async () => {
    const fixture = await createFixture({source: "Plain paragraph."});
    const sizes = aiPanelGeometry(fixture);
    fixture.openPanel();
    await fixture.settle(20);
    assert.equal(fixture.panel.dataset.state, "empty");
    // header 40 + (intro 26 + margins 23) + footer 93 + frame 37 + 2 gaps 32.
    assert.equal(fixture.panel.style.props["--ai-panel-min-height"], "251px");
    assert.equal(fixture.panel.style.props["--ai-panel-height"], undefined);

    sizes.footer = 133;
    fixture.typeDraft("First line\nSecond line");
    assert.equal(fixture.panel.style.props["--ai-panel-min-height"], "291px");
    assert.equal(fixture.panel.style.props["--ai-panel-height"], undefined);
});

test("history chat keeps 200px of messages, expands on first exchange and preserves a larger stored height", async () => {
    const scope = "article:/articles/minimum";
    const historyKey = `markletto.ai.history.v1:${scope}`;
    const history = JSON.stringify({
        version: 1,
        messages: [{role: "user", text: "Hello"}, {role: "assistant", text: "Answer", inserted: true}],
    });
    const storage = memoryStorage({
        [historyKey]: history,
        "markletto.ai.panel-height": "360",
    });
    const fixture = await createFixture({source: "Plain paragraph.", storage, scope});
    aiPanelGeometry(fixture);
    fixture.openPanel();
    await fixture.settle(20);
    assert.equal(fixture.panel.dataset.hasHistory, "true");
    // header 40 + footer 93 + frame 37 + 2 gaps 32 + 200px history area.
    assert.equal(fixture.panel.style.props["--ai-panel-min-height"], "402px");
    assert.equal(fixture.panel.style.props["--ai-panel-height"], "402px");
    assert.equal(storage.getItem("markletto.ai.panel-height"), "360");

    fire(fixture.resizeHandle, "pointerdown", {clientY: 100, pointerId: 11, button: 0});
    fire(fixture.resizeHandle, "pointermove", {clientY: 400, pointerId: 11});
    assert.equal(fixture.panel.style.props["--ai-panel-height"], "402px");
    fire(fixture.resizeHandle, "pointerup", {clientY: 400, pointerId: 11});
    assert.equal(storage.getItem("markletto.ai.panel-height"), "402");

    fire(fixture.resizeHandle, "pointerdown", {clientY: 100, pointerId: 12, button: 0});
    fire(fixture.resizeHandle, "pointermove", {clientY: 50, pointerId: 12});
    assert.equal(fixture.panel.style.props["--ai-panel-height"], "452px");
    fire(fixture.resizeHandle, "pointerup", {clientY: 50, pointerId: 12});
    fire(fixture.resizeHandle, "keydown", {key: "ArrowDown", shiftKey: true});
    assert.equal(fixture.panel.style.props["--ai-panel-height"], "402px");
    assert.equal(storage.getItem("markletto.ai.panel-height"), "402");

    const larger = await createFixture({
        source: "Plain paragraph.",
        storage: memoryStorage({[historyKey]: history, "markletto.ai.panel-height": "600"}),
        scope,
    });
    aiPanelGeometry(larger);
    larger.openPanel();
    await larger.settle(20);
    assert.equal(larger.panel.style.props["--ai-panel-min-height"], "402px");
    assert.equal(larger.panel.style.props["--ai-panel-height"], "600px");
});

test("sending the first message raises a short panel to the history minimum and keeps the user height preference", async () => {
    const storage = memoryStorage({"markletto.ai.panel-height": "260"});
    const fixture = await createFixture({source: "Plain paragraph.", storage});
    aiPanelGeometry(fixture);
    fixture.openPanel();
    await fixture.settle(20);
    assert.equal(fixture.panel.dataset.state, "empty");
    assert.equal(fixture.panel.style.props["--ai-panel-min-height"], "251px");
    assert.equal(fixture.panel.style.props["--ai-panel-height"], "260px");

    await fixture.submit("First message");
    fixture.pending[0].resolve("First answer");
    await fixture.settle(120);
    assert.equal(fixture.panel.dataset.hasHistory, "true");
    assert.equal(fixture.panel.style.props["--ai-panel-min-height"], "402px");
    assert.equal(fixture.panel.style.props["--ai-panel-height"], "402px");
    assert.equal(storage.getItem("markletto.ai.panel-height"), "260");

    fire(fixture.clearButton, "click");
    await fixture.settle(120);
    assert.equal(fixture.panel.dataset.hasHistory, "false");
    assert.equal(fixture.panel.style.props["--ai-panel-min-height"], "251px");
    assert.equal(fixture.panel.style.props["--ai-panel-height"], "260px");
});

test("panel minimum height respects the 80% viewport limit on small screens", async () => {
    const {clampPanelHeight, PANEL_HEIGHT_RATIO, HISTORY_MIN_HEIGHT} =
        await import("../../app/editor/ai/prompt-panel.mjs");
    assert.equal(PANEL_HEIGHT_RATIO, 0.8);
    assert.equal(HISTORY_MIN_HEIGHT, 200);
    assert.equal(clampPanelHeight(900, 400, 394), 320);
    assert.equal(clampPanelHeight(900, 250, 247), 200);
    assert.equal(clampPanelHeight(100, 900, 247), 247);

    const scope = "article:/articles/small";
    const historyKey = `markletto.ai.history.v1:${scope}`;
    const storage = memoryStorage({
        [historyKey]: JSON.stringify({
            version: 1,
            messages: [{role: "user", text: "Hello"}, {role: "assistant", text: "Answer", inserted: true}],
        }),
        "markletto.ai.panel-height": "500",
    });
    const fixture = await createFixture({source: "Plain paragraph.", storage, scope});
    fixture.win.visualViewport = {height: 400, addEventListener() {}};
    aiPanelGeometry(fixture);
    fixture.openPanel();
    await fixture.settle(20);
    assert.equal(fixture.panel.style.props["--ai-panel-min-height"], "402px");
    assert.equal(fixture.panel.style.props["--ai-panel-height"], "320px");
    assert.ok(parseInt(fixture.panel.style.props["--ai-panel-height"], 10) <= 400 * 0.8);
    assert.equal(storage.getItem("markletto.ai.panel-height"), "500");

    fire(fixture.resizeHandle, "keydown", {key: "ArrowUp"});
    fire(fixture.resizeHandle, "keydown", {key: "ArrowDown"});
    assert.equal(fixture.panel.style.props["--ai-panel-height"], "320px");
    assert.equal(storage.getItem("markletto.ai.panel-height"), "500");
});

test("reopening the panel during a cancelled request recalculates the budget for the preserved draft", async () => {
    const fixture = await createFixture({source: "Before old after.", from: 8, to: 11});
    fixture.service.cancel = async () => true;
    fixture.openPanel();
    await fixture.settle(20);
    await fixture.submit("Replace it");
    fire(fixture.closeButton, "click");
    assert.equal(fixture.panel.hidden, true);
    fixture.openPanel();
    fixture.typeDraft("Next ask");
    fixture.pending[0].reject(Object.assign(new Error("cancelled"), {code: "cancelled"}));
    await fixture.settle(130);
    assert.equal(fixture.panel.hidden, false);
    assert.notEqual(fixture.panel.dataset.state, "generating");
    assert.equal(fixture.send.type, "submit");
    assert.equal(fixture.generatingLabel.hidden, true);
    assert.equal(fixture.field.value, "Next ask");
    assert.equal(fixture.send.disabled, false);
    assert.ok(fixture.budgets.some(operation => operation.instruction === "Next ask"));
});

test("mobile sheet is modal with a backdrop, inert editor and restores state on close", async () => {
    const fixture = await createFixture({source: "Before old after.", from: 8, to: 11, sheet: true});
    fixture.openPanel();
    assert.equal(fixture.panel.getAttribute("role"), "dialog");
    assert.equal(fixture.panel.getAttribute("aria-modal"), "true");
    assert.equal(fixture.backdrop.hidden, false);
    assert.equal(fixture.editorForm.inert, true);
    fire(fixture.backdrop, "click");
    assert.equal(fixture.panel.hidden, false, "backdrop click must not close the panel");
    fire(fixture.doc, "keydown", {key: "Escape"});
    assert.equal(fixture.panel.hidden, false, "Escape must not close the panel");
    fire(fixture.closeButton, "click");
    assert.equal(fixture.panel.hidden, true);
    assert.equal(fixture.panel.getAttribute("aria-modal"), "false");
    assert.equal(fixture.backdrop.hidden, true);
    assert.equal(fixture.editorForm.inert, false);
});

test("repeated AI entry points keep the panel open and update Selected text without resetting state", async () => {
    const scope = "article:/articles/test";
    const historyKey = `markletto.ai.history.v1:${scope}`;
    const storage = memoryStorage({
        [historyKey]: JSON.stringify({
            version: 1,
            messages: [{role: "user", text: "Earlier"}, {role: "assistant", text: "Answer", inserted: true}],
        }),
        "markletto.ai.model": "model",
        "markletto.ai.panel-height": "360",
    });
    const fixture = await createFixture({source: "Before old after.", from: 8, to: 11, storage, scope});
    fixture.openPanel();
    await fixture.settle(20);
    assert.equal(fixture.panel.hidden, false);
    assert.equal(fixture.contextText.textContent, "old");
    const historyBefore = fixture.history.children.length;
    const heightBefore = fixture.panel.style.props["--ai-panel-height"];
    assert.equal(heightBefore, "360px");
    fixture.typeDraft("Keep this draft");

    // Reopening through the non-toggle open API keeps the existing panel open.
    fixture.openPanel();
    assert.equal(fixture.panel.hidden, false);
    assert.equal(fixture.field.value, "Keep this draft");

    // Pressing the floating AI button updates Selected text and context while
    // preserving draft, history, model and height.
    fixture.view.dispatch(fixture.state.tr.setSelection(fixture.TextSelection.create(fixture.state.doc, 12, 18)));
    fire(fixture.editButton, "click");
    assert.equal(fixture.panel.hidden, false, "AI in the formatting toolbar must not close the panel");
    assert.equal(fixture.contextText.textContent, "after.");
    assert.equal(fixture.contextBox.hidden, false);
    assert.equal(fixture.field.value, "Keep this draft");
    assert.equal(fixture.history.children.length, historyBefore);
    assert.equal(storage.getItem(historyKey) !== null, true);
    assert.equal(fixture.service.state.active, "model");
    assert.equal(storage.getItem("markletto.ai.model"), "model");
    assert.equal(fixture.panel.style.props["--ai-panel-height"], heightBefore);
    fire(fixture.editButton, "click");
    assert.equal(fixture.panel.hidden, false, "repeated floating AI must not toggle the panel");
    await fixture.settle(120);
    assert.ok(fixture.budgets.some(operation => operation.mode === "edit" &&
        operation.selection === "after." && operation.instruction === "Keep this draft"));
    fire(fixture.form, "submit", {preventDefault() { this.defaultPrevented = true; }});
    assert.equal(fixture.calls.length, 1);
    assert.deepEqual(fixture.calls[0], {
        mode: "edit", instruction: "Keep this draft", selection: "after.",
        history: [{role: "user", text: "Earlier"}, {role: "assistant", text: "Answer"}],
        title: "Article title",
    });
    fixture.pending[0].resolve("rewritten");
    await fixture.settle(120);
    assert.equal(fixture.toMarkdown(fixture.state.doc), "Before old rewritten");
    assert.equal(fixture.panel.hidden, false);

    // The + menu AI anchor also updates the open panel without closing it.
    fixture.typeDraft("Another draft");
    fixture.openGenerate(fixture.state.doc.content.size);
    assert.equal(fixture.panel.hidden, false);
    assert.equal(fixture.field.value, "Another draft");
    assert.equal(fixture.contextText.textContent, "");
    fixture.openGenerate(fixture.state.doc.content.size);
    assert.equal(fixture.panel.hidden, false);
    assert.equal(fixture.field.value, "Another draft");
});

test("the dock AI button toggles the panel and reopening preserves conversation, context, model and height", async () => {
    const scope = "article:/articles/dock-toggle";
    const historyKey = `markletto.ai.history.v1:${scope}`;
    const storage = memoryStorage({
        [historyKey]: JSON.stringify({
            version: 1,
            messages: [{role: "user", text: "Earlier"}, {role: "assistant", text: "Answer", inserted: true}],
        }),
        "markletto.ai.model": "model",
        "markletto.ai.panel-height": "360",
    });
    const fixture = await createFixture({source: "Before old after.", from: 8, to: 11, storage, scope});
    assert.equal(fixture.aiToggle.getAttribute("aria-expanded"), "false");

    fire(fixture.aiToggle, "click");
    await fixture.settle(20);
    assert.equal(fixture.panel.hidden, false);
    assert.equal(fixture.aiToggle.getAttribute("aria-expanded"), "true");
    assert.equal(fixture.contextText.textContent, "old");
    assert.equal(fixture.panel.style.props["--ai-panel-height"], "360px");
    const historyBefore = fixture.history.children.length;
    assert.ok(historyBefore > 0);
    assert.equal(fixture.service.state.ready, true);
    assert.equal(fixture.service.state.active, "model");

    fire(fixture.aiToggle, "click");
    await fixture.settle(20);
    assert.equal(fixture.panel.hidden, true);
    assert.equal(fixture.aiToggle.getAttribute("aria-expanded"), "false");
    assert.equal(fixture.service.state.ready, true, "closing must not unload the model");
    assert.equal(fixture.service.state.active, "model");
    assert.equal(storage.getItem("markletto.ai.model"), "model");

    fire(fixture.aiToggle, "click");
    await fixture.settle(20);
    assert.equal(fixture.panel.hidden, false);
    assert.equal(fixture.aiToggle.getAttribute("aria-expanded"), "true");
    assert.equal(fixture.contextText.textContent, "old");
    assert.equal(fixture.history.children.length, historyBefore);
    assert.equal(fixture.panel.style.props["--ai-panel-height"], "360px");
    assert.equal(fixture.service.state.ready, true);
    assert.equal(fixture.service.state.active, "model");
});

test("Escape, backdrop and outside clicks never close the panel; only the close button does", async () => {
    const fixture = await createFixture({source: "Before old after.", from: 8, to: 11});
    fixture.openPanel();
    await fixture.settle(20);
    fixture.typeDraft("Unsent");
    fire(fixture.field, "keydown", {key: "Escape"});
    assert.equal(fixture.panel.hidden, false, "Escape must not close the panel");
    fire(fixture.doc, "keydown", {key: "Escape"});
    assert.equal(fixture.panel.hidden, false, "document Escape must not close the panel");
    fire(fixture.backdrop, "click");
    assert.equal(fixture.panel.hidden, false, "backdrop click must not close the panel");
    fire(fixture.editorForm, "click");
    assert.equal(fixture.panel.hidden, false, "outside click must not close the panel");
    fire(fixture.editButton, "click");
    assert.equal(fixture.panel.hidden, false, "repeated AI must not close the panel");
    assert.equal(fixture.field.value, "Unsent");
    fire(fixture.closeButton, "click");
    assert.equal(fixture.panel.hidden, true);
});

test("changing Selected text during generation keeps the running request target", async () => {
    const fixture = await createFixture({source: "Before old after.", from: 8, to: 11});
    fixture.openPanel();
    await fixture.settle(20);
    await fixture.submit("Replace it");
    assert.equal(fixture.calls.length, 1);
    assert.equal(fixture.calls[0].selection, "old");
    fixture.view.dispatch(fixture.state.tr.setSelection(fixture.TextSelection.create(fixture.state.doc, 12, 18)));
    assert.equal(fixture.contextText.textContent, "old");
    assert.equal(fixture.editButton.disabled, true);
    fire(fixture.editButton, "click");
    fixture.openGenerate(fixture.state.doc.content.size);
    fixture.pending[0].resolve("new");
    await fixture.settle(120);
    assert.equal(fixture.toMarkdown(fixture.state.doc), "Before new after.");
    assert.equal(fixture.calls.length, 1);
});

test("without a ready model the open panel keeps its model state and later uses the new selection", async () => {
    const fixture = await createFixture({source: "Before old after.", from: 8, to: 11, ready: false});
    fixture.openPanel();
    await fixture.settle(20);
    assert.equal(fixture.panel.dataset.state, "no-model");
    assert.equal(fixture.picker.hidden, false);
    fixture.view.dispatch(fixture.state.tr.setSelection(fixture.TextSelection.create(fixture.state.doc, 12, 18)));
    fire(fixture.editButton, "click");
    assert.equal(fixture.panel.hidden, false);
    assert.equal(fixture.panel.dataset.state, "no-model");
    assert.equal(fixture.picker.hidden, false);
    fixture.service.emitState({phase: "ready", ready: true, active: "model", selected: "model"});
    await fixture.settle(120);
    assert.equal(fixture.panel.dataset.state, "selection");
    assert.equal(fixture.contextBox.hidden, false);
    assert.equal(fixture.contextText.textContent, "after.");
    assert.ok(fixture.budgets.some(operation => operation.mode === "edit" && operation.selection === "after."));
    fixture.typeDraft("Rewrite it");
    await fixture.settle(120);
    fire(fixture.form, "submit", {preventDefault() { this.defaultPrevented = true; }});
    assert.equal(fixture.calls.at(-1).selection, "after.");
});

function modelOption(fixture, id) {
    const row = fixture.modelList.children.find(item =>
        item.querySelector("input")?.value === id);
    const label = row.children[0];
    const info = label.children[1];
    const meta = info.children[1];
    return {
        row,
        label,
        radio: label.children[0],
        info,
        meta,
        downloaded: meta.children[0],
        size: meta.children[1],
        tags: meta.children.slice(2),
        remove: row.children[1],
    };
}

test("free space comes from navigator.storage.estimate and handles unavailable or changing data", async () => {
    const [id] = (await import("../../app/editor/ai/catalog.mjs")).models.map(model => model.id);
    const fixture = await createFixture({
        source: "Text.", ready: false, cache: {complete: [id], local: [id]},
        estimate: {quota: 4e9, usage: 0.8e9},
    });
    fixture.openPanel();
    await fixture.settle(20);
    assert.equal(fixture.freeSpace.textContent, "≈ 3.2 GB");

    fixture.setEstimate({quota: 2e9, usage: 0.5e9});
    fixture.service.emitState({phase: "error", ready: false, error: "Browser storage is full."});
    await fixture.settle(20);
    assert.equal(fixture.freeSpace.textContent, "≈ 1.5 GB");

    const unknown = await createFixture({source: "Text.", ready: false, estimate: null});
    unknown.openPanel();
    await unknown.settle(20);
    assert.equal(unknown.freeSpace.textContent, "Unknown");
});

test("downloaded and partial models expose trash with confirmation; deleting updates cache and storage without selecting the model", async () => {
    const {models} = await import("../../app/editor/ai/catalog.mjs");
    const [first, second, third] = models;
    const fixture = await createFixture({
        source: "Text.", ready: false,
        cache: {complete: [first.id], local: [first.id, second.id]},
        estimate: {quota: 4e9, usage: 0.8e9},
    });
    let estimateCalls = 0;
    fixture.win.navigator.storage.estimate = async () => {
        estimateCalls++;
        return {quota: 3e9, usage: 0.5e9};
    };
    fixture.openPanel();
    await fixture.settle(20);
    const optionFirst = modelOption(fixture, first.id);
    const optionSecond = modelOption(fixture, second.id);
    const optionThird = modelOption(fixture, third.id);
    assert.equal(optionFirst.downloaded.hidden, false);
    assert.equal(optionFirst.remove.hidden, false);
    assert.equal(optionSecond.downloaded.hidden, true);
    assert.equal(optionSecond.remove.hidden, false, "partial leftovers can be removed");
    assert.equal(optionThird.remove.hidden, true);
    assert.equal(optionFirst.radio.checked, false);

    assert.equal(optionFirst.remove.getAttribute("title"), "Delete model");
    assert.equal(optionFirst.remove.getAttribute("aria-label"), "Delete Qwen2.5 0.5B Instruct");
    assert.equal(optionFirst.remove.className, "icon-button ai-model-trash");
    assert.equal(optionFirst.size.textContent, "291 MB");
    assert.equal(optionFirst.tags.length > 0, true);
    fire(optionFirst.remove, "click");
    assert.equal(optionFirst.radio.checked, false, "trash must not select the model");
    assert.equal(fixture.deleteConfirm.hidden, false);
    assert.match(fixture.deleteDescription.textContent,
        /Remove Qwen2\.5 0\.5B Instruct from local storage\? You can download it again later\./);
    assert.deepEqual(fixture.deleteCalls, []);
    fire(fixture.deleteCancel, "click");
    assert.equal(fixture.deleteConfirm.hidden, true);

    fire(optionFirst.remove, "click");
    fire(fixture.deleteConfirmButton, "click");
    await fixture.settle(30);
    assert.deepEqual(fixture.deleteCalls, [first.id]);
    assert.equal(optionFirst.downloaded.hidden, true);
    assert.equal(optionFirst.remove.hidden, true);
    assert.equal(optionSecond.remove.hidden, false);
    assert.equal(estimateCalls > 0, true);
    assert.equal(fixture.freeSpace.textContent, "≈ 2.5 GB");
    assert.equal(fixture.panel.hidden, false);

    const failing = await createFixture({
        source: "Text.", ready: false,
        cache: {complete: [first.id], local: [first.id]}, deleteFails: true,
    });
    failing.openPanel();
    await failing.settle(20);
    const failingOption = modelOption(failing, first.id);
    fire(failingOption.remove, "click");
    fire(failing.deleteConfirmButton, "click");
    await failing.settle(30);
    assert.equal(failing.pickerError.hidden, false);
    assert.match(failing.pickerError.textContent, /Could not delete this model/);
    assert.equal(failingOption.downloaded.hidden, false);
    assert.equal(failingOption.remove.hidden, false);
});

test("unverified cache entries are distinguished from missing downloads", async () => {
    const [id] = (await import("../../app/editor/ai/catalog.mjs")).models.map(model => model.id);
    const fixture = await createFixture({
        source: "Text.", ready: false, cache: {complete: [], local: [], unknown: [id]},
    });
    fixture.openPanel();
    await fixture.settle(20);
    assert.equal(fixture.pickerError.hidden, false);
    assert.match(fixture.pickerError.textContent, /Could not check some downloaded models/);
    assert.equal(modelOption(fixture, id).remove.hidden, true);
});

test("history persistence failure is reported without losing the conversation", async () => {
    const storage = memoryStorage();
    storage.setItem = () => { throw new Error("QuotaExceededError"); };
    const fixture = await createFixture({
        source: "Before old after.", from: 8, to: 11, storage, scope: "article:/articles/test",
    });
    fixture.openPanel();
    await fixture.settle(20);
    await fixture.submit("Keep this history");
    fixture.pending[0].resolve("Answer");
    await fixture.settle(120);
    assert.equal(fixture.history.children.length, 2);
    assert.equal(fixture.notice.hidden, false);
    assert.match(fixture.noticeText.textContent, /could not be saved in this browser/);
});

test("a failed history clear is reported while the panel history is cleared", async () => {
    const scope = "article:/articles/test";
    const storage = memoryStorage({
        [`markletto.ai.history.v1:${scope}`]: JSON.stringify({
            version: 1,
            messages: [{role: "user", text: "Saved ask"}, {role: "assistant", text: "Saved answer", inserted: true}],
        }),
    });
    storage.removeItem = () => { throw new Error("Storage blocked"); };
    const fixture = await createFixture({source: "Text.", storage, scope});
    fixture.openPanel();
    await fixture.settle(20);
    assert.equal(fixture.history.children.length, 2);
    fire(fixture.clearButton, "click");
    assert.equal(fixture.history.children.length, 0);
    assert.equal(fixture.notice.hidden, false);
    assert.match(fixture.noticeText.textContent, /Could not clear the saved conversation/);
});

test("pre-download warning compares download bytes with free storage, not VRAM", async () => {
    const {models} = await import("../../app/editor/ai/catalog.mjs");
    const smallCached = models.find(model => model.id === "Qwen2.5-1.5B-Instruct-q4f32_1-MLC");
    const tooLarge = models.find(model => model.id === "Phi-3.5-mini-instruct-q4f16_1-MLC");
    assert.ok(smallCached.vramMB * 1e6 > 1.5e9 && smallCached.bytes < 1.5e9);
    const fixture = await createFixture({
        source: "Text.", ready: false, cache: {complete: [], local: []},
        estimate: {quota: 2e9, usage: 0.5e9},
    });
    fixture.openPanel();
    await fixture.settle(20);
    const smallOption = modelOption(fixture, smallCached.id);
    smallOption.radio.checked = true;
    fire(smallOption.radio, "change");
    assert.equal(fixture.spaceWarning.hidden, true);
    const largeOption = modelOption(fixture, tooLarge.id);
    largeOption.radio.checked = true;
    fire(largeOption.radio, "change");
    assert.equal(fixture.spaceWarning.hidden, false);
    assert.match(fixture.spaceWarning.textContent, /2\.2 GB/);
    assert.match(fixture.spaceWarning.textContent, /1\.5 GB/);
});

test("generate inserts Markdown blocks at the original anchor and keeps the panel ready", async () => {
    const fixture = await createFixture({source: "First.\n\nSecond."});
    const {TextSelection} = fixture;
    fixture.view.dispatch(fixture.state.tr.setSelection(TextSelection.create(fixture.state.doc, 1)));
    fixture.openPanel();
    await fixture.settle(20);
    await fixture.submit("Write a section");
    assert.equal(fixture.calls[0].mode, "generate");
    fixture.pending[0].resolve("## New\n\n- One\n- Two");
    await fixture.settle(120);
    assert.equal(fixture.toMarkdown(fixture.state.doc), "First.\n\n## New\n\n* One\n* Two\n\nSecond.");
    assert.equal(fixture.panel.dataset.state, "history");
    assert.equal(fixture.send.type, "submit");
    assert.equal(fixture.generatingLabel.hidden, true);
    assert.equal(fixture.history.children.length, 2);
    assert.doesNotMatch(fixture.history.children[1].textContent, /Inserted into article/);
    assert.match(fixture.history.children[1].textContent, /## New/);
    assert.ok(fixture.history.children[1].querySelector(".message-actions"));
});

test("unsaved editor tabs keep separate in-memory AI history", async () => {
    const storage = memoryStorage();
    const first = await createFixture({source: "Before old after.", from: 8, to: 11, storage});
    first.openPanel();
    await first.settle(20);
    await first.submit("First tab ask");
    first.pending[0].resolve("first answer");
    await first.settle(120);
    assert.equal(first.history.children.length, 2);
    assert.equal(storage.values.size, 0);

    const second = await createFixture({source: "Before old after.", from: 8, to: 11, storage});
    second.openPanel();
    await second.settle(20);
    assert.equal(second.history.children.length, 0);
    await second.submit("Second tab ask");
    assert.equal(second.calls[0].history.length, 0);
    second.pending[0].resolve("second answer");
    await second.settle(120);
    assert.equal(second.history.children.length, 2);
    assert.equal(first.history.children.length, 2);
    assert.equal(storage.values.size, 0);
});

test("publishing moves the current unsaved conversation into the article scope", async () => {
    const storage = memoryStorage();
    const fixture = await createFixture({source: "Before old after.", from: 8, to: 11, storage});
    fixture.openPanel();
    await fixture.settle(20);
    await fixture.submit("Publish this chat");
    fixture.pending[0].resolve("Updated");
    await fixture.settle(120);
    fixture.editorForm.dataset.aiScope = "article:/articles/published";
    fixture.editorForm.emit({type: "markletto-ai-scope-change", bubbles: true});
    const stored = JSON.parse(storage.getItem("markletto.ai.history.v1:article:/articles/published"));
    assert.deepEqual(stored.messages.map(entry => [entry.role, entry.text]), [
        ["user", "Publish this chat"], ["assistant", "Updated"],
    ]);
    assert.equal(fixture.history.children.length, 2);
    assert.equal(storage.getItem("markletto.ai.history.v1:new"), null);
});

test("FEAT-006 header, intro, title, Clear and copy follow the graphite panel contract", async () => {
    const empty = await createFixture({source: "Text."});
    empty.openPanel();
    await empty.settle(20);
    assert.equal(empty.panel.dataset.state, "empty");
    assert.equal(empty.panel.dataset.chat, "true");
    assert.equal(empty.intro.hidden, false);
    assert.equal(empty.titleNode.hidden, true);
    assert.equal(empty.clearButton.hidden, true);
    assert.equal(empty.contextBox.hidden, true);
    assert.equal(empty.scroller.hidden, true);
    assert.equal(empty.chatFooter.hidden, false);

    const fixture = await createFixture({source: "Before old after.", from: 8, to: 11});
    fixture.openPanel();
    await fixture.settle(20);
    assert.equal(fixture.panel.dataset.state, "selection");
    assert.equal(fixture.intro.hidden, false);
    assert.equal(fixture.titleNode.hidden, false);
    assert.equal(fixture.titleNode.textContent, "Article title");
    assert.equal(fixture.clearButton.hidden, true);
    const title = fixture.doc.getElementById("draft-title");
    title.value = "Updated title";
    fire(title, "input");
    assert.equal(fixture.titleNode.textContent, "Updated title");

    await fixture.submit("Rewrite it");
    assert.equal(fixture.intro.hidden, true, "greeting hides as soon as the first message is sent");
    assert.equal(JSON.stringify(fixture.calls[0]).includes("writing companion"), false,
        "greeting text is not sent to the model");
    const captured = [];
    fixture.win.navigator.clipboard = {writeText: async text => { captured.push(text); }};
    fixture.pending[0].resolve("**new**");
    await fixture.settle(120);
    assert.equal(fixture.panel.dataset.state, "selection");
    assert.equal(fixture.intro.hidden, true);
    assert.equal(fixture.scroller.hidden, false);
    assert.equal(fixture.clearButton.hidden, false);
    const assistant = fixture.history.children[1];
    assert.equal(assistant.className, "ai-message assistant");
    assert.doesNotMatch(assistant.textContent, /Inserted into article/);
    const copy = assistant.querySelector(".message-actions").children[0];
    assert.equal(copy.getAttribute("aria-label"), "Copy response");
    const copyUse = copy.querySelector("use");
    const copyLabel = copy.querySelector(".copy-label");
    assert.equal(copyUse.getAttribute("href"), "#ai-i-copy");
    assert.equal(copyLabel.hidden, true);
    fire(copy, "click");
    await fixture.settle(5);
    assert.deepEqual(captured, ["**new**"]);
    assert.equal(copyUse.getAttribute("href"), "#ai-i-check");
    assert.equal(copyLabel.hidden, false);
    fire(fixture.clearButton, "click");
    await fixture.settle(20);
    assert.equal(fixture.titleNode.hidden, false);
    assert.equal(fixture.titleNode.textContent, "Updated title");
    assert.equal(fixture.clearButton.hidden, true);
    assert.equal(fixture.intro.hidden, false, "Clear restores the greeting for an empty history");
    fire(fixture.removeContext, "click");
    await fixture.settle(20);
    assert.equal(fixture.titleNode.hidden, true);
    assert.equal(fixture.intro.hidden, false);
});

test("FEAT-006 lifecycle, model errors and storage-full states render dedicated notices and picker", async () => {
    const fixture = await createFixture({source: "Text.", ready: false});
    fixture.openPanel();
    await fixture.settle(20);
    assert.equal(fixture.panel.dataset.state, "no-model");
    assert.equal(fixture.picker.hidden, false);
    assert.equal(fixture.chatFooter.hidden, true);
    assert.equal(fixture.intro.hidden, true);
    assert.equal(fixture.lifecycle.hidden, true);
    assert.equal(fixture.errorBox.hidden, true);

    fixture.service.emitState({phase: "downloading", progress: 0.64, ready: false, error: null});
    assert.equal(fixture.panel.dataset.state, "loading");
    assert.equal(fixture.lifecycle.hidden, false);
    assert.equal(fixture.loadingLabel.textContent, "Downloading model…");
    assert.equal(fixture.percent.textContent, "64%");
    assert.equal(fixture.progress.hidden, false);
    assert.equal(fixture.progress.getAttribute("aria-valuenow"), "64");
    assert.equal(fixture.picker.hidden, true);

    fixture.service.emitState({phase: "initializing", progress: null, ready: false, error: null});
    assert.equal(fixture.panel.dataset.state, "installing");
    assert.equal(fixture.loadingLabel.textContent, "Installing model…");
    assert.equal(fixture.percent.textContent, "100%");

    fixture.service.emitState({
        phase: "error", ready: false,
        error: "Browser storage is full. Free up space or choose a smaller model.",
    });
    assert.equal(fixture.panel.dataset.state, "storage-full");
    assert.equal(fixture.errorBox.hidden, false);
    assert.equal(fixture.errorTitle.textContent, "Browser storage is full");
    assert.equal(fixture.errorDescription.textContent, "Free up space or choose a smaller model.");
    assert.equal(fixture.picker.hidden, false);
    assert.equal(fixture.lifecycle.hidden, true);

    fixture.service.emitState({phase: "error", ready: false, error: "No compatible GPU."});
    assert.equal(fixture.panel.dataset.state, "error");
    assert.equal(fixture.errorTitle.textContent, "Couldn't load this model");
    assert.equal(fixture.errorDescription.textContent, "No compatible GPU.");
});
