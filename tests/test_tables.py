import pytest
from pydantic import ValidationError

from app.drafts import DraftChanges, DraftInput, TableSetting, same_publish_content
from app.markdown import render_markdown
from app.models import Article


def test_table_settings_accept_only_fixed_palette_ids_and_safe_shapes():
    setting = TableSetting(fills=[[0, 1, 2, 3, 4, 5, 6], [6, 0, 0, 0, 0, 0, 1]])
    assert setting.fills[0] == [0, 1, 2, 3, 4, 5, 6]
    assert TableSetting().fills == []
    for invalid in (
        {"fills": [[7]]},
        {"fills": [[-1]]},
        {"fills": [[True]]},
        {"fills": [[False]]},
        {"fills": [[1.5]]},
        {"fills": [["5"]]},
        {"fills": [[0, 1], [2]]},
        {"fills": [[]]},
        {"fills": [[0]], "extra": 1},
        {"fills": "[[0]]"},
    ):
        with pytest.raises(ValidationError):
            TableSetting.model_validate(invalid)


def test_draft_inputs_include_table_settings_with_legacy_defaults():
    base = {"title": "Title", "author_name": "Author", "markdown": "| A |\n| --- |\n| 1 |"}
    legacy = DraftInput(**base)
    assert legacy.table_settings == []
    assert legacy.model_dump()["table_settings"] == []
    settings = [{"fills": [[0], [5]]}]
    data = DraftInput(**base, table_settings=settings)
    assert data.model_dump()["table_settings"] == settings
    changes = DraftChanges(markdown="changed")
    assert "table_settings" not in changes.model_dump(exclude_unset=True)
    full_changes = DraftChanges(markdown="changed", table_settings=settings)
    assert full_changes.model_dump(exclude_unset=True)["table_settings"] == settings
    with pytest.raises(ValidationError):
        DraftInput(**base, table_settings=[{"fills": [[9]]}])


def test_same_publish_content_compares_table_settings():
    data = DraftInput(
        title="Title", author_name="Author", markdown="| A |\n| --- |",
        table_settings=[{"fills": [[1]]}],
    )
    article = Article(
        title=data.title, author_name=data.author_name, markdown=data.markdown,
        code_settings=[], table_settings=data.model_dump()["table_settings"],
    )
    assert same_publish_content(article, data) is True
    article.table_settings = [{"fills": [[2]]}]
    assert same_publish_content(article, data) is False


def test_published_tables_render_alignment_fills_and_inline_markdown():
    markdown = (
        "| Element | Example | Value |\n"
        "| :--- | :---: | ---: |\n"
        "| **Bold** | *Italic* | 128.50 |\n"
        "| `code` | ~~old~~ | [link](https://example.test/) |\n"
        "| Escaped \\| pipe | ![Logo](/media/images/a.png) | <https://auto.example.test/> |\n"
        "|  |  |  |\n"
    )
    html = render_markdown(
        markdown, highlight_code=True,
        table_settings=[{"fills": [[0, 4, 0], [5, 0, 3], [0, 2, 0], [1, 0, 6]]}],
    )
    assert html.count('<div class="table-scroll" tabindex="0" role="region" aria-label="Table"><table>') == 1
    assert '<th data-align="left">Element</th>' in html
    assert '<th data-align="center" data-fill="4">Example</th>' in html
    assert '<th data-align="right">Value</th>' in html
    assert '<td data-align="left" data-fill="5"><strong>Bold</strong></td>' in html
    assert '<td data-align="center"><em>Italic</em></td>' in html
    assert '<td data-align="right" data-fill="3">128.50</td>' in html
    assert '<td data-align="left"><code>code</code></td>' in html
    assert '<td data-align="center" data-fill="2"><s>old</s></td>' in html
    assert 'href="https://example.test/" rel="noopener noreferrer"' in html
    assert '<td data-align="right" data-fill="6">' in html
    assert 'Escaped | pipe' in html
    assert '<img src="/media/images/a.png" alt="Logo"' in html
    assert 'href="https://auto.example.test/"' in html
    assert "fill" not in markdown and "data-fill" not in markdown


