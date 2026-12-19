import {closeHistory} from "prosemirror-history";
import {Plugin, PluginKey, TextSelection} from "prosemirror-state";
import {schema} from "./markdown.mjs";

export const dividerGuardKey = new PluginKey("markletto-divider-guard");

export function dividerBoundary(state, selection = state.selection) {
    if (!(selection instanceof TextSelection) || !selection.empty) return null;
    const $from = selection.$from;
    if ($from.depth !== 1 || !$from.parent.isTextblock || $from.parentOffset !== 0) return null;
    if ($from.parent.type === schema.nodes.code_block) return null;
    const index = $from.index(0);
    if (index < 1) return null;
    const previous = state.doc.child(index - 1);
    if (previous.type !== schema.nodes.horizontal_rule) return null;
    const blockFrom = $from.before(1);
    return {
        index,
        blockFrom,
        dividerFrom: blockFrom - previous.nodeSize,
        dividerTo: blockFrom,
    };
}

function plainBackspace(event) {
    return !event.ctrlKey && !event.metaKey && !event.altKey &&
        (event.key === "Backspace" || event.code === "Backspace" ||
            event.keyCode === 8 || event.which === 8);
}

function backspaceKey(event) {
    return event.key === "Backspace" || event.code === "Backspace" ||
        event.keyCode === 8 || event.which === 8;
}

function unidentifiedKey(event) {
    return event.key === "Unidentified" || event.key === "Process" ||
        event.keyCode === 229 || event.which === 229;
}

function now() {
    return typeof performance !== "undefined" && typeof performance.now === "function"
        ? performance.now() : Date.now();
}

// Protects a horizontal rule immediately before a text block from the first
// Backspace at the start of that block. The second distinct press deletes only
// the rule; the caret stays in the following text block.
export function dividerGuardPlugin() {
    let backspaceHeld = false;
    let lastKeyHandledAt = -Infinity;
    let imeRepeat = false;

    const arm = (view, armed) => {
        view.dispatch(view.state.tr
            .setMeta(dividerGuardKey, {armed})
            .setMeta("addToHistory", false));
    };

    const deleteDivider = (view, boundary) => {
        const tr = view.state.tr
            .delete(boundary.dividerFrom, boundary.dividerTo)
            .setMeta(dividerGuardKey, {armed: false});
        view.dispatch(closeHistory(tr));
        view.dispatch(closeHistory(view.state.tr));
    };

    return new Plugin({
        key: dividerGuardKey,
        state: {
            init: () => ({armed: false}),
            apply(tr, previous) {
                const meta = tr.getMeta(dividerGuardKey);
                if (meta) return {armed: !!meta.armed};
                if (tr.docChanged || tr.selectionSet) return {armed: false};
                return previous;
            },
        },
        view(editorView) {
            const page = editorView.dom?.ownerDocument;
            if (!page?.addEventListener) return {};
            const listener = event => {
                if (event.defaultPrevented) return;
                const plainBackspaceKey = !event.ctrlKey && !event.metaKey && !event.altKey &&
                    backspaceKey(event);
                if (plainBackspaceKey || unidentifiedKey(event)) return;
                if (dividerGuardKey.getState(editorView.state)?.armed) arm(editorView, false);
            };
            page.addEventListener("keydown", listener, true);
            return {
                destroy() {
                    page.removeEventListener?.("keydown", listener, true);
                },
            };
        },
        props: {
            handleKeyDown(view, event) {
                if (event.defaultPrevented || event.isComposing || view.composing) return false;
                if (!event.repeat) imeRepeat = false;
                if (unidentifiedKey(event)) {
                    if (event.repeat) imeRepeat = true;
                    // Android/IME Backspace may report keyCode 229 for both the
                    // initial press and repeats; beforeinput owns this sequence.
                    return false;
                }
                if (backspaceKey(event) && !event.repeat) backspaceHeld = true;
                const state = dividerGuardKey.getState(view.state) || {armed: false};
                if (!plainBackspace(event)) {
                    if (state.armed && !event.repeat) arm(view, false);
                    return false;
                }
                const boundary = dividerBoundary(view.state);
                if (!boundary) {
                    if (state.armed) arm(view, false);
                    return false;
                }
                event.preventDefault?.();
                lastKeyHandledAt = now();
                if (event.repeat || !backspaceHeld) return true;
                if (!state.armed) {
                    arm(view, true);
                    return true;
                }
                deleteDivider(view, boundary);
                return true;
            },
            handleDOMEvents: {
                keyup(_view, event) {
                    if (backspaceKey(event) || unidentifiedKey(event)) {
                        backspaceHeld = false;
                        imeRepeat = false;
                    }
                    return false;
                },
                blur(view) {
                    backspaceHeld = false;
                    imeRepeat = false;
                    if (dividerGuardKey.getState(view.state)?.armed) arm(view, false);
                    return false;
                },
                beforeinput(view, event) {
                    if (event.defaultPrevented) return false;
                    const state = dividerGuardKey.getState(view.state) || {armed: false};
                    if (event.inputType !== "deleteContentBackward") {
                        if (state.armed) arm(view, false);
                        return false;
                    }
                    if (view.composing || event.isComposing) return false;
                    const boundary = dividerBoundary(view.state);
                    if (!boundary) return false;
                    if (imeRepeat) {
                        event.preventDefault?.();
                        return true;
                    }
                    if (now() - lastKeyHandledAt < 100) {
                        event.preventDefault?.();
                        return true;
                    }
                    event.preventDefault?.();
                    if (state.armed && backspaceHeld) {
                        // Repeated mobile delete events during one hold must not
                        // count as the second independent press.
                        return true;
                    }
                    if (!state.armed) {
                        arm(view, true);
                        return true;
                    }
                    deleteDivider(view, boundary);
                    return true;
                },
            },
        },
    });
}

export function resetDividerGuard(view) {
    if (!view?.state) return;
    if (!dividerGuardKey.getState(view.state)?.armed) return;
    view.dispatch(view.state.tr
        .setMeta(dividerGuardKey, {armed: false})
        .setMeta("addToHistory", false));
}
