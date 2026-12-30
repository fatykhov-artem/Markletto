import re
from collections.abc import Iterator
from urllib.parse import urlsplit

from markdown_it import MarkdownIt
from markdown_it.common.utils import escapeHtml
from markdown_it.token import Token
from nh3 import Cleaner
from pygments import highlight
from pygments.formatters import HtmlFormatter
from pygments.lexers import get_lexer_by_name
from pygments.token import STANDARD_TYPES

CODE_FORMATTER = HtmlFormatter(nowrap=True, style="default", classprefix="tok-")
CODE_LANGUAGE_LABELS = {
    "text": "Plain text", "python": "Python", "javascript": "JavaScript",
    "typescript": "TypeScript", "html": "HTML", "css": "CSS", "json": "JSON",
    "sql": "SQL", "bash": "Bash", "yaml": "YAML", "xml": "XML", "go": "Go",
    "rust": "Rust", "java": "Java", "csharp": "C#", "cpp": "C++",
}
CODE_LEXER_NAMES = {key: key for key in CODE_LANGUAGE_LABELS if key != "text"}
CODE_ALIASES = {
    "py": "python", "python3": "python", "py3": "python",
    "js": "javascript", "ts": "typescript", "sh": "bash", "shell": "bash",
    "yml": "yaml", "c#": "csharp", "cs": "csharp", "c++": "cpp", "cc": "cpp",
    "cxx": "cpp", "htm": "html",
}
COLLAPSED_CODE_LINES = 6
EMPTY_LINE_MARKER = "\u200b"
# Enough capacity for 100 nested lists plus inline tokens, while retaining a
# bounded resource limit. The editor clamps new content to 10 levels; existing
# documents and the ten allowed levels must still render without truncation.
MARKDOWN_MAX_NESTING = 256


def normalize_code_language(value: str | None) -> str:
    identifier = (value or "").strip().split(None, 1)[0].lower() if (value or "").strip() else ""
    identifier = CODE_ALIASES.get(identifier, identifier)
    return identifier if identifier in CODE_LANGUAGE_LABELS else "text"


def highlight_fence(code: str, language: str, _attrs: str) -> str:
    language = normalize_code_language(language)
    if (
        language not in CODE_LEXER_NAMES or len(code) > 10_000
        or code.startswith("\ufeff") or not code.endswith("\n")
    ):
        return ""
    lexer = get_lexer_by_name(CODE_LEXER_NAMES[language], stripnl=False, ensurenl=False)
    return highlight(code, lexer, CODE_FORMATTER)


def render_code_block(renderer, tokens, idx, options, env):
    token = tokens[idx]
    settings = env.get("code_settings") if isinstance(env, dict) else None
    index = env.get("code_index", 0) if isinstance(env, dict) else 0
    if isinstance(env, dict):
        env["code_index"] = index + 1
    setting = (
        settings[index]
        if isinstance(settings, list) and index < len(settings) and isinstance(settings[index], dict)
        else {}
    )
    fence_language = normalize_code_language(token.info)
    if fence_language != "text" or str(token.info or "").strip():
        # The standard fenced-code info string is the source of truth for the
        # language. The sidecar stores the same choice and is only a fallback
        # for blocks whose Markdown has no language identifier.
        language = fence_language
    elif isinstance(setting, dict) and setting.get("language"):
        language = normalize_code_language(str(setting["language"]))
    else:
        language = "text"
    collapse = setting.get("collapse", True) is not False
    line_count = len(token.content.splitlines())
    collapsible = collapse and line_count > COLLAPSED_CODE_LINES
    highlighted = highlight_fence(token.content, language, "")
    code_html = highlighted if highlighted else escapeHtml(token.content)
    label = escapeHtml(CODE_LANGUAGE_LABELS[language])
    parts = [
        '<div class="code-block" data-code-block data-collapse="'
        + ("true" if collapse else "false")
        + '" data-collapsed="' + ("true" if collapsible else "false") + '">',
        '<div class="code-toolbar">',
        f'<span class="code-language">{label}</span>',
        '<div class="code-actions">',
        '<button type="button" class="icon-button copy-button" data-copy-code '
        'aria-label="Copy code" title="Copy code">'
        '<span class="code-icon code-icon-copy" aria-hidden="true"></span>'
        '<span data-copy-label>Copy</span></button>',
        '</div></div>',
        '<div class="code-viewport" tabindex="0" role="region" aria-label="Code"><pre><code>'
        + code_html + '</code></pre></div>',
    ]
    if collapsible:
        parts.append(
            '<div class="code-footer" data-code-footer>'
            '<button type="button" class="expand-button" data-expand-code aria-expanded="false">'
            '<span data-expand-label>Show full code</span>'
            '<span class="code-chevron" aria-hidden="true"></span></button></div>'
        )
    parts.append('</div>')
    return "".join(parts)


