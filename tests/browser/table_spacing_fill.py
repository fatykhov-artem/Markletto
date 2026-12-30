"""Browser checks for table spacing and stored header fills.

Run against a disposable local instance with Playwright:
    python tests/browser/table_spacing_fill.py https://localhost:8010/
"""
import os
import sys
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

TEXT = "Header"


def add_table(page):
    page.locator(".visual-document > p").first.click()
    add = page.locator("[data-add-block]").first
    if not add.is_visible():
        add = page.locator("[data-mobile-add-block]").first
    add.click()
    page.locator("[data-block-kind=table]").first.click()
    expect(page.locator(".table-node table")).to_have_count(1)
    page.wait_for_timeout(150)


def gaps(page):
    return page.evaluate("""() => {
        const node = [...document.querySelectorAll('.table-node')].at(-1);
        const add = node.querySelector('.add-row');
        const next = node.nextElementSibling;
        const doc = node.closest('.visual-document');
        return {
            gap: parseFloat(getComputedStyle(doc).rowGap || getComputedStyle(doc).gap),
            afterAdd: next ? next.getBoundingClientRect().top - add.getBoundingClientRect().bottom : null,
            addHeight: add.getBoundingClientRect().height,
            nodeBottom: node.getBoundingClientRect().bottom,
            addBottom: add.getBoundingClientRect().bottom,
            nextTag: next?.tagName,
            whitespace: [...node.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent),
        };
    }""")


def check_gap(page, label):
    data = gaps(page)
    assert data["nextTag"] == "P", f"{label}: missing paragraph after table"
    assert abs(data["afterAdd"] - data["gap"]) < 0.75, f"{label}: {data}"
    assert abs(data["nodeBottom"] - data["addBottom"]) < 0.75, f"{label}: {data}"
    assert data["whitespace"] == [], f"{label}: hidden service whitespace {data['whitespace']}"
    return data


def cells(page, row=None):
    selector = ".table-node table th, .table-node table td"
    return page.evaluate("""sel => [...document.querySelectorAll(sel)].map(el => ({
        r: +el.dataset.r, c: +el.dataset.c, fill: +el.dataset.fill,
        bg: getComputedStyle(el).backgroundColor,
    }))""", selector)


def open_fill(page, cell_selector):
    page.locator(cell_selector).first.click()
    page.wait_for_timeout(80)
    page.locator('.table-toolbar:not([hidden]) [data-part="fill"]').click()
    expect(page.locator(".table-palette")).to_be_visible()
    return page.locator(".table-palette")


def choose_fill(page, label):
    page.locator(f'.table-palette button[aria-label="{label}"]').click()
    page.wait_for_timeout(120)


def palette_state(page):
    return page.evaluate("""() => [...document.querySelectorAll('.table-palette button')].map(el => ({
        label: el.getAttribute('aria-label'), checked: el.getAttribute('aria-checked'),
        tile: getComputedStyle(el.querySelector('.sw')).backgroundColor,
        tileVar: getComputedStyle(el.querySelector('.sw')).getPropertyValue('--tile').trim(),
    }))""")


def set_theme(page, theme):
    page.evaluate("theme => localStorage.setItem('markletto.editor.theme', theme)", theme)
    page.reload(wait_until="networkidle")
    page.wait_for_timeout(250)