def test_published_tables_cover_header_only_one_column_multiple_and_nested_tables():
    markdown = (
        "| Only |\n"
        "| --- |\n"
        "\n"
        "> Quote\n"
        ">\n"
        "> | A | B |\n"
        "> | :--- | ---: |\n"
        "> | 1 | 2 |\n"
        "\n"
        "- Item\n"
        "\n"
        "  | C |\n"
        "  | --- |\n"
        "  | 3 |\n"
    )
    html = render_markdown(
        markdown, highlight_code=True,
        table_settings=[
            {"fills": [[5], [0]]},
            {"fills": [[1, 0], [0, 2]]},
            {"fills": [[4], [3]]},
        ],
    )
    assert html.count('<div class="table-scroll"') == 3
    assert '<th data-fill="5">Only</th>' in html
    assert '<blockquote>' in html and '<th data-align="left" data-fill="1">A</th>' in html
    assert '<th data-align="right">B</th>' in html
    assert '<td data-align="left">1</td>' in html
    assert '<td data-align="right" data-fill="2">2</td>' in html
    assert "<li>\n<p>Item</p>" in html
    assert '<th data-fill="4">C</th>' in html
    assert '<td data-fill="3">3</td>' in html


def test_published_tables_without_settings_remain_backwards_compatible_and_ignore_invalid_metadata():
    markdown = "| A | B |\n| --- | --- |\n| 1 | 2 |\n"
    legacy = render_markdown(markdown, highlight_code=True)
    assert legacy.count('<div class="table-scroll"') == 1
    assert "data-fill" not in legacy and "data-align" not in legacy
    assert legacy == render_markdown(markdown, highlight_code=True, table_settings=[])
    invalid = render_markdown(
        markdown, highlight_code=True,
        table_settings=[{"fills": [[7, True], ["5", -1]]}, {"fills": [[1]]}],
    )
    assert "data-fill" not in invalid
    assert "data-align" not in invalid
    assert "7" not in invalid.replace("100%", "")


def test_published_table_cells_render_only_controlled_attribute_free_breaks():
    markdown = (
        "| A | B |\n"
        "| :--- | ---: |\n"
        "| line1<br>line2 | **bold**<br>tail |\n"
        "| text<br/>next | <br onclick=\"alert(1)\"> |\n"
    )
    html = render_markdown(markdown, highlight_code=True, table_settings=[{"fills": [[0, 2], [3, 0], [0, 5]]}])
    assert '<td data-align="left" data-fill="3">line1<br>\nline2</td>' in html
    assert '<td data-align="right"><strong>bold</strong><br>\ntail</td>' in html
    assert '<td data-align="left">text<br>\nnext</td>' in html
    assert "<br onclick" not in html
    assert "&lt;br onclick=" in html
    assert "alert(1)" in html
    assert "&lt;br" in html and "<br>" in html
    assert "line1&lt;br" not in html
    # Raw HTML outside the single controlled tag stays disabled.
    raw = render_markdown("| A |\n| --- |\n| <b>x</b> |\n", highlight_code=True)
    assert "<b>x</b>" not in raw
    assert "&lt;b&gt;x&lt;/b&gt;" in raw


def test_published_tables_do_not_expose_editor_controls_or_unsafe_markup():
    markdown = (
        "| A | B |\n"
        "| --- | --- |\n"
        "| <script>alert(1)</script> | <img src=x onerror=alert(1)> |\n"
        "| [bad](javascript:alert(1)) | ![x](javascript:alert(1)) |\n"
    )
    html = render_markdown(markdown, highlight_code=True, table_settings=[{"fills": [[0, 1], [2, 0]]}])
    lowered = html.lower()
    for forbidden in (
        "table-toolbar", "floating-toolbar", "cell-selected", "data-selected",
        "contenteditable", "<script", "add-row", "add-col", "data-part", "dialog",
        'href="javascript:', 'src="javascript:', "<img src=x",
    ):
        assert forbidden not in lowered
    assert "&lt;script&gt;alert(1)&lt;/script&gt;" in html
    assert "&lt;img src=x onerror=alert(1)&gt;" in html
    assert 'data-fill="1"' in html and 'data-fill="2"' in html