_parser = MarkdownIt(
    "commonmark", {"html": False, "maxNesting": MARKDOWN_MAX_NESTING}
).enable(["table", "strikethrough"])
_image_parser = MarkdownIt(
    "commonmark", {"html": False, "maxNesting": MARKDOWN_MAX_NESTING}
).enable(["table", "strikethrough"])
_description_parser = MarkdownIt(
    "commonmark", {"html": True, "maxNesting": MARKDOWN_MAX_NESTING}
).enable(["table", "strikethrough"])
_highlighted_parser = (
    MarkdownIt("commonmark", {
        "html": False, "highlight": highlight_fence, "maxNesting": MARKDOWN_MAX_NESTING,
    })
    .enable(["table", "strikethrough"])
)


def _image_figure_rule(state):
    """Render a standalone Markdown image as a figure with an optional caption.

    The image title is the persisted caption for editor-created blocks. Inline
    images inside paragraphs keep their existing Markdown rendering and title
    attribute for compatibility with previously published articles.
    """
    tokens = state.tokens
    index = 0
    while index + 2 < len(tokens):
        if (
            tokens[index].type != "paragraph_open"
            or tokens[index + 1].type != "inline"
            or tokens[index + 2].type != "paragraph_close"
        ):
            index += 1
            continue
        children = tokens[index + 1].children or ()
        if len(children) != 1 or children[0].type != "image":
            index += 1
            continue
        image = children[0]
        caption = image.attrGet("title") or ""
        # Caption is rendered in figcaption, not duplicated as an img tooltip.
        if image.attrs:
            image.attrs.pop("title", None)
        tokens[index].type = "image_figure_open"
        tokens[index].meta = {"caption": caption}
        tokens[index + 2].type = "image_figure_close"
        if caption.strip():
            caption_token = Token("image_caption", "figcaption", 0)
            caption_token.content = caption
            tokens.insert(index + 2, caption_token)
            index += 4
        else:
            index += 3


def render_image_figure_open(renderer, tokens, idx, options, env):
    return '<figure class="image-block">'


def render_image_figure_close(renderer, tokens, idx, options, env):
    return "</figure>\n"


def render_image_caption(renderer, tokens, idx, options, env):
    caption = escapeHtml(tokens[idx].content).replace("\r\n", "\n").replace("\n", "<br>\n")
    return f"<figcaption>{caption}</figcaption>"


def render_empty_line(renderer, tokens, idx, options, env):
    return '<div class="empty-line"></div>\n'


BLOCK_STARTS = {
    "paragraph_open", "heading_open", "blockquote_open", "bullet_list_open",
    "ordered_list_open", "table_open", "fence", "code_block", "hr",
}


def _block_gaps(state):
    """Mirror editor_gaps: a separator plus any extra sibling blank lines."""
    lines = state.src.split("\n")
    result = []
    siblings = set()
    quotes = 0
    for token in state.tokens:
        if token.nesting < 0:
            siblings.discard(token.level + 1)
        if token.type == "blockquote_close":
            quotes -= 1
        if token.map and token.type in BLOCK_STARTS:
            if token.level in siblings:
                i = token.map[0] - 1
                while i >= 0 and lines[i].replace(" ", "").replace("\t", "") == ">" * quotes:
                    if i < token.map[0] - 1:
                        result.append(Token("empty_line", "div", 0))
                    i -= 1
            siblings.add(token.level)
        if token.type == "blockquote_open":
            quotes += 1
        result.append(token)
    state.tokens = result


