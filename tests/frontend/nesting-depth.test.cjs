const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const test = require("node:test");

const codec = () => import("../../app/editor/markdown.mjs");
const engine = () => import("../../app/editor/behavior.mjs");
const nesting = () => import("../../app/editor/nesting.mjs");

const CONTAINERS = new Set(["blockquote", "bullet_list", "ordered_list"]);

function maxDepth(node, depth = 0) {
    let maximum = depth;
    node.forEach(child => {
        const next = depth + (CONTAINERS.has(child.type.name) ? 1 : 0);
        maximum = Math.max(maximum, next, maxDepth(child, next));
    });
    return maximum;
}

function selectionDepth(state) {
    let depth = 0;
    const {$from} = state.selection;
    for (let level = 1; level <= $from.depth; level++) {
        if (CONTAINERS.has($from.node(level).type.name)) depth++;
    }
    return depth;
}

function deepEmptyParagraphPos(doc) {
    let found = -1;
    doc.descendants((node, at, parent) => {
        if (node.type.name === "paragraph" && node.childCount === 0 &&
            parent?.type.name === "list_item") found = at + 1;
    });
    assert.ok(found >= 0, "nested empty paragraph");
    return found;
}

function textPosition(doc, text) {
    let found = -1;
    doc.descendants((node, at) => {
        if (found >= 0) return false;
        if (node.isText && node.text.includes(text)) found = at + node.text.indexOf(text);
        return found < 0;
    });
    assert.ok(found >= 0, `text ${text}`);
    return found;
}

function paragraphs(...texts) {
    return texts.map(text => ({type: "paragraph", content: text ? [{type: "text", text}] : undefined}));
}

function listItem(schema, ...content) {
    return schema.nodes.list_item.create(null, content);
}

function listChain(schema, levels, {mode = "bullet", sibling = null} = {}) {
    let nested = null;
    for (let level = levels; level >= 1; level--) {
        const ordered = mode === "ordered" || (mode === "mixed" && level % 2 === 0);
        const type = ordered ? schema.nodes.ordered_list : schema.nodes.bullet_list;
        const attrs = ordered ? {order: 1, tight: true} : {tight: true};
        if (level === levels) {
            const items = [
                listItem(schema, schema.nodes.paragraph.create(null, schema.text(`L${level}`))),
            ];
            if (sibling) {
                items.push(listItem(schema, schema.nodes.paragraph.create(
                    null, sibling ? schema.text(sibling) : null,
                )));
            }
            nested = type.create(attrs, items);
        } else {
            const content = [schema.nodes.paragraph.create(null, schema.text(`L${level}`))];
            if (nested) content.push(nested);
            nested = type.create(attrs, listItem(schema, ...content));
        }
    }
    return schema.nodes.doc.create(null, nested);
}

function listTailParagraph(schema, levels, mode = "bullet") {
    let nested = null;
    for (let level = levels; level >= 1; level--) {
        const ordered = mode === "ordered" || (mode === "mixed" && level % 2 === 0);
        const type = ordered ? schema.nodes.ordered_list : schema.nodes.bullet_list;
        const attrs = ordered ? {order: 1, tight: true} : {tight: true};
        const content = [schema.nodes.paragraph.create(null, schema.text(`L${level}`))];
        if (level === levels) content.push(schema.nodes.paragraph.create());
        else content.push(nested);
        nested = type.create(attrs, listItem(schema, ...content));
    }
    return schema.nodes.doc.create(null, nested);
}

function quoteChain(schema, levels, text = "End") {
    let node = schema.nodes.paragraph.create(null, schema.text(text));
    for (let level = 0; level < levels; level++) node = schema.nodes.blockquote.create(null, node);
    return schema.nodes.doc.create(null, node);
}

function editorFor(initial, typeMarkdown) {
    let state = initial;
    const view = {
        get state() { return state; },
        dispatch(tr) { state = state.apply(tr); },
    };
    return {
        view,
        get state() { return state; },
        type(text) {
            for (const char of text) {
                const {from, to} = state.selection;
                const input = () => state.tr.insertText(char, from, to);
                if (!typeMarkdown(view, from, to, char, input)) view.dispatch(input());
            }
        },
    };
}

