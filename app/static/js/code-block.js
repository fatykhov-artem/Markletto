(() => {
    const timers = new WeakMap();

    async function copyText(text) {
        if (navigator.clipboard && window.isSecureContext) {
            await navigator.clipboard.writeText(text);
            return;
        }
        const helper = document.createElement("textarea");
        helper.value = text;
        helper.setAttribute("readonly", "");
        helper.style.position = "fixed";
        helper.style.opacity = "0";
        document.body.append(helper);
        helper.select();
        const copied = document.execCommand("copy");
        helper.remove();
        if (!copied) throw new Error("copy failed");
    }

    document.addEventListener("click", async event => {
        const target = event.target instanceof Element ? event.target : null;
        if (!target) return;
        const copyButton = target.closest("[data-copy-code]");
        if (copyButton) {
            const block = copyButton.closest("[data-code-block]");
            const code = block?.querySelector(".code-viewport code");
            if (!block || !code) return;
            const label = copyButton.querySelector("[data-copy-label]");
            let message = "Copied";
            try {
                await copyText(code.textContent ?? "");
            } catch {
                message = "Copy failed";
            }
            if (label) label.textContent = message;
            clearTimeout(timers.get(copyButton));
            timers.set(copyButton, setTimeout(() => {
                if (label) label.textContent = "Copy";
            }, 1500));
            return;
        }
        const expandButton = target.closest("[data-expand-code]");
        if (expandButton) {
            const block = expandButton.closest("[data-code-block]");
            if (!block) return;
            const collapsed = block.dataset.collapsed !== "false";
            block.dataset.collapsed = String(!collapsed);
            expandButton.setAttribute("aria-expanded", String(collapsed));
            const label = expandButton.querySelector("[data-expand-label]");
            if (label) label.textContent = collapsed ? "Hide code" : "Show full code";
            const viewport = block.querySelector(".code-viewport");
            if (viewport) viewport.scrollTop = 0;
        }
    });
})();
