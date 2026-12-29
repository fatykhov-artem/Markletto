const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const root = join(__dirname, "../..");
const source = readFileSync(join(root, "app/static/js/image-viewer.js"), "utf8");
const css = readFileSync(join(root, "app/static/css/design-system.css"), "utf8");
const template = readFileSync(join(root, "app/templates/article.html"), "utf8");

class FakeElement {
    constructor(tag, document) {
        this.tagName = tag.toLowerCase();
        this.localName = tag.toLowerCase();
        this.ownerDocument = document;
        this.parentNode = null;
        this.children = [];
        this.attributes = new Map();
        this.dataset = {};
        this.listeners = new Map();
        this.hidden = false;
        this.className = "";
        this.type = "";
        this.title = "";
        this.src = "";
        this.alt = "";
        this.isConnected = true;
    }
    setAttribute(name, value) {
        this.attributes.set(name, String(value));
        if (name === "class") this.className = String(value);
        if (name === "src") this.src = String(value);
        if (name.startsWith("data-")) {
            const key = name.slice(5).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
            this.dataset[key] = String(value);
        }
    }
    getAttribute(name) {
        return this.attributes.has(name) ? this.attributes.get(name) : null;
    }
    removeAttribute(name) {
        this.attributes.delete(name);
    }
    detach() {
        if (!this.parentNode) return;
        const index = this.parentNode.children.indexOf(this);
        if (index >= 0) this.parentNode.children.splice(index, 1);
        this.parentNode = null;
    }
    append(...nodes) {
        for (const node of nodes) {
            node.detach();
            node.parentNode = this;
            this.children.push(node);
        }
    }
    insertBefore(node, reference) {
        node.detach();
        node.parentNode = this;
        const index = this.children.indexOf(reference);
        if (index < 0) this.children.push(node);
        else this.children.splice(index, 0, node);
        return node;
    }
    contains(element) {
        if (element === this) return true;
        return this.children.some(child => child.contains(element));
    }
    addEventListener(type, callback) {
        if (!this.listeners.has(type)) this.listeners.set(type, []);
        this.listeners.get(type).push(callback);
    }
    removeEventListener(type, callback) {
        const list = this.listeners.get(type) || [];
        const index = list.indexOf(callback);
        if (index >= 0) list.splice(index, 1);
    }
    matches(selector) {
        if (selector === "*") return true;
        if (selector.startsWith(".")) {
            return this.className.split(/\s+/).includes(selector.slice(1));
        }
        if (selector.startsWith("#")) return this.id === selector.slice(1);
        if (selector.startsWith("[") && selector.endsWith("]")) {
            const name = selector.slice(1, -1);
            if (name.startsWith("data-")) {
                const key = name.slice(5).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
                return this.attributes.has(name) || (key in this.dataset);
            }
            return this.attributes.has(name);
        }
        return this.tagName === selector.toLowerCase();
    }
    closest(selector) {
        let current = this;
        while (current) {
            if (current.matches(selector)) return current;
            current = current.parentNode;
        }
        return null;
    }
    querySelectorAll(selector) {
        const found = [];
        const walk = node => {
            for (const child of node.children) {
                if (child.matches(selector)) found.push(child);
                walk(child);
            }
        };
        walk(this);
        return found;
    }
    querySelector(selector) {
        return this.querySelectorAll(selector)[0] || null;
    }
    focus(options) {
        this.ownerDocument.activeElement = this;
        this.lastFocusOptions = options;
    }
    dispatchEvent(event, eventTarget = this) {
        event.target = eventTarget;
        let current = this;
        while (current) {
            event.currentTarget = current;
            for (const callback of current.listeners.get(event.type) || []) {
                callback.call(current, event);
                if (event.propagationStopped) break;
            }
            if (event.propagationStopped) break;
            current = current.parentNode;
        }
        return !event.defaultPrevented;
    }
}

function makeEvent(type, properties = {}) {
    return {
        type,
        defaultPrevented: false,
        propagationStopped: false,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() { this.propagationStopped = true; },
        ...properties,
    };
}

