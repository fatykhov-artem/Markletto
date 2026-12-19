const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const test = require("node:test");

const codec = () => import("../../app/editor/markdown.mjs");
const engine = () => import("../../app/editor/behavior.mjs");
const codeBlock = () => import("../../app/editor/code-block.mjs");

test("code language catalog covers the agreed languages and aliases", async () => {
    const {CODE_LANGUAGES, normalizeCodeLanguage, languageLabel, paramsForLanguage} = await codeBlock();
    assert.deepEqual(CODE_LANGUAGES.map(item => item.label), [
        "Plain text", "Python", "JavaScript", "TypeScript", "HTML", "CSS", "JSON", "SQL",
        "Bash", "YAML", "XML", "Go", "Rust", "Java", "C#", "C++",
    ]);
    assert.equal(normalizeCodeLanguage("js"), "javascript");
    assert.equal(normalizeCodeLanguage("py"), "python");
    assert.equal(normalizeCodeLanguage("c#"), "csharp");
    assert.equal(normalizeCodeLanguage("unknown"), "text");
    assert.equal(normalizeCodeLanguage(""), "text");
    assert.equal(languageLabel("cpp"), "C++");
    assert.equal(paramsForLanguage("text"), "");
    assert.equal(paramsForLanguage("python"), "python");
});

test("fenced Markdown preserves code text, indentation and tabs across reopening", async () => {
    const {parseMarkdown, serializeMarkdown, openMarkdown} = await codec();
    const source = "Intro\n\n```python\ndef hello():\n\tprint(\"  spaced  \")\n\n    return 1\n```\n";
    const {doc, toMarkdown} = openMarkdown(source);
    const block = doc.child(1);
    assert.equal(block.type.name, "code_block");
    assert.equal(block.attrs.params, "python");
    assert.equal(block.textContent, "def hello():\n\tprint(\"  spaced  \")\n\n    return 1");
    assert.equal(toMarkdown(doc), source);
    assert.equal(serializeMarkdown(doc), source.trimEnd());
    assert.deepEqual(parseMarkdown(serializeMarkdown(doc)).child(1).textContent, block.textContent);

    const plain = parseMarkdown("```\nraw **markdown** <b>tag</b>\n```").firstChild;
    assert.equal(plain.type.name, "code_block");
    assert.equal(plain.attrs.params, "");
    assert.equal(plain.textContent, "raw **markdown** <b>tag</b>");
});

test("collapsed state is editor metadata and never changes Markdown syntax", async () => {
    const {openMarkdown, parseMarkdown, serializeMarkdown, markdownPreservesDocument, schema} = await codec();
    const {codeSettingsFromDoc, applyCodeSettings} = await codeBlock();
    const source = "```javascript\nconst a = 1;\n```\n";
    const {doc, toMarkdown} = openMarkdown(source);
    const block = doc.firstChild;
    assert.equal(block.attrs.collapse, true);
    const collapsed = doc.copy(doc.content.replaceChild(0, block.type.create({...block.attrs, collapse: false}, block.content)));
    assert.equal(toMarkdown(collapsed), source);
    assert.equal(serializeMarkdown(collapsed), source.trimEnd());
    assert.equal(markdownPreservesDocument(collapsed), true);
    assert.deepEqual(codeSettingsFromDoc(collapsed), [{language: "javascript", collapse: false}]);

    const restored = applyCodeSettings(parseMarkdown(source), [{language: "javascript", collapse: false}]);
    assert.equal(restored.firstChild.attrs.collapse, false);
    assert.equal(restored.firstChild.attrs.params, "javascript");
    assert.equal(serializeMarkdown(restored), source.trimEnd());
    const legacy = applyCodeSettings(parseMarkdown(source), []);
    assert.equal(legacy.firstChild.attrs.collapse, true);

    const two = parseMarkdown("```python\nprint(1)\n```\n\n```css\nbody {}\n```\n");
    assert.deepEqual(codeSettingsFromDoc(two), [
        {language: "python", collapse: true}, {language: "css", collapse: true},
    ]);
});

