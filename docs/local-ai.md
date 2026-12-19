# Local AI

[Back to Markletto](../README.md)

## Local AI with WebLLM

The **AI** button in the bottom dock opens the unified Ask AI panel. AI is optional: the editor, publishing, images, code blocks, themes, and public reading work without it. No model is downloaded on page load or startup.

- When no model is ready, choose a model from the embedded catalog and click **Install** (or **Use model** if it is already cached). Model files come from pinned Hugging Face/GitHub URLs and are stored in the browser's Cache Storage by WebLLM.
- The catalog contains pinned model builds (Qwen 3.5/3/2.5/2, Ministral 3, DeepSeek R1 Distill, Phi 3.5 Mini, Gemma 4 E2B; recommended models are listed first). Download sizes are shown in decimal MB/GB; `Downloaded` requires all required model files to be cached. `Free space` is based on `navigator.storage.estimate()` and is not GPU memory.
- Models can be deleted from the catalog with the trash button and confirmation; shared WASM resources are preserved when another cached model uses them. Interrupted downloads can be removed and retried. A warning is shown before installation when known download size exceeds free storage.
- The panel opens from the dock AI button, **Edit with AI** in the formatting toolbar, or **Generate with AI** in the **+** menu. **Change** switches models while preserving context, draft, and target. **Stop** interrupts generation without unloading the model.
- Conversation history is kept only in the browser, scoped to the current article/draft, capped at 40 messages, and never sent to the Markletto backend or shown on public article pages. **Clear** removes only conversation history. The greeting shown for an empty conversation is not sent to the model.
- Local inference runs in a dedicated Web Worker. Only the instruction, conversation messages within the model budget, and (for editing) the selected Markdown are sent to the local model. AI edits are undone/redone through the editor history and become public only after **Publish**.

**Browser requirements for AI:** a secure context (HTTPS, or `http://localhost` which browsers treat as a secure context), WebGPU with a compatible adapter, Web Workers, Web Locks, and sufficient browser storage for the chosen model. FP16 models require WebGPU `shader-f16`. A missing GPU or unsupported browser shows the existing error state; the rest of Markletto remains usable. `AI_ENABLED=false` disables AI without downloading or checking models.