def run_desktop(context, origin):
    page = context.new_page()
    page.goto(origin, wait_until="networkidle")
    add_table(page)
    first = check_gap(page, "desktop empty")
    assert first["gap"] == 12
    # Empty paragraph and text paragraph keep the same regular block gap.
    next_p = page.locator(".table-node + p")
    next_p.click()
    page.keyboard.insert_text("After table")
    check_gap(page, "desktop text")
    page.locator("#draft-title").fill("Table spacing and fill")
    page.locator("#author-name").fill("Tester")

    initial = cells(page)
    assert [(c["r"], c["c"], c["fill"]) for c in initial] == [(0, 0, 1), (0, 1, 1), (1, 0, 0), (1, 1, 0)]
    assert initial[0]["bg"] == "rgb(40, 40, 40)"
    assert initial[2]["bg"] == "rgba(0, 0, 0, 0)"

    palette = open_fill(page, '.table-node [data-r="0"][data-c="0"]')
    state = palette_state(page)
    assert [p["label"] for p in state] == ["No fill", "Gray", "Rose", "Amber", "Green", "Blue", "Purple"]
    assert [p["label"] for p in state if p["checked"] == "true"] == ["Gray"]
    assert state[1]["tile"] == "rgb(40, 40, 40)" and state[1]["tileVar"] == "#282828"
    assert all(p["tile"] != "rgb(57, 57, 57)" for p in state)

    # Single cell change, removal and reapplication do not touch other cells.
    choose_fill(page, "Rose")
    assert cells(page)[0]["fill"] == 2 and cells(page)[1]["fill"] == 1
    palette = open_fill(page, '.table-node [data-r="0"][data-c="0"]')
    assert [p["label"] for p in palette_state(page) if p["checked"] == "true"] == ["Rose"]
    choose_fill(page, "No fill")
    after_remove = cells(page)[0]
    body = cells(page)[2]
    assert after_remove["fill"] == 0 and after_remove["bg"] == body["bg"]
    palette = open_fill(page, '.table-node [data-r="0"][data-c="0"]')
    assert [p["label"] for p in palette_state(page) if p["checked"] == "true"] == ["No fill"]
    choose_fill(page, "Gray")
    assert cells(page)[0]["fill"] == 1 and cells(page)[0]["bg"] == "rgb(40, 40, 40)"

    # Select the whole header row and remove/reapply its fill.
    page.locator('.table-node [data-r="0"][data-c="0"]').click()
    page.locator('.table-toolbar:not([hidden]) [data-part="rows"]').click()
    page.get_by_role("menuitem", name="Select row").click()
    page.wait_for_timeout(100)
    page.locator('.table-toolbar:not([hidden]) [data-part="fill"]').click()
    expect(page.locator(".table-palette")).to_be_visible()
    choose_fill(page, "No fill")
    assert all(c["fill"] == 0 for c in cells(page) if c["r"] == 0)
    assert all(c["bg"] == body["bg"] for c in cells(page) if c["r"] == 0)
    page.locator('.table-toolbar:not([hidden]) [data-part="fill"]').click()
    expect(page.locator(".table-palette")).to_be_visible()
    choose_fill(page, "Gray")
    assert all(c["fill"] == 1 for c in cells(page) if c["r"] == 0)

    # Group fill of two cells: row range then rose.
    page.locator('.table-node [data-r="1"][data-c="0"]').click()
    page.locator('.table-toolbar:not([hidden]) [data-part="rows"]').click()
    page.get_by_role("menuitem", name="Select row").click()
    page.locator('.table-toolbar:not([hidden]) [data-part="fill"]').click()
    expect(page.locator(".table-palette")).to_be_visible()
    choose_fill(page, "Blue")
    assert all(c["fill"] == 5 for c in cells(page) if c["r"] == 1)
    page.locator('.table-toolbar:not([hidden]) [data-part="fill"]').click()
    expect(page.locator(".table-palette")).to_be_visible()
    choose_fill(page, "No fill")
    assert all(c["fill"] == 0 for c in cells(page) if c["r"] == 1)

    # Added header column defaults to gray, added body row stays unfilled.
    page.locator(".table-node .add-col").click()
    page.wait_for_timeout(150)
    col_added = cells(page)
    assert max(c["c"] for c in col_added) == 2
    assert all(c["fill"] == 1 for c in col_added if c["r"] == 0)
    assert all(c["fill"] == 0 for c in col_added if c["r"] > 0)
    page.locator(".table-node .add-row").click()
    page.wait_for_timeout(150)
    row_added = cells(page)
    assert max(c["r"] for c in row_added) == 2
    assert all(c["fill"] == 0 for c in row_added if c["r"] == 2)
    check_gap(page, "desktop after structure")

    # Toolbar and dialog visibility do not alter the reserved layout space.
    page.locator('.table-node [data-r="1"][data-c="0"]').click()
    page.keyboard.press("|")
    page.locator('dialog[data-part="md-dialog"]').wait_for(state="visible")
    check_gap(page, "dialog open")
    page.locator('[data-part="md-cancel"]').click()
    page.wait_for_timeout(100)
    check_gap(page, "dialog closed")

    # Prepare a persistent mixed state: first header cell removed, other header gray, body blue.
    page.locator('.table-node [data-r="0"][data-c="0"]').click()
    page.locator('.table-toolbar:not([hidden]) [data-part="fill"]').click()
    choose_fill(page, "No fill")
    page.locator('.table-node [data-r="1"][data-c="0"]').click()
    page.locator('.table-toolbar:not([hidden]) [data-part="fill"]').click()
    choose_fill(page, "Blue")
    before_publish = cells(page)
    assert before_publish[0]["fill"] == 0 and before_publish[1]["fill"] == 1
    assert before_publish[3]["fill"] == 5
    page.locator("#publish-button").click()
    page.wait_for_url(lambda target: urlsplit(target).path != "/", timeout=20000)
    article_url = page.url
    page.reload(wait_until="networkidle")
    page.wait_for_timeout(300)
    reopened = cells(page)
    assert reopened[0]["fill"] == 0 and reopened[0]["bg"] == reopened[4]["bg"]
    assert reopened[1]["fill"] == 1 and reopened[1]["bg"] == "rgb(40, 40, 40)"
    assert reopened[3]["fill"] == 5
    check_gap(page, "reopened")

    # Public reader uses the stored fills, not a static header background.
    reader_context = context.browser.new_context(ignore_https_errors=True)
    try:
        reader = reader_context.new_page()
        reader.goto(article_url, wait_until="networkidle")
        expect(reader.locator(".published-article .article-body td")).to_have_count(6)
        public_cells = reader.evaluate("""() => [...document.querySelectorAll('.published-article .article-body th, .published-article .article-body td')].map(el => ({
            tag: el.tagName, fill: el.getAttribute('data-fill'), bg: getComputedStyle(el).backgroundColor,
        }))""")
        assert public_cells[0]["tag"] == "TH" and public_cells[0]["fill"] is None and public_cells[0]["bg"] == "rgba(0, 0, 0, 0)"
        assert public_cells[1]["fill"] == "1" and public_cells[1]["bg"] == "rgb(40, 40, 40)"
        assert public_cells[3]["fill"] == "5"
        reader.goto(article_url + "?theme=light", wait_until="networkidle")
        light_public = reader.evaluate("""() => [...document.querySelectorAll('.published-article .article-body th')].map(el => ({ fill: el.getAttribute('data-fill'), bg: getComputedStyle(el).backgroundColor }))""")
        assert light_public[0]["fill"] is None and light_public[0]["bg"] == "rgba(0, 0, 0, 0)"
        assert light_public[1]["fill"] == "1" and light_public[1]["bg"] == "rgb(229, 229, 229)"
    finally:
        reader_context.close()

    # Light editor theme shows the same palette and state.
    set_theme(page, "light")
    light_cells = cells(page)
    assert light_cells[0]["fill"] == 0 and light_cells[0]["bg"] == "rgba(0, 0, 0, 0)"
    assert light_cells[1]["fill"] == 1 and light_cells[1]["bg"] == "rgb(229, 229, 229)"
    palette = open_fill(page, '.table-node [data-r="0"][data-c="1"]')
    light_state = palette_state(page)
    assert [p["label"] for p in light_state if p["checked"] == "true"] == ["Gray"]
    assert light_state[1]["tile"] == "rgb(229, 229, 229)"
    page.close()


