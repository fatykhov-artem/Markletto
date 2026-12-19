from app.markdown import image_urls, markdown_description, render_markdown


def test_standalone_image_renders_figure_with_caption_from_title():
    html = render_markdown(
        '![Mountain lake](/media/images/example.png "A quiet moment by the mountain lake.")',
        highlight_code=True,
    )
    assert '<figure class="image-block">' in html
    assert '<img src="/media/images/example.png" alt="Mountain lake">' in html
    assert "<figcaption>A quiet moment by the mountain lake.</figcaption>" in html
    assert "</figure>" in html
    assert 'title="A quiet moment' not in html


def test_standalone_image_without_caption_has_no_empty_figcaption():
    html = render_markdown("![Photo](https://example.test/a.png)")
    assert '<figure class="image-block">' in html
    assert 'alt="Photo"' in html
    assert "figcaption" not in html
    preview = render_markdown("![Photo](https://example.test/a.png)")
    assert preview == html


def test_multiline_caption_and_escaped_markup_render_safely():
    source = '![Alt](/a.png "Line 1&#10;<script>alert(1)</script>")'
    html = render_markdown(source, highlight_code=True)
    assert "<figcaption>Line 1<br>\n&lt;script&gt;alert(1)&lt;/script&gt;</figcaption>" in html
    assert "<script" not in html


def test_inline_images_keep_previous_markdown_rendering_and_title_tooltip():
    source = 'Text ![Alt](/a.png "Inline title") and more'
    for highlight in (False, True):
        html = render_markdown(source, highlight_code=highlight)
        assert "<figure" not in html
        assert html.strip() == '<p>Text <img src="/a.png" alt="Alt" title="Inline title"> and more</p>'
    assert list(image_urls('![Alt](/a.png "Caption")\n\nText ![B](/b.png)')) == [
        "/a.png", "/b.png",
    ]
    assert markdown_description('![Alt](/a.png "Caption")') == ""


def test_unsafe_image_remains_text_and_no_raw_html_is_introduced():
    html = render_markdown('![unsafe](javascript:alert(1) "Caption")\n\n<script>x</script>')
    assert "figure" not in html and "<img" not in html and "<script" not in html