def _flatten_nested_links(state):
    # An angle-bracket autolink inside a link label must not break the
    # outer anchor (HTML parsers otherwise close it before the inner one).
    for token in state.tokens:
        if token.type != "inline" or not token.children:
            continue
        depth = 0
        children = []
        for child in token.children:
            if child.type == "link_open":
                depth += 1
                if depth > 1:
                    continue
            elif child.type == "link_close":
                depth -= 1
                if depth:
                    continue
            children.append(child)
        token.children = children


def _empty_line_rule(state):
    tokens = state.tokens
    index = 0
    while index + 2 < len(tokens):
        if (
            tokens[index].type == "paragraph_open"
            and tokens[index + 1].type == "inline"
            and tokens[index + 2].type == "paragraph_close"
        ):
            children = tokens[index + 1].children or ()
            if (
                len(children) == 1
                and children[0].type == "text"
                and children[0].content == EMPTY_LINE_MARKER
            ):
                tokens[index:index + 3] = [Token("empty_line", "div", 0)]
                index += 1
                continue
        index += 1


def _empty_blocks_rule(state):
    """Keep editor lines for empty containers that emit no paragraph tokens."""
    result = []
    tokens = state.tokens
    for index, token in enumerate(tokens):
        result.append(token)
        if token.type == "heading_open":
            next_index = index + 1
            if (
                next_index + 1 < len(tokens)
                and tokens[next_index].type == "inline"
                and tokens[next_index + 1].type == "heading_close"
                and not tokens[next_index].content
                and not tokens[next_index].children
            ):
                # Emulate the trailing break ProseMirror keeps in an empty
                # heading so it does not collapse to zero height.
                tokens[next_index].children = [Token("hardbreak", "br", 0)]
            continue
        if index + 1 >= len(tokens):
            continue
        following = tokens[index + 1]
        if (
            (token.type == "blockquote_open" and following.type == "blockquote_close")
            or (token.type == "list_item_open" and following.type == "list_item_close")
        ):
            # empty-line has the shared body-line height in editor and article.
            result.append(Token("empty_line", "div", 0))
    state.tokens = result


for _figure_parser in (_parser, _highlighted_parser):
    _figure_parser.core.ruler.after("block", "block_gaps", _block_gaps)
    _figure_parser.core.ruler.after("inline", "flatten_nested_links", _flatten_nested_links)
    _figure_parser.core.ruler.after("inline", "image_figures", _image_figure_rule)
    _figure_parser.core.ruler.after("inline", "empty_lines", _empty_line_rule)
    _figure_parser.core.ruler.after("empty_lines", "empty_blocks", _empty_blocks_rule)
    _figure_parser.add_render_rule("image_figure_open", render_image_figure_open)
    _figure_parser.add_render_rule("image_figure_close", render_image_figure_close)
    _figure_parser.add_render_rule("image_caption", render_image_caption)
    _figure_parser.add_render_rule("empty_line", render_empty_line)

_description_parser.core.ruler.after("inline", "empty_lines", _empty_line_rule)


def render_text_with_line_separators(tokens, index, _options, _env):
    # Keep visual line breaks inside a heading without allowing raw HTML.
    return escapeHtml(tokens[index].content).replace("\u2028", "<br>\n")


_parser.renderer.rules["text"] = render_text_with_line_separators
_highlighted_parser.renderer.rules["text"] = render_text_with_line_separators


def underline_inline(state, silent):
    """Recognize only the explicit sanitized <u>...</u> underline syntax."""
    src = state.src
    start = state.pos
    if not src.startswith("<u>", start):
        return False
    close = src.find("</u>", start + 3, state.posMax)
    if close <= start + 3:
        return False
    if not silent:
        state.push("u_open", "u", 1)
        previous_pos, previous_max = state.pos, state.posMax
        state.pos = start + 3
        state.posMax = close
        state.md.inline.tokenize(state)
        state.pos = previous_pos
        state.posMax = previous_max
        state.push("u_close", "u", -1)
    state.pos = close + 4
    return True


