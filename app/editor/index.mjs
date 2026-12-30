import {Decoration, DecorationSet, EditorView} from "prosemirror-view";
import "prosemirror-view/style/prosemirror.css";
import {openMarkdown, setAllowExternalImages} from "./markdown.mjs";
import {createEditorState} from "./behavior.mjs";
import {mountBlockControls} from "./block-controls.mjs";
import {applyCodeSettings, codeSettingsFromDoc} from "./code-block.mjs";
import {createCodeBlockNodeView} from "./code-block-editor.mjs";
import {mountFormatting} from "./format.mjs";
import {mountImageUploads} from "./images.mjs";
import {purgeLegacyHistory} from "./ai/history.mjs";
import {mountLocalAI} from "./ai/model-ui.mjs";
import {aiResultHighlight, mountSelectionEdit} from "./ai/selection-edit.mjs";
import {keepCaretVisible, mountMobileViewport} from "./mobile.mjs";
import {applyShortcutTooltips, createShortcutHandlers, isMacPlatform, mountEditorShortcuts} from "./shortcuts.mjs";
import {applyTableSettings, tableSettingsFromDoc} from "./table-data.mjs";
import {createTableNodeView} from "./table-node.mjs";
import {applyHistoryTransaction} from "./undo-history.mjs";

const mount = document.getElementById("visual-editor");
try { purgeLegacyHistory(window.localStorage); } catch { /* Storage restrictions must not affect the editor. */ }
const localAI = mountLocalAI(document);
const mobileViewport = mountMobileViewport(document);
document.addEventListener("pagehide", event => {
    // A bfcache-preserved document keeps its editor and listeners alive.
    if (event?.persisted === true) return;
    mobileViewport.destroy?.();
});

if (mount) {
    const shell = mount.parentElement;
    const form = document.getElementById("draft-editor");
    setAllowExternalImages(form?.dataset?.allowExternalImages !== "false");
    const value = document.getElementById("content");
    const codeSettingsInput = document.getElementById("code-settings");
    const tableSettingsInput = document.getElementById("table-settings");
    const status = document.getElementById("editor-status");
    try {
        let loadedSettings = [];
        let loadedTableSettings = [];
        try {
            loadedSettings = JSON.parse(document.getElementById("editor-code-settings")?.textContent || "[]");
        } catch { /* Use defaults for legacy or malformed sidecar settings. */ }
        try {
            loadedTableSettings = JSON.parse(document.getElementById("editor-table-settings")?.textContent || "[]");
        } catch { /* Use defaults for legacy or malformed sidecar settings. */ }
        const opened = openMarkdown(JSON.parse(document.getElementById("editor-source").textContent));
        const doc = applyTableSettings(applyCodeSettings(opened.doc, loadedSettings), loadedTableSettings);
        const toMarkdown = opened.toMarkdown;
        const updateCodeSettings = () => {
            if (codeSettingsInput) codeSettingsInput.value = JSON.stringify(codeSettingsFromDoc(view.state.doc));
        };
        const updateTableSettings = () => {
            if (tableSettingsInput) tableSettingsInput.value = JSON.stringify(tableSettingsFromDoc(view.state.doc));
        };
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
        let uploads = null;
        const state = createEditorState(doc, {
            insertImages: (_view, files) => uploads?.insertImages(files) ?? false,
        });
        uploads = mountImageUploads(shell, () => view);
        const view = new EditorView(mount, {
            state: promptPanel ? state.reconfigure({plugins: [...state.plugins, aiResultHighlight()]}) : state,
            nodeViews: {
                image_placeholder: uploads.nodeView,
                image: uploads.imageNodeView,
                code_block: createCodeBlockNodeView(mount.dataset.cspNonce || ""),
                table: createTableNodeView(uploads.mountInline),
            },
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
                view.updateState(applyHistoryTransaction(view.state, tr));
                if (tr.docChanged && !view.state.doc.eq(previous)) {
                    value.value = toMarkdown(view.state.doc);
                    updateCodeSettings();
                    updateTableSettings();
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
        }, uploads.openSelected, at => openAIGenerate(at));
        const toolbar = shell.querySelector("#editor-format-toolbar");
        const formatting = mountFormatting(view, toolbar, promptPanel);
        updateFormatting = formatting.update;
        let aiControls = null;
        if (promptPanel) {
            aiControls = mountSelectionEdit(view, toolbar, promptPanel, localAI);
            updateAIEdit = aiControls.update;
            openAIGenerate = aiControls.openGenerate;
        }
        const win = document.defaultView;
        const mac = isMacPlatform(win);
        mountEditorShortcuts({
            view, page: document, win, mac, panel: promptPanel,
            handlers: createShortcutHandlers({
                formatting, ai: aiControls ? () => aiControls.openPanel() : null,
            }),
        });
        applyShortcutTooltips(document, {mac, aiEnabled: Boolean(aiControls)});
        updateControls();
        value.value = toMarkdown(doc);
        updateCodeSettings();
        updateTableSettings();
        const publishButton = document.getElementById("publish-button");
        if (publishButton) {
            publishButton.dataset.editorReady = "true";
            publishButton.disabled = false;
        }
    } catch (error) {
        status.textContent = "Could not open the visual editor. Reload the page before publishing.";
        console.error("Visual editor initialization failed", error);
    }
}