async function typingEditor(source = "") {
    const {openMarkdown} = await codec();
    const {createEditorState, typeMarkdown} = await engine();
    const opened = openMarkdown(source);
    return editorFor(createEditorState(opened.doc), typeMarkdown);
}

function keydown(state, key, {shiftKey = false} = {}) {
    let current = state;
    const view = {
        get state() { return current; },
        dispatch(tr) { current = current.apply(tr); },
    };
    const event = {
        key, keyCode: key === "Tab" ? 9 : 0, shiftKey,
        ctrlKey: false, metaKey: false, altKey: false,
        isComposing: false, preventDefault() {},
    };
    let handled = false;
    for (const plugin of current.plugins) {
        const handler = plugin.props?.handleKeyDown;
        if (handler && handler(view, event)) {
            handled = true;
            break;
        }
    }
    return {state: current, handled};
}

async function pasteEditor(source, pasted, options) {
    const {openMarkdown} = await codec();
    const {createEditorState, pasteMarkdown} = await engine();
    let state = createEditorState(openMarkdown(source).doc);
    const dispatch = tr => { state = state.apply(tr); };
    const view = {get state() { return state; }, dispatch};
    const at = textPosition(state.doc, "Here");
    const {TextSelection} = await import("prosemirror-state");
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, at, at + 4)));
    assert.equal(pasteMarkdown(view, pasted, options), true);
    return {state, dispatch};
}

test("nesting helper reports the configured maximum and exact document depths", async () => {
    const {MAX_NESTING_DEPTH, maxNestingDepth} = await nesting();
    assert.equal(MAX_NESTING_DEPTH, 10);
    const {schema} = await codec();
    assert.equal(maxNestingDepth(listChain(schema, 10)), 10);
    assert.equal(maxNestingDepth(quoteChain(schema, 10)), 10);
    assert.equal(maxNestingDepth(schema.nodes.doc.create(null, schema.nodes.paragraph.create())), 0);
});

for (const mode of ["bullet", "ordered", "mixed"]) {
    test(`${mode} lists allow ninth and tenth levels and keep tenth on Tab`, async () => {
        const {schema} = await codec();
        const {createEditorState} = await engine();
        const {TextSelection} = await import("prosemirror-state");

        let state = createEditorState(listChain(schema, 9, {mode, sibling: "End"}));
        state = state.apply(state.tr.setSelection(TextSelection.create(
            state.doc, textPosition(state.doc, "End"),
        )));
        const ninth = keydown(state, "Tab");
        assert.equal(ninth.handled, true);
        assert.equal(selectionDepth(ninth.state), 10);
        assert.equal(maxDepth(ninth.state.doc), 10);
        assert.ok(ninth.state.doc.textContent.includes("End"));

        let tenth = createEditorState(listChain(schema, 10, {mode, sibling: "End"}));
        tenth = tenth.apply(tenth.tr.setSelection(TextSelection.create(
            tenth.doc, textPosition(tenth.doc, "End"),
        )));
        const before = tenth.doc;
        const blocked = keydown(tenth, "Tab");
        assert.equal(blocked.handled, true);
        assert.ok(blocked.state.doc.eq(before));
        assert.equal(maxDepth(blocked.state.doc), 10);
        let repeated = blocked.state;
        for (let attempt = 0; attempt < 100; attempt++) {
            const again = keydown(repeated, "Tab");
            assert.equal(again.handled, true);
            assert.ok(again.state.doc.eq(before));
            repeated = again.state;
        }

        const lifted = keydown(blocked.state, "Tab", {shiftKey: true});
        assert.equal(lifted.handled, true);
        assert.equal(selectionDepth(lifted.state), 9);
        assert.ok(lifted.state.doc.textContent.includes("End"));

        let single = createEditorState(listChain(schema, 10, {mode}));
        single = single.apply(single.tr.setSelection(TextSelection.create(
            single.doc, textPosition(single.doc, "L10"),
        )));
        const singleBefore = single.doc;
        const singleTab = keydown(single, "Tab");
        assert.equal(singleTab.handled, true);
        assert.ok(singleTab.state.doc.eq(singleBefore));

        let eleventh = createEditorState(listChain(schema, 11, {mode, sibling: "End"}));
        eleventh = eleventh.apply(eleventh.tr.setSelection(TextSelection.create(
            eleventh.doc, textPosition(eleventh.doc, "End"),
        )));
        const legacyBlocked = keydown(eleventh, "Tab");
        assert.ok(legacyBlocked.state.doc.eq(eleventh.doc));
        const legacyLifted = keydown(eleventh, "Tab", {shiftKey: true});
        assert.equal(selectionDepth(legacyLifted.state), 10);
    });
}

