"""Playwright: python tests/browser/table_images.py https://localhost:8010/

Uploads a local test PNG and publishes a test article on the local instance.
"""

import os
import sys
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


PNG = Path(__file__).resolve().parents[2] / "app/static/favicon-96x96.png"


def pick(page, button):
    with page.expect_file_chooser(timeout=3000) as picker:
        button.click()
    return picker.value


def check_pending_edit(page, doc, src, scenario):
    cell = doc.locator("td").last
    cell.dblclick()
    editor = cell.locator(".cell-input")
    insert = doc.locator('.table-toolbar [data-part="image"]')
    page.keyboard.insert_text("AXYB")
    page.keyboard.press("ArrowLeft")
    page.keyboard.press("ArrowLeft")
    page.keyboard.press("Shift+ArrowLeft")
    assert page.evaluate("getSelection().toString()") == "X"
    if scenario == "reopen":
        pick(page, insert)
        page.locator("[data-image-file]").dispatch_event("cancel")
        page.keyboard.press("End")
        page.keyboard.press("ArrowLeft")
        page.keyboard.press("Shift+ArrowLeft")
        assert page.evaluate("getSelection().toString()") == "Y"
    pending = []
    page.route("**/media/images", lambda route: pending.append(route), times=1)
    with page.expect_request("**/media/images"):
        pick(page, insert).set_files(PNG)
    expect(cell.get_by_role("progressbar")).to_be_visible()
    if scenario == "boundary":
        page.keyboard.press("ArrowRight")
        page.keyboard.insert_text("!")
        expect(editor).to_have_text("AX!YB")
    elif scenario == "replace":
        page.keyboard.insert_text("new")
        expect(editor).to_have_text("AnewYB")
    elif scenario == "link":
        page.keyboard.press("End")
        page.keyboard.press("Shift+ArrowLeft")
        doc.locator('.table-toolbar [data-part="link"]').click()
        field = page.locator("#editor-link [data-link-input]")
        field.fill("https://example.org/")
    pending[0].fulfill(status=201, headers={"Location": src})
    expect(editor.locator("img")).to_be_visible()
    if scenario == "link":
        expect(field).to_be_focused()
        page.keyboard.insert_text("test")
        page.keyboard.press("Enter")
        expect(editor.locator('a[href="https://example.org/test"]')).to_have_text("B")
        if page.locator("#editor-link").is_visible():
            page.keyboard.press("Escape")
        expect(editor).to_be_focused()
    else:
        expected = {"reopen": "AXB", "boundary": "A!YB", "replace": "AnewYB"}
        expect(editor).to_have_text(expected[scenario])
    page.keyboard.press("Escape")
    expect(cell).to_have_text("")


