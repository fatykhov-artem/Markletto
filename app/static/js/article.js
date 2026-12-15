document.addEventListener("DOMContentLoaded", () => {
    const status = document.getElementById("copy-status");
    const content = document.getElementById("article-content");
    const link = document.getElementById("public-article-link");

    async function copy(value, success, failure) {
        try {
            await navigator.clipboard.writeText(value);
            status.textContent = success;
        } catch {
            status.textContent = failure;
        }
    }

    document.getElementById("copy-article-link").addEventListener("click", () =>
        copy(link.href, "Link copied.", "Clipboard unavailable. Use the Public link to copy it manually.")
    );

    for (const code of content?.querySelectorAll("pre > code") ?? []) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "rounded-full border px-3 py-1 text-sm";
        button.textContent = "Copy code";
        button.addEventListener("click", () =>
            copy(code.textContent, "Code copied.", "Clipboard unavailable. Select the code to copy it manually.")
        );
        code.parentElement.before(button);
    }
});
