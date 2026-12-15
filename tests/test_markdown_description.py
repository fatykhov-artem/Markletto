from app.markdown import markdown_description


def test_description_extracts_plain_text_without_link_targets_or_html_blocks():
    source = (
        "# Heading\n\nA **bold** phrase with `inline()` and [a link](https://example.test/).\n\n"
        "<div>Ignored markup</div>\n\n![Photo](https://example.test/photo.png)\n\n"
        "> A quote   with spaced text.\n"
    )
    assert markdown_description(source) == (
        "Heading A bold phrase with inline() and a link. A quote with spaced text."
    )


def test_description_is_bounded_and_empty_for_an_image_only_article():
    result = markdown_description("**Начало** " + "слово " * 50)
    assert result.startswith("Начало слово")
    assert result.endswith("…")
    assert len(result) <= 160
    assert markdown_description("![Image](https://example.test/a.png)") == ""
