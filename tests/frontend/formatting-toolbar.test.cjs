const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const test = require("node:test");

const root = join(__dirname, "../..");
const template = readFileSync(join(root, "app/templates/index.html"), "utf8");
const css = readFileSync(join(root, "app/static/css/design-system.css"), "utf8");

async function setup(source) {
    const [{parseMarkdown, serializeMarkdown}, {createEditorState}, {applyHistoryTransaction}, commands, format, selection, history] =
        await Promise.all([
            import("../../app/editor/markdown.mjs"),
            import("../../app/editor/behavior.mjs"),
            import("../../app/editor/undo-history.mjs"),
            import("../../app/editor/blocks.mjs"),
            import("../../app/editor/format.mjs"),
            import("prosemirror-state"),
            import("prosemirror-history"),
        ]);
    let state = createEditorState(parseMarkdown(source));
    const view = {get state() { return state; }, dispatch(tr) { state = applyHistoryTransaction(state, tr); }};
    return {view, parseMarkdown, serializeMarkdown, commands, format, ...selection, ...history};
}

test("underline survives markdown round-trip, toggling and undo/redo", async () => {
    const {view, TextSelection, format, commands, parseMarkdown, serializeMarkdown, undo, redo} =
        await setup("under");
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1, 6)));
    commands.dispatchBlockChange(view, format.applyFormat(view.state, "underline"));
    assert.equal(format.activeFormat(view.state, "underline"), true);
    assert.equal(serializeMarkdown(view.state.doc), "<u>under</u>");
    assert.equal(parseMarkdown(serializeMarkdown(view.state.doc)).firstChild.firstChild.marks[0].type.name, "underline");
    undo(view.state, view.dispatch);
    assert.equal(serializeMarkdown(view.state.doc), "under");
    redo(view.state, view.dispatch);
    assert.equal(serializeMarkdown(view.state.doc), "<u>under</u>");
    commands.dispatchBlockChange(view, format.applyFormat(view.state, "underline"));
    assert.equal(format.activeFormat(view.state, "underline"), false);
    assert.equal(serializeMarkdown(view.state.doc), "under");
});

test("block type switches between all four heading levels and paragraph as one history step", async () => {
    const {view, TextSelection, format, commands, serializeMarkdown, undo, redo} =
        await setup("First\n\nSecond");
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1)));
    for (const [style, markdown, level] of [
        ["h1", "# First\n\nSecond", 1], ["h2", "## First\n\nSecond", 2],
        ["h3", "### First\n\nSecond", 3], ["h4", "#### First\n\nSecond", 4],
    ]) {
        commands.dispatchBlockChange(view, format.applyBlockStyle(view.state, style));
        assert.equal(format.activeBlockStyle(view.state), style);
        assert.equal(serializeMarkdown(view.state.doc), markdown);
        assert.equal(view.state.doc.firstChild.attrs.level, level);
    }
    undo(view.state, view.dispatch);
    assert.equal(format.activeBlockStyle(view.state), "h3");
    redo(view.state, view.dispatch);
    assert.equal(format.activeBlockStyle(view.state), "h4");
    commands.dispatchBlockChange(view, format.applyBlockStyle(view.state, "paragraph"));
    assert.equal(format.activeBlockStyle(view.state), "paragraph");
    assert.equal(serializeMarkdown(view.state.doc), "First\n\nSecond");
    assert.equal(format.applyBlockStyle(view.state, "h5"), null);
});

test("mixed selections convert every paragraph/heading block and leave code blocks untouched", async () => {
    const mixed = await setup("First\n\n## Second");
    mixed.view.dispatch(mixed.view.state.tr.setSelection(
        mixed.TextSelection.create(mixed.view.state.doc, 1, mixed.view.state.doc.content.size - 1)));
    assert.equal(mixed.format.activeBlockStyle(mixed.view.state), "paragraph");
    mixed.commands.dispatchBlockChange(mixed.view, mixed.format.applyBlockStyle(mixed.view.state, "paragraph"));
    assert.equal(mixed.serializeMarkdown(mixed.view.state.doc), "First\n\nSecond");
    assert.equal(mixed.view.state.doc.child(1).type.name, "paragraph");

    const headings = await setup("##### Five\n\n###### Six");
    headings.view.dispatch(headings.view.state.tr.setSelection(
        headings.TextSelection.create(headings.view.state.doc, 1)));
    assert.equal(headings.format.activeBlockStyle(headings.view.state), "h5");
    headings.commands.dispatchBlockChange(headings.view, headings.format.applyBlockStyle(headings.view.state, "paragraph"));
    assert.equal(headings.serializeMarkdown(headings.view.state.doc), "Five\n\n###### Six");

    const codeSource = "Text\n\n```python\nprint(1)\n```\n\nAfter";
    const withCode = await setup(codeSource);
    withCode.view.dispatch(withCode.view.state.tr.setSelection(
        withCode.TextSelection.create(withCode.view.state.doc, 1, withCode.view.state.doc.content.size - 1)));
    assert.equal(withCode.format.applyBlockStyle(withCode.view.state, "h2"), null);
    assert.equal(withCode.serializeMarkdown(withCode.view.state.doc), codeSource);
    assert.equal(withCode.view.state.doc.child(1).type.name, "code_block");
});

