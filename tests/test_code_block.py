import re
from html.parser import HTMLParser

import pytest
from pydantic import ValidationError

from app.drafts import DraftInput
from app.markdown import normalize_code_language, render_markdown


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


def test_fenced_code_block_renders_toolbar_copy_and_full_source_when_collapsed():
    lines = "\n".join(f"print({i})" for i in range(8)) + "\n"
    source = f"```python\n{lines}```\n"
    html = render_markdown(source, highlight_code=True)
    assert 'class="code-block"' in html and 'data-code-block' in html
    assert 'data-collapse="true"' in html and 'data-collapsed="true"' in html
    assert '<span class="code-language">Python</span>' in html
    assert "data-copy-code" in html and ">Copy</span>" in html
    assert "Show full code" in html and "data-expand-code" in html
    assert 'class="tok-' in html
    reader = CodeReader()
    reader.feed(html)
    assert reader.blocks == [lines]
    # Collapsing is visual: the full source stays in the document for Copy.
    assert reader.blocks[0].endswith("print(7)\n")


def test_code_block_with_six_or_fewer_lines_has_no_expand_control():
    lines = "".join(f"line {i}\n" for i in range(6))
    html = render_markdown(f"```js\n{lines}```\n", highlight_code=True)
    assert 'data-collapsed="false"' in html
    assert "data-expand-code" not in html
    assert "Show full code" not in html
    assert '<span class="code-language">JavaScript</span>' in html


def test_collapse_setting_disables_collapsing_and_plain_text_is_default():
    lines = "".join(f"line {i}\n" for i in range(9))
    settings = [{"language": "python", "collapse": False}]
    html = render_markdown(f"```python\n{lines}```\n", highlight_code=True, code_settings=settings)
    assert 'data-collapse="false"' in html and 'data-collapsed="false"' in html
    assert "data-expand-code" not in html
    plain = render_markdown("```\nno language\n```\n", highlight_code=True)
    assert '<span class="code-language">Plain text</span>' in plain
    assert "tok-" not in plain


def test_code_block_never_renders_html_or_script_as_markup():
    source = (
        "```html\n<script>alert('x')</script>\n<img src=x onerror=alert(1)>\n```\n\n"
        "```\"><img src=x onerror=alert(2)>\nconst a = 1;\n```\n"
    )
    html = render_markdown(source, highlight_code=True)
    assert "<script" not in html and "<img" not in html
    assert "onerror=alert(1)" not in html
    assert "&lt;" in html and "&gt;" in html
    assert "Plain text" in html


def test_indented_and_fenced_blocks_use_one_settings_index_and_fence_language_wins():
    lines = "".join(f"print({i})\n" for i in range(8))
    source = f"    legacy = 1\n\n```python\n{lines}```\n"
    html = render_markdown(
        source,
        highlight_code=True,
        code_settings=[
            {"language": "text", "collapse": False},
            {"language": "python", "collapse": True},
        ],
    )
    blocks = re.findall(
        r'<div class="code-block"[^>]*data-collapse="(true|false)" data-collapsed="(true|false)">'
        r'.*?<span class="code-language">([^<]+)</span>',
        html,
        re.S,
    )
    assert blocks == [("false", "false", "Plain text"), ("true", "true", "Python")]
    assert html.index("Plain text") < html.index("Python")
    assert 'class="tok-' in html

    # The fence info string wins over a stale sidecar language; the sidecar is
    # only a fallback for blocks without a Markdown language identifier.
    stale = render_markdown(
        "```python\nprint(1)\n```\n",
        highlight_code=True,
        code_settings=[{"language": "javascript", "collapse": False}],
    )
    assert '<span class="code-language">Python</span>' in stale
    assert 'data-collapse="false"' in stale
    fallback = render_markdown(
        "```\nprint(1)\n```\n",
        highlight_code=True,
        code_settings=[{"language": "python", "collapse": True}],
    )
    assert '<span class="code-language">Python</span>' in fallback
    assert 'class="tok-' in fallback


def test_sanitizer_never_keeps_style_attributes_from_markdown():
    source = (
        '<div style="color:red">raw</div>\n\n'
        '![alt](https://example.test/a.png "title")\n\n'
        '```html\n<div style="color:red">inside</div>\n```\n'
    )
    html = render_markdown(source, highlight_code=True)
    assert not re.search(r"<[^>]+\sstyle\s*=", html)
    assert "<div style=" not in html


def test_language_normalization_and_code_settings_validation():
    assert normalize_code_language("py") == "python"
    assert normalize_code_language("c#") == "csharp"
    assert normalize_code_language("unknown") == "text"
    assert normalize_code_language("") == "text"
    data = DraftInput(
        markdown="", title="", author_name="",
        code_settings=[{"language": "js", "collapse": False}],
    )
    assert data.model_dump()["code_settings"] == [{"language": "javascript", "collapse": False}]
    with pytest.raises(ValidationError):
        DraftInput(markdown="", title="", author_name="", code_settings=[{"language": "python", "extra": 1}])
    with pytest.raises(ValidationError):
        DraftInput(markdown="", title="", author_name="", code_settings=[{"language": "python"}] * 501)


def test_published_template_loads_code_block_interactions():
    from pathlib import Path

    template = Path("app/templates/article.html").read_text(encoding="utf-8")
    assert "/js/code-block.js" in template
    assert "render_markdown" not in template
    script = Path("app/static/js/code-block.js").read_text(encoding="utf-8")
    assert "data-copy-code" in script and "data-expand-code" in script
    assert "Hide code" in script and "Show full code" in script