function openArticle({mobile = false} = {}) {
    const document = {
        readyState: "complete",
        activeElement: null,
        listeners: new Map(),
        createElement(tag) { return new FakeElement(tag, document); },
        createElementNS(_namespace, tag) { return new FakeElement(tag, document); },
        addEventListener(type, callback) {
            if (!this.listeners.has(type)) this.listeners.set(type, []);
            this.listeners.get(type).push(callback);
        },
        removeEventListener(type, callback) {
            const list = this.listeners.get(type) || [];
            const index = list.indexOf(callback);
            if (index >= 0) list.splice(index, 1);
        },
        emit(type, event) {
            for (const callback of [...(this.listeners.get(type) || [])]) callback.call(this, event);
        },
    };
    const html = document.createElement("html");
    const body = document.createElement("body");
    html.append(body);
    document.documentElement = html;
    const article = document.createElement("article");
    article.id = "article-content";
    const firstFigure = document.createElement("figure");
    firstFigure.className = "image-block";
    const firstImage = document.createElement("img");
    firstImage.setAttribute("src", "/media/images/first.png");
    firstImage.alt = "First image";
    firstFigure.append(firstImage);
    const caption = document.createElement("figcaption");
    caption.textContent = "Caption";
    firstFigure.append(caption);
    const paragraph = document.createElement("p");
    const inlineImage = document.createElement("img");
    inlineImage.setAttribute("src", "https://example.test/second.png");
    inlineImage.alt = "Second image";
    paragraph.append(inlineImage);
    article.append(firstFigure, paragraph);
    const viewer = document.createElement("div");
    viewer.className = "image-viewer";
    viewer.hidden = true;
    viewer.setAttribute("data-image-viewer", "");
    const content = document.createElement("div");
    content.className = "image-viewer-content";
    const viewerImage = document.createElement("img");
    viewerImage.setAttribute("data-viewer-image", "");
    const actions = document.createElement("div");
    actions.className = "image-actions";
    const close = document.createElement("button");
    close.className = "icon-button";
    close.setAttribute("data-viewer-close", "");
    actions.append(close);
    content.append(viewerImage, actions);
    viewer.append(content);
    document.querySelector = selector => {
        if (selector === "[data-image-viewer]") return viewer;
        return html.querySelector(selector);
    };
    document.getElementById = id => html.querySelectorAll("*").find(node => node.id === id)
        || (article.id === id ? article : null);
    body.append(article, viewer);
    const media = {
        matches: mobile,
        listeners: [],
        addEventListener(type, callback) {
            if (type === "change") this.listeners.push(callback);
        },
        setMatches(value) {
            this.matches = value;
            for (const callback of [...this.listeners]) callback({matches: value});
        },
    };
    const windowListeners = new Map();
    const window = {
        scrollX: 0,
        scrollY: 0,
        scrollCalls: [],
        scrollTo(x, y) {
            this.scrollCalls.push([x, y]);
            this.scrollX = x;
            this.scrollY = y;
        },
        matchMedia() { return media; },
        addEventListener(type, callback) {
            if (!windowListeners.has(type)) windowListeners.set(type, []);
            windowListeners.get(type).push(callback);
        },
        emit(type, event = makeEvent(type)) {
            for (const callback of [...(windowListeners.get(type) || [])]) callback.call(window, event);
        },
    };
    vm.runInNewContext(source, {document, window, Element: FakeElement});
    return {document, window, media, article, viewer, viewerImage, close, firstImage, inlineImage, firstFigure};
}

test("published article template includes the viewer sprite, dialog and script without touching the editor", () => {
    for (const marker of [
        'id="i-maximize-2"', 'id="i-x"', 'data-image-viewer', 'data-viewer-image',
        'data-viewer-close', 'role="dialog"', 'aria-modal="true"', " hidden>",
        "/js/image-viewer.js", "js/code-block.js",
    ]) assert.ok(template.includes(marker), marker);
    const editor = readFileSync(join(root, "app/templates/index.html"), "utf8");
    assert.ok(!editor.includes("image-viewer"));
});

test("reading mode wraps every published image with an image-actions enlarge button", () => {
    const page = openArticle();
    const frames = page.article.querySelectorAll(".article-image-frame");
    assert.equal(frames.length, 2);
    for (const frame of frames) {
        const image = frame.querySelector("img");
        const actions = frame.querySelector(".image-actions");
        const button = frame.querySelector("[data-image-enlarge]");
        assert.ok(image && actions && button);
        assert.equal(actions.className, "image-actions");
        assert.equal(button.className, "icon-button");
        assert.equal(button.getAttribute("aria-label"), "Enlarge image");
        assert.equal(button.title, "Enlarge image");
        assert.equal(button.querySelector("use").getAttribute("href"), "#i-maximize-2");
    }
    assert.ok(page.firstFigure.querySelector("figcaption") === page.firstFigure.children[1]);
    assert.ok(page.firstImage.parentNode === frames[0]);
    assert.ok(page.inlineImage.parentNode === frames[1]);
});

test("clicking the button opens the image, blocks scrolling, locks focus and restores both on Escape", () => {
    const page = openArticle();
    const button = page.article.querySelectorAll("[data-image-enlarge]")[0];
    page.window.scrollY = 420;
    const click = makeEvent("click");
    button.dispatchEvent(click);
    assert.ok(click.defaultPrevented);
    assert.equal(page.viewer.hidden, false);
    assert.equal(page.document.documentElement.dataset.imageViewerOpen, "true");
    assert.equal(page.viewerImage.src, "/media/images/first.png");
    assert.equal(page.viewerImage.alt, "First image");
    assert.ok(page.document.activeElement === page.close);

    const tab = makeEvent("keydown", {key: "Tab"});
    page.document.emit("keydown", tab);
    assert.ok(tab.defaultPrevented);
    assert.ok(page.document.activeElement === page.close);

    page.window.scrollY = 0;
    const escape = makeEvent("keydown", {key: "Escape"});
    page.document.emit("keydown", escape);
    assert.ok(escape.defaultPrevented);
    assert.equal(page.viewer.hidden, true);
    assert.equal(page.document.documentElement.dataset.imageViewerOpen, undefined);
    assert.ok(page.document.activeElement === button);
    assert.deepEqual(page.window.scrollCalls, [[0, 420]]);
    assert.equal((page.document.listeners.get("keydown") || []).length, 0);
});