test("manual Markdown triggers allow tenth level and preserve input on a blocked eleventh", async () => {
    const {schema} = await codec();

    const quotes = await typingEditor("");
    for (let level = 1; level <= 10; level++) {
        quotes.type("> ");
        assert.equal(maxDepth(quotes.state.doc), level);
    }
    quotes.type("> ");
    assert.equal(maxDepth(quotes.state.doc), 10);
    assert.equal(quotes.state.doc.textContent, "> ");

    for (const [mode, marker] of [["bullet", "- "], ["ordered", "1. "], ["mixed", "- "]]) {
        const {TextSelection} = await import("prosemirror-state");
        const allowed = await typingEditor("");
        allowed.view.dispatch(allowed.state.tr.replaceWith(
            0, allowed.state.doc.content.size, listTailParagraph(schema, 9, mode).content,
        ));
        allowed.view.dispatch(allowed.state.tr.setSelection(
            TextSelection.create(allowed.state.doc, deepEmptyParagraphPos(allowed.state.doc)),
        ));
        allowed.type(marker);
        assert.equal(maxDepth(allowed.state.doc), 10, mode);
        assert.equal(selectionDepth(allowed.state), 10, mode);

        const blocked = await typingEditor("");
        blocked.view.dispatch(blocked.state.tr.replaceWith(
            0, blocked.state.doc.content.size, listTailParagraph(schema, 10, mode).content,
        ));
        blocked.view.dispatch(blocked.state.tr.setSelection(
            TextSelection.create(blocked.state.doc, deepEmptyParagraphPos(blocked.state.doc)),
        ));
        const before = blocked.state.doc;
        blocked.type(marker);
        assert.equal(maxDepth(blocked.state.doc), 10, mode);
        assert.equal(blocked.state.doc.textContent.includes(marker), true, mode);
        assert.equal(blocked.state.doc.eq(before), false, mode);
    }
});

test("tenth-level list paragraphs remain editable without creating an eleventh level", async () => {
    const {schema} = await codec();
    const {createEditorState} = await engine();
    const {TextSelection} = await import("prosemirror-state");
    let state = createEditorState(listTailParagraph(schema, 10, "bullet"));
    state = state.apply(state.tr.setSelection(
        TextSelection.create(state.doc, deepEmptyParagraphPos(state.doc)),
    ));
    const before = state.doc;
    const result = state.apply(state.tr.insertText("safe"));
    assert.equal(result.doc.textContent.includes("safe"), true);
    assert.equal(maxDepth(result.doc), 10);
    assert.equal(before.textContent.includes("safe"), false);
});

for (const [name, source, text] of [
    ["blockquote", "> ".repeat(10) + "Level 10", "Level 10"],
    ["bullet", Array.from({length: 10}, (_, i) => "  ".repeat(i) + "- L" + (i + 1)).join("\n"), "L10"],
    ["ordered", Array.from({length: 10}, (_, i) => "   ".repeat(i) + "1. L" + (i + 1)).join("\n"), "L10"],
    ["mixed", "> ".repeat(5) + "- ".repeat(5) + "Level 10", "Level 10"],
]) {
    test(`${name} documents round-trip through tenth-level Markdown`, async () => {
        const {openMarkdown, parseMarkdown, serializeMarkdown} = await codec();
        const {doc, toMarkdown} = openMarkdown(source);
        assert.equal(maxDepth(doc), 10);
        assert.ok(doc.textContent.includes(text));
        assert.equal(toMarkdown(doc), source);
        const saved = serializeMarkdown(doc);
        const reopened = parseMarkdown(saved);
        assert.equal(maxDepth(reopened), 10);
        assert.ok(reopened.textContent.includes(text));
    });
}

