(() => {
    const root = document.body;
    const key = "markletto.editor.theme";
    try {
        const saved = localStorage.getItem(key);
        if (saved === "dark" || saved === "light") root.dataset.theme = saved;
    } catch {
        // The configured default remains usable when storage is unavailable.
    }

    document.addEventListener("DOMContentLoaded", () => {
        const button = document.getElementById("editor-theme");
        const icon = typeof button?.querySelector === "function" ? button.querySelector("#theme-icon") : null;
        const syncButton = () => {
            const light = root.dataset.theme === "light";
            const label = light ? "Dark theme" : "Light theme";
            button.setAttribute("aria-pressed", String(light));
            button.setAttribute("aria-label", label);
            button.setAttribute("title", label);
            icon?.setAttribute("href", light ? "#i-sun" : "#i-moon");
        };
        syncButton();
        button.addEventListener("click", () => {
            const theme = root.dataset.theme === "light" ? "dark" : "light";
            root.dataset.theme = theme;
            syncButton();
            try {
                localStorage.setItem(key, theme);
            } catch {
                // Still switch for this page, even if persistence is unavailable.
            }
        });
    });
})();