test("typing and pasting fenced Markdown create visual code blocks that undo to Markdown", async () => {
    const {openMarkdown, parseMarkdown} = await codec();
    const {createEditorState, typeMarkdown, pasteMarkdown} = await engine();
    const {undo, redo} = await import("prosemirror-history");

    let state = createEditorState(openMarkdown("").doc);
    const view = {
        get state() { return state; },
        dispatch(tr) { state = state.apply(tr); },
    };
    for (const char of "```python ") {
        const {from, to} = state.selection;
        const input = () => state.tr.insertText(char, from, to);
        if (!typeMarkdown(view, from, to, char, input)) view.dispatch(input());
    }
    assert.equal(state.doc.firstChild.type.name, "code_block");
    assert.equal(state.doc.firstChild.attrs.params, "python");
    assert.equal(undo(state, view.dispatch), true);
    assert.equal(state.doc.firstChild.type.name, "paragraph");
    assert.equal(state.doc.firstChild.textContent, "```python ");
    assert.equal(redo(state, view.dispatch), true);
    assert.equal(state.doc.firstChild.type.name, "code_block");

    let pasted = createEditorState(parseMarkdown(""));
    const apply = tr => { pasted = pasted.apply(tr); };
    const raw = "```python\ndef hello():\n    print(\"Hello, world!\")\n```";
    assert.equal(pasteMarkdown({get state() { return pasted; }, dispatch: apply}, raw), true);
    const code = pasted.doc.firstChild;
    assert.equal(code.type.name, "code_block");
    assert.equal(code.attrs.params, "python");
    assert.equal(code.textContent, "def hello():\n    print(\"Hello, world!\")");
    assert.ok(undo(pasted, apply));
    assert.equal(pasted.doc.firstChild.type.name, "paragraph");
    assert.ok(pasted.doc.textContent.includes("```python"));
    assert.ok(redo(pasted, apply));
    assert.equal(pasted.doc.firstChild.type.name, "code_block");
});

test("Enter fence shortcut converts a typed fence and one undo restores the literal Markdown", async () => {
    const {parseMarkdown} = await codec();
    const {createEditorState, fenceEnter} = await engine();
    const {undo, redo} = await import("prosemirror-history");
    let state = createEditorState(parseMarkdown(""));
    const view = {
        get state() { return state; },
        dispatch(tr) { state = state.apply(tr); },
    };
    for (const char of "```python") {
        const {from, to} = state.selection;
        view.dispatch(state.tr.insertText(char, from, to));
    }
    assert.equal(state.doc.firstChild.type.name, "paragraph");
    assert.equal(fenceEnter(state, view.dispatch, view), true);
    assert.equal(state.doc.firstChild.type.name, "code_block");
    assert.equal(state.doc.firstChild.attrs.params, "python");
    assert.equal(undo(state, view.dispatch), true);
    assert.equal(state.doc.firstChild.type.name, "paragraph");
    assert.equal(state.doc.firstChild.textContent, "```python");
    assert.equal(redo(state, view.dispatch), true);
    assert.equal(state.doc.firstChild.type.name, "code_block");
    assert.equal(state.doc.firstChild.attrs.params, "python");
});

test("indented code blocks also receive default collapse metadata", async () => {
    const {parseMarkdown} = await codec();
    const {codeSettingsFromDoc} = await codeBlock();
    const doc = parseMarkdown("    const a = 1;\n    const b = 2;");
    assert.equal(doc.firstChild.type.name, "code_block");
    assert.equal(doc.firstChild.attrs.collapse, true);
    assert.deepEqual(codeSettingsFromDoc(doc), [{language: "text", collapse: true}]);
});

test("mobile code settings render the supported language list and keep desktop select/resize", () => {
    const root = join(__dirname, "../..");
    const source = readFileSync(join(root, "app/editor/code-block-editor.mjs"), "utf8");
    const css = readFileSync(join(root, "app/static/css/design-system.css"), "utf8");
    for (const marker of [
        "code-settings-mobile-head", "language-list", "language-row", "code-settings-footer",
        "setSettingsBackgroundInert", "chooseLanguage", "aria-checked", "trapFocus",
    ]) assert.ok(source.includes(marker), marker);
    assert.match(source, /CODE_LANGUAGES\.map\(language =>/);
    assert.match(source, /this\.select\.id = this\.uid;/);
    assert.match(source, /this\.resizeHandle\.addEventListener\("pointerdown", event => \{\s*if \(this\.mobile\(\) \|\| !event\.isPrimary/);
    assert.match(css, /\.mk-ui \.code-block \.language-list \{[^}]*overflow-y: auto;/s);
    assert.match(css, /\.mk-ui \.code-block \.language-row\[aria-checked="true"\]/);
    assert.match(css, /\.mk-ui \.code-block \.resize-handle \{ display: none !important; \}/);
    assert.match(css, /\.mk-ui \.code-block \.code-settings > select[\s\S]*?display: none;/);
    assert.match(css, /\.markletto-editor \.code-block-editor\.settings-open \{ z-index: 90; \}/);
    assert.match(source, /MOBILE_UI_QUERY/);
    assert.match(source, /closeOnModeChange/);
    assert.match(source, /settingsMode = open \? mobile : false/);
});
