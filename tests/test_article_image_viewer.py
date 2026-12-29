from pathlib import Path


def test_published_article_loads_image_viewer_with_lucide_sprite():
    template = Path("app/templates/article.html").read_text(encoding="utf-8")
    for marker in (
        'class="image-viewer-icon-library"',
        '<symbol id="i-maximize-2" viewBox="0 0 24 24">',
        '<symbol id="i-x" viewBox="0 0 24 24">',
        'class="image-viewer" data-image-viewer role="dialog" aria-modal="true"',
        'data-viewer-image',
        'data-viewer-close',
        'aria-label="Close image preview"',
        '<use href="#i-x"></use>',
        "/js/image-viewer.js",
        " hidden>",
    ):
        assert marker in template
    assert template.count("<script ") == 2

    editor = Path("app/templates/index.html").read_text(encoding="utf-8")
    assert "image-viewer" not in editor
    assert "i-maximize-2" not in editor


def test_image_viewer_script_and_styles_cover_desktop_reading_mode():
    script = Path("app/static/js/image-viewer.js").read_text(encoding="utf-8")
    for marker in (
        'max-width: 768px',
        'image-actions',
        'article-image-frame',
        'icon-button',
        'data-image-enlarge',
        'Enlarge image',
        'aria-label',
        '#i-maximize-2',
        'imageViewerOpen',
        'Escape',
        'Tab',
        'scrollX',
        'scrollY',
        'scrollTo',
        'focus',
        'preventScroll',
        'currentSrc',
        'alt',
        'naturalWidth',
        'naturalHeight',
        'clientWidth',
        'clientHeight',
        'addEventListener("resize"',
    ):
        assert marker in script, marker
    assert "innerHTML" not in script

    css = Path("app/static/css/design-system.css").read_text(encoding="utf-8")
    for marker in (
        ".mk-ui .image-block .image-actions,\n.mk-ui .article-image-frame .image-actions,\n.mk-ui .image-viewer .image-actions {",
        ".mk-ui .image-block .icon-button,\n.mk-ui .article-image-frame .icon-button,\n.mk-ui .image-viewer .icon-button {",
        ".published-article .article-body .article-image-frame .image-actions {\n  opacity: 0;\n  visibility: visible;\n  pointer-events: none;\n}",
        ".published-article .article-body .article-image-frame:hover .image-actions,\n"
        ".published-article .article-body .article-image-frame:focus-within .image-actions {",
        "background: rgb(0 0 0 / .82);",
        "max-height: calc(100dvh - 48px);",
        "object-fit: contain;",
        'html[data-image-viewer-open="true"] {\n  overflow: hidden !important;\n  scrollbar-gutter: auto;',
        'html[data-image-viewer-open="true"] body {\n  overflow: hidden !important;',
        ".published-article .article-body .article-image-frame .image-actions { display: none !important; }",
        ".mk-ui .image-viewer { display: none !important; }",
    ):
        assert marker in css, marker
