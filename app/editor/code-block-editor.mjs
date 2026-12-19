import {Compartment, EditorState, Prec} from "@codemirror/state";
import {EditorView, keymap} from "@codemirror/view";
import {indentWithTab, standardKeymap} from "@codemirror/commands";
import {HighlightStyle, LanguageSupport, StreamLanguage, indentUnit, syntaxHighlighting} from "@codemirror/language";
import {tags as t} from "@lezer/highlight";
import {redo, undo} from "prosemirror-history";
import {NodeSelection, TextSelection} from "prosemirror-state";
import {dispatchBlockChange} from "./blocks.mjs";
import {isMobileView, MOBILE_UI_QUERY, trapFocus} from "./mobile.mjs";
import {
    CODE_LANGUAGES, languageFromParams, languageLabel, minimalTextPatch, normalizeCodeLanguage, paramsForLanguage,
} from "./code-block.mjs";
import {historyBoundary, historyShortcut} from "./undo-history.mjs";

function handleNodeHistoryKey(view, event) {
    if (event.defaultPrevented || event.isComposing) return false;
    const action = historyShortcut(event);
    if (!action) return false;
    event.preventDefault();
    event.stopPropagation();
    if (action === "undo") undo(view.state, view.dispatch);
    else redo(view.state, view.dispatch);
    return true;
}

const languageLoaders = {
    text: async () => [],
    python: async () => new LanguageSupport((await import("@codemirror/lang-python")).pythonLanguage),
    javascript: async () => new LanguageSupport((await import("@codemirror/lang-javascript")).javascriptLanguage),
    typescript: async () => new LanguageSupport((await import("@codemirror/lang-javascript")).typescriptLanguage),
    html: async () => new LanguageSupport((await import("@codemirror/lang-html")).htmlLanguage),
    css: async () => new LanguageSupport((await import("@codemirror/lang-css")).cssLanguage),
    json: async () => new LanguageSupport((await import("@codemirror/lang-json")).jsonLanguage),
    sql: async () => (await import("@codemirror/lang-sql")).StandardSQL.extension,
    yaml: async () => new LanguageSupport((await import("@codemirror/lang-yaml")).yamlLanguage),
    xml: async () => new LanguageSupport((await import("@codemirror/lang-xml")).xmlLanguage),
    go: async () => new LanguageSupport((await import("@codemirror/lang-go")).goLanguage),
    rust: async () => new LanguageSupport((await import("@codemirror/lang-rust")).rustLanguage),
    java: async () => new LanguageSupport((await import("@codemirror/lang-java")).javaLanguage),
    cpp: async () => new LanguageSupport((await import("@codemirror/lang-cpp")).cppLanguage),
    bash: async () => new LanguageSupport(StreamLanguage.define(
        (await import("@codemirror/legacy-modes/mode/shell")).shell,
    )),
    csharp: async () => new LanguageSupport(StreamLanguage.define(
        (await import("@codemirror/legacy-modes/mode/clike")).csharp,
    )),
};

const loadedLanguages = new Map();

function loadLanguage(id) {
    if (id === "text" || !languageLoaders[id]) return Promise.resolve([]);
    if (!loadedLanguages.has(id)) {
        const pending = languageLoaders[id]();
        loadedLanguages.set(id, pending);
        pending.catch(() => loadedLanguages.delete(id));
    }
    return loadedLanguages.get(id);
}

const codeTheme = EditorView.theme({
    "&": {height: "100%", backgroundColor: "transparent", color: "var(--code-text)"},
    "&.cm-focused": {outline: "none"},
    ".cm-scroller": {
        overflow: "auto", fontFamily: "inherit", lineHeight: "var(--code-line)",
        padding: "15px 20px", scrollbarWidth: "thin", overscrollBehavior: "contain",
    },
    ".cm-content": {
        padding: "0", minHeight: "0", caretColor: "var(--code-caret)",
        fontFamily: "inherit", fontSize: "14px",
    },
    ".cm-line": {padding: "0"},
    ".cm-cursor, .cm-dropCursor": {borderLeftColor: "var(--code-caret)"},
    "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection": {
        backgroundColor: "var(--code-selection)",
    },
    ".cm-gutters": {display: "none"},
});