test("saved documents beyond tenth level open without automatic flattening or text loss", async () => {
    const {schema, openMarkdown, parseMarkdown, serializeMarkdown} = await codec();
    const {createEditorState} = await engine();
    const {TextSelection} = await import("prosemirror-state");
    const source = serializeMarkdown(listChain(schema, 15));
    const opened = openMarkdown(source + "\n\nTail");
    assert.equal(maxDepth(opened.doc), 15);
    for (let level = 1; level <= 15; level++) {
        assert.ok(opened.doc.textContent.includes(`L${level}`), `L${level}`);
    }
    const unchanged = openMarkdown(source);
    assert.equal(unchanged.toMarkdown(unchanged.doc), source);
    const tail = textPosition(opened.doc, "Tail");
    assert.ok(tail > 0);
    const state = createEditorState(opened.doc);
    const tailPos = textPosition(state.doc, "Tail") + 4;
    const edited = state.apply(state.tr.insertText("!", tailPos)).doc;
    const saved = opened.toMarkdown(edited);
    assert.equal(maxDepth(parseMarkdown(saved)), 15);
    assert.ok(parseMarkdown(saved).textContent.includes("Tail!"));
    // Existing documents stay editable; the guard does not drop ordinary typing.
    const leaf = textPosition(opened.doc, "L15");
    const typed = state.apply(state.tr.insertText("!", leaf + 3)).doc;
    assert.ok(typed.textContent.includes("L15!"));
    assert.equal(maxDepth(typed), 15);
    assert.ok(serializeMarkdown(edited).includes("Tail!"));
    const {markdownPreservesDocument} = await codec();
    assert.equal(markdownPreservesDocument(state.doc), true);
});

test("formatted clipboard paste back to top-level clamps 100 levels without losing text", async () => {
    const deepQuotes = "> ".repeat(100) + "QUOTE-END";
    const quotes = await pasteEditor("Here", deepQuotes);
    assert.equal(maxDepth(quotes.state.doc), 10);
    assert.ok(quotes.state.doc.textContent.includes("QUOTE-END"));

    const deepLists = Array.from({length: 100}, (_, i) => "  ".repeat(i) + `- L${i + 1}`).join("\n");
    const lists = await pasteEditor("Here", deepLists);
    assert.equal(maxDepth(lists.state.doc), 10);
    for (let level = 1; level <= 100; level++) {
        assert.ok(lists.state.doc.textContent.includes(`L${level}`), `L${level}`);
    }

    const deepMixed = "> ".repeat(50) + "- ".repeat(50) + "MIX-END";
    const mixed = await pasteEditor("Here", deepMixed);
    assert.equal(maxDepth(mixed.state.doc), 10);
    assert.ok(mixed.state.doc.textContent.includes("MIX-END"));
    const {markdownPreservesDocument} = await codec();
    assert.equal(markdownPreservesDocument(lists.state.doc), true);
    assert.equal(markdownPreservesDocument(mixed.state.doc), true);
});

test("pasting deep Markdown inside a nested context clamps against current depth", async () => {
    const nested = "> ".repeat(8) + "Here";
    const pasted = Array.from({length: 5}, (_, i) => "  ".repeat(i) + `- P${i + 1}`).join("\n");
    const result = await pasteEditor(nested, pasted);
    assert.equal(maxDepth(result.state.doc), 5);
    assert.equal(result.state.doc.textContent, "P1P2P3P4P5");
});

test("plain paste keeps deep Markdown literal and a 100-item list stays one level", async () => {
    const plain = await pasteEditor("Here", "> ".repeat(20) + "literal", {plain: true});
    assert.equal(maxDepth(plain.state.doc), 0);
    assert.ok(plain.state.doc.textContent.includes("> "));

    const items = Array.from({length: 100}, (_, i) => `- item ${i + 1}`).join("\n");
    const result = await pasteEditor("Here", items);
    assert.equal(maxDepth(result.state.doc), 1);
    assert.equal(result.state.doc.firstChild.childCount, 100);
    assert.ok(result.state.doc.textContent.includes("item 1"));
    assert.ok(result.state.doc.textContent.includes("item 100"));
});