test("block style works inside blockquotes and reports no-op for list paragraphs", async () => {
    const quoteHeading = await setup("> ## Quote");
    quoteHeading.view.dispatch(quoteHeading.view.state.tr.setSelection(
        quoteHeading.TextSelection.create(quoteHeading.view.state.doc, 3)));
    assert.equal(quoteHeading.format.activeBlockStyle(quoteHeading.view.state), "h2");
    assert.equal(quoteHeading.serializeMarkdown(
        quoteHeading.format.applyBlockStyle(quoteHeading.view.state, "paragraph").doc), "> Quote");

    const quoteParagraph = await setup("> Quote");
    quoteParagraph.view.dispatch(quoteParagraph.view.state.tr.setSelection(
        quoteParagraph.TextSelection.create(quoteParagraph.view.state.doc, 3)));
    assert.equal(quoteParagraph.format.activeBlockStyle(quoteParagraph.view.state), "paragraph");
    assert.equal(quoteParagraph.serializeMarkdown(
        quoteParagraph.format.applyBlockStyle(quoteParagraph.view.state, "h2").doc), "> ## Quote");

    const list = await setup("- Item");
    list.view.dispatch(list.view.state.tr.setSelection(
        list.TextSelection.create(list.view.state.doc, 3)));
    assert.equal(list.format.activeBlockStyle(list.view.state), "paragraph");
    assert.equal(list.format.selectionMatchesBlockStyle(list.view.state, "paragraph"), true);
    assert.equal(list.format.applyBlockStyle(list.view.state, "h2"), null);
    assert.equal(list.serializeMarkdown(list.view.state.doc), "* Item");
});

test("uppercase underline tags are not treated as markdown underline on either side", async () => {
    const {parseMarkdown, serializeMarkdown} = await import("../../app/editor/markdown.mjs");
    const doc = parseMarkdown("<U>text</u>");
    assert.equal(doc.firstChild.firstChild.marks.length, 0);
    assert.equal(serializeMarkdown(doc), "\\<U\\>text\\</u\\>");
});

test("toolbar markup follows the FEAT-008 order, block picker and icon-only AI contract", () => {
    const start = template.indexOf('<div class="floating-toolbar"');
    const toolbar = template.slice(start, template.indexOf('<section class="link-popover"', start));
    const marksStart = toolbar.indexOf("{% for mark, icon, label in [");
    assert.ok(toolbar.indexOf('class="type-picker"') < marksStart);
    assert.ok(marksStart < toolbar.indexOf("data-ai-edit"));
    assert.equal((toolbar.match(/class="format-divider"/g) || []).length, 2);
    assert.match(toolbar, /data-type-label>Paragraph<\/span>/);
    assert.equal(toolbar.includes("Inline code"), false);
    assert.equal(toolbar.includes("data-mark=\"code\""), false);
    assert.ok(!toolbar.includes('id="editor-block-type-menu"'), "type menu must stay outside the scrollable toolbar");
    const typeMenuStart = template.indexOf('<div class="type-menu" id="editor-block-type-menu"');
    const typeMenu = template.slice(typeMenuStart, template.indexOf('<div class="format-more-menu"', typeMenuStart));
    assert.ok(typeMenuStart > template.indexOf('<section class="link-popover"'));
    assert.ok(template.indexOf('<div class="visual-editor-shell"') < typeMenuStart);
    assert.ok(typeMenuStart < template.indexOf('<div class="format-more-menu"'));
    const labels = [...typeMenu.matchAll(/\("(paragraph|h[1-4])", "([^"]+)", "([^"]+)"\)/g)]
        .map(match => match[2]);
    assert.deepEqual(labels, ["Paragraph", "Heading 1", "Heading 2", "Heading 3", "Heading 4"]);
    const marks = [...toolbar.matchAll(/\("(strong|em|strike|underline|link)", "[^"]+", "[^"]+"\)/g)]
        .map(match => match[1]);
    assert.deepEqual(marks, ["strong", "em", "strike", "underline", "link"]);
    const ai = toolbar.slice(toolbar.indexOf('data-ai-edit'));
    assert.match(ai, /aria-label="Edit with AI"/);
    assert.match(ai, /<svg aria-hidden="true"><use href="#i-sparkles"\/><\/svg>/);
    assert.equal(ai.includes(">AI<"), false);
    assert.equal(ai.includes("<img"), false);
});

