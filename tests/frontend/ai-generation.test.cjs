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
    const progressFill = make("span");
    progress.append(progressFill);
    const backgroundNote = make("p", {id: "background-note", hidden: true});
    lifecycle.append(loadingModel, loadingLabel, percent, progress, backgroundNote);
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
    const noSpace = make("div", {id: "no-space", hidden: true});
    const checkSpace = make("button", {id: "check-space"});
    noSpace.append(checkSpace);
    const modelList = make("div", {id: "model-list"});
    const spaceWarning = make("p", {id: "space-warning", hidden: true});
    const pickerError = make("p", {id: "picker-error", hidden: true});
    const cancelChange = make("button", {id: "cancel-change", hidden: true});
    const install = make("button", {id: "install"});
    const pickerActions = make("div", {className: "ai-picker-actions"});
    pickerActions.append(cancelChange, install);
    picker.append(pickerHead, noSpace, modelList, spaceWarning, pickerError, pickerActions);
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
        modelLabel, modelName, modelStatus, header, history, notice, noticeText, progress, progressFill, picker,
        generatingLabel, contextBox, contextText, removeContext, cancelChange, install, scroller, historyScroll: scroller,
        noSpace, checkSpace, pickerActions, backgroundNote,
        modelList, freeSpace, freeSpaceWrap, spaceWarning, pickerError, deleteConfirm, deleteDescription,
        deleteCancel, deleteConfirmButton, titleNode, intro, lifecycle, loadingModel, loadingLabel, percent,
        errorBox, errorTitle, errorDescription, chatFooter, copyTemplate,
    };
}

function createFrameClock() {
    let time = 0;
    let nextId = 1;
    const frames = new Map();
    return {
        get now() { return time; },
        pending() { return frames.size; },
        requestFrame(callback) { const id = nextId++; frames.set(id, callback); return id; },
        cancelFrame(id) { frames.delete(id); },
        advance(milliseconds, step = 16) {
            let remaining = milliseconds;
            while (remaining > 0) {
                const delta = Math.min(step, remaining);
                remaining -= delta;
                time += delta;
                const batch = [...frames.entries()];
                frames.clear();
                for (const [, callback] of batch) callback(time);
            }
        },
    };
}

const tabNames = new WeakMap();
let tabCounter = 0;
function tabNameFor(storage) {
    if (!tabNames.has(storage)) tabNames.set(storage, `markletto-tab:test-${++tabCounter}`);
    return tabNames.get(storage);
}
function legacyLocalStorageView(backing) {
    const keys = () => {
        const result = [];
        for (let index = 0; index < (backing.length || 0); index++) {
            const key = backing.key?.(index);
            if (typeof key === "string" && !key.startsWith("markletto.ai.history.")) result.push(key);
        }
        return result;
    };
    return {
        get length() { return keys().length; },
        key(index) { return keys()[index] ?? null; },
        getItem(key) {
            return key.startsWith("markletto.ai.history.") ? null : backing.getItem(key);
        },
        setItem(key, value) {
            if (!key.startsWith("markletto.ai.history.")) backing.setItem(key, value);
        },
        removeItem(key) {
            if (!key.startsWith("markletto.ai.history.")) backing.removeItem(key);
        },
    };
}