test("formatted clipboard event uses the same depth clamp", async () => {
    const {openMarkdown} = await codec();
    const {createEditorState} = await engine();
    let state = createEditorState(openMarkdown("Here").doc);
    const depth = "> ".repeat(50) + "- ".repeat(50) + "EVENT-END";
    const view = {get state() { return state; }, dispatch(tr) { state = state.apply(tr); }};
    const plugin = state.plugins.find(candidate =>
        candidate.props.handleDOMEvents?.keydown && candidate.props.handleDOMEvents?.paste);
    assert.ok(plugin);
    let prevented = false;
    plugin.props.handleDOMEvents.paste(view, {
        shiftKey: false,
        preventDefault() { prevented = true; },
        clipboardData: {
            getData(type) { return type === "text/plain" ? depth : ""; },
            items: [], files: [],
        },
    });
    assert.equal(prevented, true);
    assert.ok(maxDepth(state.doc) <= 10);
    assert.ok(state.doc.textContent.includes("EVENT-END"));
});

test("list tools stay within the limit and block styles remain usable at depth ten", async () => {
    const {schema} = await codec();
    const {createEditorState} = await engine();
    const {applyListStyle, applyBlockStyle} = await import("../../app/editor/format.mjs");
    const {TextSelection} = await import("prosemirror-state");

    let state = createEditorState(listChain(schema, 10, {mode: "bullet"}));
    state = state.apply(state.tr.setSelection(TextSelection.create(
        state.doc, textPosition(state.doc, "L10"),
    )));
    const converted = applyListStyle(state, "ordered");
    assert.ok(converted);
    assert.equal(maxDepth(converted.doc), 10);
    assert.ok(converted.doc.textContent.includes("L10"));

    const quote = createEditorState(quoteChain(schema, 10, "Quote"));
    const selected = quote.apply(quote.tr.setSelection(TextSelection.create(
        quote.doc, textPosition(quote.doc, "Quote"),
    )));
    const styled = applyBlockStyle(selected, "h2");
    assert.ok(styled);
    assert.equal(maxDepth(styled.doc), 10);
    assert.equal(styled.doc.textContent, "Quote");
});

test("generic transactions cannot create an eleventh level, while legacy edits remain possible", async () => {
    const {schema} = await codec();
    const {createEditorState} = await engine();
    const {wrapIn} = await import("prosemirror-commands");
    const {TextSelection} = await import("prosemirror-state");
    let state = createEditorState(quoteChain(schema, 10, "End"));
    state = state.apply(state.tr.setSelection(TextSelection.create(
        state.doc, textPosition(state.doc, "End"),
    )));
    let wrap = null;
    assert.equal(wrapIn(schema.nodes.blockquote)(state, tr => { wrap = tr; }), true);
    assert.ok(wrap && maxDepth(wrap.doc) === 11);
    const filtered = state.apply(wrap);
    assert.equal(maxDepth(filtered.doc), 10);
    assert.ok(filtered.doc.textContent.includes("End"));

    const legacy = createEditorState(quoteChain(schema, 15, "Legacy"));
    const pos = textPosition(legacy.doc, "Legacy") + 6;
    const edited = legacy.apply(legacy.tr.insertText("!", pos));
    assert.equal(maxDepth(edited.doc), 15);
    assert.ok(edited.doc.textContent.includes("Legacy!"));
});

test("selection depth ignores containers touching the selection boundary", async () => {
    const {schema} = await codec();
    const {selectionNestingDepth} = await nesting();
    const doc = schema.nodes.doc.create(null, [
        schema.nodes.paragraph.create(null, schema.text("A")),
        schema.nodes.blockquote.create(null, schema.nodes.paragraph.create(null, schema.text("Q"))),
    ]);
    const end = doc.firstChild.nodeSize;
    const selection = {
        empty: false, from: 1, to: end,
        $from: doc.resolve(1), $to: doc.resolve(end),
    };
    assert.equal(selectionNestingDepth({doc}, selection), 0);
});