for _underline_parser in (_parser, _highlighted_parser):
    _underline_parser.inline.ruler.before("escape", "underline", underline_inline)


CONTROLLED_BR = re.compile(r"<br(?:\s*/)?>", re.IGNORECASE)


def controlled_br_inline(state, silent):
    """Recognize only the controlled, attribute-free inline line break tag."""
    match = CONTROLLED_BR.match(state.src, state.pos, state.posMax)
    if not match:
        return False
    if not silent:
        state.push("hardbreak", "br", 0)
    state.pos = match.end()
    return True


for _br_parser in (_parser, _highlighted_parser):
    _br_parser.inline.ruler.before("escape", "controlled_br", controlled_br_inline)


TABLE_ALIGNMENTS = {"left", "center", "right"}
TABLE_FILL_VALUES = {str(value) for value in range(1, 7)}


def _table_render_state(env):
    state = env.get("_table_render_state") if isinstance(env, dict) else None
    if not isinstance(state, dict):
        state = {"table": -1, "row": -1, "column": 0}
        if isinstance(env, dict):
            env["_table_render_state"] = state
    return state


def render_table_open(renderer, tokens, idx, options, env):
    state = _table_render_state(env)
    state["table"] += 1
    state["row"] = -1
    state["column"] = 0
    wrapper = '<div class="table-scroll" tabindex="0" role="region" aria-label="Table">'
    return wrapper + renderer.renderToken(tokens, idx, options, env)


def render_table_close(renderer, tokens, idx, options, env):
    return renderer.renderToken(tokens, idx, options, env) + "</div>\n"


def render_table_row_open(renderer, tokens, idx, options, env):
    state = _table_render_state(env)
    state["row"] += 1
    state["column"] = 0
    return renderer.renderToken(tokens, idx, options, env)


def render_table_cell_open(renderer, tokens, idx, options, env):
    token = tokens[idx]
    state = _table_render_state(env)
    row = state["row"]
    column = state["column"]
    state["column"] += 1
    if token.attrs:
        style = str(token.attrGet("style") or "")
        token.attrs.pop("style", None)
        align = style.removeprefix("text-align:").strip() if style.startswith("text-align:") else ""
        if align in TABLE_ALIGNMENTS:
            token.attrSet("data-align", align)
    fill = 0
    settings = env.get("table_settings") if isinstance(env, dict) else None
    if isinstance(settings, list) and 0 <= state["table"] < len(settings):
        setting = settings[state["table"]]
        fills = setting.get("fills") if isinstance(setting, dict) else None
        if (
            isinstance(fills, list)
            and 0 <= row < len(fills)
            and isinstance(fills[row], list)
            and 0 <= column < len(fills[row])
        ):
            candidate = fills[row][column]
            if isinstance(candidate, int) and not isinstance(candidate, bool) and 0 <= candidate <= 6:
                fill = candidate
    if fill:
        token.attrSet("data-fill", str(fill))
    return renderer.renderToken(tokens, idx, options, env)


# Alignment styles are scoped to .table-scroll. Only the published renderer
# receives color metadata, but both surfaces need the same table structure.
for _table_parser in (_parser, _highlighted_parser):
    _table_parser.add_render_rule("table_open", render_table_open)
    _table_parser.add_render_rule("table_close", render_table_close)
    _table_parser.add_render_rule("tr_open", render_table_row_open)
    _table_parser.add_render_rule("th_open", render_table_cell_open)
    _table_parser.add_render_rule("td_open", render_table_cell_open)

_highlighted_parser.add_render_rule("fence", render_code_block)
_highlighted_parser.add_render_rule("code_block", render_code_block)


def image_src(value: str, *, allow_external_images: bool = True) -> str | None:
    if "\\" in value or any(char.isspace() or ord(char) < 32 for char in value):
        return None
    if value.startswith("/") and not value.startswith("//"):
        return value
    if not allow_external_images:
        return None
    try:
        url = urlsplit(value)
        if url.scheme == "https" and url.hostname and url.username is None and url.password is None:
            return value
    except ValueError:
        pass
    return None