def run(page, origin, mobile):
    page.goto(origin, wait_until="networkidle")
    page.set_default_timeout(5000)
    expect(page.locator("body")).to_have_attribute("data-theme", "light" if mobile else "dark")
    doc = page.locator(".visual-document")
    add = page.locator("[data-mobile-add-block]" if mobile else "[data-add-block]")
    doc.locator("> p").first.click()
    add.click()
    page.locator('[data-block-kind="table"]').click()
    cell = doc.locator("td").first
    bar = doc.locator(".table-toolbar")
    remove = bar.locator('[data-part="delete-table"]')
    cell.click()
    expect(remove).to_be_visible()
    cell.dblclick()
    expect(bar).to_have_attribute("data-block-kind", "table-text")
    expect(remove).to_have_count(0)
    expect(doc.locator('[data-part="link-dialog"]')).to_have_count(0)
    editor = cell.locator(".cell-input")
    page.keyboard.insert_text("LeftXRight")
    for _ in "Right":
        page.keyboard.press("ArrowLeft")
    page.keyboard.press("Shift+ArrowLeft")
    insert = bar.locator('[data-part="image"]')
    slot = cell.locator(".image-block")
    upload = slot.locator('[data-action="upload"]')
    cancel = slot.locator('[data-action="cancel"]')
    dimensions = """td => [td.offsetWidth, td.closest('.table-scroll').scrollWidth,
                             document.documentElement.scrollWidth]"""
    before = cell.evaluate(dimensions)
    pick(page, insert)
    page.locator("[data-image-file]").dispatch_event("cancel")
    expect(slot).to_be_visible()
    assert cell.evaluate(dimensions) == before
    expect(slot.locator(".drop-hint:visible, button button")).to_have_count(0)
    card = slot.bounding_box()
    assert abs(card["height"] - card["width"]) < 1 and card["width"] <= cell.bounding_box()["width"]
    assert upload.bounding_box()["width"] == cancel.bounding_box()["width"]
    assert upload.bounding_box()["y"] < cancel.bounding_box()["y"]
    cancel.click()
    expect(slot).to_have_count(0)
    expect(editor).to_be_focused()
    assert page.evaluate("getSelection().focusOffset") == 4
    assert page.evaluate("getSelection().toString()") == "X"
    # Keep a request pending while the cell editor is recreated on a fill change.
    pending = []
    page.route("**/media/images", lambda route: pending.append(route), times=1)
    with page.expect_request("**/media/images"):
        pick(page, insert).set_files(PNG)
    expect(slot.get_by_role("progressbar")).to_be_visible()
    bar.locator('[data-part="fill"]').click()
    doc.locator(".table-palette button").nth(1).click()
    expect(slot.get_by_role("progressbar")).to_be_visible()
    cancel.click()
    pending[0].abort()
    expect(slot).to_have_count(0)
    expect(editor).to_have_text("LeftXRight")
    assert page.evaluate("getSelection().toString()") == "X"
    pick(page, insert).set_files({"name": "bad.txt", "mimeType": "text/plain", "buffer": b"bad"})
    expect(slot.get_by_role("alert")).to_contain_text("PNG")
    pick(page, slot.locator('[data-action="retry"]')).set_files(PNG)
    image = editor.locator("img[src^='/media/images/']")
    expect(image).to_be_visible()
    expect(editor).to_be_focused()
    page.keyboard.press("ControlOrMeta+z")
    expect(image).to_have_count(0)
    expect(editor).to_have_text("LeftXRight")
    page.keyboard.press("ControlOrMeta+Shift+z")
    expect(image).to_be_visible()
    page.keyboard.insert_text("!")
    assert editor.locator("p").evaluate(
        "p => p.firstChild.data === 'Left' && p.children[0].tagName === 'IMG' && p.lastChild.data === '!Right'"
    )
    page.keyboard.press("Enter")
    expect(remove).to_be_visible()
    expect(cell.locator("img")).to_be_visible()
    if mobile:
        return

    src = cell.locator("img").get_attribute("src")
    for scenario in ("boundary", "replace", "reopen", "link"):
        check_pending_edit(page, doc, src, scenario)

    remove.click()
    expect(doc.locator("table")).to_have_count(0)
    page.keyboard.press("ControlOrMeta+z")
    expect(cell.locator("img")).to_be_visible()
    page.keyboard.press("ControlOrMeta+Shift+z")
    expect(doc.locator("table")).to_have_count(0)
    page.keyboard.press("ControlOrMeta+z")
    expect(cell.locator("img")).to_be_visible()

    paragraph = doc.locator("> p").last
    paragraph.click()
    page.keyboard.insert_text("Keep me")
    add.click()
    pick(page, page.locator('.block-option[data-block-kind="image"]')).set_files(
        {"name": "bad.txt", "mimeType": "text/plain", "buffer": b"bad"}
    )
    full = doc.locator(":scope > .image-block")
    expect(full.get_by_role("alert")).to_contain_text("PNG")
    full.locator('[data-action="cancel"]').click()
    expect(full.locator(".dropzone")).to_be_visible()
    expect(full.locator("button button")).to_have_count(0)
    full.locator('[data-action="cancel"]').click()
    expect(full).to_have_count(0)
    expect(doc).to_contain_text("Keep me")
    expect(cell.locator("img")).to_be_visible()
    doc.locator("> p").last.click()
    add.click()
    pick(page, page.locator('.block-option[data-block-kind="image"]'))
    pick(page, full.locator('[data-action="upload"]')).set_files(PNG)
    expect(doc.locator(".editor-image-paragraph img.article-image")).to_be_visible()
    page.locator("#draft-title").fill("Inline image test")
    page.locator("#author-name").fill("Test")
    page.locator("#publish-button").click()
    page.wait_for_url(lambda target: urlsplit(target).path != "/")
    reader = page.context.browser.new_page(ignore_https_errors=True)
    try:
        reader.goto(page.url)
        expect(reader.locator(".published-article td img")).to_be_visible()
        expect(reader.locator(".published-article td").first).to_have_text("Left!Right")
    finally:
        reader.close()
    page.reload()
    cell.dblclick()
    expect(image).to_be_visible()
    expect(editor).to_have_text("Left!Right")


if __name__ == "__main__":
    url = sys.argv[1]
    if urlsplit(url).hostname not in {"localhost", "127.0.0.1"}:
        raise SystemExit("Use a local test instance")
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.getenv("CHROMIUM"))
        try:
            for mobile in (False, True):
                page = browser.new_page(ignore_https_errors=True, has_touch=mobile,
                                        viewport={"width": 390 if mobile else 1280, "height": 844})
                theme = "light" if mobile else "dark"
                page.add_init_script(f"localStorage.setItem('markletto.editor.theme', '{theme}')")
                run(page, url, mobile)
                page.close()
        finally:
            browser.close()