const codeHighlight = HighlightStyle.define([
    {
        tag: [t.comment, t.lineComment, t.blockComment, t.docComment],
        color: "var(--code-comment)",
    },
    {
        tag: [
            t.keyword, t.modifier, t.operatorKeyword, t.controlKeyword, t.definitionKeyword,
            t.bool, t.null,
        ],
        color: "var(--code-keyword)",
    },
    {
        tag: [t.string, t.special(t.string), t.character, t.attributeValue],
        color: "var(--code-string)",
    },
    {tag: [t.number, t.integer, t.float, t.atom], color: "var(--code-number)"},
    {
        tag: [t.function(t.variableName), t.function(t.propertyName)],
        color: "var(--code-function)",
    },
    {tag: [t.typeName, t.className, t.namespace], color: "var(--code-type)"},
    {tag: [t.propertyName, t.attributeName], color: "var(--code-property)"},
    {tag: t.tagName, color: "var(--code-tag)"},
    {tag: [t.operator, t.punctuation, t.bracket], color: "var(--code-text)"},
    {tag: t.invalid, color: "var(--code-invalid)"},
]);

function svg(...paths) {
    const NS = "http://www.w3.org/2000/svg";
    const element = document.createElementNS(NS, "svg");
    element.setAttribute("viewBox", "0 0 24 24");
    element.setAttribute("fill", "none");
    element.setAttribute("stroke", "currentColor");
    element.setAttribute("stroke-width", "1.75");
    element.setAttribute("stroke-linecap", "round");
    element.setAttribute("stroke-linejoin", "round");
    element.setAttribute("aria-hidden", "true");
    for (const [name, attrs] of paths) {
        const child = document.createElementNS(NS, name);
        for (const [key, value] of Object.entries(attrs)) child.setAttribute(key, value);
        element.append(child);
    }
    return element;
}

function copyIcon() {
    return svg(
        ["rect", {x: "8", y: "8", width: "12", height: "12", rx: "2"}],
        ["path", {d: "M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"}],
    );
}

function settingsIcon() {
    return svg(["path", {d: "M4 21v-7m0-4V3m8 18v-9m0-4V3m8 18v-3m0-4V3M1 14h6m2-6h6m2 10h6"}]);
}

function resizeIcon() {
    return svg(["path", {d: "M7 17 17 7M12 17l5-5"}]);
}

function closeIcon() {
    return svg(["path", {d: "M18 6 6 18"}], ["path", {d: "m6 6 12 12"}]);
}

function checkIcon() {
    return svg(["path", {d: "M20 6 9 17l-5-5"}]);
}

async function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        return;
    }
    const helper = document.createElement("textarea");
    helper.value = text;
    helper.setAttribute("readonly", "");
    helper.style.position = "fixed";
    helper.style.opacity = "0";
    document.body.append(helper);
    helper.select();
    const copied = document.execCommand("copy");
    helper.remove();
    if (!copied) throw new Error("copy failed");
}

let nextId = 0;

