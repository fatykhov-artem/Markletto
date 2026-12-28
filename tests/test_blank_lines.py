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
