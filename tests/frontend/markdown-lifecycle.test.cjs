const test = require("node:test");
const assert = require("node:assert/strict");
const codec = () => import("../../app/editor/markdown.mjs");

// https://spec.commonmark.org/0.31.2/spec.json — original inputs and HTML.
for (const [id, source, html] of [
    [1, "\tfoo\tbaz\t\tbim\n", "<pre><code>foo\tbaz\t\tbim\n</code></pre>\n"],
    [16, "foo\\\nbar\n", "<p>foo<br />\nbar</p>\n"],
    [39, "foo&#10;&#10;bar\n", "<p>foo\n\nbar</p>\n"],
    [76, "### foo \\###\n## foo #\\##\n# foo \\#\n", "<h3>foo ###</h3>\n<h2>foo ###</h2>\n<h1>foo #</h1>\n"],
    [81, "Foo *bar\nbaz*\n====\n", "<h1>Foo <em>bar\nbaz</em></h1>\n"],
    [95, "Foo\nBar\n---\n", "<h2>Foo\nBar</h2>\n"],
    [102, "\\> foo\n------\n", "<h2>&gt; foo</h2>\n"],
    [300, "- # Foo\n- Bar\n  ---\n  baz\n", "<ul>\n<li>\n<h1>Foo</h1>\n</li>\n<li>\n<h2>Bar</h2>\nbaz</li>\n</ul>\n"],
    [320, "* a\n  > b\n  >\n* c\n", "<ul>\n<li>a\n<blockquote>\n<p>b</p>\n</blockquote>\n</li>\n<li>c</li>\n</ul>\n"],
    [321, "- a\n  > b\n  ```\n  c\n  ```\n- d\n", "<ul>\n<li>a\n<blockquote>\n<p>b</p>\n</blockquote>\n<pre><code>c\n</code></pre>\n</li>\n<li>d</li>\n</ul>\n"],
    [432, "**foo *bar **baz**\nbim* bop**\n", "<p><strong>foo <em>bar <strong>baz</strong>\nbim</em> bop</strong></p>\n"],
]) {
    test(`CommonMark ${id}: editing another block preserves the parsed document`, async () => {
        const {markdownIt, openMarkdown} = await codec();
        const {EditorState} = await import("prosemirror-state");
        assert.equal(markdownIt.render(source), html);
        const opened = openMarkdown(source + "\nTail");
        const state = EditorState.create({doc: opened.doc});
        const edited = state.tr.insertText("!", state.doc.content.size - 3).doc;
        const saved = opened.toMarkdown(edited);
        assert.ok(openMarkdown(saved).doc.eq(edited), `case ${id}`);
    });
}

test("repeated emphasis and autolinks inside a label keep the outer mark in text and cells", async () => {
    const {parseMarkdown, parseInlineContent} = await codec();
    const source = "**a **b** c** [x <https://inner.org> y](https://outer.org)";
    for (const content of [parseMarkdown(source).firstChild.content, parseInlineContent(source)]) {
        assert.equal(content.firstChild.text, "a b c");
        assert.equal(content.lastChild.text, "x https://inner.org y");
        assert.equal(content.lastChild.marks[0].attrs.href, "https://outer.org");
    }
});

test("extra blank lines survive edits without splitting containers or code", async () => {
    const {parseMarkdown, serializeMarkdown} = await codec();
    for (const prefix of ["", "> ", "- "]) {
        for (const count of [1, 2, 5]) {
            const indent = prefix === "- " ? "  " : prefix;
            const doc = parseMarkdown(prefix + "A\n" + (indent + "\n").repeat(count + 1) + indent + "B");
            const parent = prefix === "- " ? doc.firstChild.firstChild : prefix ? doc.firstChild : doc;
            assert.equal(parent.childCount, count + 2);
            assert.ok(parseMarkdown(serializeMarkdown(doc)).eq(doc));
        }
    }
});

test("Enter at the end saves intentional empty paragraphs, not the continuation slot", async () => {
    const {openMarkdown, EMPTY_LINE_MARKER, markdownPreservesDocument} = await codec();
    const {createEditorState} = await import("../../app/editor/behavior.mjs");
    const {TextSelection} = await import("prosemirror-state");
    const {splitBlock} = await import("prosemirror-commands");
    const opened = openMarkdown("Intro");
    let state = createEditorState(opened.doc);
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 6)));
    for (let count = 1; count <= 3; count++) {
        splitBlock(state, tr => { state = state.apply(tr); });
        const saved = opened.toMarkdown(state.doc);
        assert.equal(saved, "Intro" + `\n\n${EMPTY_LINE_MARKER}`.repeat(count));
        assert.ok(openMarkdown(saved).doc.eq(state.doc));
        assert.ok(markdownPreservesDocument(state.doc));
    }
});

