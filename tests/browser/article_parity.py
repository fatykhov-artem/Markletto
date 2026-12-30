"""Compare the same saved document in the visual editor and published page.

Run against a disposable local instance with Python Playwright and Chromium:
    python tests/browser/article_parity.py http://localhost:8000/
Creates and publishes one test article.
"""

import os
import sys
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright

DARK_LINK = "rgb(67, 139, 235)"
DARK_TEXT = "rgb(221, 220, 220)"
LIGHT_LINK = "rgb(37, 111, 203)"
LIGHT_TEXT = "rgb(39, 39, 39)"
MARKER = "\u200b"

SOURCE = (
    "> \n\n"
    "# \n\n"
    "Intro [link](https://example.test/a) and <u>plain</u> and "
    "[<u>underlined link</u>](https://example.test/u) and "
    "<u>[linked underline](https://example.test/v)</u>.\n\n"
    f"{MARKER}\n\n"
    "> > \n\n"
    "Middle\n\n"
    "- \n"
    "- [list link](https://example.test/b) and <u>plain</u>\n\n"
    "1. \n"
    "2. Next ordered\n\n"
    "> [quote link](https://example.test/c) and <u>plain</u>\n\n"
    "| A | B |\n| --- | --- |\n"
    "| [table link](https://example.test/d) | <u>plain</u> |\n\n"
    "```\ncode\n```\n\n"
    "``` \n```\n\n"
    "End\n\n"
    "> "
)

STRUCTURE = """() => {
    const root = document.querySelector('.article-body');
    const compact = el => el.textContent.replace(/\\u200b/g, '').replace(/\\s+/g, ' ').trim();
    const children = [...root.children].filter(el => !(
        el === root.lastElementChild && el.matches('p') &&
        !el.textContent.trim() && el.querySelector('br.ProseMirror-trailingBreak')
    ));
    const kind = el => {
        if (el.matches('.empty-line')) return 'line';
        if (el.matches('.table-node, .table-scroll')) return 'table';
        if (el.matches('.code-block')) return 'code';
        if (el.tagName === 'P' && !compact(el) &&
            !el.querySelector('img, a, u, strong, em, s, code')) return 'line';
        return el.tagName.toLowerCase();
    };
    const round = value => Math.round(value * 2) / 2;
    const rect = el => el.getBoundingClientRect();
    const blocks = children.map(el => {
        const type = kind(el);
        if (type === 'table') {
            const table = el.querySelector('table');
            return {
                kind: type,
                text: [...table.querySelectorAll('th, td')].map(compact).join('|'),
                height: null,
            };
        }
        if (type === 'code') return {kind: type, text: null, height: null};
        return {kind: type, text: compact(el), height: round(rect(el).height)};
    });
    const gaps = children.slice(1).map((el, index) =>
        round(rect(el).top - rect(children[index]).bottom));
    return {
        gap: parseFloat(getComputedStyle(root).rowGap),
        blocks,
        gaps,
        quotes: [...root.querySelectorAll('blockquote')].map(el => round(rect(el).height)),
        items: [...root.querySelectorAll('li')].map(el => round(rect(el).height)),
        headings: [...root.children].filter(el => el.matches('h1,h2,h3,h4'))
            .map(el => round(rect(el).height)),
        tables: root.querySelectorAll('table').length,
        codes: root.querySelectorAll('.code-block').length,
    };
}"""

COLORS = """() => {
    const root = document.querySelector('.article-body');
    const color = el => getComputedStyle(el).color;
    const decoration = el => getComputedStyle(el).textDecorationLine;
    const anchors = [...root.querySelectorAll('a')].map(el => ({
        text: el.textContent.trim(), color: color(el), decoration: decoration(el),
    }));
    const underlines = [...root.querySelectorAll('u')].map(el => ({
        text: el.textContent.trim(), color: color(el), decoration: decoration(el),
        ownColor: color(el), nestedLink: !!el.querySelector('a'),
    }));
    return {
        text: getComputedStyle(root).color,
        links: anchors,
        underlines,
        nestedUnderline: [...root.querySelectorAll('a u')].map(el => color(el)),
        linkedUnderline: [...root.querySelectorAll('u > a')].map(el => color(el)),
    };
}"""