async function createFixture({
    source, from, to, storage, sheet = false, ready = true, scope = "new",
    cache = null, estimate = {quota: 4e9, usage: 0.8e9}, deleteFails = false,
    reducedMotion = false,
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
    const clock = createFrameClock();
    const backingStorage = storage || memoryStorage();
    const win = {
        name: tabNameFor(backingStorage),
        localStorage: legacyLocalStorageView(backingStorage),
        sessionStorage: backingStorage,
        navigator: {storage: {estimate: async () => estimateValue}},
        matchMedia: query => ({
            matches: String(query).includes("prefers-reduced-motion") ? reducedMotion : sheet,
            addEventListener() {}, removeEventListener() {},
        }),
        innerHeight: 900,
        performance: {now: () => clock.now},
        requestAnimationFrame: callback => clock.requestFrame(callback),
        cancelAnimationFrame: id => clock.cancelFrame(id),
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
        ...elements, doc, win, clock, view, service, calls, budgets, pending, deleteCalls, editButton, editorForm, aiToggle, ai, TextSelection,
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
        destroy() { mounted.destroy?.(); },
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
    assert.ok(nextInline.doc === inline.doc);

    const blockSource = openMarkdown("old").doc;
    let blockState = createEditorState(blockSource);
    blockState = blockState.apply(blockState.tr.setSelection(TextSelection.create(blockSource, 1, 4)));
    const block = rewriteSelection(blockState, selectionTarget(blockState), "## New");
    from = 0; end = 0;
    block.mapping.maps[0].forEach((_a, _b, start, stop) => { from = start; end = stop; });
    const nextBlock = resultTarget(block.doc, from, end);
    assert.equal(nextBlock.mode, "generate");
    assert.ok(nextBlock.doc === block.doc);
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

test("mock numbered-list answers apply to Selected text, update context and keep the highlight", async () => {
    for (const {source, from, to, answer, expected, context, updated} of [
        {source: "1. Find sum\n2. Keep\n3. Last", from: 3, to: 11, answer: "1. 4",
            expected: "1. 4\n2. Keep\n3. Last", context: "1. 4", updated: "1. Done\n2. Keep\n3. Last"},
        {source: "1. First\n2. Second\n3. Last", from: 3, to: 18, answer: "1. One\n2. Two",
            expected: "1. One\n2. Two\n3. Last", context: "1. One\n2. Two", updated: "1. Done\n2. Last"},
    ]) {
        const fixture = await createFixture({source, from, to});
        fixture.openPanel();
        await fixture.settle(20);
        await fixture.submit("Напиши только ответ");
        fixture.pending[0].resolve(answer);
        await fixture.settle(120);
        assert.equal(fixture.toMarkdown(fixture.state.doc), expected);
        assert.equal(fixture.notice.hidden, true);
        assert.equal(fixture.contextText.textContent, context);
        const plugin = fixture.state.plugins.find(item => item.key?.startsWith("ai-edit-result"));
        assert.ok(plugin.props.decorations(fixture.state).find().length > 0);
        await fixture.submit("Shorten it");
        assert.equal(fixture.calls.at(-1).selection, context);
        fixture.pending.at(-1).resolve("Done");
        await fixture.settle(120);
        assert.equal(fixture.toMarkdown(fixture.state.doc), updated);
    }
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
    assert.ok(fixture.contextBox.parentElement === fixture.panel);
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

test("catalog hides undownloaded models that do not fit while keeping local rows manageable", async () => {
    const {models} = await import("../../app/editor/ai/catalog.mjs");
    const small = models.find(model => model.id === "Qwen2.5-1.5B-Instruct-q4f32_1-MLC");
    const tooLarge = models.find(model => model.id === "Phi-3.5-mini-instruct-q4f16_1-MLC");
    assert.ok(small.vramMB * 1e6 > 1.5e9 && small.bytes < 1.5e9);
    const fixture = await createFixture({
        source: "Text.", ready: false, cache: {complete: [], local: []},
        estimate: {quota: 2e9, usage: 0.5e9},
    });
    fixture.openPanel();
    await fixture.settle(20);
    const smallOption = modelOption(fixture, small.id);
    const largeOption = modelOption(fixture, tooLarge.id);
    assert.equal(smallOption.row.hidden, false);
    assert.equal(largeOption.row.hidden, true, "oversized undownloaded model is hidden");
    assert.equal(largeOption.radio.disabled, true);
    smallOption.radio.checked = true;
    fire(smallOption.radio, "change");
    assert.equal(fixture.spaceWarning.hidden, true);
    assert.equal(fixture.freeSpace.textContent.includes("1.5 GB"), true);

    const local = await createFixture({
        source: "Text.", ready: false, cache: {complete: [tooLarge.id], local: [tooLarge.id]},
        estimate: {quota: 2e9, usage: 0.5e9},
    });
    local.openPanel();
    await local.settle(20);
    const localOption = modelOption(local, tooLarge.id);
    assert.equal(localOption.row.hidden, false, "downloaded model stays selectable despite low quota");
    assert.equal(localOption.downloaded.hidden, false);
    assert.equal(localOption.remove.hidden, false);

    const partial = await createFixture({
        source: "Text.", ready: false, cache: {complete: [], local: [tooLarge.id]},
        estimate: {quota: 2e9, usage: 0.5e9},
    });
    partial.openPanel();
    await partial.settle(20);
    const partialOption = modelOption(partial, tooLarge.id);
    assert.equal(partialOption.row.hidden, false, "partial local data remains deletable");
    assert.equal(partialOption.remove.hidden, false);
});

test("catalog visibility helper separates storage quota from unknown state and local rows", async () => {
    const {catalogModelVisible} = await import("../../app/editor/ai/prompt-panel.mjs");
    const model = {bytes: 500};
    assert.equal(catalogModelVisible(model, {freeBytes: null}), true);
    assert.equal(catalogModelVisible(model, {freeBytes: 600}), true);
    assert.equal(catalogModelVisible(model, {freeBytes: 400}), false);
    assert.equal(catalogModelVisible(model, {freeBytes: 400, cached: true}), true);
    assert.equal(catalogModelVisible(model, {freeBytes: 400, local: true}), true);
});

test("empty filtered catalog shows Not enough free space and Check again refreshes the estimate", async () => {
    const fixture = await createFixture({
        source: "Text.", ready: false, cache: {complete: [], local: [], unknown: []},
        estimate: {quota: 100e6, usage: 50e6},
    });
    fixture.openPanel();
    await fixture.settle(20);
    assert.equal(fixture.noSpace.hidden, false);
    assert.equal(fixture.modelList.hidden, true);
    assert.equal(fixture.pickerActions.hidden, true);
    assert.ok(fixture.modelList.children.every(row => row.hidden), "all oversized models are hidden");
    assert.equal(fixture.freeSpace.textContent.includes("50 MB"), true);
    fixture.setEstimate({quota: 4e9, usage: 0.8e9});
    fire(fixture.checkSpace, "click");
    await fixture.settle(30);
    assert.equal(fixture.noSpace.hidden, true);
    assert.equal(fixture.modelList.hidden, false);
    assert.equal(fixture.pickerActions.hidden, false);
    assert.ok(fixture.modelList.children.some(row => !row.hidden), "freed storage restores available models");
    assert.equal(fixture.freeSpace.textContent.includes("3.2 GB"), true);
});

test("no-space catalog moves focus to Check again instead of a hidden disabled radio", async () => {
    const fixture = await createFixture({
        source: "Text.", ready: false, sheet: true, cache: {complete: [], local: [], unknown: []},
        estimate: {quota: 100e6, usage: 50e6},
    });
    fixture.openPanel();
    await fixture.settle(30);
    assert.equal(fixture.noSpace.hidden, false);
    assert.ok(fixture.doc.activeElement === fixture.checkSpace || fixture.doc.activeElement === fixture.closeButton,
        "focus stays inside the modal on visible control");
    assert.ok(fixture.doc.activeElement !== fixture.checkSpace || fixture.checkSpace.parentElement === fixture.noSpace,
        "Check again is the intended no-space target");
});

test("mobile compact height flag follows the visible viewport for the AI panel", async () => {
    const fixture = await createFixture({source: "Text.", ready: true, sheet: true});
    fixture.win.visualViewport = {height: 330, offsetTop: 0, addEventListener() {}, removeEventListener() {}};
    fixture.openPanel();
    assert.equal(fixture.panel.dataset.compactHeight, "true");
    fixture.win.visualViewport.height = 844;
    fixture.service.togglePanel();
    fixture.service.togglePanel();
    assert.equal(fixture.panel.dataset.compactHeight, "false");
});

test("download and install lifecycle shows the background continuation note", async () => {
    const fixture = await createFixture({source: "Text.", ready: false});
    fixture.openPanel();
    await fixture.settle(20);
    fixture.service.emitState({phase: "downloading", progress: 0.64, ready: false});
    assert.equal(fixture.backgroundNote.hidden, false);
    assert.match(fixture.backgroundNote.textContent, /download will continue in the background/i);
    fixture.service.emitState({phase: "initializing", ready: false});
    assert.equal(fixture.backgroundNote.hidden, false);
    assert.match(fixture.backgroundNote.textContent, /Installation will continue in the background/i);
    fixture.service.emitState({phase: "error", ready: false, error: "Network error"});
    assert.equal(fixture.backgroundNote.hidden, true);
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
    assert.equal(fixture.percent.textContent, "0%", "progress eases toward the confirmed value instead of jumping");
    assert.equal(fixture.progress.hidden, false);
    assert.equal(fixture.progress.getAttribute("aria-valuenow"), "0");
    assert.equal(fixture.picker.hidden, true);
    fixture.clock.advance(200);
    const midway = Number.parseInt(fixture.percent.textContent, 10);
    assert.ok(midway > 0 && midway < 64, `expected smooth intermediate progress, got ${midway}%`);
    assert.equal(fixture.percent.textContent, fixture.progress.style.props["--progress"]);
    fixture.clock.advance(5000);
    assert.equal(fixture.percent.textContent, "64%");
    assert.equal(fixture.progress.getAttribute("aria-valuenow"), "64");
    assert.equal(fixture.progress.style.props["--progress"], "64%");
    assert.equal(fixture.progress.classList.contains("is-active"), true);
    assert.equal(fixture.clock.pending(), 0, "animation stops once it catches up");

    fixture.service.emitState({phase: "initializing", progress: null, ready: false, error: null});
    assert.equal(fixture.panel.dataset.state, "installing");
    assert.equal(fixture.loadingLabel.textContent, "Installing model…");
    assert.equal(fixture.percent.textContent, "64%", "100% is reached smoothly during installation");
    fixture.clock.advance(8000);
    assert.equal(fixture.percent.textContent, "100%");
    assert.equal(fixture.progress.getAttribute("aria-valuenow"), "100");
    assert.equal(fixture.progress.classList.contains("is-active"), true);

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
    assert.equal(fixture.progress.hidden, true);
    assert.equal(fixture.progress.classList.contains("is-active"), false);
    assert.equal(fixture.clock.pending(), 0, "error cancels any running progress animation");

    fixture.service.emitState({phase: "error", ready: false, error: "No compatible GPU."});
    assert.equal(fixture.panel.dataset.state, "error");
    assert.equal(fixture.errorTitle.textContent, "Couldn't load this model");
    assert.equal(fixture.errorDescription.textContent, "No compatible GPU.");
});

test("free space refreshes before download, retries delayed estimates after cache changes and updates on tab return", async () => {
    const {models} = await import("../../app/editor/ai/catalog.mjs");
    const [first] = models;
    const fixture = await createFixture({
        source: "Text.", ready: false,
        cache: {complete: [first.id], local: [first.id]},
        estimate: {quota: 10e9, usage: 1e9},
    });
    fixture.openPanel();
    await fixture.settle(20);
    assert.equal(fixture.freeSpace.textContent, "≈ 9.0 GB");

    let estimateCalls = 0;
    fixture.win.navigator.storage.estimate = async () => {
        estimateCalls++;
        return estimateCalls === 1 ? {quota: 10e9, usage: 1e9} : {quota: 10e9, usage: 3e9};
    };
    fixture.service.emitState({phase: "ready", ready: true, active: first.id});
    await fixture.settle(20);
    assert.equal(fixture.freeSpace.textContent, "≈ 9.0 GB", "stale browser estimate is shown first");
    await fixture.settle(300);
    assert.equal(estimateCalls >= 2, true);
    assert.equal(fixture.freeSpace.textContent, "≈ 7.0 GB");

    fixture.win.navigator.storage.estimate = async () => ({quota: 10e9, usage: 5e9});
    fixture.doc.emit({type: "visibilitychange"});
    await fixture.settle(20);
    assert.equal(fixture.freeSpace.textContent, "≈ 5.0 GB");

    const second = await createFixture({
        source: "Text.", ready: false,
        cache: {complete: [], local: []},
        estimate: {quota: 10e9, usage: 1e9},
    });
    second.openPanel();
    await second.settle(20);
    const option = modelOption(second, first.id);
    option.radio.checked = true;
    fire(option.radio, "change");
    const order = [];
    second.win.navigator.storage.estimate = async () => {
        order.push("estimate");
        return {quota: 10e9, usage: 2e9};
    };
    second.service.save = id => {
        order.push(`save:${id}`);
        return Promise.resolve(true);
    };
    fire(second.install, "click");
    await second.settle(20);
    assert.deepEqual(order, ["estimate", `save:${first.id}`]);
    assert.equal(second.freeSpace.textContent, "≈ 8.0 GB");
});

test("model load errors keep their own category instead of showing storage-full", async () => {
    const fixture = await createFixture({source: "Text.", ready: false});
    fixture.openPanel();
    await fixture.settle(20);
    fixture.service.emitState({
        phase: "error", ready: false, errorCode: "network", errorTitle: "Network error",
        error: "The download was interrupted by a network error. Check your connection and try again.",
    });
    assert.equal(fixture.panel.dataset.state, "error");
    assert.equal(fixture.errorTitle.textContent, "Network error");
    assert.match(fixture.errorDescription.textContent, /network error/i);
    assert.equal(fixture.picker.hidden, false);
    assert.equal(fixture.lifecycle.hidden, true);

    fixture.service.emitState({
        phase: "error", ready: false, errorCode: "gpu-oom", errorTitle: "Not enough GPU memory",
        error: "The GPU ran out of memory while loading this model. Try a smaller model or close other GPU-heavy tabs.",
    });
    assert.equal(fixture.panel.dataset.state, "error");
    assert.equal(fixture.errorTitle.textContent, "Not enough GPU memory");

    fixture.service.emitState({
        phase: "error", ready: false, errorCode: "storage", errorTitle: "Browser storage is full",
        error: "Browser storage is full. Free up space or choose a smaller model.",
    });
    assert.equal(fixture.panel.dataset.state, "storage-full");
    assert.equal(fixture.errorTitle.textContent, "Browser storage is full");
    assert.equal(fixture.errorDescription.textContent, "Free up space or choose a smaller model.");
});

test("cached models are not subtracted from the free-space estimate twice", async () => {
    const {models} = await import("../../app/editor/ai/catalog.mjs");
    const cached = models[0];
    const fixture = await createFixture({
        source: "Text.", ready: false,
        cache: {complete: [cached.id], local: [cached.id]},
        estimate: {quota: 300e6, usage: 200e6},
    });
    fixture.openPanel();
    await fixture.settle(20);
    assert.equal(fixture.freeSpace.textContent, "≈ 100 MB");
    const option = modelOption(fixture, cached.id);
    option.radio.checked = true;
    fire(option.radio, "change");
    assert.equal(fixture.spaceWarning.hidden, true);
    assert.equal(fixture.freeSpace.textContent, "≈ 100 MB");
});

test("Alt+I opens Ask AI with selection context, generate mode, open-panel focus and model picker when not ready", async () => {
    const {mountEditorShortcuts, createShortcutHandlers} = await import("../../app/editor/shortcuts.mjs");
    const fixture = await createFixture({source: "Before old after.", from: 8, to: 11});
    const editorDom = fixture.doc.createElement("div");
    fixture.view.dom = editorDom;
    fixture.view.editable = true;
    fixture.view.composing = false;
    const handlers = createShortcutHandlers({ai: () => fixture.service.openPanel()});
    mountEditorShortcuts({view: fixture.view, page: fixture.doc, handlers, panel: fixture.panel, mac: false});
    const altI = (properties = {}) => fire(editorDom, "keydown", {
        key: "i", code: "KeyI", altKey: true, ctrlKey: false, metaKey: false, shiftKey: false, ...properties,
    });

    const first = altI();
    await fixture.settle(20);
    assert.equal(first.defaultPrevented, true);
    assert.equal(fixture.panel.hidden, false);
    assert.equal(fixture.contextText.textContent, "old");
    assert.ok(fixture.doc.activeElement === fixture.field, "prompt receives focus after opening");
    assert.equal(fixture.calls.length, 0, "shortcut must not submit generation");

    fixture.typeDraft("Keep this draft");
    fixture.view.dispatch(fixture.state.tr.setSelection(fixture.TextSelection.create(fixture.state.doc, 12, 18)));
    editorDom.focus();
    const second = altI();
    assert.equal(second.defaultPrevented, true);
    assert.equal(fixture.panel.hidden, false, "an open panel is not toggled closed");
    assert.equal(fixture.contextText.textContent, "after.");
    assert.equal(fixture.field.value, "Keep this draft");
    assert.ok(fixture.doc.activeElement === fixture.field);

    // Holding the shortcut must not re-run the action.
    fixture.view.dispatch(fixture.state.tr.setSelection(fixture.TextSelection.create(fixture.state.doc, 1, 7)));
    altI({repeat: true});
    assert.equal(fixture.contextText.textContent, "after.");
    assert.equal(fixture.calls.length, 0);

    // With no selection the current insertion position is kept in generate mode.
    fire(fixture.closeButton, "click");
    assert.equal(fixture.panel.hidden, true);
    fixture.view.dispatch(fixture.state.tr.setSelection(fixture.TextSelection.create(fixture.state.doc, 8)));
    altI();
    await fixture.settle(120);
    assert.equal(fixture.panel.hidden, false);
    assert.equal(fixture.contextText.textContent, "");
    assert.ok(fixture.doc.activeElement === fixture.field);
    assert.equal(fixture.budgets.some(operation => operation.mode === "generate"), true);
    assert.equal(fixture.calls.length, 0);

    // Without a ready model the same shortcut opens the embedded model picker.
    const cold = await createFixture({source: "Before old after.", from: 8, to: 11, ready: false});
    const coldEditor = cold.doc.createElement("div");
    cold.view.dom = coldEditor;
    cold.view.editable = true;
    cold.view.composing = false;
    mountEditorShortcuts({view: cold.view, page: cold.doc, panel: cold.panel, mac: false,
        handlers: createShortcutHandlers({ai: () => cold.service.openPanel()})});
    fire(coldEditor, "keydown", {key: "i", code: "KeyI", altKey: true});
    await cold.settle(20);
    assert.equal(cold.panel.hidden, false);
    assert.equal(cold.panel.dataset.state, "no-model");
    assert.equal(cold.picker.hidden, false);
    assert.equal(cold.contextText.textContent, "old");
    assert.equal(cold.calls.length, 0);

    // AI disabled in configuration: no handler is registered, so the chord is not intercepted.
    const disabled = await createFixture({source: "Before old after.", from: 8, to: 11});
    const disabledEditor = disabled.doc.createElement("div");
    disabled.view.dom = disabledEditor;
    disabled.view.editable = true;
    mountEditorShortcuts({view: disabled.view, page: disabled.doc, panel: disabled.panel, mac: false,
        handlers: createShortcutHandlers({formatting: {}})});
    const untouched = fire(disabledEditor, "keydown", {key: "i", code: "KeyI", altKey: true});
    assert.equal(untouched.defaultPrevented, false);
    assert.equal(disabled.panel.hidden, true);
});

test("AI panel keeps Enter/Shift+Enter behavior and Escape during generation stops without closing", async () => {
    const fixture = await createFixture({source: "Before old after.", from: 8, to: 11});
    fixture.openPanel();
    await fixture.settle(20);
    const shiftEnter = fire(fixture.field, "keydown", {key: "Enter", shiftKey: true});
    assert.equal(shiftEnter.defaultPrevented, false, "Shift+Enter falls through to a native newline");

    fixture.form.requestSubmit = () => fixture.form.emit({
        type: "submit", bubbles: true, defaultPrevented: false, preventDefault() {},
    });
    fixture.typeDraft("Make it new");
    await fixture.settle(120);
    const enter = fire(fixture.field, "keydown", {key: "Enter", shiftKey: false});
    assert.equal(enter.defaultPrevented, true);
    assert.equal(fixture.calls.length, 1);
    assert.equal(fixture.calls[0].instruction, "Make it new");
    assert.equal(fixture.panel.dataset.state, "generating");

    let cancelled = 0;
    fixture.service.cancel = () => { cancelled += 1; return Promise.resolve(true); };
    const escape = fire(fixture.field, "keydown", {key: "Escape"});
    assert.equal(escape.defaultPrevented, true);
    assert.equal(cancelled, 1);
    assert.equal(fixture.panel.hidden, false, "Escape stops generation without closing the panel");
    fixture.pending[0].resolve("late answer");
    await fixture.settle(120);
    assert.equal(fixture.panel.hidden, false);
    assert.equal(fixture.toMarkdown(fixture.state.doc), "Before old after.");
    assert.notEqual(fixture.panel.dataset.state, "generating");
});

function progressValue(fixture) {
    return Number.parseInt(fixture.percent.textContent, 10);
}

function progressSamples(fixture, milliseconds, step = 16) {
    const samples = [];
    let remaining = milliseconds;
    while (remaining > 0) {
        const delta = Math.min(step, remaining);
        remaining -= delta;
        fixture.clock.advance(delta, delta);
        samples.push(progressValue(fixture));
    }
    return samples;
}

function advanceProgressTo(fixture, target, limitMs = 20000) {
    let elapsed = 0;
    const seen = [];
    while (elapsed < limitMs) {
        fixture.clock.advance(16, 16);
        elapsed += 16;
        const value = progressValue(fixture);
        seen.push(value);
        if (value >= target && fixture.clock.pending() === 0) break;
    }
    return seen;
}

function assertSynchronizedProgress(fixture) {
    const pct = progressValue(fixture);
    assert.equal(fixture.percent.textContent, `${pct}%`);
    assert.equal(fixture.progress.getAttribute("aria-valuenow"), String(pct));
    assert.equal(fixture.progress.style.props["--progress"], `${pct}%`);
}

test("FEAT-SMOOTH sequential download progress eases through 0, 5, 10 and 15 percent", async () => {
    const fixture = await createFixture({source: "Text.", ready: false});
    fixture.openPanel();
    await fixture.settle(20);
    const stages = [0, 0.05, 0.10, 0.15];
    for (const progress of stages) {
        const target = Math.floor(progress * 100);
        fixture.service.emitState({phase: "downloading", progress, ready: false, error: null});
        const before = progressValue(fixture);
        assert.ok(before <= target, "displayed value never exceeds the confirmed value");
        if (target > before) assert.ok(before < target, "new target is not painted in one jump");
        const samples = progressSamples(fixture, 4000);
        let previous = before;
        for (const sample of samples) {
            assert.ok(Number.isInteger(sample));
            assert.ok(sample >= previous, `progress must not move backwards: ${sample} < ${previous}`);
            assert.ok(sample <= target, `progress must not exceed actual ${target}: ${sample}`);
            assertSynchronizedProgress(fixture);
            previous = sample;
        }
        assert.equal(progressValue(fixture), target);
        assert.equal(fixture.progress.classList.contains("is-active"), true);
        assert.equal(fixture.clock.pending(), 0);
    }
});

test("FEAT-SMOOTH large jumps accelerate without skipping visual steps or overshooting", async () => {
    const fixture = await createFixture({source: "Text.", ready: false});
    fixture.openPanel();
    await fixture.settle(20);
    const stages = [0.05, 0.35, 0.70, 0.95];
    fixture.service.emitState({phase: "downloading", progress: stages[0], ready: false, error: null});
    advanceProgressTo(fixture, 5);
    assert.equal(progressValue(fixture), 5);
    for (const progress of stages.slice(1)) {
        const target = Math.floor(progress * 100 * 1);
        const before = progressValue(fixture);
        fixture.service.emitState({phase: "downloading", progress, ready: false, error: null});
        assert.equal(progressValue(fixture), before, "updating the target does not jump the display");
        const samples = progressSamples(fixture, 8000);
        let previous = before;
        const distinct = new Set();
        for (const sample of samples) {
            assert.ok(sample >= previous);
            assert.ok(sample <= target);
            assertSynchronizedProgress(fixture);
            distinct.add(sample);
            previous = sample;
        }
        assert.ok(distinct.size >= Math.min(4, target - before), "large jump exposes intermediate percentages");
        assert.equal(progressValue(fixture), target);
        assert.equal(fixture.clock.pending(), 0);
    }
});

test("FEAT-SMOOTH long gaps show activity without inventing percentage growth", async () => {
    const fixture = await createFixture({source: "Text.", ready: false});
    fixture.openPanel();
    await fixture.settle(20);
    fixture.service.emitState({phase: "downloading", progress: 0.35, ready: false, error: null});
    advanceProgressTo(fixture, 35);
    assert.equal(progressValue(fixture), 35);
    assert.equal(fixture.progress.classList.contains("is-active"), true);
    assert.equal(fixture.clock.pending(), 0);
    const samples = progressSamples(fixture, 60000);
    assert.ok(samples.every(value => value === 35), "idle callbacks keep the percentage unchanged");
    assert.equal(fixture.progress.classList.contains("is-active"), true);
    assert.equal(fixture.clock.pending(), 0);
});

test("FEAT-SMOOTH a lower callback value never moves progress backwards", async () => {
    const fixture = await createFixture({source: "Text.", ready: false});
    fixture.openPanel();
    await fixture.settle(20);
    fixture.service.emitState({phase: "downloading", progress: 0.5, ready: false, error: null});
    advanceProgressTo(fixture, 50);
    assert.equal(progressValue(fixture), 50);
    fixture.service.emitState({phase: "downloading", progress: 0.3, ready: false, error: null});
    const samples = progressSamples(fixture, 3000);
    assert.ok(samples.every(value => value === 50));
    assertSynchronizedProgress(fixture);
    fixture.service.emitState({phase: "downloading", progress: 0.6, ready: false, error: null});
    const rising = progressSamples(fixture, 8000);
    let previous = 50;
    for (const sample of rising) {
        assert.ok(sample >= previous);
        assert.ok(sample <= 60);
        previous = sample;
    }
    assert.equal(progressValue(fixture), 60);
});

test("FEAT-SMOOTH confirmed download completion eases from 90 to 100 during installation", async () => {
    const fixture = await createFixture({source: "Text.", ready: false});
    fixture.openPanel();
    await fixture.settle(20);
    fixture.service.emitState({phase: "downloading", progress: 0.9, ready: false, error: null});
    advanceProgressTo(fixture, 90);
    assert.equal(progressValue(fixture), 90);
    assert.equal(fixture.progress.classList.contains("is-active"), true);
    fixture.service.emitState({phase: "initializing", progress: null, ready: false, error: null});
    assert.equal(fixture.loadingLabel.textContent, "Installing model…");
    assert.equal(fixture.percent.hidden, false);
    assert.equal(progressValue(fixture), 90, "installation starts from the displayed 90% instead of jumping");
    const samples = progressSamples(fixture, 12000);
    let previous = 90;
    const distinct = new Set();
    for (const sample of samples) {
        assert.ok(sample >= previous);
        assert.ok(sample <= 100);
        assertSynchronizedProgress(fixture);
        distinct.add(sample);
        previous = sample;
    }
    assert.ok(distinct.size >= 5, "last ten percent animate softly instead of snapping");
    assert.equal(progressValue(fixture), 100);
    assert.equal(fixture.progress.classList.contains("is-active"), true);
    assert.equal(fixture.clock.pending(), 0);
});

test("FEAT-SMOOTH error at 35% stops animations and keeps the existing error flow", async () => {
    const fixture = await createFixture({source: "Text.", ready: false});
    fixture.openPanel();
    await fixture.settle(20);
    fixture.service.emitState({phase: "downloading", progress: 0.35, ready: false, error: null});
    advanceProgressTo(fixture, 35);
    assert.equal(fixture.percent.textContent, "35%");
    fixture.service.emitState({
        phase: "error", progress: null, ready: false, errorCode: "network", errorTitle: "Network error",
        error: "The download was interrupted by a network error. Check your connection and try again.",
    });
    assert.equal(fixture.lifecycle.hidden, true);
    assert.equal(fixture.progress.hidden, true);
    assert.equal(fixture.progress.classList.contains("is-active"), false);
    assert.equal(fixture.progress.classList.contains("is-indeterminate"), false);
    assert.equal(fixture.progress.getAttribute("aria-valuenow"), null);
    assert.equal(fixture.clock.pending(), 0);
    assert.equal(fixture.errorBox.hidden, false);
    assert.equal(fixture.errorTitle.textContent, "Network error");
    progressSamples(fixture, 5000);
    assert.equal(fixture.clock.pending(), 0);
    assert.equal(fixture.errorBox.hidden, false);
});

test("FEAT-SMOOTH retry resets progress and ignores stale events from previous attempts", async () => {
    const fixture = await createFixture({source: "Text.", ready: false});
    fixture.openPanel();
    await fixture.settle(20);
    fixture.service.emitState({phase: "downloading", progress: 0.35, ready: false, error: null});
    advanceProgressTo(fixture, 35);
    fixture.service.emitState({phase: "error", ready: false, error: "Network error."});
    assert.equal(fixture.clock.pending(), 0);

    fixture.service.emitState({phase: "downloading", progress: 0.10, ready: false, error: null});
    assert.equal(fixture.panel.dataset.state, "loading");
    assert.equal(progressValue(fixture), 0, "a new attempt restarts from zero without the old 35%");
    const retrySamples = progressSamples(fixture, 5000);
    assert.ok(retrySamples.every(value => value <= 10));
    assert.equal(progressValue(fixture), 10);
    assert.equal(fixture.progress.classList.contains("is-active"), true);

    fixture.service.emitState({
        phase: "downloading", progress: 0.9, ready: false, error: null, attempt: 4,
    });
    advanceProgressTo(fixture, 90);
    fixture.service.emitState({
        phase: "downloading", progress: 0.95, ready: false, error: null, attempt: 3,
    });
    const staleSamples = progressSamples(fixture, 2000);
    assert.ok(staleSamples.every(value => value === 90), "older attempt events are ignored");
    assertSynchronizedProgress(fixture);
});

test("FEAT-SMOOTH cached model initialization is indeterminate without invented percents", async () => {
    const {models} = await import("../../app/editor/ai/catalog.mjs");
    const [model] = models;
    const fixture = await createFixture({
        source: "Text.", ready: false,
        cache: {complete: [model.id], local: [model.id]},
    });
    fixture.openPanel();
    await fixture.settle(30);
    fixture.service.emitState({phase: "initializing", selected: model.id, progress: null, ready: false, error: null});
    assert.equal(fixture.lifecycle.hidden, false);
    assert.equal(fixture.loadingLabel.textContent, "Installing model…");
    assert.equal(fixture.percent.hidden, true);
    assert.equal(fixture.progress.hidden, false);
    assert.equal(fixture.progress.classList.contains("is-indeterminate"), true);
    assert.equal(fixture.progress.classList.contains("is-active"), false);
    assert.equal(fixture.progress.getAttribute("aria-valuenow"), null);
    assert.equal(fixture.progress.getAttribute("aria-busy"), "true");
    assert.equal(fixture.clock.pending(), 0, "indeterminate motion is CSS-driven");

    fixture.service.emitState({phase: "ready", selected: model.id, active: model.id, ready: true, progress: null, error: null});
    assert.equal(fixture.lifecycle.hidden, true);
    assert.equal(fixture.progress.hidden, true);
    assert.equal(fixture.progress.classList.contains("is-indeterminate"), false);
    assert.equal(fixture.chatFooter.hidden, false, "chat opens only after the model is ready");
    assert.ok(fixture.doc.activeElement !== fixture.field);
});

test("FEAT-SMOOTH closing and reopening the panel preserves and resumes download progress", async () => {
    const fixture = await createFixture({source: "Text.", ready: false});
    fixture.openPanel();
    await fixture.settle(20);
    fixture.service.emitState({phase: "downloading", progress: 0.2, ready: false, error: null});
    fixture.clock.advance(160);
    const beforeClose = progressValue(fixture);
    assert.ok(beforeClose > 0 && beforeClose < 20);
    fire(fixture.closeButton, "click");
    assert.equal(fixture.panel.hidden, true);
    assert.equal(fixture.clock.pending(), 0, "closing the panel stops its animation frames");
    assert.equal(fixture.progress.classList.contains("is-active"), false);
    fixture.service.emitState({phase: "downloading", progress: 0.6, ready: false, error: null});
    fixture.clock.advance(3000);
    assert.equal(progressValue(fixture), beforeClose, "hidden panel does not animate or jump in the background");
    assert.equal(fixture.clock.pending(), 0);

    fixture.openPanel();
    await fixture.settle(20);
    assert.equal(progressValue(fixture), beforeClose, "reopening resumes from the shown value");
    const samples = progressSamples(fixture, 12000);
    let previous = beforeClose;
    for (const sample of samples) {
        assert.ok(sample >= previous);
        assert.ok(sample <= 60);
        assertSynchronizedProgress(fixture);
        previous = sample;
    }
    assert.equal(progressValue(fixture), 60);
    assert.equal(fixture.progress.classList.contains("is-active"), true);
});

test("FEAT-SMOOTH completion while editing the article does not move focus into the AI field", async () => {
    const fixture = await createFixture({source: "Text.", ready: false});
    fixture.openPanel();
    await fixture.settle(20);
    const editor = fixture.doc.createElement("div");
    editor.setAttribute("contenteditable", "true");
    fixture.view.dom = editor;
    fixture.doc.roots.push(editor);
    editor.focus();
    fixture.service.emitState({phase: "downloading", progress: 0.5, ready: false, error: null});
    fixture.clock.advance(1000);
    fixture.service.emitState({phase: "initializing", progress: null, ready: false, error: null});
    assert.equal(fixture.loadingLabel.textContent, "Installing model…");
    fixture.service.emitState({phase: "ready", active: "model", ready: true, progress: null, error: null});
    assert.ok(fixture.doc.activeElement === editor, "completion keeps the user's editing focus");
    assert.ok(fixture.doc.activeElement !== fixture.field);
    assert.equal(fixture.lifecycle.hidden, true);
    assert.equal(fixture.chatFooter.hidden, false);
});

test("FEAT-SMOOTH progress respects reduced motion and mobile sheet rendering", async () => {
    const reduced = await createFixture({source: "Text.", ready: false, reducedMotion: true});
    reduced.openPanel();
    await reduced.settle(20);
    reduced.service.emitState({phase: "downloading", progress: 0.64, ready: false, error: null});
    assert.equal(reduced.percent.textContent, "64%", "reduced motion removes trailing animation");
    assert.equal(reduced.progress.style.props["--progress"], "64%");
    assert.equal(reduced.clock.pending(), 0);
    reduced.service.emitState({phase: "initializing", progress: null, ready: false, error: null});
    assert.equal(reduced.percent.textContent, "100%");
    assertSynchronizedProgress(reduced);

    const mobile = await createFixture({source: "Text.", ready: false, sheet: true});
    mobile.openPanel();
    await mobile.settle(20);
    mobile.service.emitState({phase: "downloading", progress: 0.3, ready: false, error: null});
    const samples = progressSamples(mobile, 4000);
    assert.ok(samples.every(value => value <= 30));
    assert.equal(progressValue(mobile), 30);
    assertSynchronizedProgress(mobile);
    mobile.service.emitState({phase: "ready", active: "model", ready: true, progress: null, error: null});
    assert.ok(mobile.doc.activeElement !== mobile.field, "mobile completion does not steal focus into the field");
    assert.equal(mobile.lifecycle.hidden, true);
});

test("FEAT-SMOOTH unconfirmed initialization shows indeterminate loading without invented percent", async () => {
    const fixture = await createFixture({
        source: "Text.", ready: false,
        cache: {complete: [], local: [], unknown: []},
    });
    fixture.openPanel();
    await fixture.settle(20);
    fixture.service.emitState({phase: "initializing", progress: null, ready: false, error: null});
    assert.equal(fixture.panel.dataset.state, "loading");
    assert.equal(fixture.loadingLabel.textContent, "Downloading model…");
    assert.equal(fixture.percent.hidden, true);
    assert.equal(fixture.progress.classList.contains("is-indeterminate"), true);
    assert.equal(fixture.progress.getAttribute("aria-valuenow"), null);
    fixture.service.emitState({phase: "initializing", progress: null, ready: false, error: null});
    assert.equal(fixture.panel.dataset.state, "installing");
    assert.equal(fixture.loadingLabel.textContent, "Installing model…");
    assert.equal(fixture.percent.hidden, true);
    assert.equal(fixture.progress.classList.contains("is-indeterminate"), true);
    assert.equal(fixture.clock.pending(), 0);
});

test("FEAT-SMOOTH pending load completion preserves desktop editor focus and mobile sheet focus", async () => {
    for (const sheet of [false, true]) {
        const fixture = await createFixture({
            source: "Before old after.", from: 8, to: 11, ready: false, sheet,
        });
        fire(fixture.editButton, "click");
        await fixture.settle(20);
        assert.equal(fixture.panel.hidden, false);
        const editor = fixture.doc.createElement("div");
        editor.setAttribute("contenteditable", "true");
        fixture.doc.roots.push(editor);
        fixture.service.emitState({phase: "downloading", progress: 0.5, ready: false, error: null});
        fixture.clock.advance(500);
        fixture.service.emitState({phase: "initializing", progress: null, ready: false, error: null});
        if (sheet) {
            assert.equal(fixture.panel.getAttribute("aria-modal"), "true");
            assert.equal(fixture.editorForm.inert, true);
            assert.equal(fixture.backdrop.hidden, false);
            assert.ok(fixture.panel.contains(fixture.doc.activeElement), "mobile modal keeps loading focus inside the sheet");
            const focusBeforeReady = fixture.doc.activeElement;
            fixture.service.emitState({phase: "ready", active: "model", ready: true, progress: null, error: null});
            await fixture.settle(60);
            assert.equal(fixture.chatFooter.hidden, false, "mobile ready chat opens after pending load");
            assert.ok(fixture.panel.contains(fixture.doc.activeElement), "mobile ready keeps focus inside the modal sheet");
            assert.ok(fixture.doc.activeElement === focusBeforeReady, "mobile completion does not jump focus to the input");
            assert.ok(fixture.doc.activeElement !== fixture.field);
            assert.ok(fixture.doc.activeElement !== editor, "inert editor stays unfocused on mobile");
            assert.equal(fixture.panel.getAttribute("aria-modal"), "true", "ready keeps the mobile modal contract");
            assert.equal(fixture.editorForm.inert, true);
            assert.equal(fixture.backdrop.hidden, false);
        } else {
            editor.focus();
            assert.ok(fixture.doc.activeElement === editor);
            fixture.service.emitState({phase: "ready", active: "model", ready: true, progress: null, error: null});
            await fixture.settle(60);
            assert.equal(fixture.chatFooter.hidden, false, "desktop ready chat opens after pending load");
            assert.ok(fixture.doc.activeElement === editor, "desktop completion keeps the user's editing focus");
            assert.ok(fixture.doc.activeElement !== fixture.field);
            assert.equal(fixture.panel.getAttribute("aria-modal"), "false");
            assert.equal(fixture.editorForm.inert, false);
        }
    }
});

test("FEAT-SMOOTH destroying the panel stops animations and ignores later progress events", async () => {
    const fixture = await createFixture({source: "Text.", ready: false});
    fixture.openPanel();
    await fixture.settle(20);
    fixture.service.emitState({phase: "downloading", progress: 0.2, ready: false, error: null});
    fixture.clock.advance(160);
    assert.ok(fixture.clock.pending() > 0);
    const shown = fixture.percent.textContent;
    const visualState = fixture.panel.dataset.state;
    fixture.destroy();
    assert.equal(fixture.clock.pending(), 0, "destroy cancels scheduled animation frames");
    fixture.service.emitState({phase: "downloading", progress: 0.8, ready: false, error: null});
    fixture.clock.advance(5000);
    assert.equal(fixture.clock.pending(), 0, "destroyed panel never reschedules animation");
    assert.equal(fixture.percent.textContent, shown);
    assert.equal(fixture.panel.dataset.state, visualState);
    assert.equal(fixture.progress.classList.contains("is-active"), false);
    assert.equal(fixture.progress.classList.contains("is-indeterminate"), false);
});

test("FEAT-SMOOTH pagehide ignores bfcache persistence and destroys only on real unload", async () => {
    const fixture = await createFixture({source: "Text.", ready: false});
    fixture.openPanel();
    await fixture.settle(20);
    fixture.doc.emit({type: "pagehide", persisted: true});
    fixture.service.emitState({phase: "downloading", progress: 0.2, ready: false, error: null});
    fixture.clock.advance(164);
    assert.ok(progressValue(fixture) > 0, "bfcache pagehide keeps progress animation alive");
    fire(fixture.closeButton, "click");
    fixture.openPanel();
    await fixture.settle(20);
    assert.equal(fixture.panel.hidden, false, "panel reopens after bfcache pagehide");
    const beforeUnload = fixture.percent.textContent;
    const beforeState = fixture.panel.dataset.state;
    fixture.doc.emit({type: "pagehide", persisted: false});
    assert.equal(fixture.clock.pending(), 0, "real pagehide cancels pending animation frames");
    fixture.service.emitState({phase: "downloading", progress: 0.8, ready: false, error: null});
    fixture.clock.advance(5000);
    assert.equal(fixture.clock.pending(), 0);
    assert.equal(fixture.percent.textContent, beforeUnload);
    assert.equal(fixture.panel.dataset.state, beforeState);
    fixture.openPanel();
    assert.equal(fixture.panel.hidden, false, "open after destroy remains a safe no-op");
});

test("AI panel async transitions never move focus or selection out of the article", async () => {
    const fixture = await createFixture({source: "Before old after.", from: 8, to: 11, ready: false});
    fixture.openPanel();
    await fixture.settle(20);
    const editor = fixture.doc.createElement("div");
    editor.setAttribute("contenteditable", "true");
    fixture.doc.roots.push(editor);
    editor.focus();
    const selectionBefore = [fixture.state.selection.from, fixture.state.selection.to];
    const expectFocus = label => {
        assert.ok(fixture.doc.activeElement === editor, `${label}: editor keeps focus`);
        assert.ok(fixture.doc.activeElement !== fixture.field, `${label}: prompt is not focused`);
        assert.deepEqual([fixture.state.selection.from, fixture.state.selection.to], selectionBefore, `${label}: selection unchanged`);
    };
    const transitions = [
        ["downloading", {phase: "downloading", progress: 0.3, ready: false, error: null}],
        ["installing", {phase: "initializing", progress: null, ready: false, error: null}],
        ["error", {phase: "error", ready: false, error: "Network error."}],
        ["retry", {phase: "downloading", progress: 0.1, ready: false, error: null}],
        ["retry installing", {phase: "initializing", progress: null, ready: false, error: null}],
        ["ready", {phase: "ready", active: "model", ready: true, progress: null, error: null}],
        ["switch model", {phase: "initializing", selected: "other", ready: false, error: null}],
        ["switched ready", {phase: "ready", selected: "other", active: "other", ready: true, progress: null, error: null}],
        ["restored cached", {phase: "initializing", selected: "other", ready: false, error: null}],
        ["restored ready", {phase: "ready", selected: "other", active: "other", ready: true, progress: null, error: null}],
    ];
    for (const [label, state] of transitions) {
        fixture.service.emitState(state);
        expectFocus(label);
    }
    await fixture.settle(60);
    expectFocus("async refresh settle");
});

test("generation completion keeps focus in the article instead of the prompt", async () => {
    const fixture = await createFixture({source: "Before old after.", from: 8, to: 11, ready: true});
    fixture.openPanel();
    await fixture.settle(20);
    await fixture.submit("Rewrite");
    const editor = fixture.doc.createElement("div");
    editor.setAttribute("contenteditable", "true");
    fixture.doc.roots.push(editor);
    editor.focus();
    fixture.pending[0].resolve("**new**");
    await fixture.settle(150);
    assert.ok(fixture.doc.activeElement === editor, "generation completion preserves editor focus");
    assert.ok(fixture.doc.activeElement !== fixture.field, "generation completion does not focus prompt");
});

test("automatic pending ready chat open does not scroll the page or history", async () => {
    const scope = "article:/articles/test";
    const storage = memoryStorage({
        [`markletto.ai.history.v1:${scope}`]: JSON.stringify({
            version: 1,
            messages: [{role: "user", text: "Earlier"}, {role: "assistant", text: "Answer", inserted: true}],
        }),
        "markletto.ai.model": "model",
    });
    const fixture = await createFixture({
        source: "Before old after.", from: 8, to: 11, ready: false, storage, scope,
    });
    fire(fixture.editButton, "click");
    await fixture.settle(20);
    const editor = fixture.doc.createElement("div");
    fixture.doc.roots.push(editor);
    editor.focus();
    fixture.service.emitState({phase: "downloading", progress: 0.5, ready: false, error: null});
    fixture.service.emitState({phase: "initializing", progress: null, ready: false, error: null});
    let scrollCalls = 0;
    let scrollTop = 0;
    const last = fixture.history.lastElementChild;
    assert.ok(last, "history has rendered messages");
    last.scrollIntoView = () => { scrollCalls++; };
    Object.defineProperty(fixture.scroller, "scrollTop", {
        configurable: true, get() { return scrollTop; }, set(value) { scrollCalls++; scrollTop = value; },
    });
    fixture.service.emitState({phase: "ready", active: "model", ready: true, progress: null, error: null});
    await fixture.settle(100);
    assert.equal(fixture.chatFooter.hidden, false);
    assert.ok(fixture.doc.activeElement === editor);
    assert.equal(scrollCalls, 0, "async pending completion must not scroll the page or history");
});

test("MOB-007 mobile panel ignores stored height, avoids keyboard autofocus and preserves draft and context", async () => {
    const scope = "article:/articles/mobile-panel";
    const storage = memoryStorage({
        "markletto.ai.panel-height": "360",
        [`markletto.ai.history.v1:${scope}`]: JSON.stringify({
            version: 1,
            messages: [{role: "user", text: "Earlier"}, {role: "assistant", text: "Answer", inserted: true}],
        }),
    });
    const fixture = await createFixture({source: "Before old after.", from: 8, to: 11, storage, scope, sheet: true});
    let viewFocusCalls = 0;
    fixture.view.focus = () => { viewFocusCalls++; fixture.doc.activeElement = fixture.editorForm; };
    fixture.openPanel();
    await fixture.settle(20);
    assert.equal(fixture.panel.hidden, false);
    assert.equal(fixture.panel.getAttribute("role"), "dialog");
    assert.equal(fixture.panel.getAttribute("aria-modal"), "true");
    assert.equal(fixture.editorForm.inert, true);
    assert.equal(fixture.backdrop.hidden, false);
    assert.equal(fixture.panel.dataset.resized, "false");
    assert.equal(fixture.panel.style.props["--ai-panel-height"], undefined);
    assert.ok(fixture.doc.activeElement === fixture.closeButton, "mobile open focuses a safe control inside the panel");
    assert.ok(fixture.doc.activeElement !== fixture.field, "mobile open does not summon the keyboard");
    assert.equal(fixture.contextText.textContent, "old");
    fixture.field.focus();
    fire(fixture.panel, "focusout", {relatedTarget: fixture.field});
    await fixture.settle(10);
    assert.ok(fixture.doc.activeElement === fixture.field, "focus moving into the composer is not stolen back");
    const outside = fixture.doc.createElement("button");
    fixture.doc.roots.push(outside);
    outside.focus();
    fire(fixture.panel, "focusout");
    await fixture.settle(10);
    assert.ok(fixture.doc.activeElement === fixture.closeButton, "modal sheet recovers focus after focus leaves it");

    fire(fixture.resizeHandle, "pointerdown", {clientY: 100, pointerId: 1, button: 0});
    fire(fixture.resizeHandle, "pointermove", {clientY: 20, pointerId: 1});
    fire(fixture.resizeHandle, "pointerup", {clientY: 20, pointerId: 1});
    fire(fixture.resizeHandle, "keydown", {key: "ArrowUp"});
    assert.equal(fixture.panel.style.props["--ai-panel-height"], undefined, "mobile has no manual resize");
    assert.equal(storage.getItem("markletto.ai.panel-height"), "360", "desktop preference is not overwritten");
    assert.equal(fixture.panel.dataset.resized, "false");

    fixture.typeDraft("Keep this mobile draft");
    fire(fixture.closeButton, "click");
    assert.equal(fixture.panel.hidden, true);
    assert.equal(fixture.editorForm.inert, false);
    assert.equal(fixture.backdrop.hidden, true);
    assert.equal(fixture.panel.getAttribute("aria-modal"), "false");
    assert.equal(viewFocusCalls, 0, "closing on mobile does not focus the editor and reopen the keyboard");
    assert.deepEqual([fixture.state.selection.from, fixture.state.selection.to], [8, 11]);

    fixture.openPanel();
    await fixture.settle(20);
    assert.equal(fixture.panel.hidden, false);
    assert.equal(fixture.field.value, "Keep this mobile draft");
    assert.equal(fixture.contextText.textContent, "old");
    assert.equal(fixture.history.children.length, 2);
    assert.equal(fixture.service.state.active, "model");
    assert.equal(fixture.panel.style.props["--ai-panel-height"], undefined);
    assert.ok(fixture.doc.activeElement !== fixture.field);
});