test("backdrop and close button close the viewer; clicking the image keeps it open", () => {
    const page = openArticle();
    const button = page.article.querySelectorAll("[data-image-enlarge]")[1];
    const open = () => {
        button.dispatchEvent(makeEvent("click"));
        assert.equal(page.viewer.hidden, false);
    };
    open();
    assert.equal(page.viewerImage.src, "https://example.test/second.png");
    page.viewerChildren = page.viewer.querySelector(".image-viewer-content");
    page.viewerChildren.dispatchEvent(makeEvent("click"), page.viewerImage);
    assert.equal(page.viewer.hidden, false);
    page.viewer.dispatchEvent(makeEvent("click"), page.viewer);
    assert.equal(page.viewer.hidden, true);
    open();
    page.close.dispatchEvent(makeEvent("click"));
    assert.equal(page.viewer.hidden, true);
});

test("viewer fits the image to the available viewport and recalculates on resize", () => {
    const page = openArticle();
    page.viewer.clientWidth = 1265;
    page.viewer.clientHeight = 900;
    page.viewerImage.naturalWidth = 1600;
    page.viewerImage.naturalHeight = 400;
    page.article.querySelectorAll("[data-image-enlarge]")[0].dispatchEvent(makeEvent("click"));
    assert.equal(page.viewerImage.width, 1217);
    assert.equal(page.viewerImage.height, 304);
    assert.ok(Math.abs(page.viewerImage.width / page.viewerImage.height - 4) < 0.01);

    page.viewer.clientWidth = 800;
    page.viewer.clientHeight = 600;
    page.window.emit("resize");
    assert.equal(page.viewerImage.width, 752);
    assert.equal(page.viewerImage.height, 188);

    page.viewerImage.naturalWidth = 140;
    page.viewerImage.naturalHeight = 100;
    page.viewer.clientWidth = 1265;
    page.viewer.clientHeight = 900;
    page.window.emit("resize");
    assert.equal(page.viewerImage.width, 1193);
    assert.equal(page.viewerImage.height, 852);
});

test("mobile view matches the published mobile breakpoint and never opens the viewer", () => {
    const page = openArticle({mobile: true});
    const button = page.article.querySelectorAll("[data-image-enlarge]")[0];
    button.dispatchEvent(makeEvent("click"));
    assert.equal(page.viewer.hidden, true);
    assert.equal(page.document.documentElement.dataset.imageViewerOpen, undefined);

    const desktop = openArticle();
    desktop.article.querySelectorAll("[data-image-enlarge]")[0].dispatchEvent(makeEvent("click"));
    assert.equal(desktop.viewer.hidden, false);
    desktop.media.setMatches(true);
    assert.equal(desktop.viewer.hidden, true);
    assert.equal(desktop.document.documentElement.dataset.imageViewerOpen, undefined);
});

test("viewer CSS reuses image-actions/icon-button, fits the viewport and hides controls on mobile", () => {
    assert.match(css, /\.mk-ui \.image-block \.image-actions,\s*\.mk-ui \.article-image-frame \.image-actions,\s*\.mk-ui \.image-viewer \.image-actions \{/);
    assert.match(css, /\.mk-ui \.image-block \.icon-button,\s*\.mk-ui \.article-image-frame \.icon-button,\s*\.mk-ui \.image-viewer \.icon-button \{/);
    assert.match(css, /\.mk-ui \.image-viewer \{[^}]*position: fixed;[^}]*inset: 0;[^}]*display: flex;[^}]*align-items: center;[^}]*justify-content: center;/s);
    assert.match(css, /\.mk-ui \.image-viewer \{[^}]*background: rgb\(0 0 0 \/ \.82\);/s);
    assert.match(css, /\.mk-ui \.image-viewer-content > img \{[^}]*max-width: 100%;[^}]*max-height: calc\(100dvh - 48px\);[^}]*object-fit: contain;/s);
    assert.match(css, /html\[data-image-viewer-open="true"\] \{[^}]*overflow: hidden !important;[^}]*scrollbar-gutter: auto;/s);
    assert.match(css, /html\[data-image-viewer-open="true"\] body \{[^}]*overflow: hidden !important;/s);
    assert.match(css, /@media \(max-width: 768px\), \(max-width: 1024px\) and \(max-height: 480px\) and \(orientation: landscape\) \{[^}]*\.published-article \.article-body \.article-image-frame \.image-actions \{ display: none !important; \}/s);
});