test("legacy deep branch does not allow a new eleventh level in another branch", async () => {
    const {schema} = await codec();
    const {createEditorState} = await engine();
    const {TextSelection} = await import("prosemirror-state");
    const inner = schema.nodes.bullet_list.create({tight: true},
        listItem(schema, schema.nodes.paragraph.create(null, schema.text("Inner"))));
    let nested = schema.nodes.bullet_list.create({tight: true}, [
        listItem(schema, schema.nodes.paragraph.create(null, schema.text("L9"))),
        listItem(schema, schema.nodes.paragraph.create(null, schema.text("Target")), inner),
    ]);
    for (let level = 8; level >= 1; level--) {
        const type = level % 2 ? schema.nodes.bullet_list : schema.nodes.ordered_list;
        const attrs = type === schema.nodes.ordered_list ? {order: 1, tight: true} : {tight: true};
        nested = type.create(attrs, listItem(schema,
            schema.nodes.paragraph.create(null, schema.text(`L${level}`)), nested));
    }
    const doc = schema.nodes.doc.create(null, [quoteChain(schema, 11).firstChild, nested]);
    let state = createEditorState(doc);
    state = state.apply(state.tr.setSelection(
        TextSelection.create(state.doc, textPosition(state.doc, "Target")),
    ));
    const before = state.doc;
    const result = keydown(state, "Tab");
    assert.equal(result.handled, true);
    assert.ok(result.state.doc.eq(before));
    assert.equal(maxDepth(result.state.doc), 11);
});

test("AI responses are clamped and accepted instead of being silently rejected", async () => {
    const {openMarkdown} = await codec();
    const {createEditorState} = await engine();
    const {TextSelection} = await import("prosemirror-state");
    const ai = await import("../../app/editor/ai/selection-edit.mjs");
    let state = createEditorState(openMarkdown("Target").doc);
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 1, 7)));
    const target = ai.selectionTarget(state);
    const rewrite = ai.rewriteSelection(state, target, "> ".repeat(20) + "AI-TEXT");
    assert.ok(rewrite);
    assert.equal(maxDepth(rewrite.doc), 10);
    assert.ok(rewrite.doc.textContent.includes("AI-TEXT"));
    assert.ok(state.apply(rewrite).doc.textContent.includes("AI-TEXT"));

    const inserted = ai.insertGenerated(state, state.doc.content.size,
        Array.from({length: 20}, (_, i) => "  ".repeat(i) + `- G${i + 1}`).join("\n"));
    assert.ok(inserted);
    assert.equal(maxDepth(inserted.doc), 10);
    assert.ok(inserted.doc.textContent.includes("G20"));
    assert.ok(state.apply(inserted).doc.textContent.includes("G20"));
});

test("pasting into a legacy document keeps it editable without adding depth", async () => {
    const {openMarkdown} = await codec();
    const {createEditorState, pasteMarkdown} = await engine();
    const {TextSelection} = await import("prosemirror-state");
    let state = createEditorState(openMarkdown("> ".repeat(15) + "Old").doc);
    const start = textPosition(state.doc, "Old");
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, start, start + 3)));
    const view = {get state() { return state; }, dispatch(tr) { state = state.apply(tr); }};
    assert.equal(pasteMarkdown(view, "New"), true);
    assert.equal(maxDepth(state.doc), 15);
    assert.ok(state.doc.textContent.includes("New"));
    const deep = "> ".repeat(30) + "Replacement";
    const next = textPosition(state.doc, "New");
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, next, next + 3)));
    assert.equal(pasteMarkdown(view, deep), true);
    assert.ok(state.doc.textContent.includes("Replacement"));
    assert.ok(maxDepth(state.doc) <= 10);
});

test("frontend and server parser capacities stay aligned", async () => {
    const {MARKDOWN_MAX_NESTING, markdownIt} = await codec();
    const server = readFileSync(join(__dirname, "../../app/markdown.py"), "utf8");
    const match = /^MARKDOWN_MAX_NESTING = (\d+)$/m.exec(server);
    assert.equal(markdownIt.options.maxNesting, MARKDOWN_MAX_NESTING);
    assert.ok(match);
    assert.equal(Number(match[1]), MARKDOWN_MAX_NESTING);
});

test("nesting CSS preserves ten levels and caps deeper legacy indentation", () => {
    const css = readFileSync(join(__dirname, "../../app/static/css/design-system.css"), "utf8");
    const deep = Array.from({length: 11}, () => ":is(blockquote,ul,ol)").join(" ");
    const scope = ".mk-ui :is(.article-body,.markdown-content) " + deep;
    assert.ok(css.includes(scope + " {"));
    assert.ok(css.includes(scope + ":is(blockquote) {"));
    assert.ok(css.includes(scope + ":is(ul,ol) {"));
    assert.match(css, /:is\(blockquote,ul,ol\) \{[^}]*max-width: 100%;[^}]*min-width: 0;/);
});
