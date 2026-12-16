import {Fragment} from "prosemirror-model";
import {TextSelection} from "prosemirror-state";
import {dispatchBlockChange} from "./blocks.mjs";
import {markdownIt, parseMarkdown, safeLink, serializeMarkdown} from "./markdown.mjs";

const formats = new Set(["strong", "em", "strike", "link", "code"]);

function selectedText(state) {
    const {selection} = state;
    const parts = [];
    if (!(selection instanceof TextSelection) || selection.empty) return parts;
    const {from, to} = selection;
    state.doc.nodesBetween(from, to, (node, at, parent) => {
        if (node.isAtom && !node.isText) return false;
        if (node.isText && !parent.type.spec.code) {
            parts.push({node, from: Math.max(from, at), to: Math.min(to, at + node.nodeSize)});
        }
    });
    return parts;
}

function hasFormat(parts, mark) {
    return parts.length > 0 && parts.every(({node}) => mark.isInSet(node.marks));
}

function canonicalInline(block) {
    const parts = [];
    block.forEach(node => {
        if (!node.isText) {
            parts.push(node);
            return;
        }
        const marks = node.marks.filter(mark => mark.type.name !== "literal");
        for (const piece of node.text.match(/\s+|\S+/gu)) {
            // CommonMark can place whitespace outside emphasis without changing
            // the text or the marks on any visible characters.
            parts.push(node.type.schema.text(piece, /\S/u.test(piece) ? marks : []));
        }
    });
    return Fragment.fromArray(parts);
}

function canPersist(tr, parts) {
    const positions = new Set(parts.map(({from}) => tr.doc.resolve(from).before()));
    for (const at of positions) {
        const block = tr.doc.nodeAt(at);
        const root = tr.doc.type.create(null, block);
        const reopened = parseMarkdown(serializeMarkdown(root));
        if (reopened.childCount !== 1 || reopened.firstChild.type !== block.type ||
            !canonicalInline(reopened.firstChild).eq(canonicalInline(block))) return false;
    }
    return true;
}

export function activeFormat(state, kind) {
    return formats.has(kind) && hasFormat(selectedText(state), state.schema.marks[kind]);
}

export function applyFormat(state, kind, url) {
    if (!formats.has(kind)) return null;
    const parts = selectedText(state);
    if (!parts.length) return null;
    const type = state.schema.marks[kind];
    let mark;
    if (kind === "link" && url !== "") {
        const href = safeLink(url);
        if (!href || href.startsWith("//")) return null;
        const normalized = markdownIt.normalizeLink(href);
        if (!safeLink(normalized) || !markdownIt.validateLink(normalized)) return null;
        mark = type.create({href: normalized});
    } else if (kind !== "link" && !hasFormat(parts, type)) {
        mark = type.create();
    }
    const tr = state.tr;
    for (const {from, to} of parts) {
        if (mark) tr.addMark(from, to, mark);
        else tr.removeMark(from, to, type);
    }
    return tr.docChanged && canPersist(tr, parts) ? tr : null;
}

