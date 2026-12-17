import {Decoration, DecorationSet, EditorView} from "prosemirror-view";
import "prosemirror-view/style/prosemirror.css";
import {openMarkdown} from "./markdown.mjs";
import {createEditorState} from "./behavior.mjs";
import {mountBlockControls} from "./block-controls.mjs";
import {mountFormatting} from "./format.mjs";
import {mountImageUploads} from "./images.mjs";
import {mountLocalAI} from "./ai/model-ui.mjs";
import {aiResultHighlight, mountSelectionEdit} from "./ai/selection-edit.mjs";
import {keepCaretVisible, mountMobileViewport} from "./mobile.mjs";

const mount = document.getElementById("visual-editor");
const localAI = mountLocalAI(document);
const mobileViewport = mountMobileViewport(document);

function arrangeControlBar() {
    const row = document.querySelector(".editor-top-controls .control-row");
    if (!row) return;
    const mobileOrder = [
        row.querySelector("[data-mobile-add-block]"), row.querySelector("#editor-ai"),
        row.querySelector("#editor-theme"), row.querySelector("#publish-button"),
    ];
    const desktopOrder = [
        row.querySelector("[data-mobile-add-block]"), row.querySelector("#publish-button"),
        row.querySelector("#editor-ai"), row.querySelector("#editor-theme"),
    ];
    const items = (mobileViewport.isMobile() ? mobileOrder : desktopOrder).filter(Boolean);
    if (items.length !== row.children.length || items.some((item, index) => row.children[index] !== item)) {
        const active = document.activeElement;
        row.append(...items);
        if (active && row.contains(active)) active.focus({preventScroll: true});
    }
}
arrangeControlBar();
window.matchMedia("(max-width: 768px)").addEventListener?.("change", arrangeControlBar);
if (mount) {
    const shell = mount.parentElement;
    const value = document.getElementById("content");
    const status = document.getElementById("editor-status");
    try {
        const {doc, toMarkdown} = openMarkdown(JSON.parse(document.getElementById("editor-source").textContent));
        let updateControls = () => {};
        let updateFormatting = () => {};
        let updateAIEdit = () => {};
        let openAIGenerate = () => {};
        let movingIndex = null;
        let caretFrame = null;
        const keepCaret = () => {
            if (!mobileViewport.isMobile() || caretFrame !== null) return;
            caretFrame = window.requestAnimationFrame(() => {
                caretFrame = null;
                keepCaretVisible(document, view);
            });
        };
        const promptPanel = localAI && document.getElementById("ask-ai");
        const state = createEditorState(doc);
        const uploads = mountImageUploads(shell, () => view);
        const view = new EditorView(mount, {
            state: promptPanel ? state.reconfigure({plugins: [...state.plugins, aiResultHighlight()]}) : state,
            nodeViews: {image_placeholder: uploads.nodeView},
            attributes: {
                class: "article-body visual-document", role: "textbox", "aria-label": "Article content",
                "aria-multiline": "true", "aria-describedby": "editor-hint",
            },
            decorations(state) {
                const blocks = [];
                state.doc.forEach((node, at, index) => {
                    if (node.type.name === "paragraph" && node.childCount === 1 && node.firstChild.type.name === "image") {
                        blocks.push(Decoration.node(at, at + node.nodeSize, {class: "editor-image-paragraph"}));
                    }
                    if (index === movingIndex) {
                        blocks.push(Decoration.node(at, at + node.nodeSize, {class: "block-is-moving"}));
                    }
                });
                return DecorationSet.create(state.doc, blocks);
            },
            dispatchTransaction(tr) {
                const previous = view.state.doc;
                view.updateState(view.state.apply(tr));
                if (tr.docChanged && !view.state.doc.eq(previous)) {
                    value.value = toMarkdown(view.state.doc);
                    // The existing publication and dirty-state code reads this bridge.
                    value.dispatchEvent(new Event("input", {bubbles: true}));
                }
                updateControls();
                updateFormatting(tr);
                updateAIEdit(tr);
                uploads.update();
                if (tr.selectionSet || tr.docChanged) keepCaret();
            },
        });
        view.dom.addEventListener("focusin", keepCaret);
        mobileViewport.subscribe(keepCaret);
        updateControls = mountBlockControls(view, shell, index => {
            // ProseMirror owns block DOM; a raw class mutation would be reparsed.
            movingIndex = index;
            view.updateState(view.state);
        }, uploads.openSelected, (at, rect) => openAIGenerate(at, rect));
        const toolbar = shell.querySelector("#editor-format-toolbar");
        updateFormatting = mountFormatting(view, toolbar, promptPanel);
        if (promptPanel) {
            const ai = mountSelectionEdit(view, toolbar, promptPanel, localAI);
            updateAIEdit = ai.update;
            openAIGenerate = ai.openGenerate;
            const positionPrompt = () => updateAIEdit();
            window.addEventListener("scroll", positionPrompt, {passive: true});
            window.addEventListener("resize", positionPrompt);
        }
        updateControls();
        value.value = toMarkdown(doc);
        document.getElementById("publish-button").disabled = false;
    } catch (error) {
        status.textContent = "Could not open the visual editor. Reload the page before publishing.";
        console.error("Visual editor initialization failed", error);
    }
}