class CodeBlockView {
    constructor(node, pmView, getPos, nonce) {
        this.node = node;
        this.pmView = pmView;
        this.getPos = getPos;
        this.nonce = nonce;
        this.destroyed = false;
        this.syncing = false;
        this.languageToken = 0;
        this.language = languageFromParams(node.attrs.params);
        this.height = 320;
        this.copyTimer = null;
        this.cutTimer = null;
        this.compositionTimer = null;
        this.languageCompartment = new Compartment();
        this.uid = `code-language-${++nextId}`;

        const page = pmView.dom.ownerDocument;
        const win = page.defaultView;
        this.page = page;
        this.win = win;
        this.inertTargets = [];
        this.settingsMode = false;

        this.dom = page.createElement("section");
        this.dom.className = "code-block code-block-editor";
        this.dom.contentEditable = "false";
        this.dom.dataset.view = "edit";
        this.dom.dataset.codeBlock = "";
        this.dom.setAttribute("aria-label", "Code block");
        this.dom.style.setProperty("--editor-height", `${this.height}px`);

        const toolbar = page.createElement("header");
        toolbar.className = "code-toolbar";
        this.label = page.createElement("div");
        this.label.className = "code-language";
        const actions = page.createElement("div");
        actions.className = "code-actions";

        this.copyButton = page.createElement("button");
        this.copyButton.type = "button";
        this.copyButton.className = "icon-button copy-button";
        this.copyButton.setAttribute("aria-label", "Copy code");
        this.copyButton.title = "Copy code";
        this.copyButton.append(copyIcon());
        this.copyLabel = page.createElement("span");
        this.copyLabel.textContent = "Copy";
        this.copyButton.append(this.copyLabel);

        this.exitButton = page.createElement("button");
        this.exitButton.type = "button";
        this.exitButton.className = "icon-button exit-button";
        this.exitButton.title = "Leave code block";
        this.exitButton.textContent = "Done";

        this.settingsAnchor = page.createElement("div");
        this.settingsAnchor.className = "settings-anchor";
        this.settingsButton = page.createElement("button");
        this.settingsButton.type = "button";
        this.settingsButton.className = "icon-button settings-button";
        this.settingsButton.title = "Code block settings";
        this.settingsButton.setAttribute("aria-label", "Code block settings");
        this.settingsButton.setAttribute("aria-expanded", "false");
        this.settingsButton.append(settingsIcon());

        this.settings = page.createElement("div");
        this.settings.className = "code-settings";
        this.settings.hidden = true;
        const mobileHead = page.createElement("header");
        mobileHead.className = "code-settings-mobile-head";
        const mobileTitle = page.createElement("div");
        mobileTitle.className = "code-settings-title";
        mobileTitle.textContent = "Code block";
        this.settingsClose = page.createElement("button");
        this.settingsClose.type = "button";
        this.settingsClose.className = "icon-button code-settings-close";
        this.settingsClose.setAttribute("aria-label", "Close code settings");
        this.settingsClose.title = "Close";
        this.settingsClose.append(closeIcon());
        mobileHead.append(mobileTitle, this.settingsClose);
        const heading = page.createElement("h2");
        heading.textContent = "Code block";
        const languageLabelElement = page.createElement("label");
        languageLabelElement.htmlFor = this.uid;
        languageLabelElement.textContent = "Language";
        this.select = page.createElement("select");
        this.select.id = this.uid;
        this.select.dataset.codeLanguage = "";
        for (const language of CODE_LANGUAGES) {
            const option = page.createElement("option");
            option.value = language.id;
            option.textContent = language.label;
            this.select.append(option);
        }
        this.languageHeading = page.createElement("div");
        this.languageHeading.className = "language-heading";
        this.languageHeading.textContent = "Language";
        this.languageList = page.createElement("div");
        this.languageList.className = "language-list";
        this.languageList.setAttribute("role", "radiogroup");
        this.languageList.setAttribute("aria-label", "Code language");
        this.languageButtons = CODE_LANGUAGES.map(language => {
            const button = page.createElement("button");
            button.type = "button";
            button.className = "language-row";
            button.setAttribute("role", "radio");
            button.setAttribute("aria-checked", "false");
            button.dataset.codeLanguageOption = language.id;
            const text = page.createElement("span");
            text.textContent = language.label;
            const check = checkIcon();
            check.classList.add("language-check");
            button.append(text, check);
            button.addEventListener("click", () => this.chooseLanguage(language.id));
            return button;
        });
        this.languageList.append(...this.languageButtons);
        const rule = page.createElement("div");
        rule.className = "settings-rule";
        const switchRow = page.createElement("label");
        switchRow.className = "switch-row";
        const switchText = page.createElement("span");
        const strong = page.createElement("strong");
        strong.textContent = "Collapse long code";
        const small = page.createElement("small");
        small.textContent = "Show the first 6 lines in the article.";
        switchText.append(strong, small);
        const switchBox = page.createElement("span");
        switchBox.className = "switch";
        this.collapseInput = page.createElement("input");
        this.collapseInput.type = "checkbox";
        this.collapseInput.checked = node.attrs.collapse !== false;
        this.collapseInput.dataset.codeCollapse = "";
        const switchTrack = page.createElement("span");
        switchTrack.className = "switch-track";
        switchBox.append(this.collapseInput, switchTrack);
        switchRow.append(switchText, switchBox);
        const footer = page.createElement("div");
        footer.className = "code-settings-footer";
        footer.append(rule, switchRow);
        this.settings.append(mobileHead, heading, languageLabelElement, this.languageHeading, this.languageList, this.select, footer);

        this.settingsAnchor.append(this.settingsButton, this.settings);
        actions.append(this.exitButton, this.copyButton, this.settingsAnchor);
        toolbar.append(this.label, actions);

        this.editorHost = page.createElement("div");
        this.editorHost.className = "code-editor-host";
        this.editorHost.dataset.codeEditor = "";
        this.editorHost.title = "Press Esc to leave the code block";

        this.contentDOM = page.createElement("div");
        this.contentDOM.className = "code-pm-content";
        this.contentDOM.hidden = true;

        this.resizeHandle = page.createElement("button");
        this.resizeHandle.type = "button";
        this.resizeHandle.className = "resize-handle";
        this.resizeHandle.title = "Drag to change editor height";
        this.resizeHandle.setAttribute("aria-label", "Adjust code editor height");
        this.resizeHandle.append(resizeIcon());

        this.dom.append(toolbar, this.editorHost, this.resizeHandle, this.contentDOM);

        this.label.textContent = languageLabel(this.language);
        this.select.value = this.language;

        this.cm = new EditorView({
            parent: this.editorHost,
            state: EditorState.create({
                doc: node.textContent,
                extensions: [
                    Prec.highest(EditorView.domEventHandlers({
                        keydown: event => {
                            if (event.defaultPrevented || event.isComposing) return false;
                            const action = historyShortcut(event);
                            if (!action) return false;
                            event.preventDefault();
                            event.stopPropagation();
                            if (action === "undo") undo(this.pmView.state, this.pmView.dispatch);
                            else redo(this.pmView.state, this.pmView.dispatch);
                            return true;
                        },
                        beforeinput: event => {
                            const type = event.inputType;
                            if (type !== "historyUndo" && type !== "historyRedo") return false;
                            event.preventDefault();
                            event.stopPropagation();
                            if (type === "historyUndo") undo(this.pmView.state, this.pmView.dispatch);
                            else redo(this.pmView.state, this.pmView.dispatch);
                            return true;
                        },
                        cut: () => {
                            // Browser/CodeMirror cut deletes outside ProseMirror's
                            // keymap; keep the cut as its own document event.
                            this.breakHistory();
                            clearTimeout(this.cutTimer);
                            this.cutTimer = setTimeout(() => {
                                if (!this.destroyed) this.breakHistory();
                            }, 0);
                            return false;
                        },
                        compositionstart: () => {
                            this.cmComposing = true;
                            clearTimeout(this.compositionTimer);
                            this.compositionTimer = null;
                            return false;
                        },
                        compositionend: () => {
                            this.scheduleCompositionBreak();
                            return false;
                        },
                        focus: () => {
                            this.focusNode();
                        },
                    })),
                    Prec.highest(keymap.of([
                        {
                            key: "Escape",
                            run: () => {
                                this.exitBlock();
                                return true;
                            },
                        },
                    ])),
                    keymap.of([...standardKeymap, indentWithTab]),
                    indentUnit.of("\t"),
                    EditorState.tabSize.of(2),
                    this.languageCompartment.of([]),
                    syntaxHighlighting(codeHighlight),
                    codeTheme,
                    EditorView.updateListener.of(update => {
                        if (this.syncing || this.destroyed) return;
                        const transactions = update.transactions || [];
                        const composeEvent = transactions.some(tr =>
                            tr.isUserEvent?.("input.type.compose") || tr.isUserEvent?.("input.type.compose.start"));
                        const pasteEvent = transactions.some(tr =>
                            tr.isUserEvent?.("input.paste") || tr.isUserEvent?.("input.drop") ||
                            tr.isUserEvent?.("move.drop"));
                        if (update.docChanged) {
                            const composing = composeEvent || !!update.view?.composing || !!this.cm?.composing;
                            if (composing) {
                                this.cmComposing = true;
                                if (composeEvent && !(update.view?.composing || this.cm?.composing)) {
                                    this.scheduleCompositionBreak();
                                }
                            } else {
                                this.cmComposing = false;
                                clearTimeout(this.compositionTimer);
                                this.compositionTimer = null;
                            }
                            if (pasteEvent) this.breakHistory();
                            this.syncToProseMirror(update.state.doc.toString(), composing);
                            if (pasteEvent) this.breakHistory();
                        } else if (update.selectionSet && !update.view?.composing &&
                            !this.cm?.composing && !composeEvent) {
                            // Moving the caret inside code ends the current
                            // grouping, just like caret movement in ProseMirror.
                            this.breakHistory();
                        }
                    }),
                    ...(nonce ? [EditorView.cspNonce.of(nonce)] : []),
                ],
            }),
        });

        this.refreshLanguage(node.attrs.params);

        // Shortcuts, pasted Markdown and menu insertion place the ProseMirror
        // selection inside the new block. Move focus into CodeMirror once the
        // node view is mounted, but never steal focus from another control.
        this.focusFrame = win.requestAnimationFrame(() => {
            this.focusFrame = null;
            if (this.destroyed) return;
            const pos = this.getPos();
            if (typeof pos !== "number") return;
            const {selection, schema} = this.pmView.state;
            const inBlock = selection instanceof NodeSelection
                ? selection.from === pos
                : selection.$from.parent.type === schema.nodes.code_block &&
                    selection.from > pos && selection.to <= pos + this.node.nodeSize;
            if (!inBlock) return;
            const active = page.activeElement;
            const editorFocused = this.pmView.hasFocus() || this.dom.contains(active);
            if (editorFocused && !this.dom.contains(active)) this.cm.focus();
        });

        this.onDomFocus = () => this.focusNode();
        this.dom.addEventListener("focusin", this.onDomFocus);
        // ProseMirror stops events from NodeView controls, so handle history
        // shortcuts on the code block chrome (settings select/switch/buttons)
        // here and keep the document's history as the single source of truth.
        this.onHistoryKey = event => {
            handleNodeHistoryKey(this.pmView, event);
        };
        this.dom.addEventListener("keydown", this.onHistoryKey);

        this.closeSettings = () => this.setSettingsOpen(false);
        this.onOutsidePointer = event => {
            if (this.settings.hidden || this.mobile()) return;
            if (!this.settingsAnchor.contains(event.target)) this.setSettingsOpen(false);
        };
        page.addEventListener("pointerdown", this.onOutsidePointer, true);

        this.settingsButton.addEventListener("click", () => {
            this.setSettingsOpen(this.settings.hidden);
        });
        this.settingsClose.addEventListener("click", () => {
            this.setSettingsOpen(false);
            this.settingsButton.focus({preventScroll: true});
        });
        this.settingsAnchor.addEventListener("keydown", event => {
            if (event.key === "Tab" && this.mobile() && !this.settings.hidden) {
                trapFocus(this.settings, event);
                return;
            }
            if (event.key !== "Escape" || this.settings.hidden) return;
            event.preventDefault();
            event.stopPropagation();
            this.setSettingsOpen(false);
            this.settingsButton.focus({preventScroll: true});
        });
        const closeOnModeChange = () => {
            if (this.settings.hidden || this.mobile() === this.settingsMode) return;
            this.setSettingsOpen(false);
            this.settingsButton.focus({preventScroll: true});
        };
        this.onSettingsResize = closeOnModeChange;
        win.addEventListener?.("resize", this.onSettingsResize);
        win.addEventListener?.("orientationchange", this.onSettingsResize);
        try {
            this.mobileMedia = typeof win.matchMedia === "function" ? win.matchMedia(MOBILE_UI_QUERY) : null;
            this.mobileMedia?.addEventListener?.("change", this.onSettingsResize);
        } catch { this.mobileMedia = null; }
        this.select.addEventListener("change", () => {
            this.setNodeAttrs({params: paramsForLanguage(normalizeCodeLanguage(this.select.value))});
        });
        this.collapseInput.addEventListener("change", () => {
            this.setNodeAttrs({collapse: this.collapseInput.checked});
        });
        this.exitButton.addEventListener("click", () => this.exitBlock());
        this.copyButton.addEventListener("click", async () => {
            let message = "Copied";
            try {
                await copyText(this.cm.state.doc.toString());
            } catch {
                message = "Copy failed";
            }
            this.copyLabel.textContent = message;
            clearTimeout(this.copyTimer);
            this.copyTimer = setTimeout(() => {
                if (!this.destroyed) this.copyLabel.textContent = "Copy";
            }, 1500);
        });

        let drag = null;
        this.resizeHandle.addEventListener("pointerdown", event => {
            if (this.mobile() || !event.isPrimary || event.button !== 0) return;
            event.preventDefault();
            drag = {id: event.pointerId, y: event.clientY, height: this.height};
            this.resizeHandle.setPointerCapture(event.pointerId);
        });
        this.resizeHandle.addEventListener("pointermove", event => {
            if (!drag || drag.id !== event.pointerId) return;
            this.applyHeight(drag.height + event.clientY - drag.y);
        });
        const endDrag = event => {
            if (!drag || drag.id !== event.pointerId) return;
            drag = null;
            if (this.resizeHandle.hasPointerCapture?.(event.pointerId)) {
                this.resizeHandle.releasePointerCapture(event.pointerId);
            }
        };
        for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) {
            this.resizeHandle.addEventListener(type, endDrag);
        }
        this.resizeHandle.addEventListener("keydown", event => {
            if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
            event.preventDefault();
            this.applyHeight(this.height + (event.key === "ArrowDown" ? 16 : -16));
        });
    }

    mobile() {
        return isMobileView(this.win);
    }

    setSettingsBackgroundInert(inert) {
        if (inert) {
            if (this.inertTargets.length) return;
            const targets = [];
            let branch = this.settings;
            while (branch && branch !== this.page.body && branch.parentElement) {
                const parent = branch.parentElement;
                for (const sibling of [...parent.children]) {
                    if (sibling === branch || sibling.tagName === "SCRIPT" || sibling.tagName === "STYLE") continue;
                    targets.push({element: sibling, inert: sibling.inert});
                    sibling.inert = true;
                }
                branch = parent;
            }
            this.inertTargets = targets;
        } else {
            for (const target of this.inertTargets.splice(0)) {
                try { target.element.inert = target.inert; } catch { /* Ignore detached nodes. */ }
            }
        }
    }

    syncLanguageRows() {
        if (!this.languageButtons) return;
        for (const button of this.languageButtons) {
            button.setAttribute("aria-checked", String(button.dataset.codeLanguageOption === this.language));
        }
    }

    chooseLanguage(value) {
        const id = normalizeCodeLanguage(value);
        if (this.select.value !== id) this.select.value = id;
        if (id === this.language) return;
        this.setNodeAttrs({params: paramsForLanguage(id)});
    }

    applyHeight(value) {
        const next = Math.max(160, Math.min(640, Math.round(value / 8) * 8));
        this.height = next;
        this.dom.style.setProperty("--editor-height", `${next}px`);
    }

    setSettingsOpen(open) {
        this.settings.hidden = !open;
        this.settingsButton.setAttribute("aria-expanded", String(open));
        this.dom.classList.toggle("settings-open", open);
        const mobile = this.mobile();
        this.settingsMode = open ? mobile : false;
        this.setSettingsBackgroundInert(open && mobile);
        if (open && mobile) {
            this.settings.setAttribute("role", "dialog");
            this.settings.setAttribute("aria-modal", "true");
            this.settings.setAttribute("aria-label", "Code block settings");
        } else {
            this.settings.removeAttribute("role");
            this.settings.removeAttribute("aria-modal");
            this.settings.removeAttribute("aria-label");
        }
        const root = this.page?.documentElement;
        if (root?.dataset) {
            if (open && mobile) root.dataset.codeSettingsOpen = "true";
            else if (!open) delete root.dataset.codeSettingsOpen;
        }
        if (open && mobile) {
            this.syncLanguageRows();
            const current = this.languageButtons?.find(button =>
                button.dataset.codeLanguageOption === this.language) || this.settingsClose;
            current?.focus?.({preventScroll: true});
        }
    }

    refreshLanguage(params) {
        const id = languageFromParams(params);
        this.language = id;
        this.label.textContent = languageLabel(id);
        this.select.value = id;
        this.syncLanguageRows();
        const token = ++this.languageToken;
        loadLanguage(id).then(extension => {
            if (this.destroyed || token !== this.languageToken) return;
            this.cm.dispatch({effects: this.languageCompartment.reconfigure(extension)});
        });
    }

    setEditorText(text) {
        const patch = minimalTextPatch(this.cm.state.doc.toString(), text);
        if (!patch) return;
        this.syncing = true;
        this.cm.dispatch({changes: patch});
        this.syncing = false;
    }

    breakHistory() {
        if (this.destroyed || this.syncing) return;
        this.pmView.dispatch(historyBoundary(this.pmView.state));
    }

    scheduleCompositionBreak() {
        clearTimeout(this.compositionTimer);
        this.compositionTimer = setTimeout(() => {
            this.compositionTimer = null;
            if (this.destroyed) return;
            this.cmComposing = false;
            this.breakHistory();
        }, 80);
    }

    syncToProseMirror(code, composing = false) {
        const pos = this.getPos();
        if (typeof pos !== "number") return;
        const node = this.pmView.state.doc.nodeAt(pos);
        if (!node || node.type !== this.node.type) return;
        const patch = minimalTextPatch(node.textContent, code);
        if (!patch) return;
        const from = pos + 1 + patch.from;
        const to = pos + 1 + patch.to;
        const tr = this.pmView.state.tr;
        if (patch.insert) tr.replaceWith(from, to, this.pmView.state.schema.text(patch.insert));
        else tr.delete(from, to);
        if (composing || this.cm?.composing || this.cmComposing) {
            tr.setMeta("composition", `code-${this.uid}`);
        }
        this.pmView.dispatch(tr);
    }

    setNodeAttrs(patch) {
        const pos = this.getPos();
        if (typeof pos !== "number") return;
        const node = this.pmView.state.doc.nodeAt(pos);
        if (!node || node.type !== this.node.type) return;
        const attrs = {...node.attrs, ...patch};
        if (Object.keys(patch).every(key => node.attrs[key] === attrs[key])) return;
        dispatchBlockChange(this.pmView, this.pmView.state.tr.setNodeMarkup(pos, undefined, attrs));
    }

    focusNode() {
        const pos = this.getPos();
        if (typeof pos !== "number" || this.destroyed) return;
        const {doc, selection} = this.pmView.state;
        if (selection instanceof NodeSelection && selection.from === pos) return;
        this.pmView.dispatch(this.pmView.state.tr
            .setSelection(NodeSelection.create(doc, pos))
            .setMeta("addToHistory", false));
    }

    exitBlock() {
        const pos = this.getPos();
        if (typeof pos !== "number") return;
        const {doc, schema} = this.pmView.state;
        const after = pos + this.node.nodeSize;
        const next = doc.nodeAt(after);
        const tr = this.pmView.state.tr;
        if (!next || next.type === schema.nodes.code_block ||
            !["paragraph", "heading"].includes(next.type.name)) {
            tr.insert(after, schema.nodes.paragraph.create());
        }
        tr.setSelection(TextSelection.create(tr.doc, after + 1));
        // Leaving the block only creates a service paragraph and moves the
        // caret; it must not add an undo step or clear the redo stack.
        tr.setMeta("addToHistory", false);
        this.pmView.dispatch(tr.scrollIntoView());
        this.breakHistory();
        this.pmView.focus();
    }

    update(node) {
        if (node.type !== this.node.type) return false;
        const previous = this.node;
        this.node = node;
        if (node.attrs.params !== previous.attrs.params) this.refreshLanguage(node.attrs.params);
        if (node.attrs.collapse !== previous.attrs.collapse) {
            this.collapseInput.checked = node.attrs.collapse !== false;
        }
        const text = node.textContent;
        if (text !== this.cm.state.doc.toString()) this.setEditorText(text);
        return true;
    }

    stopEvent() {
        return true;
    }

    ignoreMutation() {
        return true;
    }

    destroy() {
        this.destroyed = true;
        clearTimeout(this.copyTimer);
        clearTimeout(this.cutTimer);
        clearTimeout(this.compositionTimer);
        if (this.focusFrame !== null && this.focusFrame !== undefined) {
            this.win?.cancelAnimationFrame(this.focusFrame);
        }
        this.dom.removeEventListener("focusin", this.onDomFocus);
        this.dom.removeEventListener("keydown", this.onHistoryKey);
        this.dom.ownerDocument.removeEventListener("pointerdown", this.onOutsidePointer, true);
        this.win?.removeEventListener?.("resize", this.onSettingsResize);
        this.win?.removeEventListener?.("orientationchange", this.onSettingsResize);
        try { this.mobileMedia?.removeEventListener?.("change", this.onSettingsResize); } catch { /* Optional media query. */ }
        if (!this.settings.hidden) {
            this.setSettingsBackgroundInert(false);
            if (this.page?.documentElement?.dataset) delete this.page.documentElement.dataset.codeSettingsOpen;
        }
        this.cm.destroy();
    }
}

export function createCodeBlockNodeView(nonce = "") {
    return (node, view, getPos) => new CodeBlockView(node, view, getPos, nonce);
}
