from html.parser import HTMLParser

from app.markdown import render_markdown


class CodeReader(HTMLParser):
    def __init__(self):
        super().__init__()
        self.blocks = []
        self.in_code = False

    def handle_starttag(self, tag, attrs):
        if tag == "code":
            self.blocks.append("")
            self.in_code = True

    def handle_endtag(self, tag):
        if tag == "code":
            self.in_code = False

    def handle_data(self, data):
        if self.in_code:
            self.blocks[-1] += data


def test_highlighted_render_supports_sanitized_underline():
    assert "<u>public</u>" in render_markdown("<u>public</u>", highlight_code=True)


def test_highlight_preserves_code_for_copy_and_falls_back_to_escaped_text():
    snippet = "\n\tprint('<tag>')  \n\n"
    fallback = "<literal>&\n"
    content = f"```python\n{snippet}```\n\n```not-a-lexer\n{fallback}```\n"

    html = render_markdown(content, highlight_code=True)
    parsed = CodeReader()
    parsed.feed(html)

    assert parsed.blocks == [snippet, fallback]
    assert 'class="tok-' in html
    assert "<literal>" not in html


def test_highlighting_does_not_change_bom_or_unclosed_fence_text():
    for source in ("```python\n\ufeffprint(1)\n```\n", "```python\nprint(1)"):
        expected, actual = CodeReader(), CodeReader()
        expected.feed(render_markdown(source))
        actual.feed(render_markdown(source, highlight_code=True))
        assert expected.blocks and actual.blocks == expected.blocks
