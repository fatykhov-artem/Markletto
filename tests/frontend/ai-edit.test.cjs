const test = require("node:test");
const assert = require("node:assert/strict");
async function setup(source, from, to) {
    const [{createEditorState}, {openMarkdown}, ai, {TextSelection}, history, blocks] = await Promise.all([
        import("../../app/editor/behavior.mjs"), import("../../app/editor/markdown.mjs"),
        import("../../app/editor/ai/selection-edit.mjs"), import("prosemirror-state"), import("prosemirror-history"),
        import("../../app/editor/blocks.mjs"),
    ]);
    const {doc, toMarkdown} = openMarkdown(source);
    let state = createEditorState(doc);
    state = state.apply(state.tr.setSelection(TextSelection.create(doc, from, to)));
    return {state, toMarkdown, ...ai, ...history, ...blocks};
}

test("AI replaces only the selected text with formatted Markdown and is one history event", async () => {
    const ai = await setup("Before **old** after.\n\nPrivate paragraph.", 8, 11);
    let {state} = ai;
    const target = ai.selectionTarget(state);
    assert.equal(target.text, "**old**");
    const tr = ai.rewriteSelection(state, target, "***new***");
    const apply = change => { state = state.apply(change); };
    ai.dispatchBlockChange({get state() { return state; }, dispatch: apply}, tr);
    assert.equal(ai.toMarkdown(state.doc), "Before ***new*** after.\n\nPrivate paragraph.");
    assert.equal(ai.undo(state, apply), true);
    assert.equal(ai.toMarkdown(state.doc), "Before **old** after.\n\nPrivate paragraph.");
    assert.equal(ai.redo(state, apply), true);
    assert.equal(ai.toMarkdown(state.doc), "Before ***new*** after.\n\nPrivate paragraph.");
});

test("typing immediately after an AI edit is a separate undo event", async () => {
    const ai = await setup("old tail", 1, 4);
    let {state} = ai;
    const apply = tr => { state = state.apply(tr); };
    const tr = ai.rewriteSelection(state, ai.selectionTarget(state), "new");
    ai.dispatchBlockChange({get state() { return state; }, dispatch: apply}, tr);
    apply(state.tr.insertText("!", 4));
    ai.undo(state, apply);
    assert.equal(state.doc.textContent, "new tail");
    ai.undo(state, apply);
    assert.equal(state.doc.textContent, "old tail");
});

test("empty, image and incompatible structural output leave the source unchanged", async () => {
    const ai = await setup("Keep old text.", 6, 9);
    const target = ai.selectionTarget(ai.state);
    for (const output of ["  ", "![alt](https://example.com/image.png)", "- new\n- list", "## New"]) {
        assert.equal(ai.rewriteSelection(ai.state, target, output), null);
    }
    assert.equal(ai.toMarkdown(ai.state.doc), "Keep old text.");
});

test("AI rejects a splice that would turn adjacent bold markup into literal asterisks on Publish", async () => {
    const ai = await setup("**!** old", 2, 6);
    const target = ai.selectionTarget(ai.state);
    assert.match(target.text, /old$/);
    assert.equal(ai.rewriteSelection(ai.state, target, "new"), null);
    assert.equal(ai.toMarkdown(ai.state.doc), "**!** old");
});

test("AI does not flatten a structural response inside an inline code span", async () => {
    const ai = await setup("Keep `old` text.", 6, 9);
    const target = ai.selectionTarget(ai.state);
    assert.equal(ai.rewriteSelection(ai.state, target, "## New"), null);
    assert.equal(ai.toMarkdown(ai.rewriteSelection(ai.state, target, "`new`").doc), "Keep `new` text.");
});

