import {Fragment, Slice} from "prosemirror-model";
import {Plugin, PluginKey, Selection, TextSelection} from "prosemirror-state";
import {Decoration, DecorationSet} from "prosemirror-view";
import {markdownPreservesDocument, parseMarkdown, serializeMarkdown} from "../markdown.mjs";
import {dispatchBlockChange} from "../blocks.mjs";
import {mountPromptPanel} from "./prompt-panel.mjs";
import {contextMessages} from "./context.mjs";
import {isMobileView} from "../mobile.mjs";

const resultKey = new PluginKey("ai-edit-result");

export function aiResultHighlight() {
    return new Plugin({
        key: resultKey,
        state: {
            init: () => null,
            apply(tr, previous) {
                const next = tr.getMeta(resultKey);
                return next === undefined ? mapSelectionTarget(previous, tr) :
                    next && {...next, doc: tr.doc};
            },
        },
        props: {
            decorations(state) {
                const result = resultKey.getState(state);
                if (!result) return null;
                const attrs = {class: "ai-edit-result"};
                const $from = state.doc.resolve(result.from), $to = state.doc.resolve(result.to);
                if ($from.depth !== $to.depth || !$from.sameParent($to) || $from.textOffset || $to.textOffset) {
                    return DecorationSet.create(state.doc, [Decoration.inline(result.from, result.to, attrs)]);
                }
                if ($from.parent.inlineContent) {
                    return DecorationSet.create(state.doc, [Decoration.inline(result.from, result.to, attrs)]);
                }
                const blocks = [];
                let at = result.from;
                for (let i = $from.index(); i < $to.index(); i++) {
                    const end = at + $from.parent.child(i).nodeSize;
                    blocks.push(Decoration.node(at, end, attrs));
                    at = end;
                }
                return DecorationSet.create(state.doc, blocks);
            },
        },
    });
}

export function selectionTarget({doc, selection}) {
    if (!(selection instanceof TextSelection) || selection.empty) return null;
    const {from, to, $from, $to} = selection;
    if (!$from.parent.inlineContent || !$to.parent.inlineContent) return null;
    let supported = true;
    doc.nodesBetween(from, to, node => {
        if (node.isAtom && !node.isText &&
            !["soft_break", "hard_break"].includes(node.type.name)) supported = false;
        return supported;
    });
    if (!supported || !doc.textBetween(from, to, "\n\n", "\n").trim()) return null;
    const schema = doc.type.schema;
    const block = $from.sameParent($to) && !$from.parent.type.spec.code &&
        ($from.parentOffset !== 0 || $to.parentOffset !== $to.parent.content.size)
        ? Fragment.from(schema.nodes.paragraph.create(null, $from.parent.content.cut($from.parentOffset, $to.parentOffset)))
        : doc.slice(from, to, true).content;
    return {from, to, text: serializeMarkdown(doc.copy(block)), doc};
}

export function mapSelectionTarget(target, tr) {
    if (!target || !tr.docChanged) return target;
    if (target.doc !== tr.before) return null;
    let {from, to, doc} = target;
    for (let i = 0; i < tr.steps.length; i++) {
        const map = tr.mapping.maps[i];
        let touched = false;
        map.forEach((start, end) => { if (start < to && end > from) touched = true; });
        if (touched) return null;
        const next = tr.docs[i + 1] ?? tr.doc;
        const start = map.map(from, 1);
        const end = map.map(to, -1);
        if (start >= end || !doc.slice(from, to, true).eq(next.slice(start, end, true))) return null;
        from = start;
        to = end;
        doc = next;
    }
    return {...target, from, to, doc};
}

function inlineReplacement(state, target, parsed, output) {
    const {doc, schema} = state;
    let inherited;
    doc.nodesBetween(target.from, target.to, node => {
        if (node.isText) inherited = inherited === undefined ? node.marks.filter(mark => mark.type.name !== "literal") :
            inherited.filter(mark => mark.isInSet(node.marks));
    });
    if (inherited?.some(mark => mark.type === schema.marks.code)) {
        if (output.includes("\n") || parsed.childCount !== 1 || parsed.firstChild.type !== schema.nodes.paragraph ||
            parsed.firstChild.childCount !== 1 || !parsed.firstChild.firstChild.isText) return null;
        const node = parsed.firstChild.firstChild;
        if (node.marks.some(mark => mark.type !== schema.marks.code)) return null;
        return Fragment.from(schema.text(node.text, inherited));
    }
    const nodes = [];
    for (let i = 0; i < parsed.childCount; i++) {
        const block = parsed.child(i);
        if (block.type !== schema.nodes.paragraph) return null;
        if (i) nodes.push(schema.nodes.hard_break.create());
        block.forEach(node => nodes.push(node));
    }
    return Fragment.fromArray(nodes);
}

