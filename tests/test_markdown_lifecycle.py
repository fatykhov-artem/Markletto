import pytest

from app.markdown import render_markdown


@pytest.mark.parametrize("published", [False, True])
def test_container_gaps_alignment_and_safe_links(published):
    source = (
        "A\n\n\n\nB\n\n> C\n>\n>\n> D\n\n- E\n\n\n  F\n\n"
        "| A | B |\n| :- | -: |\n| `a\\|b` |\n\n"
        "[x <https://inner.org> y](https://outer.org)\n\n"
        "<script>bad()</script> [bad](javascript:alert(1))\n\n"
        "```\na\n\n\nb\n```"
    )
    html = render_markdown(source, highlight_code=published)
    assert html.count('class="empty-line"') == 4
    assert html.count('<div class="table-scroll"') == 1
    assert '<th data-align="right">B</th>' in html
    assert '<td data-align="left"><code>a|b</code></td>' in html
    assert html.count("<a ") == 1
    assert 'href="https://outer.org"' in html
    assert "x https://inner.org y</a>" in html
    assert "<script>" not in html and "bad()" in html
    assert 'href="javascript:' not in html
    assert "a\n\n\nb" in html


@pytest.mark.parametrize("published", [False, True])
@pytest.mark.parametrize("marker, tag", [("> ", "blockquote"), ("- ", "ul"), ("1. ", "ol")])
def test_ten_nested_containers_render_without_truncating_their_text(published, marker, tag):
    source = marker * 10 + "LEVEL-TEN"
    html = render_markdown(source, highlight_code=published)
    assert "LEVEL-TEN" in html
    assert html.count(f"<{tag}>") == 10


def test_hundred_nested_containers_render_without_truncation():
    lists = "\n".join("  " * i + f"- L{i + 1}" for i in range(100))
    html = render_markdown(lists, highlight_code=True)
    assert "L100" in html and html.count("<ul>") == 100
    quotes = "> " * 100 + "Q100"
    assert "Q100" in render_markdown(quotes, highlight_code=True)


def test_legacy_containers_deeper_than_ten_keep_their_published_text():
    source = "> " * 15 + "LEGACY-QUOTE\n\n" + "\n".join("  " * i + f"- L{i + 1}" for i in range(15))
    html = render_markdown(source, highlight_code=True)
    assert "LEGACY-QUOTE" in html and "> " * 15 + "LEGACY-QUOTE" not in html
    assert 'L15' in html