test("AI tracks edits outside the source range but rejects edits inside even if reverted in one transaction", async () => {
    const ai = await setup("Before old after.", 8, 11);
    const {state} = ai;
    const target = ai.selectionTarget(state);
    const outside = state.tr.insertText("Well, ", 1);
    const mapped = ai.mapSelectionTarget(target, outside);
    const moved = state.apply(outside);
    assert.equal(ai.rewriteSelection(moved, mapped, "new").doc.textContent, "Well, Before new after.");
    const inside = state.tr.insertText("X", 9).delete(9, 10);
    assert.equal(ai.mapSelectionTarget(target, inside), null);
    assert.equal(ai.mapSelectionTarget(target, state.tr.delete(8, 11)), null);
    assert.equal(ai.mapSelectionTarget(target, state.tr.addMark(8, 11, state.schema.marks.em.create())), null);
});

test("AI can rewrite a selection spanning paragraphs without consuming its neighbors", async () => {
    const ai = await setup("Keep first\n\nsecond end.\n\nNeighbors.", 6, 19);
    const target = ai.selectionTarget(ai.state);
    assert.equal(target.text, "first\n\nsecond");
    const tr = ai.rewriteSelection(ai.state, target, "**replacement**");
    assert.equal(ai.toMarkdown(tr.doc), "Keep **replacement** end.\n\nNeighbors.");
});

test("Edit accepts a word, literal quote or Markdown punctuation, and a no-op", async () => {
    const ai = await setup("Keep old tail.", 6, 9);
    const target = ai.selectionTarget(ai.state);
    for (const [answer, plain] of [["new", "Keep new tail."], ['"old"', 'Keep "old" tail.'],
        ["*", "Keep * tail."], ["old", "Keep old tail."]]) {
        assert.equal(ai.rewriteSelection(ai.state, target, answer).doc.textContent, plain);
    }
    assert.equal(ai.rewriteSelection(ai.state, target, "old").docChanged, false);
});

test("Edit can turn a whole paragraph into a heading without changing adjacent blocks", async () => {
    const ai = await setup("old\n\nKeep me.", 1, 4);
    const tr = ai.rewriteSelection(ai.state, ai.selectionTarget(ai.state), "## New");
    assert.equal(ai.toMarkdown(tr.doc), "## New\n\nKeep me.");
});

test("Generate inserts multiple Markdown blocks and undoes them as a single operation", async () => {
    const ai = await setup("Keep first.\n\nKeep second.", 1, 1);
    let {state} = ai;
    const apply = tr => { state = state.apply(tr); };
    const at = state.doc.firstChild.nodeSize;
    const result = "## New\n\n- One\n- Two\n\n> End";
    const saved = "Keep first.\n\n## New\n\n* One\n* Two\n\n> End\n\nKeep second.";
    const tr = ai.insertGenerated(state, at, result);
    ai.dispatchBlockChange({get state() { return state; }, dispatch: apply}, tr);
    assert.deepEqual(state.doc.content.content.slice(0, -1).map(node => node.type.name),
        ["paragraph", "heading", "bullet_list", "blockquote", "paragraph"]);
    assert.equal(ai.toMarkdown(state.doc), saved);
    ai.undo(state, apply);
    assert.equal(ai.toMarkdown(state.doc), "Keep first.\n\nKeep second.");
    ai.redo(state, apply);
    assert.equal(ai.toMarkdown(state.doc), saved);
});

test("Generate preserves an indented code result with or without a reasoning wrapper", async () => {
    const ai = await setup("Keep me.", 1, 1);
    const {finalModelText} = await import("../../app/editor/ai/model-answer.mjs");
    const code = "    const a = 1;\n    const b = 2;";
    for (const output of [code, `<think>trace</think>\n\n${code}`]) {
        const tr = ai.insertGenerated(ai.state, ai.state.doc.firstChild.nodeSize, finalModelText(output, "qwen"));
        assert.equal(tr.doc.child(1).type.name, "code_block");
        assert.equal(tr.doc.child(1).textContent, "const a = 1;\nconst b = 2;");
    }
});