def create_article(page, origin):
    result = page.evaluate(
        """async ({source}) => {
            const headers = {
                'Content-Type': 'application/json',
                'X-Markletto-Intent': 'author-write',
            };
            let response = await fetch('/author', {method: 'POST', headers});
            if (response.status !== 204) return ['author', response.status];
            response = await fetch('/articles', {
                method: 'POST', headers,
                body: JSON.stringify({
                    title: 'Article parity test',
                    author_name: 'Test',
                    markdown: source,
                }),
            });
            return [response.status, response.headers.get('location')];
        }""",
        {"source": SOURCE},
    )
    assert result[0] == 201 and result[1], result
    return result[1]


def check_structure(editor, published):
    assert editor["blocks"] == published["blocks"], (editor["blocks"], published["blocks"])
    assert editor["gap"] == published["gap"] == 12
    for gap in editor["gaps"] + published["gaps"]:
        assert abs(gap - 12) < 1.2, (editor["gaps"], published["gaps"])
    assert editor["quotes"] == published["quotes"] == [25] * 5, (editor["quotes"], published["quotes"])
    assert editor["items"] == published["items"] == [25, 25, 25, 25], (editor["items"], published["items"])
    assert editor["headings"] == published["headings"], (editor["headings"], published["headings"])
    assert editor["tables"] == published["tables"] == 1
    assert editor["codes"] == published["codes"] == 2
    kinds = [block["kind"] for block in published["blocks"]]
    assert kinds == ["blockquote", "h1", "p", "line", "blockquote", "p", "ul", "ol",
                     "blockquote", "table", "code", "code", "p", "blockquote"]
    assert kinds.count("blockquote") == 4  # leading, nested pair, trailing


def check_colors(colors, link_color, text_color, label):
    texts = ["link", "underlined link", "linked underline", "list link", "quote link", "table link"]
    assert [item["text"] for item in colors["links"]] == texts, (label, colors["links"])
    for link in colors["links"]:
        assert link["color"] == link_color, (label, link)
        assert link["decoration"] == "underline", (label, link)
    assert all(color == link_color for color in colors["nestedUnderline"]), (label, colors["nestedUnderline"])
    assert all(color == link_color for color in colors["linkedUnderline"]), (label, colors["linkedUnderline"])
    plain = [item for item in colors["underlines"] if item["text"] == "plain"]
    assert plain, label
    for underline in plain:
        assert underline["color"] == underline["ownColor"] == text_color, (label, underline)
        assert underline["decoration"] == "underline", (label, underline)


def check_code(editor, published):
    assert "code" in editor.locator(".visual-document .code-block").first.inner_text()
    assert published.locator(".article-body .code-block code").first.inner_text() == "code\n"


def run(browser, origin):
    owner_context = browser.new_context()
    owner = owner_context.new_page()
    owner.goto(origin, wait_until="networkidle")
    path = create_article(owner, origin)
    owner.goto(origin.rstrip("/") + path, wait_until="networkidle")

    reader_context = browser.new_context()
    reader = reader_context.new_page()
    try:
        reader.goto(origin.rstrip("/") + path, wait_until="networkidle")
        editor = owner.evaluate(STRUCTURE)
        published = reader.evaluate(STRUCTURE)
        check_structure(editor, published)
        check_code(owner, reader)

        dark_editor = owner.evaluate(COLORS)
        dark_published = reader.evaluate(COLORS)
        check_colors(dark_editor, DARK_LINK, DARK_TEXT, "editor dark")
        check_colors(dark_published, DARK_LINK, DARK_TEXT, "published dark")

        if owner.evaluate("document.body.dataset.theme") != "light":
            owner.locator("#editor-theme").click()
            owner.wait_for_function("document.body.dataset.theme === 'light'")
        light_editor = owner.evaluate(COLORS)
        check_colors(light_editor, LIGHT_LINK, LIGHT_TEXT, "editor light")

        reader.goto(origin.rstrip("/") + path + "?theme=light", wait_until="networkidle")
        light_published = reader.evaluate(COLORS)
        check_colors(light_published, LIGHT_LINK, LIGHT_TEXT, "published light")
    finally:
        reader_context.close()
        owner_context.close()


if __name__ == "__main__":
    origin = sys.argv[1]
    if urlsplit(origin).hostname not in {"localhost", "127.0.0.1"}:
        raise SystemExit("Use a local test instance")
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.getenv("CHROMIUM"))
        try:
            run(browser, origin)
        finally:
            browser.close()