test("formatting toolbar uses original Lucide symbols and shared theme-aware styling", () => {
    for (const symbol of [
        "i-pilcrow", "i-heading-1", "i-heading-2", "i-heading-3", "i-heading-4",
        "i-chevron-down", "i-check", "i-bold", "i-italic", "i-strikethrough",
        "i-underline", "i-link", "i-sparkles",
    ]) {
        assert.ok(template.includes(`<symbol id="${symbol}" viewBox="0 0 24 24">`), symbol);
    }
    for (const path of [
        'M13 4v16"/><path d="M17 4v16"/><path d="M19 4H9.5a4.5 4.5 0 0 0 0 9H13',
        'M6 12h9a4 4 0 0 1 0 8H7a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h7a4 4 0 0 1 0 8',
        'M6 4v6a6 6 0 0 0 12 0V4"/><line x1="4" x2="20" y1="20" y2="20',
        'M11.017 2.814a1 1 0 0 1 1.966 0',
    ]) {
        assert.ok(template.includes(path), path);
    }
    assert.equal(template.includes("M13 4v16M17 4v16M19 4H9a5 5 0 0 0 0 10h4"), false);
    assert.match(css, /\.mk-ui \.floating-toolbar \{[\s\S]*--toolbar-bg: #242424;[\s\S]*--toolbar-border: #3b3b3b;[\s\S]*--toolbar-active: #414141;/);
    assert.match(css, /\.mk-ui\[data-theme="light"\] \.floating-toolbar \{[\s\S]*--toolbar-bg: #f8f8f8;[\s\S]*--toolbar-active: #dedede;/);
    assert.match(css, /\.mk-ui \.type-menu \{[\s\S]*--toolbar-bg: #242424;[\s\S]*--toolbar-border: #3b3b3b;[\s\S]*position: fixed;[\s\S]*z-index: 39;/);
    assert.match(css, /\.mk-ui\[data-theme="light"\] \.type-menu \{[\s\S]*--toolbar-bg: #f8f8f8;[\s\S]*--toolbar-border: #dcdcdc;/);
    assert.match(css, /\.mk-ui \.type-menu button \{[\s\S]*display: flex;[\s\S]*align-items: center;[\s\S]*border: 0;[\s\S]*background: transparent;/);
    assert.match(css, /\.mk-ui \.type-menu button:hover:not\(:disabled\) \{ background: var\(--toolbar-hover\); \}/);
    assert.match(css, /\.mk-ui \.type-menu svg \{[\s\S]*width: 18px;[\s\S]*height: 18px;[\s\S]*fill: none;[\s\S]*stroke: currentColor;[\s\S]*stroke-width: 1\.7;/);
    assert.match(css, /\.mk-ui \.type-menu button\[aria-checked="true"\] \.check \{ visibility: visible; \}/);
    assert.ok(!css.includes(".mk-ui .floating-toolbar .type-menu"));
    assert.match(css, /\.mk-ui \.floating-toolbar button\[aria-pressed="true"\][\s\S]*background: var\(--toolbar-active\);/);
    assert.match(css, /\.mk-ui \.floating-toolbar \.format-ai:hover,[\s\S]*background: transparent;/);
    assert.match(css, /\.mk-ui \.floating-toolbar \.format-ai:is\(:hover, :focus-visible\) > svg \{ stroke: url\(#i-ai-gradient\); \}/);
    assert.match(css, /\.mk-ui \.floating-toolbar svg \{[\s\S]*width: 18px;[\s\S]*height: 18px;[\s\S]*stroke-width: 1\.7;/);
    assert.ok(!css.includes(".format-button.magic"));
    assert.ok(!css.includes(".toolbar-separator"));
});

test("all text formats apply across mixed supported blocks as one undoable operation", async () => {
    const {markdownPreservesDocument} = await import("../../app/editor/markdown.mjs");
    const source = [
        "# Heading one",
        "",
        "First paragraph.",
        "",
        "- Bullet one",
        "- Bullet two",
        "",
        "1. Ordered one",
        "2. Ordered two",
        "",
        "> Quote line",
        "",
        "Last paragraph.",
    ].join("\n");
    const blockTypes = doc => {
        const list = [];
        doc.forEach(node => {
            if (node.type.name === "paragraph" && node.childCount === 0) return;
            list.push(node.type.name);
        });
        return list;
    };
    for (const kind of ["strong", "em", "strike", "underline"]) {
        const {view, TextSelection, format, commands, serializeMarkdown, parseMarkdown, undo, redo} =
            await setup(source);
        const originalTypes = blockTypes(view.state.doc);
        let from = null, to = null;
        view.state.doc.descendants((node, pos, parent) => {
            if (!node.isText || parent.type.spec.code) return;
            if (from === null) from = pos;
            to = pos + node.nodeSize;
        });
        view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, from, to)));
        assert.equal(format.activeFormat(view.state, kind), false, kind);
        const tr = format.applyFormat(view.state, kind);
        assert.ok(tr, `${kind} must apply across mixed blocks`);
        commands.dispatchBlockChange(view, tr);
        assert.equal(format.activeFormat(view.state, kind), true, kind);
        assert.deepEqual(blockTypes(view.state.doc), originalTypes, `${kind} keeps block structure`);
        const markdown = serializeMarkdown(view.state.doc);
        assert.equal(markdownPreservesDocument(view.state.doc), true, `${kind} markdown round-trip`);
        assert.deepEqual(parseMarkdown(markdown).firstChild.type.name, "heading");
        undo(view.state, view.dispatch);
        assert.equal(serializeMarkdown(view.state.doc), source.replace(/^- /gm, "* "), `${kind} undo in one step`);
        redo(view.state, view.dispatch);
        assert.equal(format.activeFormat(view.state, kind), true, `${kind} redo`);
    }
});

test("multi-block partial selections preserve existing overlapping formatting", async () => {
    const {markdownPreservesDocument} = await import("../../app/editor/markdown.mjs");
    const source = "First *two words* paragraph.\n\n- **bold words** item\n- plain item\n\n> Quote *two words* here";
    for (const [kind, occurrence] of [["strong", 0], ["em", 1]]) {
        const {view, TextSelection, format, commands, serializeMarkdown, undo} = await setup(source);
        const positions = [];
        let lastTextEnd = null;
        view.state.doc.descendants((node, pos, parent) => {
            if (!node.isText || parent.type.spec.code) return;
            let index = node.text.indexOf("words");
            while (index >= 0) {
                positions.push(pos + index);
                index = node.text.indexOf("words", index + 1);
            }
            lastTextEnd = pos + node.nodeSize;
        });
        view.dispatch(view.state.tr.setSelection(
            TextSelection.create(view.state.doc, positions[occurrence], lastTextEnd)));
        const tr = format.applyFormat(view.state, kind);
        assert.ok(tr, `${kind} partial multi-block selection must be preserved`);
        commands.dispatchBlockChange(view, tr);
        assert.equal(format.activeFormat(view.state, kind), true);
        assert.equal(markdownPreservesDocument(view.state.doc), true, `${kind} preserves existing styles`);
        const markdown = serializeMarkdown(view.state.doc);
        assert.ok(markdown.includes("*"), markdown);
        undo(view.state, view.dispatch);
        assert.equal(serializeMarkdown(view.state.doc), source.replace(/^- /gm, "* "));
    }
});

test("toolbar disables truly invalid formatting and never displays markdown errors", async () => {
    const formatSource = readFileSync(join(root, "app/editor/format.mjs"), "utf8");
    assert.equal(formatSource.includes("Markdown cannot preserve"), false);
    assert.equal(formatSource.includes("This block type cannot be applied"), false);
    assert.equal(template.includes("Markdown cannot preserve"), false);
    assert.match(formatSource, /button\.disabled = kind !== "link" && !applyFormat\(view\.state, kind\);/);
    const {view, TextSelection, format} = await setup("text.");
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 5, 6)));
    assert.equal(format.applyFormat(view.state, "strong"), null, "punctuation-only markdown emphasis is truly inapplicable");
});

test("partial emphasis inside an existing bold word remains representable", async () => {
    const {markdownPreservesDocument} = await import("../../app/editor/markdown.mjs");
    const positions = doc => {
        let bold = null, second = null, lastEnd = null;
        doc.descendants((node, pos, parent) => {
            if (!node.isText || parent.type.spec.code) return;
            if (node.text === "Bold") bold = pos;
            if (node.text.startsWith("Second")) second = pos;
            lastEnd = pos + node.nodeSize;
        });
        return {bold, second, lastEnd};
    };
    const cases = [
        {source: "**Bold** text\n\nSecond", range: map => [map.bold + 1, map.lastEnd]},
        {source: "Second **Bold**", range: map => [map.second, map.bold + 2]},
    ];
    for (const {source, range} of cases) {
        const {view, TextSelection, format, commands, serializeMarkdown, undo, redo} = await setup(source);
        const [from, to] = range(positions(view.state.doc));
        assert.ok(from >= 0 && to > from);
        view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, from, to)));
        const tr = format.applyFormat(view.state, "em");
        assert.ok(tr, `partial em inside bold must apply: ${source}`);
        commands.dispatchBlockChange(view, tr);
        assert.equal(format.activeFormat(view.state, "em"), true);
        assert.equal(markdownPreservesDocument(view.state.doc), true, `partial em round-trip: ${source}`);
        const markdown = serializeMarkdown(view.state.doc);
        assert.ok(markdown.includes("*"));
        undo(view.state, view.dispatch);
        assert.equal(serializeMarkdown(view.state.doc), source);
        redo(view.state, view.dispatch);
        assert.equal(format.activeFormat(view.state, "em"), true);
    }
});

test("block style applies to a saved valid selection and restores it", async () => {
    const {view, TextSelection, format, commands, serializeMarkdown, undo, redo} = await setup("First\n\nSecond");
    let secondFrom = null;
    view.state.doc.descendants((node, pos) => {
        if (node.isText && node.text === "Second") secondFrom = pos;
    });
    assert.ok(Number.isInteger(secondFrom));
    const saved = TextSelection.create(view.state.doc, secondFrom, secondFrom + 6);
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1, 6)));
    const tr = format.applyBlockStyle(view.state, "h2", saved);
    assert.ok(tr, "saved selection must still be applicable after current selection moved");
    commands.dispatchBlockChange(view, tr);
    assert.equal(serializeMarkdown(view.state.doc), "First\n\n## Second");
    assert.equal(view.state.selection.from, saved.from);
    assert.equal(view.state.selection.to, saved.to);
    undo(view.state, view.dispatch);
    assert.equal(serializeMarkdown(view.state.doc), "First\n\nSecond");
    redo(view.state, view.dispatch);
    assert.equal(serializeMarkdown(view.state.doc), "First\n\n## Second");
});

test("block type options are disabled only when applying the style is truly impossible", async () => {
    const list = await setup("- Item");
    list.view.dispatch(list.view.state.tr.setSelection(
        list.TextSelection.create(list.view.state.doc, 3)));
    assert.equal(list.format.blockStyleDisabled(list.view.state, "h2"), true, "heading cannot be applied inside a list item");
    assert.equal(list.format.blockStyleDisabled(list.view.state, "paragraph"), false, "current paragraph style stays available");

    const quote = await setup("> Quote");
    quote.view.dispatch(quote.view.state.tr.setSelection(
        quote.TextSelection.create(quote.view.state.doc, 3)));
    assert.equal(quote.format.blockStyleDisabled(quote.view.state, "h2"), false, "heading works inside a blockquote");

    const mixed = await setup("Text\n\n```python\nprint(1)\n```");
    mixed.view.dispatch(mixed.view.state.tr.setSelection(
        mixed.TextSelection.create(mixed.view.state.doc, 1, mixed.view.state.doc.content.size - 1)));
    assert.equal(mixed.format.blockStyleDisabled(mixed.view.state, "h2"), true, "mixed selection with code block is blocked");
    const formatSource = readFileSync(join(root, "app/editor/format.mjs"), "utf8");
    assert.match(formatSource, /item\.disabled = blockStyleDisabled\(view\.state, item\.dataset\.blockStyle, selection\);/);
});