def run_mobile(browser, origin):
    context = browser.new_context(viewport={"width": 390, "height": 844}, ignore_https_errors=True)
    try:
        page = context.new_page()
        page.goto(origin, wait_until="networkidle")
        add_table(page)
        data = check_gap(page, "mobile")
        assert data["gap"] == 13 and abs(data["addHeight"] - 32) < 0.75, data
        mobile_cells = cells(page)
        assert mobile_cells[0]["fill"] == 1 and mobile_cells[0]["bg"] == "rgb(40, 40, 40)"
        assert mobile_cells[2]["fill"] == 0 and mobile_cells[2]["bg"] == "rgba(0, 0, 0, 0)"
        page.locator('.table-node .add-col').click()
        page.wait_for_timeout(150)
        assert all(c["fill"] == 1 for c in cells(page) if c["r"] == 0)
        check_gap(page, "mobile after add column")
        # Opening the mobile palette does not reserve scroll/list space in the document.
        page.locator('.table-node [data-r="0"][data-c="0"]').click()
        page.locator('.table-toolbar:not([hidden]) [data-part="fill"]').click()
        page.wait_for_timeout(100)
        check_gap(page, "mobile palette open")
        page.close()
    finally:
        context.close()


if __name__ == "__main__":
    origin = sys.argv[1]
    if urlsplit(origin).hostname not in {"localhost", "127.0.0.1"}:
        raise SystemExit("Use a local test instance")
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.getenv("CHROMIUM"))
        try:
            context = browser.new_context(viewport={"width": 1280, "height": 900}, ignore_https_errors=True)
            try:
                run_desktop(context, origin)
            finally:
                context.close()
            run_mobile(browser, origin)
        finally:
            browser.close()






