(() => {
    const MOBILE_QUERY = "(max-width: 768px), (max-width: 1024px) and (max-height: 480px) and (orientation: landscape)";
    const SVG_NS = "http://www.w3.org/2000/svg";

    function createIcon(href) {
        const svg = document.createElementNS(SVG_NS, "svg");
        svg.setAttribute("aria-hidden", "true");
        svg.setAttribute("focusable", "false");
        const use = document.createElementNS(SVG_NS, "use");
        use.setAttribute("href", href);
        svg.append(use);
        return svg;
    }

    function createEnlargeButton() {
        const actions = document.createElement("span");
        actions.className = "image-actions";
        const button = document.createElement("button");
        button.type = "button";
        button.className = "icon-button";
        button.dataset.imageEnlarge = "";
        button.setAttribute("aria-label", "Enlarge image");
        button.title = "Enlarge image";
        button.append(createIcon("#i-maximize-2"));
        actions.append(button);
        return actions;
    }

    function enhanceImage(image) {
        if (!image.getAttribute("src") || image.closest(".article-image-frame")) return;
        const frame = document.createElement("span");
        frame.className = "article-image-frame";
        image.parentNode.insertBefore(frame, image);
        frame.append(image, createEnlargeButton());
    }

    function init() {
        const article = document.getElementById("article-content");
        const viewer = document.querySelector("[data-image-viewer]");
        if (!article || !viewer || article.dataset.imageViewerReady === "true") return;

        const viewerImage = viewer.querySelector("[data-viewer-image]");
        const closeButton = viewer.querySelector("[data-viewer-close]");
        if (!viewerImage || !closeButton) return;

        article.dataset.imageViewerReady = "true";
        const root = document.documentElement;
        const media = typeof window.matchMedia === "function" ? window.matchMedia(MOBILE_QUERY) : null;
        const isMobile = () => Boolean(media && media.matches);
        let trigger = null;
        let scrollPosition = null;

        for (const image of article.querySelectorAll("img")) enhanceImage(image);

        function fitViewerImage() {
            if (viewer.hidden || !viewerImage.naturalWidth || !viewerImage.naturalHeight) return;
            const availableWidth = viewer.clientWidth - 48;
            const availableHeight = viewer.clientHeight - 48;
            if (availableWidth <= 0 || availableHeight <= 0) return;
            const scale = Math.min(
                availableWidth / viewerImage.naturalWidth,
                availableHeight / viewerImage.naturalHeight,
            );
            viewerImage.width = Math.max(1, Math.round(viewerImage.naturalWidth * scale));
            viewerImage.height = Math.max(1, Math.round(viewerImage.naturalHeight * scale));
        }

        viewerImage.addEventListener("load", fitViewerImage);
        if (typeof window.addEventListener === "function") {
            window.addEventListener("resize", fitViewerImage);
        }

        function onKeyDown(event) {
            if (event.key === "Escape") {
                event.preventDefault();
                closeViewer();
                return;
            }
            if (event.key === "Tab") {
                event.preventDefault();
                closeButton.focus({preventScroll: true});
            }
        }

        function closeViewer() {
            if (viewer.hidden) return;
            viewer.hidden = true;
            delete root.dataset.imageViewerOpen;
            document.removeEventListener("keydown", onKeyDown);
            if (trigger && trigger.isConnected !== false && typeof trigger.focus === "function") {
                trigger.focus({preventScroll: true});
            }
            if (scrollPosition && (window.scrollX !== scrollPosition.x || window.scrollY !== scrollPosition.y)) {
                window.scrollTo(scrollPosition.x, scrollPosition.y);
            }
            trigger = null;
            scrollPosition = null;
        }

        function openViewer(image, sourceTrigger) {
            if (isMobile()) return;
            trigger = sourceTrigger || document.activeElement;
            scrollPosition = {x: window.scrollX, y: window.scrollY};
            viewerImage.removeAttribute("width");
            viewerImage.removeAttribute("height");
            viewerImage.src = image.currentSrc || image.src || image.getAttribute("src") || "";
            viewerImage.alt = image.alt || "";
            viewer.hidden = false;
            root.dataset.imageViewerOpen = "true";
            document.addEventListener("keydown", onKeyDown);
            fitViewerImage();
            closeButton.focus({preventScroll: true});
        }

        article.addEventListener("click", event => {
            const target = event.target;
            const button = target && typeof target.closest === "function"
                ? target.closest("[data-image-enlarge]")
                : null;
            if (!button || !article.contains(button)) return;
            event.preventDefault();
            event.stopPropagation();
            const frame = button.closest(".article-image-frame");
            const image = frame ? frame.querySelector("img") : null;
            if (image) openViewer(image, button);
        });

        viewer.addEventListener("click", event => {
            if (event.target === viewer) closeViewer();
        });

        closeButton.addEventListener("click", event => {
            event.preventDefault();
            closeViewer();
        });

        if (media) {
            const onMediaChange = () => {
                if (media.matches) closeViewer();
            };
            if (typeof media.addEventListener === "function") media.addEventListener("change", onMediaChange);
            else if (typeof media.addListener === "function") media.addListener(onMediaChange);
        }
    }

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", init, {once: true});
    } else {
        init();
    }
})();