test("Generate turns headings, formatted paragraphs, lists and fenced code into visual blocks", async () => {
    const ai = await setup("Intro **bold**.\n\nOutro.", 1, 1);
    const state = ai.state;
    const at = state.doc.firstChild.nodeSize;
    const output = "# Title\n\nFirst *paragraph* with **bold** and [link](https://example.test/).\n\n" +
        "Second paragraph with `code`.\n\n- Bullet one\n- Bullet two\n\n3. Step three\n4. Step four\n\n" +
        "```js\nconst answer = 42;\nconsole.log(answer);\n```";
    const next = state.apply(ai.insertGenerated(state, at, output));
    assert.deepEqual(next.doc.content.content.map(node => node.type.name),
        ["paragraph", "heading", "paragraph", "paragraph", "bullet_list", "ordered_list", "code_block",
            "paragraph", "paragraph"]);
    assert.equal(next.doc.child(1).attrs.level, 1);
    assert.equal(next.doc.child(4).firstChild.firstChild.type.name, "paragraph");
    assert.equal(next.doc.child(5).attrs.order, 3);
    assert.equal(next.doc.child(6).attrs.params, "js");
    assert.equal(next.doc.child(6).textContent, "const answer = 42;\nconsole.log(answer);");
    assert.deepEqual(next.doc.child(2).content.content.filter(node => node.isText && node.marks.length)
        .map(node => [node.text, node.marks.map(mark => mark.type.name)]),
    [["paragraph", ["em"]], ["bold", ["strong"]], ["link", ["link"]]]);
    assert.equal(next.doc.child(3).textContent, "Second paragraph with code.");
    assert.equal(ai.toMarkdown(next.doc),
        "Intro **bold**.\n\n# Title\n\nFirst *paragraph* with **bold** and [link](<https://example.test/>).\n\n" +
        "Second paragraph with `code`.\n\n* Bullet one\n* Bullet two\n\n3. Step three\n4. Step four\n\n" +
        "```js\nconst answer = 42;\nconsole.log(answer);\n```\n\nOutro.");
});

test("Generate inserts at the beginning and end of the document without touching existing blocks", async () => {
    for (const [at, output, expected] of [
        [0, "## Before\n\nPlain text", "## Before\n\nPlain text\n\nMiddle."],
        ["end", "- One\n- Two", "Middle.\n\n* One\n* Two"],
    ]) {
        const ai = await setup("Middle.", 1, 1);
        const position = at === "end" ? ai.state.doc.content.size : at;
        const tr = ai.insertGenerated(ai.state, position, output);
        const next = ai.state.apply(tr);
        assert.equal(ai.toMarkdown(next.doc), expected);
        assert.ok(next.doc.content.content.some(node => node.textContent === "Middle."));
    }
});

