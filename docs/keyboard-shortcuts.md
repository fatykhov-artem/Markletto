# Keyboard shortcuts

[Back to Markletto](../README.md)

## Keyboard shortcuts

The editor registers shortcuts through one ProseMirror-aligned mechanism and uses the same formatting commands as the floating toolbar. Shortcuts ignore IME/composition input, unrelated form fields, and code blocks where the operation is unavailable. `Mod` is `Ctrl` on Windows/Linux and `Cmd` on macOS; `Alt` is `Option` on macOS.

| Action | Windows/Linux | macOS |
| --- | --- | --- |
| Bold | `Ctrl+B` | `Cmd+B` |
| Italic | `Ctrl+I` | `Cmd+I` |
| Underline | `Ctrl+U` | `Cmd+U` |
| Strikethrough | `Ctrl+Shift+S` | `Cmd+Shift+S` |
| Link popover | `Ctrl+K` | `Cmd+K` |
| Undo | `Ctrl+Z` | `Cmd+Z` |
| Redo | `Ctrl+Shift+Z`, `Ctrl+Y` | `Cmd+Shift+Z`, `Cmd+Y` |
| Paragraph | `Ctrl+Alt+0` | `Cmd+Option+0` |
| Heading 1–4 | `Ctrl+Alt+1` … `Ctrl+Alt+4` | `Cmd+Option+1` … `Cmd+Option+4` |
| Numbered list | `Ctrl+Shift+7` | `Cmd+Shift+7` |
| Bulleted list | `Ctrl+Shift+8` | `Cmd+Shift+8` |
| Code block | `Ctrl+Alt+C` | `Cmd+Option+C` |
| Ask AI | `Alt+I` | `Control+L` |
| Paste without formatting | `Ctrl+Shift+V` | `Cmd+Shift+V` |

Formatting shortcuts toggle on repeated use where supported and can be undone/redone as single history operations. Lists and code blocks convert the selected paragraph/heading blocks and toggle back; unsupported blocks such as tables or images are left unchanged. Links open the existing link popover and require a text selection.

Ask AI opens the existing panel: with a selection it fills **Selected text** and focuses the prompt; without a selection it keeps the current insertion point in generate mode. An already open panel is not closed, its context is updated for a new selection, and focus moves to the prompt. When no model is ready the panel opens its model picker. If AI is disabled (`AI_ENABLED=false`), the shortcut is not intercepted. Inside the panel, `Enter` sends, `Shift+Enter` inserts a new line, and `Esc` stops generation.

On Windows/Linux the AI shortcut is `Alt+I` (matching Microsoft Word Copilot); `Ctrl+L` is intentionally not used there because browsers reserve it for the address bar. On macOS the shortcut is `Control+L` (`Cmd+L` remains the browser address bar). Editor shortcuts consume the keystroke only while focus is in the editor (or the AI prompt), so browser and page shortcuts outside those contexts keep their native behavior; unsupported blocks such as code blocks still allow the code-block toggle to convert back.

Tab and Shift+Tab indent and outdent list items through the tenth nesting level. At level ten, Tab keeps the current level and focus. Quote and list nesting shares the ten-level limit across markers; pasted Markdown beyond the available depth is flattened without dropping its text.

Native browser editing remains intact: Select All, Copy, Cut, Paste, Enter/Shift+Enter, Backspace/Delete, and arrow/Shift+arrow navigation are not intercepted. Markdown typing shortcuts (headings H1–H4, bold, italic, strikethrough, bulleted/numbered lists, quotes, dividers, fenced code blocks) and Markdown paste conversion keep their two-step history, so Undo after auto-conversion restores the literal Markdown symbols. Tooltips for Bold, Italic, Underline, Link, and Ask AI show the shortcut for the current operating system.
