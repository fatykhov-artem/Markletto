import {Fragment} from "prosemirror-model";
import {TextSelection} from "prosemirror-state";
import {dispatchBlockChange} from "./blocks.mjs";
import {markdownIt, markdownPreservesDocument, parseMarkdown, safeLink, serializeMarkdown} from "./markdown.mjs";
import {isMobileView, trapFocus} from "./mobile.mjs";

const formats = new Set(["strong", "em", "strike", "underline", "link", "code"]);
const blockStyles = new Map([
    ["paragraph", null], ["h1", 1], ["h2", 2], ["h3", 3], ["h4", 4],
]);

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

function blockStyleSelection(state) {
    const {from, to, empty} = state.selection;
    const {doc} = state;
    const {paragraph, heading, code_block} = state.schema.nodes;
    const blocks = [];
    let blocked = false;
    const serviceTail = (node, parent, index) => parent === doc && index === doc.childCount - 1 &&
        node.type === paragraph && node.childCount === 0;
    if (empty) {
        const $from = state.selection.$from;
        const node = $from.parent;
        if (node.type === code_block) return {blocks, blocked: true};
        if (node.type === paragraph || node.type === heading) {
            const depth = $from.depth;
            const parent = $from.node(depth - 1);
            const index = $from.index(depth - 1);
            if (!serviceTail(node, parent, index)) {
                blocks.push({at: $from.before(depth), node, parent, index});
            }
        }
        return {blocks, blocked};
    }
    function visit(node, nodePos, parent, index) {
        const nodeEnd = nodePos + node.nodeSize;
        if (!(from < nodeEnd && to > nodePos)) return;
        if (node.type === code_block) {
            blocked = true;
            return;
        }
        if (node.type === paragraph || node.type === heading) {
            if (!serviceTail(node, parent, index)) blocks.push({at: nodePos, node, parent, index});
            return;
        }
        node.forEach((child, offset, childIndex) => {
            visit(child, nodePos + 1 + offset, node, childIndex);
        });
    }
    doc.forEach((node, offset, index) => visit(node, offset, doc, index));
    return {blocks, blocked};
}

function blockStyleTarget(state, style) {
    if (!blockStyles.has(style)) return null;
    const level = blockStyles.get(style);
    return {
        type: level === null ? state.schema.nodes.paragraph : state.schema.nodes.heading,
        attrs: level === null ? null : {level},
    };
}

function isTargetBlock(node, target) {
    return node.type === target.type && (target.attrs === null || node.attrs.level === target.attrs.level);
}

export function selectionMatchesBlockStyle(state, style) {
    const target = blockStyleTarget(state, style);
    if (!target) return false;
    const {blocks, blocked} = blockStyleSelection(state);
    return !blocked && blocks.length > 0 && blocks.every(({node}) => isTargetBlock(node, target));
}

export function activeBlockStyle(state) {
    const node = blockStyleSelection(state).blocks[0]?.node;
    if (node?.type === state.schema.nodes.heading) {
        const level = node.attrs.level;
        return level >= 1 && level <= 6 ? `h${level}` : "paragraph";
    }
    return "paragraph";
}

