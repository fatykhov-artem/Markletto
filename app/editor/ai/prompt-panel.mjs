// Non-modal UI; the caller owns the target and the request lifecycle.
export function mountPromptPanel(panel, {onSubmit, onClose}) {
    const page = panel.ownerDocument;
    const win = page.defaultView;
    const field = panel.querySelector("textarea");
    const form = panel.querySelector("form");
    const send = form.querySelector('[type="submit"]');
    const label = send.querySelector("span");
    const status = panel.querySelector("[data-prompt-status]");
    let anchor, ready = false, running = false;

    function place() {
        if (panel.hidden || !anchor) return;
        const {clientWidth: width, clientHeight: height} = page.documentElement;
        const {offsetWidth: w, offsetHeight: h} = panel;
        const below = anchor.bottom + 10;
        const above = anchor.top - h - 10;
        const flip = below + h > height - 12 && (above >= 12 || anchor.top > height - anchor.bottom);
        const center = (anchor.left + anchor.right) / 2;
        const x = Math.max(12, Math.min(center - w / 2, width - w - 12));
        const ideal = flip ? above : below;
        const y = Math.max(12, Math.min(ideal, height - h - 12));
        panel.style.left = `${x}px`;
        panel.style.top = `${y}px`;
        panel.style.setProperty("--pointer-left", `${Math.max(14, Math.min(center - x, w - 14))}px`);
        panel.dataset.arrow = y === ideal ? (flip ? "bottom" : "top") : "";
    }

    function update() {
        send.disabled = !ready || running || !field.value.trim();
        field.readOnly = running;
        label.textContent = running ? "Generating…" : "Generate";
        place();
    }

    form.addEventListener("submit", event => {
        event.preventDefault();
        if (!send.disabled) {
            // Keep focus inside the panel before disabling the submit button.
            if (page.activeElement === send) field.focus({preventScroll: true});
            onSubmit(field.value.trim());
        }
    });
    field.addEventListener("input", update);
    field.addEventListener("keydown", event => {
        if (event.key !== "Enter" || event.shiftKey || event.isComposing || event.keyCode === 229) return;
        event.preventDefault();
        if (!send.disabled) form.requestSubmit();
    });
    panel.querySelector("[data-close-prompt]").addEventListener("click", onClose);
    win.addEventListener("resize", place);
    if (win.ResizeObserver) new win.ResizeObserver(place).observe(panel);

    return {
        open(rect) {
            anchor = rect;
            field.value = "";
            status.textContent = "";
            panel.hidden = false;
            update();
            field.focus({preventScroll: true});
        },
        close() { panel.hidden = true; },
        move(rect) { anchor = rect; place(); },
        render(state) {
            ({ready, running} = state);
            if (status.textContent !== state.message) status.textContent = state.message;
            update();
        },
    };
}