const codeSyntax = /[{}\[\]<>;=`]|=>|\b(?:const|let|var|function|def|class|import|return|print|console)\b/i;
const wordPattern = /\p{L}[\p{L}\p{M}'’-]*/gu;

function looksLikeProse(text) {
    const value = text.trim();
    return value.length >= 24 && /[.!?…,]/.test(value) && !codeSyntax.test(value) &&
        (value.match(wordPattern) || []).length >= 4;
}

function hasBareMarkdown(source) {
    const parsed = parseMarkdown(source);
    let formatted = false;
    let prose = false;
    parsed.forEach(node => {
        if (["heading", "bullet_list", "ordered_list", "blockquote", "table", "horizontal_rule"]
            .includes(node.type.name)) formatted = true;
        if (node.type.name === "paragraph" && looksLikeProse(node.textContent)) prose = true;
    });
    parsed.descendants(node => {
        if (node.isText && node.marks.some(mark =>
            ["strong", "em", "strike", "link"].includes(mark.type.name))) formatted = true;
    });
    return formatted && prose;
}

// Some models wrap their whole Markdown answer in a fenced code block.
// An explicit Markdown/MD fence is always unwrapped; a bare fence is unwrapped
// only when it has Markdown formatting and a prose paragraph, so generated code
// (comments, template literals, YAML-like lists) stays a code block.
function unwrapMarkdownFence(output) {
    if (typeof output !== "string") return output;
    const lines = output.split(/\r?\n/);
    let start = 0;
    let end = lines.length - 1;
    while (start <= end && !lines[start].trim()) start++;
    while (end >= start && !lines[end].trim()) end--;
    if (end <= start) return output;
    const open = /^( {0,3})(`{3,}|~{3,})[ \t]*([^`]*)$/.exec(lines[start]);
    if (!open) return output;
    const info = open[3].trim().toLowerCase();
    if (info && !["markdown", "md"].includes(info)) return output;
    const fence = open[2];
    const close = new RegExp(`^ {0,3}${fence[0]}{${fence.length},}[ \\t]*$`);
    const closed = close.test(lines[end]);
    if (!closed && !info) return output;
    for (let i = start + 1; i < (closed ? end : end + 1); i++) {
        if (close.test(lines[i])) return output;
    }
    const inner = lines.slice(start + 1, closed ? end : end + 1).join("\n");
    if (info) return inner;
    return hasBareMarkdown(inner) ? inner : output;
}

function parseResult(output) {
    if (typeof output !== "string" || !output.trim()) return null;
    const parsed = parseMarkdown(output);
    let hasMedia = false;
    parsed.descendants(node => {
        if (node.type.name === "image") hasMedia = true;
    });
    return hasMedia || !parsed.content.size ? null : parsed;
}

function checkedReplace(state, from, to, slice) {
    const {doc} = state;
    try {
        const exact = doc.replace(from, to, slice);
        const end = from + slice.size;
        if (!doc.slice(0, from, true).eq(exact.slice(0, from, true)) ||
            !doc.slice(to, doc.content.size, true).eq(exact.slice(end, exact.content.size, true))) return null;
        const tr = state.tr.replace(from, to, slice);
        const [step] = tr.steps;
        return tr.doc.eq(exact) && markdownPreservesDocument(tr.doc) &&
            tr.steps.length === 1 && step.from === from && step.to === to && step.slice?.eq(slice) ? tr : null;
    } catch { return null; }
}

export function insertGenerated(state, at, output) {
    const parsed = parseResult(unwrapMarkdownFence(output));
    if (!parsed || state.doc.resolve(at).depth !== 0) return null;
    return checkedReplace(state, at, at, new Slice(parsed.content, 0, 0));
}

export function rewriteSelection(state, target, output) {
    const {doc} = state;
    if (!target || target.doc !== doc || typeof output !== "string" || !output.trim()) return null;
    const {from, to} = target;
    if (output === target.text) return state.tr;
    if ([...output.trim()].length === 1) {
        return checkedReplace(state, from, to, new Slice(Fragment.from(state.schema.text(output.trim())), 0, 0));
    }
    const parsed = parseResult(output);
    if (!parsed) return null;
    const $from = doc.resolve(from), $to = doc.resolve(to);
    const depth = $from.depth;
    const sameContainer = depth > 0 && depth === $to.depth &&
        ($from.sameParent($to) || $from.sharedDepth(to) === depth - 1);
    if (sameContainer && $from.parentOffset === 0 &&
        $to.parentOffset === $to.parent.content.size && !($from.sameParent($to) &&
        $from.parent.type === state.schema.nodes.paragraph && parsed.childCount === 1 &&
        parsed.firstChild.type === state.schema.nodes.paragraph)) {
        const tr = checkedReplace(state, $from.before(depth), $to.after(depth), new Slice(parsed.content, 0, 0));
        if (tr) return tr;
    }
    const slices = [];
    const fitsEdge = (block, parent) => block.type === state.schema.nodes.paragraph || block.sameMarkup(parent);
    if (!$from.sameParent($to) && $from.depth === $to.depth && parsed.childCount > 1 &&
        fitsEdge(parsed.firstChild, $from.parent) && fitsEdge(parsed.lastChild, $to.parent)) {
        const blocks = [];
        parsed.forEach((block, _, i) => blocks.push(i === 0 ? $from.parent.copy(block.content) :
            i === parsed.childCount - 1 ? $to.parent.copy(block.content) : block));
        slices.push(new Slice(Fragment.fromArray(blocks), 1, 1));
    }
    const inline = $from.sameParent($to) && $from.parent.type.spec.code ?
        Fragment.from(state.schema.text(parsed.firstChild.type.spec.code ? parsed.firstChild.textContent : output)) :
        inlineReplacement(state, target, parsed, output.trim());
    if (inline?.size) slices.push(new Slice(inline, 0, 0));
    for (const slice of slices) {
        const tr = checkedReplace(state, from, to, slice);
        if (tr) return tr;
    }
    return null;
}

export function mountSelectionEdit(view, toolbar, panel, service) {
    const page = toolbar.ownerDocument;
    const win = page.defaultView;
    const button = toolbar.querySelector("[data-ai-edit]");
    const generate = page.querySelector("[data-ai-generate]");
    let target = null, pending = null, running = false, message = "", messageError = false, session = 0;
    let budget = null, budgetVersion = 0, timer, measuring = false;
    const prompt = mountPromptPanel(panel, {
        service, onSubmit: submit, onClose: close, onInput: measure,
        onClear: clearContext, onRemoveContext: clearContext,
    });

    function showPrompt(nextTarget, anchor) {
        target = nextTarget;
        pending = null;
        message = "";
        messageError = false;
        button.setAttribute("aria-expanded", nextTarget.mode === "edit" ? "true" : "false");
        prompt.open(anchor, nextTarget.mode, nextTarget.mode === "edit" ? nextTarget.text : "");
        measure();
    }

    function topTarget() {
        const selection = selectionTarget(view.state);
        if (selection) {
            selection.mode = "edit";
            return selection;
        }
        const {doc, selection: current} = view.state;
        const $from = current.$from;
        let at = $from.depth > 0 ? $from.after(1) : current.from;
        at = Math.max(0, Math.min(at, doc.content.size));
        if (doc.resolve(at).depth !== 0) at = doc.content.size;
        return {mode: "generate", at, doc};
    }

    function openGeneralPanel() {
        if (!panel.hidden) {
            prompt.focus();
            return;
        }
        target = topTarget();
        pending = null;
        message = "";
        messageError = false;
        budget = null;
        measuring = false;
        button.setAttribute("aria-expanded", target.mode === "edit" ? "true" : "false");
        prompt.open(null, target.mode, target.mode === "edit" ? target.text : "");
        measure();
        update();
    }

    function clearContext() {
        target = null;
        message = "Select text or choose Generate with AI to start again.";
        messageError = false;
        button.setAttribute("aria-expanded", "false");
        measure();
        update();
    }

    function requestAction(nextTarget, anchor) {
        if (!nextTarget || running) return;
        if (service.state.ready) {
            pending = null;
            showPrompt(nextTarget, anchor);
            return;
        }
        pending = {target: nextTarget, anchor};
        target = null;
        message = "";
        messageError = false;
        prompt.open(anchor, nextTarget.mode, nextTarget.mode === "edit" ? nextTarget.text : "");
        update();
    }

    function operation(instruction) {
        return target.mode === "generate" ? {mode: "generate", instruction} :
            {mode: "edit", instruction, selection: target.text};
    }

    function measure(instruction = prompt.value) {
        const version = ++budgetVersion;
        win.clearTimeout(timer);
        budget = null;
        measuring = !!target && service.state.ready && !running;
        if (measuring) {
            const input = operation(instruction);
            timer = win.setTimeout(async () => {
                if (version !== budgetVersion) return;
                try {
                    const result = await service.budget(input);
                    if (version === budgetVersion) budget = result;
                } catch {
                    if (version === budgetVersion && service.state.ready) {
                        message = "Could not calculate the model’s context budget. Try again.";
                        messageError = true;
                    }
                } finally {
                    if (version === budgetVersion) { measuring = false; update(); }
                }
            }, instruction ? 80 : 0);
        }
        update();
    }

    function update() {
        const selection = view.state.selection;
        button.disabled = running || !selectionTarget(view.state);
        if (generate) generate.disabled = running;
        const ready = service.state.ready;
        const canSubmit = ready && !running && !measuring &&
            !!target && !!budget && !budget.issue;
        const messageText = running ? "" :
            (!ready && target ? "Load a local model to continue." :
                contextMessages[budget?.issue] ?? (message || (measuring ? "Calculating context…" : "")));
        prompt.render({
            ready, canSubmit, running, budget,
            message: messageText,
            error: messageError || !!budget?.issue,
        });
        if (!toolbar.hidden && target && selection.from === target.from && selection.to === target.to) {
            prompt.move(button.getBoundingClientRect());
        }
    }

    function close(forceRestore = false) {
        const restore = forceRestore === true || panel.contains(page.activeElement) || isMobileView(win);
        const cancel = running;
        ++session;
        target = null;
        pending = null;
        message = "";
        messageError = false;
        prompt.close();
        button.setAttribute("aria-expanded", "false");
        if (restore) view.focus();
        if (cancel) void service.cancel?.();
        measure();
    }

    async function submit(instruction) {
        if (running || !target || !service.state.ready || !budget || budget.issue || measuring) return;
        const request = session;
        running = true;
        message = "";
        messageError = false;
        update();
        try {
            const output = await service.generateOperation(operation(instruction));
            if (request !== session || !target) return;
            const editing = target.mode === "edit";
            const tr = editing ? rewriteSelection(view.state, target, output) :
                insertGenerated(view.state, target.at, output);
            if (!tr) {
                message = "The response does not fit here. Change the prompt and try again.";
                messageError = true;
                return;
            }
            let from = target.from, end = target.to;
            tr.mapping.maps[0]?.forEach((_oldStart, _oldEnd, start, stop) => { from = start; end = stop; });
            const {selection} = view.state;
            const panelFocused = panel.contains(page.activeElement) || isMobileView(win);
            if (panelFocused && (!editing || (selection.from === target.from && selection.to === target.to))) {
                tr.setSelection(Selection.near(tr.doc.resolve(end), -1));
            }
            if (end > from) tr.setMeta(resultKey, {from, to: end});
            running = false;
            close();
            dispatchBlockChange(view, tr);
        } catch (error) {
            if (request === session && target) {
                message = contextMessages[error?.code] ??
                    (service.state.ready ? "Generation failed. Try again." :
                        "Generation failed. Reload the model, then try again.");
                messageError = true;
            }
        } finally {
            running = false;
            update();
        }
    }

    button.addEventListener("click", () => {
        if (!panel.hidden && target?.mode === "edit") {
            close();
            return;
        }
        if (button.disabled) return;
        const next = selectionTarget(view.state);
        if (!next) return;
        next.mode = "edit";
        requestAction(next, button.getBoundingClientRect());
    });
    page.addEventListener("keydown", event => {
        if (event.key !== "Escape" || panel.hidden || event.defaultPrevented ||
            page.querySelector("dialog[open]")) return;
        event.preventDefault();
        close();
    }, true);
    page.addEventListener("click", event => {
        if (resultKey.getState(view.state) && !event.target.closest?.(".ai-edit-result")) {
            view.dispatch(view.state.tr.setMeta(resultKey, null));
        }
    });
    let modelKey;
    service.subscribe(state => {
        const key = state.ready ? state.active : null;
        if (modelKey !== key) {
            modelKey = key;
            if (target && !running) { message = ""; messageError = false; }
            if (state.ready && pending && !running) {
                const action = pending;
                pending = null;
                showPrompt(action.target, action.anchor);
                return;
            }
            measure();
        } else update();
    });
    const onTransaction = tr => {
        if (pending && tr?.docChanged) {
            let nextTarget = pending.target;
            if (nextTarget.mode === "edit") nextTarget = mapSelectionTarget(nextTarget, tr);
            else {
                const at = tr.mapping.mapResult(nextTarget.at, -1);
                nextTarget = at.deleted || tr.doc.resolve(at.pos).depth ? null :
                    {...nextTarget, at: at.pos, doc: tr.doc};
            }
            pending = nextTarget ? {...pending, target: nextTarget} : null;
        }
        if (target && tr?.docChanged) {
            const editing = target.mode === "edit";
            if (editing) target = mapSelectionTarget(target, tr);
            else {
                const at = tr.mapping.mapResult(target.at, -1);
                target = at.deleted || tr.doc.resolve(at.pos).depth ? null : {...target, at: at.pos, doc: tr.doc};
            }
            if (!target) {
                message = editing ? "The selected text changed. Close this panel and select it again." :
                    "The insertion point changed. Close this panel and choose a block again.";
                measure();
            }
        }
        update();
    };
    if (service) service.openPanel = openGeneralPanel;
    return {
        update: onTransaction,
        openPanel: openGeneralPanel,
        openGenerate(at, rect) {
            if (running) return;
            if (!panel.hidden) close();
            requestAction({mode: "generate", at, doc: view.state.doc}, rect);
        },
    };
}