test("Generate unwraps an enclosing Markdown fence and applies visual formatting", async () => {
    const ai = await setup("Intro.\n\nOutro.", 1, 1);
    const at = ai.state.doc.firstChild.nodeSize;
    const output = "```markdown\n## Overview\n\nFirst *paragraph* with **bold** and `code`.\n\n" +
        "Second paragraph.\n\n- One\n- Two\n\n> Quote\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n```";
    let {state} = ai;
    const apply = change => { state = state.apply(change); };
    ai.dispatchBlockChange({get state() { return state; }, dispatch: apply}, ai.insertGenerated(state, at, output));
    assert.deepEqual(state.doc.content.content.map(node => node.type.name),
        ["paragraph", "heading", "paragraph", "paragraph", "bullet_list", "blockquote", "table",
            "paragraph", "paragraph"]);
    assert.equal(state.doc.child(1).textContent, "Overview");
    assert.equal(state.doc.child(2).textContent, "First paragraph with bold and code.");
    assert.deepEqual(state.doc.child(2).content.content.filter(node => node.isText && node.marks.length)
        .map(node => [node.text, node.marks.map(mark => mark.type.name)]),
    [["paragraph", ["em"]], ["bold", ["strong"]], ["code", ["code"]]]);
    assert.equal(state.doc.child(4).textContent, "OneTwo");
    assert.equal(state.doc.child(5).textContent, "Quote");
    assert.equal(state.doc.child(6).type.name, "table");
    assert.equal(state.doc.child(6).textContent, "AB12");
    assert.equal(ai.toMarkdown(state.doc),
        "Intro.\n\n## Overview\n\nFirst *paragraph* with **bold** and `code`.\n\nSecond paragraph.\n\n" +
        "* One\n* Two\n\n> Quote\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\nOutro.");
    assert.equal(ai.undo(state, apply), true);
    assert.equal(ai.toMarkdown(state.doc), "Intro.\n\nOutro.");
    assert.equal(ai.redo(state, apply), true);
    assert.equal(ai.toMarkdown(state.doc),
        "Intro.\n\n## Overview\n\nFirst *paragraph* with **bold** and `code`.\n\nSecond paragraph.\n\n" +
        "* One\n* Two\n\n> Quote\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\nOutro.");

    for (const [fenced, text, mark] of [
        ["```MD\n**Bold**\n```", "Bold", "strong"],
        ["~~~markdown\n*Italic*\n~~~", "Italic", "em"],
    ]) {
        const alt = ai.state.apply(ai.insertGenerated(ai.state, at, fenced)).doc;
        assert.equal(alt.child(1).type.name, "paragraph");
        assert.equal(alt.child(1).textContent, text);
        assert.deepEqual(alt.child(1).firstChild.marks.map(item => item.type.name), [mark]);
    }
    const bare = ai.state.apply(ai.insertGenerated(ai.state, at,
        "```\n## Bare heading\n\nThis is **bold** text in a full generated sentence.\n\n- One\n- Two\n```")).doc;
    assert.deepEqual(bare.content.content.slice(1, -2).map(node => node.type.name),
        ["heading", "paragraph", "bullet_list"]);
    assert.equal(bare.child(1).textContent, "Bare heading");
    const sunBare = ai.state.apply(ai.insertGenerated(ai.state, at,
        "```\nThe sun is the center of our solar system, shining down on Earth with warmth.\n" +
        "* Sunlight travels across the universe and reaches other stars.*\n```")).doc;
    assert.deepEqual(sunBare.content.content.slice(1, -2).map(node => node.type.name),
        ["paragraph", "bullet_list"]);

    const unclosed = ai.state.apply(ai.insertGenerated(ai.state, at,
        "```markdown\n## Unclosed heading\n\nA truncated Markdown answer.")).doc;
    assert.deepEqual(unclosed.content.content.slice(1, -2).map(node => node.type.name),
        ["heading", "paragraph"]);
    assert.equal(unclosed.child(1).textContent, "Unclosed heading");

    const separate = ai.state.apply(ai.insertGenerated(ai.state, at,
        "```markdown\n# A\n```\n\n```markdown\n# B\n```")).doc;
    assert.deepEqual(separate.content.content.slice(1, -2).map(node => [node.type.name, node.textContent]),
        [["code_block", "# A"], ["code_block", "# B"]]);

    const trailing = ai.state.apply(ai.insertGenerated(ai.state, at,
        "```markdown\n# A\n```\n\nTrailing text.")).doc;
    assert.deepEqual(trailing.content.content.slice(1, -2).map(node => node.type.name),
        ["code_block", "paragraph"]);
});

test("Generate keeps a non-Markdown or ambiguous bare fenced code block", async () => {
    const ai = await setup("Keep.", 1, 1);
    const at = ai.state.doc.firstChild.nodeSize;
    for (const [output, params, text] of [
        ["```javascript\nconst value = 42;\n```", "javascript", "const value = 42;"],
        ["```\nconst value = 42;\n```", "", "const value = 42;"],
        ["```\n# shell comment\nprint(1)\n```", "", "# shell comment\nprint(1)"],
        ["```\nconst s = `hi`;\n```", "", "const s = `hi`;"],
        ["```\n- item\n- item\n```", "", "- item\n- item"],
        ["```\n1. item\n2. item\n```", "", "1. item\n2. item"],
        ["```\n> quote\n```", "", "> quote"],
        ["```\n---\n```", "", "---"],
        ["```\n| A | B |\n| --- | --- |\n| 1 | 2 |\n```", "", "| A | B |\n| --- | --- |\n| 1 | 2 |"],
    ]) {
        const next = ai.state.apply(ai.insertGenerated(ai.state, at, output));
        assert.equal(next.doc.child(1).type.name, "code_block", output);
        assert.equal(next.doc.child(1).attrs.params, params, output);
        assert.equal(next.doc.child(1).textContent, text, output);
    }
});

