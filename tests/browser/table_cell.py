"""Run with Python Playwright and Chromium against a disposable local instance.

python tests/browser/table_cell.py https://localhost:8010/
Creates and publishes one test article.
"""

import os
import sys
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


TEXT = "First word. Another sentence."


def drag_word(page, editor, word):
    # Measure glyphs only. The browser, not a scripted Range, makes the selection.
    x, y, end = editor.evaluate("""(root, word) => {
        const nodes = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        while (nodes.nextNode()) {
            const node = nodes.currentNode, i = node.data.indexOf(word);
            if (i < 0) continue;
            const r = document.createRange();
            r.setStart(node, i);
            r.setEnd(node, i + word.length);
            const b = r.getBoundingClientRect();
            return [b.left + 1, b.top + b.height / 2, b.right - 1];
        }
    }""", word)
    page.mouse.move(x, y)
    page.mouse.down()
    page.mouse.move(end, y, steps=10)
    page.mouse.up()
    assert page.evaluate("getSelection().toString()") == word


def check_marks(editor):
    expect(editor).to_have_text(TEXT)
    expect(editor.locator("strong")).to_have_text(["word"])
    expect(editor.locator("s")).to_have_text(["Another"])


def run(page, url):
    page.goto(url, wait_until="networkidle")
    page.locator(".visual-document > p").first.click()
    page.locator("[data-add-block]").first.click()
    page.locator("[data-block-kind=table]").first.click()
    cell = page.locator('td[data-r="1"][data-c="0"]')
    editor = cell.locator(".cell-input")
    press = page.keyboard.press
    cell.dblclick()
    expect(editor).to_be_focused()
    page.keyboard.insert_text(TEXT)
    press("Enter")
    cell.dblclick()
    expect(editor).to_be_focused()
    paragraph = editor.locator("p")
    assert paragraph.evaluate(
        "p => getComputedStyle(p).caretColor === getComputedStyle(p).color"
    ), "Invisible caret inside the selected table"
    x, y = paragraph.evaluate("""p => {
        const r = document.createRange();
        r.setStart(p.firstChild, 6);
        r.collapse(true);
        const b = r.getBoundingClientRect();
        return [b.left, b.top + b.height / 2];
    }""")
    page.mouse.click(x, y)
    assert page.evaluate("getSelection().isCollapsed && getSelection().focusOffset === 6")
    press("Shift+ArrowRight")
    assert page.evaluate("getSelection().toString()") == "w"
    press("ControlOrMeta+c")
    press("Backspace")
    expect(editor).to_have_text(TEXT.replace("word", "ord"))
    press("ControlOrMeta+v")
    expect(editor).to_have_text(TEXT)

    for word, mark in [("word", "strong"), ("Another", "strike")]:
        drag_word(page, editor, word)
        page.locator(f'.table-toolbar [data-part="{mark}"]').click()
        expect(editor).to_be_focused()
    check_marks(editor)
    press("ControlOrMeta+z")
    expect(editor.locator("s")).to_have_count(0)
    press("ControlOrMeta+Shift+z")
    check_marks(editor)
    press("ArrowRight")
    before = paragraph.screenshot()
    press("ControlOrMeta+a")
    assert page.evaluate("getSelection().toString()") == TEXT
    assert paragraph.screenshot() != before, "Selection exists but is invisible"
    assert paragraph.evaluate("""p => [p, ...p.querySelectorAll('strong,s')].every(el =>
        getComputedStyle(el, '::selection').backgroundColor !== 'rgba(0, 0, 0, 0)')""")
    press("Enter")
    page.locator("#draft-title").fill("Table selection test")
    page.locator("#author-name").fill("Test")
    page.locator("#publish-button").click()
    page.wait_for_url(lambda target: urlsplit(target).path != "/")
    reader = page.context.browser.new_page(ignore_https_errors=True)
    try:
        reader.goto(page.url)
        check_marks(reader.locator(".published-article .article-body td").first)
    finally:
        reader.close()
    page.reload()
    cell.dblclick()
    expect(editor).to_be_focused()
    check_marks(editor)


if __name__ == "__main__":
    origin = sys.argv[1]
    if urlsplit(origin).hostname not in {"localhost", "127.0.0.1"}:
        raise SystemExit("Use a local test instance")
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.getenv("CHROMIUM"))
        try:
            run(browser.new_page(ignore_https_errors=True), origin)
        finally:
            browser.close()