test("GFM 200 and mixed containers preserve pipes, code, alignment and sidecars", async () => {
    const {parseMarkdown, serializeMarkdown} = await codec();
    const {applyTableSettings, tableSettingsFromDoc} = await import("../../app/editor/table-data.mjs");
    const {applyCodeSettings, codeSettingsFromDoc} = await import("../../app/editor/code-block.mjs");
    const table = "| f\\|oo  |\n| ------ |\n| b `\\|` az |\n| b **\\|** im |\n";
    assert.equal(parseMarkdown(table).textContent, "f|oob | azb | im");
    const md = "> ".repeat(8) + "0. - # Heading\n" +
        ["", "| A | B |", "| :- | -: |", "| `a\\|b` |", "| x<br>y | z | ignored |",
            "", "~~~js", "\tx  ", "", "", "~~~"].map(line => "> ".repeat(8) + "     " + line).join("\n");
    const fills = [{fills: [[1, 0], [0, 3], [2, 4]]}];
    const code = [{language: "javascript", collapse: false}];
    const restore = source => applyCodeSettings(applyTableSettings(parseMarkdown(source), fills), code);
    const doc = restore(md);
    assert.deepEqual(tableSettingsFromDoc(doc), fills);
    assert.deepEqual(codeSettingsFromDoc(doc), code);
    assert.ok(!doc.textContent.includes("ignored"));
    assert.ok(restore(serializeMarkdown(doc)).eq(doc));
});

test("container prefixes, thematic breaks and tightness survive canonicalization", async () => {
    const {parseMarkdown, serializeMarkdown, markdownIt} = await codec();
    for (const source of [
        "> a\n> b\n> ---", "- a\n  b\n  ===", "- a\n  ***\n- c", "- ___\n- c",
        "- # title\n- next", "-\n- next", "- > a\n- next", "- a\n+ b",
        "0. item\n   > lazy\ncontinuation\n1. next", "- incomplete ** and `code",
    ]) {
        const doc = parseMarkdown(source);
        const saved = serializeMarkdown(doc);
        assert.ok(parseMarkdown(saved).eq(doc), source);
        assert.equal(markdownIt.render(saved), markdownIt.render(source), source);
    }
});

test("empty, blank and nested tilde fences keep their exact code payload", async () => {
    const {parseMarkdown, serializeMarkdown, markdownIt} = await codec();
    for (const source of ["```\n```", "```\n\n```", "> ~~~a`b\n> x\n> ~~~", "- ~~~a`b\n  x\n  ~~~"]) {
        assert.equal(markdownIt.render(serializeMarkdown(parseMarkdown(source))), markdownIt.render(source));
    }
});

test("empty quotes, list items and headings keep their count, nesting and line space", async () => {
    const {parseMarkdown, serializeMarkdown, markdownIt} = await codec();
    for (const source of [
        "> ", "> > ", "> \n\nA\n\n> > \n\nB\n\n> ",
        "- \n- Next\n\n> - \n\n1. \n2. Next",
        "# \n\nBefore\n\n> ## \n\n### After\n\n#### ",
        "\u200b\n\n> \n\n- \n\n```\n```\n\n| A |\n| --- |\n| B |",
    ]) {
        const doc = parseMarkdown(source);
        const saved = serializeMarkdown(doc);
        assert.ok(parseMarkdown(saved).eq(doc), source);
        assert.equal(markdownIt.render(saved), markdownIt.render(source), source);
    }
    const nested = "> > A\n> >\n> >\n> > B\n\n> > \u200b\n\n> > ";
    const doc = parseMarkdown(nested);
    assert.equal(doc.firstChild.firstChild.childCount, 3);
    assert.equal(doc.child(1).firstChild.firstChild.type.name, "paragraph");
    assert.equal(doc.child(2).firstChild.firstChild.childCount, 0);
    assert.ok(parseMarkdown(serializeMarkdown(doc)).eq(doc));
});

test("empty labels and formatted link labels keep exactly one destination after edits", async () => {
    const {parseMarkdown, serializeMarkdown, markdownIt} = await codec();
    for (const source of ["[](./target.md)", "[]()", "[link *foo **bar** `#`*](/uri)", "[![x](/img)](/a)"]) {
        const doc = parseMarkdown(source);
        const saved = serializeMarkdown(doc);
        assert.equal(markdownIt.render(saved), markdownIt.render(source));
        assert.ok(parseMarkdown(saved).eq(doc));
    }
});

test("editing a neighbor cannot turn punctuation into an image or list", async () => {
    const {openMarkdown} = await codec();
    const {EditorState} = await import("prosemirror-state");
    for (const input of ["\\![](https://example.org/pixel.png)", "\\+", "1\\.", "\\+\ttext", "1\\.\ttext"]) {
        const opened = openMarkdown(input + "\n\nTail");
        const state = EditorState.create({doc: opened.doc});
        const edited = state.tr.insertText("!", state.doc.content.size - 3).doc;
        const saved = opened.toMarkdown(edited);
        assert.ok(openMarkdown(saved).doc.eq(edited), input);
    }
});

test("rebuilding a table preserves empty destinations, escaped bangs and marked breaks", async () => {
    const {parseMarkdown, serializeMarkdown} = await codec();
    const {tableNodeFromData, tableDataFromNode} = await import("../../app/editor/table-data.mjs");
    for (const input of ["[x]()", "\\![](/image)", "[a<br>b](/uri)", "**a<br>b**",
        "[a<br>](/uri)", "[<br>](/uri)", "**a<br>**"]) {
        const paragraph = parseMarkdown(input + " tail");
        assert.ok(parseMarkdown(serializeMarkdown(paragraph)).eq(paragraph), input);
        const doc = parseMarkdown(`| A | B |\n| - | - |\n| ${input} | old |`);
        const data = tableDataFromNode(doc.firstChild);
        data.rows[0][1] = "new";
        const edited = doc.copy(doc.content.replaceChild(0, tableNodeFromData(data)));
        const reopened = parseMarkdown(serializeMarkdown(edited));
        assert.ok(reopened.firstChild.lastChild.firstChild.eq(doc.firstChild.lastChild.firstChild), input);
    }
});