test("Generate rejects empty, image and non-top-level output without changing the document", async () => {
    const ai = await setup("Keep me.", 1, 1);
    const at = ai.state.doc.firstChild.nodeSize;
    for (const output of ["", " \n\t", "![alt](https://example.com/image.png)",
        "![alt](https://example.com/image.png)\n\nText"]) {
        assert.equal(ai.insertGenerated(ai.state, at, output), null, JSON.stringify(output));
    }
    assert.equal(ai.insertGenerated(ai.state, 1, "## Inside"), null);
    assert.equal(ai.toMarkdown(ai.state.doc), "Keep me.");
});

test("Edit applies a numbered-list response to a selected list item and preserves its list", async () => {
    const source = "1. Find sum\n2. Keep\n3. Last";
    for (const answer of ["4", "1. 4", "- 4"]) {
        const ai = await setup(source, 3, 11);
        const tr = ai.rewriteSelection(ai.state, ai.selectionTarget(ai.state), answer);
        assert.equal(ai.toMarkdown(tr.doc), "1. 4\n2. Keep\n3. Last", answer);
    }
});

test("Edit rewrites selected list items with Markdown lists and paragraphs without touching neighbors", async () => {
    const source = "1. First\n2. Second\n3. Last";
    for (const answer of ["1. One\n2. Two", "- One\n- Two", "One\n\nTwo"]) {
        const ai = await setup(source, 3, 18);
        const tr = ai.rewriteSelection(ai.state, ai.selectionTarget(ai.state), answer);
        assert.equal(ai.toMarkdown(tr.doc), "1. One\n2. Two\n3. Last", answer);
    }
    const bullet = await setup("- One\n- Two\n- Three", 3, 13);
    const tr = bullet.rewriteSelection(bullet.state, bullet.selectionTarget(bullet.state), "- Uno\n- Dos");
    assert.equal(bullet.toMarkdown(tr.doc), "* Uno\n* Dos\n* Three");
});

test("Edit maps multi-paragraph answers to sibling items in loose lists", async () => {
    for (const [source, from, to, expected] of [
        ["1. First\n\n2. Second\n\n3. Last", 3, 18, "1. One\n\n2. Two\n\n3. Last"],
        ["- First\n\n- Second\n\n- Last", 3, 18, "* One\n\n* Two\n\n* Last"],
    ]) {
        const ai = await setup(source, from, to);
        const tr = ai.rewriteSelection(ai.state, ai.selectionTarget(ai.state), "One\n\nTwo");
        assert.equal(ai.toMarkdown(tr.doc), expected);
    }
});

test("Edit preserves blockquote wrappers when rewriting adjacent quotes", async () => {
    const ai = await setup("> First\n\n> Second\n\nKeep", 2, 17);
    const tr = ai.rewriteSelection(ai.state, ai.selectionTarget(ai.state), "One\n\nTwo");
    assert.equal(ai.toMarkdown(tr.doc), "> One\n>\n> Two\n\nKeep");
});

