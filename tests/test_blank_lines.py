import re

import pytest

from app.markdown import EMPTY_LINE_MARKER, markdown_description, render_markdown

SOURCE = f"First\n\n{EMPTY_LINE_MARKER}\n\n{EMPTY_LINE_MARKER}\n\nSecond"


def test_empty_line_markers_render_one_spacer_per_blank_line():
    for html in (render_markdown(SOURCE), render_markdown(SOURCE, highlight_code=True)):
        assert html.count('<div class="empty-line"></div>') == 2
        assert html.index("<p>First</p>") < html.index('<div class="empty-line">') < html.index("<p>Second</p>")
        assert EMPTY_LINE_MARKER not in html


def test_empty_line_markers_do_not_affect_code_blocks_or_descriptions():
    code = f"```python\na = 1\n\n{EMPTY_LINE_MARKER}\n\nb = 2\n```"
    html = render_markdown(code, highlight_code=True)
    assert "empty-line" not in html
    assert markdown_description(f"Intro\n\n{EMPTY_LINE_MARKER}\n\n{EMPTY_LINE_MARKER}\n\nOutro") == "Intro Outro"


def test_empty_line_markers_inside_blockquotes_and_lists_render_inside_their_container():
    source = f"> Quote\n>\n> {EMPTY_LINE_MARKER}\n>\n> Next\n\n- Item\n\n  {EMPTY_LINE_MARKER}\n\n  Next"
    html = render_markdown(source)
    assert html.count('<div class="empty-line"></div>') == 2
    blockquote = html[html.index("<blockquote>") : html.index("</blockquote>")]
    item = html[html.index("<li>") : html.index("</li>")]
    assert blockquote.count('<div class="empty-line"></div>') == 1
    assert item.count('<div class="empty-line"></div>') == 1
    assert blockquote.index("<p>Quote</p>") < blockquote.index('<div class="empty-line">') < blockquote.index("<p>Next</p>")
    assert item.index("<p>Item</p>") < item.index('<div class="empty-line">') < item.index("<p>Next</p>")


@pytest.mark.parametrize("published", [False, True])
def test_empty_and_nested_blockquotes_keep_their_line_and_levels(published):
    source = "> \n\nBefore\n\n> > \n\nAfter\n\n> "
    html = render_markdown(source, highlight_code=published)
    assert html.count("<blockquote>") == html.count("</blockquote>") == 4
    assert html.count('class="empty-line"') == 3
    leading = re.compile(r'<blockquote>\s*<div class="empty-line"></div>\s*</blockquote>')
    nested = re.compile(
        r'<blockquote>\s*<blockquote>\s*<div class="empty-line"></div>\s*'
        r'</blockquote>\s*</blockquote>'
    )
    leading_matches = leading.finditer(html)
    first = next(leading_matches)
    nested_match = nested.search(html)
    assert first.start() < html.index("<p>Before</p>") < nested_match.start()
    last = list(leading_matches)[-1]
    assert nested_match.end() < html.index("<p>After</p>") < last.start()


@pytest.mark.parametrize("published", [False, True])
def test_empty_list_items_keep_their_line_in_all_supported_lists(published):
    source = "- \n- Next\n\n> - \n\n1. \n2. Next"
    html = render_markdown(source, highlight_code=published)
    empty = re.compile(r'<li>\s*<div class="empty-line"></div>\s*</li>')
    matches = list(empty.finditer(html))
    assert len(matches) == 3
    assert html.index("<ul>") < matches[0].start() < html.index("<li>Next</li>")
    quoted_end = html.index("</blockquote>")
    assert html.index("<blockquote>") < matches[1].start() < quoted_end
    assert html.count("<ol>") == 1 and html.index("<ol>") < matches[2].start()


@pytest.mark.parametrize("published", [False, True])
def test_empty_headings_keep_their_line_inside_and_outside_quotes(published):
    source = "# \n\nBefore\n\n> ## \n\n### After\n\n#### "
    html = render_markdown(source, highlight_code=published)
    for tag in ("h1", "h2", "h4"):
        assert len(re.findall(rf"<{tag}><br\s*/?>\s*</{tag}>", html)) == 1
    assert "<h3>After</h3>" in html
    assert "<blockquote>\n<h2><br>\n</h2>\n</blockquote>" in html


@pytest.mark.parametrize("published", [False, True])
def test_nested_quote_blank_lines_and_markers_stay_at_inner_level(published):
    source = f"> > A\n> >\n> >\n> > B\n\n> > \n\n> > {EMPTY_LINE_MARKER}"
    html = render_markdown(source, highlight_code=published)
    assert html.count("<blockquote>") == html.count("</blockquote>") == 6
    assert html.count('class="empty-line"') == 3
    assert html.count("<p>A</p>") == html.count("<p>B</p>") == 1
    assert html.count("<blockquote>\n<blockquote>") == 3
    nested = re.compile(
        r'<blockquote>\s*<blockquote>\s*(?:<p>A</p>\s*<div class="empty-line"></div>\s*<p>B</p>|'
        r'<div class="empty-line"></div>)\s*</blockquote>\s*</blockquote>'
    )
    assert len(nested.findall(html)) == 3


@pytest.mark.parametrize("published", [False, True])
def test_nonempty_lists_tables_and_code_keep_content_and_order(published):
    source = "- One\n- > Two\n\n| A | B |\n| --- | --- |\n| [link](https://example.test) | <u>plain</u> |\n\n```\ncode\n```"
    html = render_markdown(source, highlight_code=published)
    assert html.count("<li>") == 2 and html.count("<blockquote>") == 1
    assert html.count("<table>") == 1 and html.count("<td>") == 2
    assert '<a href="https://example.test" rel="noopener noreferrer">link</a>' in html
    assert "<u>plain</u>" in html
    if published:
        assert '<code>code\n</code>' in html
    assert html.index("<li>") < html.index("<table>") < html.index("code")