def filter_attribute(tag: str, attr: str, value: str) -> str | None:
    if (tag, attr) == ("img", "src"):
        return image_src(value)
    if attr == "data-align":
        return value if tag in {"th", "td"} and value in TABLE_ALIGNMENTS else None
    if attr == "data-fill":
        return value if tag in {"th", "td"} and value in TABLE_FILL_VALUES else None
    return value


def filter_attribute_local_images(tag: str, attr: str, value: str) -> str | None:
    if (tag, attr) == ("img", "src"):
        return image_src(value, allow_external_images=False)
    return filter_attribute(tag, attr, value)


def image_details(source: str) -> Iterator[tuple[str, str]]:
    """Yield safe image sources with their alt text or caption in document order."""
    for token in _image_parser.parse(source):
        for child in token.children or ():
            if child.type == "image":
                src = image_src(child.attrGet("src") or "")
                if src is not None:
                    description = (child.content or "").strip() or (child.attrGet("title") or "").strip()
                    yield src, " ".join(description.split())


def image_urls(source: str) -> Iterator[str]:
    for src, _ in image_details(source):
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
                elif child.type == "html_inline" and CONTROLLED_BR.fullmatch(child.content or ""):
                    parts.append(" ")
            blocks.append("".join(parts))
        elif token.type in {"fence", "code_block"}:
            blocks.append(token.content)
    text = " ".join(" ".join(blocks).split())
    return text if len(text) <= 160 else text[:159].rstrip() + "…"


CLEANER_TAGS = {
    "p", "h1", "h2", "h3", "h4", "h5", "h6", "strong", "em", "blockquote",
    "ol", "ul", "li", "a", "pre", "code", "br", "hr", "s", "u", "table", "thead",
    "tbody", "tr", "th", "td", "span", "img", "div", "button", "figure", "figcaption",
}
CLEANER_ATTRIBUTES = {
    "a": {"href", "title"}, "ol": {"start"}, "img": {"src", "alt", "title"},
    "th": {"data-align", "data-fill"}, "td": {"data-align", "data-fill"},
    "div": {
        "tabindex", "role", "aria-label", "data-code-block", "data-collapse",
        "data-collapsed", "data-code-footer",
    },
    "button": {
        "type", "title", "aria-label", "aria-expanded", "data-copy-code", "data-expand-code",
    },
    "span": {"aria-hidden", "data-copy-label", "data-expand-label"},
}
CLEANER_CLASSES = {
    "span": {
        *{f"tok-{name}" for name in STANDARD_TYPES.values() if name},
        "code-language", "code-icon", "code-icon-copy", "code-chevron",
    },
    "div": {"table-scroll", "code-block", "code-toolbar", "code-actions",
            "code-viewport", "code-footer", "empty-line"},
    "button": {"icon-button", "copy-button", "expand-button"},
    "figure": {"image-block"},
}


def _cleaner_for(allow_external_images: bool) -> Cleaner:
    return Cleaner(
        tags=CLEANER_TAGS,
        attributes=CLEANER_ATTRIBUTES,
        attribute_filter=filter_attribute if allow_external_images else filter_attribute_local_images,
        allowed_classes=CLEANER_CLASSES,
        url_schemes={"http", "https", "mailto"},
        link_rel="noopener noreferrer",
    )


_cleaner = _cleaner_for(True)
_cleaner_local_images = _cleaner_for(False)


def render_markdown(
    source: str, *, highlight_code: bool = False, code_settings: list | None = None,
    table_settings: list | None = None, allow_external_images: bool = True,
) -> str:
    """Return sanitized HTML; never change the persisted source."""
    if highlight_code:
        html = _highlighted_parser.render(source, {
            "code_settings": code_settings or [],
            "table_settings": table_settings or [],
        })
    else:
        html = _parser.render(source)
    cleaner = _cleaner if allow_external_images else _cleaner_local_images
    return cleaner.clean(html)