test("Edit expands a selected list item into sibling list items at any position and keeps it editable", async () => {
    for (const [source, from, to, answer, expected, context] of [
        ["1. First\n2. Last", 3, 8, "1. One\n2. Two", "1. One\n2. Two\n3. Last", "1. One\n2. Two"],
        ["1. First\n2. Last", 12, 16, "1. One\n2. Two", "1. First\n2. One\n3. Two", "1. One\n2. Two"],
        ["1. First\n2. Last", 12, 16, "- One\n- Two", "1. First\n2. One\n3. Two", "1. One\n2. Two"],
        ["- First\n- Last", 3, 8, "- Uno\n- Dos", "* Uno\n* Dos\n* Last", "* Uno\n* Dos"],
        ["- First\n- Last", 12, 16, "- Uno\n- Dos", "* First\n* Uno\n* Dos", "* Uno\n* Dos"],
    ]) {
        const ai = await setup(source, from, to);
        const tr = ai.rewriteSelection(ai.state, ai.selectionTarget(ai.state), answer);
        assert.equal(ai.toMarkdown(tr.doc), expected, answer);
        let start = 0, end = 0;
        tr.mapping.maps[0].forEach((_a, _b, nextStart, nextEnd) => { start = nextStart; end = nextEnd; });
        const next = ai.resultTarget(tr.doc, start, end);
        assert.equal(next.mode, "edit", expected);
        assert.equal(next.text, context, expected);
    }
});

test("Edit keeps headings and list items while applying multi-line and Markdown answers", async () => {
    const heading = await setup("# Heading\n\nBody", 1, 8);
    assert.equal(heading.toMarkdown(
        heading.rewriteSelection(heading.state, heading.selectionTarget(heading.state), "New heading").doc),
    "# New heading\n\nBody");
    assert.equal(heading.toMarkdown(
        heading.rewriteSelection(heading.state, heading.selectionTarget(heading.state), "## Another").doc),
    "## Another\n\nBody");
    const list = await setup("1. Find sum\n2. Keep", 3, 11);
    assert.equal(list.toMarkdown(
        list.rewriteSelection(list.state, list.selectionTarget(list.state), "Answer:\n\n4").doc),
    "1. Answer:\\\n   4\n2. Keep");
});

test("Edit turns several whole text blocks into Markdown blocks as one undo step", async () => {
    const ai = await setup("Old one\n\nOld two\n\nKeep", 1, 17);
    let {state} = ai;
    const apply = change => { state = state.apply(change); };
    const tr = ai.rewriteSelection(state, ai.selectionTarget(state), "## New\n\n- item");
    ai.dispatchBlockChange({get state() { return state; }, dispatch: apply}, tr);
    assert.equal(ai.toMarkdown(state.doc), "## New\n\n* item\n\nKeep");
    assert.equal(ai.undo(state, apply), true);
    assert.equal(ai.toMarkdown(state.doc), "Old one\n\nOld two\n\nKeep");
    assert.equal(ai.redo(state, apply), true);
    assert.equal(ai.toMarkdown(state.doc), "## New\n\n* item\n\nKeep");
});

test("Edit keeps an unselected inline image when the selected text receives multiple blocks", async () => {
    const ai = await setup("![alt](https://example.com/image.png) tail text", 3, 7);
    const target = ai.selectionTarget(ai.state);
    assert.equal(target.text, "tail");
    const tr = ai.rewriteSelection(ai.state, target, "New one\n\nNew two");
    assert.equal(ai.toMarkdown(tr.doc), "![alt](<https://example.com/image.png>) New one\\\nNew two text");
    assert.equal(ai.rewriteSelection(ai.state, target, "## New"), null);
});

test("Edit turns a fully selected paragraph in a quote into a heading without changing neighbors", async () => {
    const ai = await setup("> old\n\nKeep me.", 2, 5);
    let {state} = ai;
    const apply = change => { state = state.apply(change); };
    const tr = ai.rewriteSelection(state, ai.selectionTarget(state), "## New");
    ai.dispatchBlockChange({get state() { return state; }, dispatch: apply}, tr);
    assert.equal(ai.toMarkdown(state.doc), "> ## New\n\nKeep me.");
    ai.undo(state, apply);
    assert.equal(ai.toMarkdown(state.doc), "> old\n\nKeep me.");
    ai.redo(state, apply);
    assert.equal(ai.toMarkdown(state.doc), "> ## New\n\nKeep me.");
});
