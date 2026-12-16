from collections.abc import Iterator
from urllib.parse import urlsplit

from markdown_it import MarkdownIt
from markdown_it.common.utils import escapeHtml
from nh3 import Cleaner
from pygments import highlight
from pygments.formatters import HtmlFormatter
from pygments.lexers import get_lexer_by_name
from pygments.token import STANDARD_TYPES

CODE_FORMATTER = HtmlFormatter(nowrap=True, style="default", classprefix="tok-")
CODE_LANGUAGES = frozenset({
    "python", "py", "python3", "py3", "javascript", "js", "typescript", "ts",
    "bash", "sh", "shell", "html", "css", "json", "sql",
})


def highlight_fence(code: str, language: str, _attrs: str) -> str:
    language = language.lower()
    if (
        language not in CODE_LANGUAGES or len(code) > 10_000
        or code.startswith("\ufeff") or not code.endswith("\n")
    ):
        return ""
    lexer = get_lexer_by_name(language, stripnl=False, ensurenl=False)
    return highlight(code, lexer, CODE_FORMATTER)


_parser = MarkdownIt("commonmark", {"html": False}).enable(["table", "strikethrough"])
_description_parser = MarkdownIt("commonmark", {"html": True}).enable(["table", "strikethrough"])
_highlighted_parser = (
    MarkdownIt("commonmark", {"html": False, "highlight": highlight_fence})
    .enable(["table", "strikethrough"])
)


def render_text_with_line_separators(tokens, index, _options, _env):
    # Keep visual line breaks inside a heading without allowing raw HTML.
    return escapeHtml(tokens[index].content).replace("\u2028", "<br>\n")


_parser.renderer.rules["text"] = render_text_with_line_separators
_highlighted_parser.renderer.rules["text"] = render_text_with_line_separators


def render_table_open(renderer, tokens, idx, options, env):
    wrapper = '<div class="table-scroll" tabindex="0" role="region" aria-label="Table">'
    return wrapper + renderer.renderToken(tokens, idx, options, env)


def render_table_close(renderer, tokens, idx, options, env):
    return renderer.renderToken(tokens, idx, options, env) + "</div>\n"


# Insert scroll containers only for actual table tokens in published articles.
_highlighted_parser.add_render_rule("table_open", render_table_open)
_highlighted_parser.add_render_rule("table_close", render_table_close)


def image_src(value: str) -> str | None:
    if "\\" in value or any(char.isspace() or ord(char) < 32 for char in value):
        return None
    if value.startswith("/") and not value.startswith("//"):
        return value
    try:
        url = urlsplit(value)
        if url.scheme == "https" and url.hostname and url.username is None and url.password is None:
            return value
    except ValueError:
        pass
    return None


def filter_attribute(tag: str, attr: str, value: str) -> str | None:
    return image_src(value) if (tag, attr) == ("img", "src") else value


def image_urls(source: str) -> Iterator[str]:
    for token in _parser.parse(source):
        for child in token.children or ():
            if child.type == "image":
                src = image_src(child.attrGet("src") or "")
                if src is not None:
                    yield src


def markdown_description(source: str) -> str:
    """Extract plain text from tokens without rendering user HTML."""
    blocks = []
    for token in _description_parser.parse(source):
        if token.type == "inline":
            parts = []
            for child in token.children or ():
                if child.type in {"text", "code_inline"}:
                    parts.append(child.content)
                elif child.type in {"softbreak", "hardbreak", "image"}:
                    parts.append(" ")
            blocks.append("".join(parts))
        elif token.type in {"fence", "code_block"}:
            blocks.append(token.content)
    text = " ".join(" ".join(blocks).split())
    return text if len(text) <= 160 else text[:159].rstrip() + "…"


_cleaner = Cleaner(
    tags={
        "p", "h1", "h2", "h3", "h4", "h5", "h6", "strong", "em", "blockquote",
        "ol", "ul", "li", "a", "pre", "code", "br", "hr", "s", "table", "thead",
        "tbody", "tr", "th", "td", "span", "img", "div",
    },
    attributes={
        "a": {"href", "title"}, "ol": {"start"}, "img": {"src", "alt", "title"},
        "div": {"tabindex", "role", "aria-label"},
    },
    attribute_filter=filter_attribute,
    allowed_classes={
        "span": {f"tok-{name}" for name in STANDARD_TYPES.values() if name},
        "div": {"table-scroll"},
    },
    url_schemes={"http", "https", "mailto"},
    link_rel="noopener noreferrer",
)


def render_markdown(source: str, *, highlight_code: bool = False) -> str:
    """Return sanitized HTML; never change the persisted source."""
    parser = _highlighted_parser if highlight_code else _parser
    return _cleaner.clean(parser.render(source))