export function mountFormatting(view, toolbar, promptPanel) {
    const page = toolbar.ownerDocument;
    const win = page.defaultView;
    const buttons = [...toolbar.querySelectorAll("[data-mark]")];
    const linkButton = toolbar.querySelector('[data-mark="link"]');
    const linkEditor = toolbar.querySelector("[data-link-editor]");
    const input = linkEditor.querySelector("input");
    const removeLink = linkEditor.querySelector("[data-remove-link]");
    const feedback = toolbar.querySelector("[data-format-status]");
    let dismissed = null;
    let selecting = false;
    let linkTarget = null;
    let previousSelection = null;

    function place() {
        const {from, to} = view.state.selection;
        const start = view.coordsAtPos(from, 1);
        const end = view.coordsAtPos(to, -1);
        const {clientWidth: width, clientHeight: height} = page.documentElement;
        if (end.bottom < 0 || start.top > height) {
            if (!linkTarget) toolbar.hidden = true;
            return;
        }
        const x = (start.left + end.left) / 2 - toolbar.offsetWidth / 2;
        const above = start.top - toolbar.offsetHeight - 8;
        const y = above >= 8 ? above : Math.min(start.bottom + 8, end.bottom + 8);
        toolbar.style.left = `${Math.max(8, Math.min(x, width - toolbar.offsetWidth - 8))}px`;
        toolbar.style.top = `${Math.max(8, Math.min(y, height - toolbar.offsetHeight - 8))}px`;
    }

    function closeLink() {
        linkTarget = null;
        linkEditor.hidden = true;
        linkButton.setAttribute("aria-expanded", "false");
        input.removeAttribute("aria-invalid");
    }

    function update(tr) {
        const {doc, selection} = view.state;
        if (linkTarget) {
            const target = tr?.docChanged && doc === tr.doc ? linkTarget.selection.map(doc, tr.mapping) :
                linkTarget.selection;
            if (!target.eq(selection) || (linkTarget.doc !== doc &&
                (!tr?.docChanged || !target.content().eq(linkTarget.content)))) {
                const restore = linkEditor.contains(page.activeElement);
                closeLink();
                if (restore) view.focus();
            } else {
                linkTarget.selection = target;
                linkTarget.doc = doc;
            }
        }
        if (dismissed && !dismissed.eq(selection)) {
            dismissed = null;
        }
        if (previousSelection && !previousSelection.eq(selection)) feedback.textContent = "";
        previousSelection = selection;
        const parts = selectedText(view.state);
        const ownsFocus = toolbar.contains(page.activeElement) || promptPanel?.contains(page.activeElement);
        toolbar.hidden = selecting || !parts.length || (!view.hasFocus() && !ownsFocus) || !!dismissed;
        if (toolbar.hidden) {
            closeLink();
            return;
        }
        for (const button of buttons) {
            button.setAttribute("aria-pressed", String(hasFormat(parts, view.state.schema.marks[button.dataset.mark])));
        }
        place();
    }

    function dismiss(restore) {
        dismissed = view.state.selection;
        feedback.textContent = "";
        closeLink();
        toolbar.hidden = true;
        if (restore) view.focus();
    }

    function commitLink(value) {
        if (!linkTarget) return;
        const tr = applyFormat(view.state, "link", value);
        if (!tr && value !== "" && value !== linkTarget.href) {
            input.setAttribute("aria-invalid", "true");
            input.focus();
            return;
        }
        closeLink();
        view.focus();
        dispatchBlockChange(view, tr);
        update();
    }

    toolbar.addEventListener("mousedown", event => {
        if (event.target.closest("button")) event.preventDefault();
    });
    toolbar.addEventListener("click", event => {
        const kind = event.target.closest("[data-mark]")?.dataset.mark;
        if (!kind || toolbar.hidden) return;
        if (kind === "link") {
            if (linkTarget) {
                closeLink();
                view.focus();
                update();
                return;
            }
            const {doc, selection, schema} = view.state;
            const parts = selectedText(view.state);
            const links = parts.map(({node}) => schema.marks.link.isInSet(node.marks)?.attrs.href);
            const href = links.every(url => url === links[0]) ? links[0] || "" : "";
            linkTarget = {doc, selection, href, content: selection.content()};
            input.value = href;
            removeLink.hidden = !links.some(Boolean);
            linkEditor.hidden = false;
            linkButton.setAttribute("aria-expanded", "true");
            input.focus({preventScroll: true});
            input.select();
            update();
        } else {
            closeLink();
            view.focus();
            const tr = applyFormat(view.state, kind);
            feedback.textContent = tr ? "" : "Markdown cannot preserve this formatting. Try a different selection.";
            dispatchBlockChange(view, tr);
            update();
        }
    });
    linkEditor.querySelector("[data-apply-link]").addEventListener("click", () => {
        if (!input.value.trim()) {
            input.setAttribute("aria-invalid", "true");
            input.focus();
        } else commitLink(input.value.trim());
    });
    removeLink.addEventListener("click", () => commitLink(""));
    input.addEventListener("input", () => input.removeAttribute("aria-invalid"));
    input.addEventListener("keydown", event => {
        if (event.key !== "Enter") return;
        event.preventDefault();
        linkEditor.querySelector("[data-apply-link]").click();
    });
    page.addEventListener("pointerdown", event => {
        if (toolbar.contains(event.target) || promptPanel?.contains(event.target)) return;
        if (!toolbar.hidden) dismiss(false);
        selecting = view.dom.contains(event.target);
        if (selecting) {
            dismissed = null;
            toolbar.hidden = true;
        }
    }, true);
    for (const kind of ["pointerup", "pointercancel"]) {
        page.addEventListener(kind, () => {
            if (selecting) {
                selecting = false;
                requestAnimationFrame(update);
            }
        }, true);
    }
    page.addEventListener("keydown", event => {
        if (event.defaultPrevented || event.key !== "Escape" || toolbar.hidden ||
            (promptPanel && !promptPanel.hidden)) return;
        event.preventDefault();
        event.stopPropagation();
        dismiss(true);
    }, true);
    page.addEventListener("focusin", update);
    view.dom.addEventListener("focusout", () => queueMicrotask(update));
    toolbar.addEventListener("focusout", () => queueMicrotask(update));
    promptPanel?.addEventListener("focusout", () => queueMicrotask(update));
    win.addEventListener("resize", update);
    win.addEventListener("scroll", update, {passive: true});
    return update;
}