export function applyBlockStyle(state, style) {
    const target = blockStyleTarget(state, style);
    if (!target) return null;
    const {blocks, blocked} = blockStyleSelection(state);
    if (blocked || !blocks.length) return null;
    const tr = state.tr;
    let changed = false;
    for (const {at, node, parent, index} of blocks) {
        if (isTargetBlock(node, target)) continue;
        if (!parent.canReplaceWith(index, index + 1, target.type)) return null;
        tr.setNodeMarkup(at, target.type, target.attrs);
        changed = true;
    }
    return changed && markdownPreservesDocument(tr.doc) ? tr : null;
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
    const cancelLink = linkEditor.querySelector("[data-cancel-link]");
    const linkHome = linkEditor.parentNode;
    const linkNext = linkEditor.nextSibling;
    const promptBackdrop = page.querySelector("[data-prompt-backdrop]");
    const formLayer = page.getElementById("draft-editor");
    const feedback = toolbar.querySelector("[data-format-status]");
    const typeTrigger = toolbar.querySelector(".type-trigger");
    const typeLabel = toolbar.querySelector("[data-type-label]");
    const typeIcon = toolbar.querySelector("[data-type-icon]");
    const typeMenu = toolbar.querySelector(".type-menu");
    const typeOptions = [...(typeMenu?.querySelectorAll("[data-block-style]") || [])];
    const mobile = () => isMobileView(win);
    let dismissed = null;
    let selecting = false;
    let linkTarget = null;
    let previousSelection = null;
    let mobileBackdrop = null;
    let typeMenuOpen = false;
    let keyboardTypeOpen = false;

    function place() {
        if (mobile()) {
            toolbar.style.removeProperty("left");
            toolbar.style.removeProperty("top");
            if (typeMenuOpen) placeTypeMenu();
            return;
        }
        const {from, to} = view.state.selection;
        const start = view.coordsAtPos(from, 1);
        const end = view.coordsAtPos(to, -1);
        const {clientWidth: width, clientHeight: height} = page.documentElement;
        if (end.bottom < 0 || start.top > height) {
            if (!linkTarget) {
                closeTypeMenu();
                toolbar.hidden = true;
            }
            return;
        }
        const x = (start.left + end.left) / 2 - toolbar.offsetWidth / 2;
        const above = start.top - toolbar.offsetHeight - 8;
        const y = above >= 8 ? above : Math.min(start.bottom + 8, end.bottom + 8);
        toolbar.style.left = `${Math.max(8, Math.min(x, width - toolbar.offsetWidth - 8))}px`;
        toolbar.style.top = `${Math.max(8, Math.min(y, height - toolbar.offsetHeight - 8))}px`;
        if (typeMenuOpen) placeTypeMenu();
    }

    function syncBlockType() {
        const style = activeBlockStyle(view.state);
        const option = typeOptions.find(item => item.dataset.blockStyle === style);
        if (option) {
            if (typeLabel) typeLabel.textContent = option.dataset.label;
            if (typeIcon) typeIcon.setAttribute("href", `#${option.dataset.icon}`);
        } else if (/^h[1-6]$/u.test(style)) {
            if (typeLabel) typeLabel.textContent = `Heading ${style.slice(1)}`;
            if (typeIcon) typeIcon.setAttribute("href", "#i-heading-4");
        }
        for (const item of typeOptions) {
            item.setAttribute("aria-checked", String(item.dataset.blockStyle === style));
        }
    }

    function placeTypeMenu() {
        if (!typeMenuOpen || !typeMenu || !typeTrigger) return;
        typeMenu.style.removeProperty("left");
        typeMenu.style.removeProperty("max-width");
        typeMenu.style.removeProperty("max-height");
        typeMenu.removeAttribute("data-placement");
        typeMenu.removeAttribute("data-align");
        const visual = win.visualViewport;
        const viewport = {
            left: visual?.offsetLeft ?? 0,
            top: visual?.offsetTop ?? 0,
            width: visual?.width ?? page.documentElement.clientWidth,
            height: visual?.height ?? page.documentElement.clientHeight,
        };
        const margin = 8;
        const gap = 10;
        typeMenu.style.maxWidth = `${Math.max(0, viewport.width - 2 * margin)}px`;
        const trigger = typeTrigger.getBoundingClientRect();
        const width = Math.min(typeMenu.offsetWidth || 188, Math.max(0, viewport.width - 2 * margin));
        const naturalHeight = typeMenu.scrollHeight;
        const spaceBelow = Math.max(0, viewport.top + viewport.height - margin - (trigger.bottom + gap));
        const spaceAbove = Math.max(0, trigger.top - gap - (viewport.top + margin));
        const placeTop = spaceAbove >= naturalHeight || spaceAbove > spaceBelow;
        if (placeTop) typeMenu.dataset.placement = "top";
        typeMenu.style.maxHeight = `${Math.max(0, Math.floor(placeTop ? spaceAbove : spaceBelow))}px`;
        const leftLimit = viewport.left + margin;
        const rightLimit = viewport.left + viewport.width - margin;
        if (trigger.left + width > rightLimit) {
            if (trigger.right - width >= leftLimit) {
                typeMenu.dataset.align = "right";
            } else {
                typeMenu.style.left = `${Math.max(leftLimit, rightLimit - width) - trigger.left}px`;
            }
        }
    }

    function closeTypeMenu(restoreFocus = false) {
        if (!typeMenu) return;
        typeMenuOpen = false;
        typeMenu.hidden = true;
        typeMenu.removeAttribute("data-placement");
        typeMenu.removeAttribute("data-align");
        typeMenu.style.removeProperty("left");
        typeMenu.style.removeProperty("max-width");
        typeMenu.style.removeProperty("max-height");
        typeTrigger?.setAttribute("aria-expanded", "false");
        if (restoreFocus) typeTrigger?.focus({preventScroll: true});
    }

    function openTypeMenu(focusCurrent = false) {
        if (!typeMenu || !typeTrigger) return;
        closeLink();
        typeMenu.hidden = false;
        typeMenuOpen = true;
        typeTrigger.setAttribute("aria-expanded", "true");
        placeTypeMenu();
        if (focusCurrent) {
            const current = typeOptions.find(item => item.getAttribute("aria-checked") === "true") || typeOptions[0];
            current?.focus({preventScroll: true});
        }
    }

    function closeLink() {
        linkTarget = null;
        linkEditor.hidden = true;
        linkButton.setAttribute("aria-expanded", "false");
        input.removeAttribute("aria-invalid");
        if (linkEditor.dataset.mobileModal === "true") {
            delete linkEditor.dataset.mobileModal;
            linkEditor.removeAttribute("role");
            linkEditor.removeAttribute("aria-modal");
            linkEditor.removeAttribute("aria-label");
            if (linkHome) {
                linkHome.insertBefore(linkEditor, linkNext?.parentNode === linkHome ? linkNext : null);
            }
            mobileBackdrop?.remove();
            mobileBackdrop = null;
            if (formLayer) formLayer.inert = false;
        }
        toolbar.removeAttribute("data-link-open");
    }

    function openLinkModal() {
        if (!mobile()) return;
        linkEditor.dataset.mobileModal = "true";
        linkEditor.setAttribute("role", "dialog");
        linkEditor.setAttribute("aria-modal", "true");
        linkEditor.setAttribute("aria-label", "Link");
        mobileBackdrop = page.createElement("div");
        mobileBackdrop.className = "editor-modal-backdrop";
        const stopScroll = event => event.preventDefault();
        mobileBackdrop.addEventListener("wheel", stopScroll, {passive: false});
        mobileBackdrop.addEventListener("touchmove", stopScroll, {passive: false});
        page.body.append(linkEditor, mobileBackdrop);
        toolbar.setAttribute("data-link-open", "true");
        if (formLayer) formLayer.inert = true;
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
        const active = page.activeElement;
        const ownsFocus = toolbar.contains(active) || promptPanel?.contains(active) || linkEditor.contains(active);
        const outsideField = active && !view.dom.contains(active) && !ownsFocus &&
            active.matches?.("input, textarea, select");
        const mobileVisible = mobile() && !outsideField && !page.querySelector("dialog[open]");
        toolbar.hidden = selecting || !parts.length || (!view.hasFocus() && !ownsFocus && !mobileVisible) || !!dismissed;
        if (toolbar.hidden) {
            closeTypeMenu();
            closeLink();
            return;
        }
        syncBlockType();
        for (const button of buttons) {
            button.setAttribute("aria-pressed", String(hasFormat(parts, view.state.schema.marks[button.dataset.mark])));
        }
        place();
    }

    function dismiss(restore) {
        dismissed = view.state.selection;
        feedback.textContent = "";
        closeTypeMenu();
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
    typeTrigger?.addEventListener("keydown", event => {
        if (event.key === "Enter" || event.key === " ") keyboardTypeOpen = true;
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            openTypeMenu(true);
        }
    });
    typeTrigger?.addEventListener("blur", () => { keyboardTypeOpen = false; });
    typeMenu?.addEventListener("keydown", event => {
        if (!typeMenuOpen || !["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
        event.preventDefault();
        const index = typeOptions.indexOf(page.activeElement);
        let next = index;
        if (event.key === "ArrowDown") next = (index + 1 + typeOptions.length) % typeOptions.length;
        else if (event.key === "ArrowUp") next = (index - 1 + typeOptions.length) % typeOptions.length;
        else if (event.key === "Home") next = 0;
        else if (event.key === "End") next = typeOptions.length - 1;
        typeOptions[next]?.focus({preventScroll: true});
    });
    toolbar.addEventListener("click", event => {
        if (toolbar.hidden) return;
        if (event.target.closest(".type-trigger")) {
            const fromKeyboard = keyboardTypeOpen || event.detail === 0;
            keyboardTypeOpen = false;
            if (typeMenuOpen) closeTypeMenu();
            else openTypeMenu(fromKeyboard);
            return;
        }
        const styleChoice = event.target.closest("[data-block-style]");
        if (styleChoice) {
            const style = styleChoice.dataset.blockStyle;
            closeTypeMenu();
            view.focus();
            const tr = applyBlockStyle(view.state, style);
            const unchanged = !tr && selectionMatchesBlockStyle(view.state, style);
            feedback.textContent = tr || unchanged ? "" : "This block type cannot be applied here.";
            dispatchBlockChange(view, tr);
            update();
            return;
        }
        closeTypeMenu();
        const kind = event.target.closest("[data-mark]")?.dataset.mark;
        if (!kind) return;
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
            openLinkModal();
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
    cancelLink?.addEventListener("click", () => {
        closeLink();
        view.focus();
        update();
    });
    input.addEventListener("input", () => input.removeAttribute("aria-invalid"));
    input.addEventListener("keydown", event => {
        if (event.key !== "Enter") return;
        event.preventDefault();
        linkEditor.querySelector("[data-apply-link]").click();
    });
    linkEditor.addEventListener("keydown", event => {
        if (linkEditor.dataset.mobileModal === "true") trapFocus(linkEditor, event);
    });
    page.addEventListener("pointerdown", event => {
        if (toolbar.contains(event.target)) return;
        if (promptPanel?.contains(event.target) || linkEditor.contains(event.target) ||
            event.target === promptBackdrop) {
            closeTypeMenu();
            return;
        }
        if (event.target === mobileBackdrop) {
            event.preventDefault();
            closeLink();
            view.focus();
            update();
            return;
        }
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
        if (event.defaultPrevented || event.key !== "Escape") return;
        if (typeMenuOpen) {
            event.preventDefault();
            event.stopPropagation();
            const restore = typeMenu.contains(page.activeElement) || typeTrigger === page.activeElement;
            closeTypeMenu(restore);
            update();
            return;
        }
        if (linkTarget && linkEditor.dataset.mobileModal === "true") {
            event.preventDefault();
            event.stopPropagation();
            closeLink();
            view.focus();
            update();
            return;
        }
        if (toolbar.hidden || (promptPanel && !promptPanel.hidden)) return;
        event.preventDefault();
        event.stopPropagation();
        dismiss(true);
    }, true);
    page.addEventListener("focusin", event => {
        if (typeMenuOpen && !typeMenu?.contains(event.target) && event.target !== typeTrigger) {
            closeTypeMenu();
        }
        update();
    });
    view.dom.addEventListener("focusout", () => queueMicrotask(update));
    toolbar.addEventListener("focusout", () => queueMicrotask(() => {
        if (typeMenuOpen) {
            const active = page.activeElement;
            if (!typeMenu?.contains(active) && typeTrigger !== active) closeTypeMenu();
        }
        update();
    }));
    promptPanel?.addEventListener("focusout", () => queueMicrotask(update));
    win.addEventListener("resize", update);
    win.addEventListener("scroll", update, {passive: true});
    win.visualViewport?.addEventListener?.("resize", update);
    win.visualViewport?.addEventListener?.("scroll", update);
    const media = win.matchMedia("(max-width: 768px)");
    media.addEventListener?.("change", () => {
        if (linkTarget) {
            closeLink();
            view.focus();
        }
        update();
    });
    return update;
}
