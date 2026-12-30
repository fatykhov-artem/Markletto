# Tables

[Back to Markletto](../README.md)

Markletto uses the Markletto Table v0.5 editor for tables inside articles and the same visual tokens for published reading mode. Table structure and content stay standard GFM; cell colors are editor metadata stored separately from Markdown.

## Structure and content

- One required header row, one or more columns, zero or more data rows, and empty cells are supported.
- Column alignment is stored in the GFM delimiter row (`:---`, `:---:`, `---:`) and applies to the header and every body cell in the column.
- Cells support inline Markdown only: plain text, **bold**, *italic*, ~~strikethrough~~, inline code, links, autolinks (`<https://example.com>`), inline images, combined formatting, escaped characters (including `\|`), numbers, long text and continuous strings.
- Block content is not supported inside cells: headings, paragraphs, lists, quotes, multi-line code fences, horizontal rules, nested tables, arbitrary HTML and interactive elements remain literal text or are rejected. Visual line wrapping never creates additional Markdown blocks.
- **Shift+Enter** inserts an in-cell line break, stored as the controlled attribute-free `<br>` tag and rendered as an inline line break without physical Markdown newlines in the GFM table row. HTML attributes on `<br>` and arbitrary raw HTML remain disabled.
- There are no table-specific row or column caps; existing article size and JSON request limits still apply. Merged cells, formulas, sorting, filtering, checkboxes and arbitrary styles are not supported.

## Editing

- Tap or click a cell to select it. On desktop, drag across cells to select a range, use Shift+click or Shift+arrows to extend it, or choose **Select row**, **Select column** or **Select table** from the Row/Column menus.
- Double-click a cell (or press Enter/F2) to edit its text in a rich inline editor that reuses the editor's ProseMirror mark model, shortcuts and history plugins. Editing and cell selection are separate: clicking anywhere in the cell (including its padding), dragging, moving the caret, selecting text, Copy/Cut/Paste and Ctrl/Cmd+A work inside the cell without switching to a cell range. **Enter** saves and finishes editing; **Shift+Enter** inserts the controlled `<br>` line break; **Escape** cancels; Tab moves to the next cell.
- Formatting inside cells is visual and immediate (no service Markdown markers): **Bold**, **Italic**, **Strikethrough**, **Underline**, **Inline code**, links and images. Tools toggle on/off for selected text and apply to subsequent typing when the caret is empty; active marks are shown in the toolbar. Existing shortcuts work inside the cell (`Ctrl/Cmd+B`, `Ctrl/Cmd+I`, `Ctrl/Cmd+U`, `Ctrl/Cmd+Shift+S`, `Ctrl/Cmd+K`); local cell editing has its own Undo/Redo and is committed to the article as an editor history operation.
- Cell links use the shared `#editor-link.link-popover` component. **Insert image** opens the file picker at the current selection. The compact image block uses the same upload, retry and cancel controls as the full-size block. Closing the picker leaves the card available for another choice; **Cancel** removes the card. Only the uploaded inline image is stored in the table.
- **Escape** or a click outside the table clears cell selection. Normal text selection remains available while editing a cell.
- The floating toolbar supports **Bold**, cell **Fill**, **Row** (rows-3 icon), **Column** (columns-3 icon), **Align** with a dynamic text-align icon for the active column, and **Delete table**. While editing a cell, it also shows **Italic**, **Strikethrough**, **Underline**, **Inline code**, **Insert link** and **Insert image**. The Align menu shows the matching left/center/right icon per item and a check mark on the active option. Row/Column insert actions use directional `arrow-*-from-line` icons; the border **+** buttons keep the plus icon.
- Choosing Fill, alignment or another action that keeps the active cell preserves editing mode, caret, text selection, focus and the `table-text` toolbar state; closing a dropdown menu returns focus to the editing cell. Deleting the active cell's row or column ends editing and moves focus to an available cell.
- **Select/Done** is a mobile-only toolbar button and is hidden with no reserved space on desktop; selected-cell counts are not displayed. Multiple-selection mechanics on mobile (Select, tap toggling, Done, applying Fill to all selected cells) are unchanged.
- Add rows above/below or columns left/right from the Row/Column menus, or use the **+** strips at the bottom and right of the table. Delete rows or columns from the same menus. The header row cannot be deleted; deleting the last column removes the whole table immediately. Adding a table always provides an editable empty paragraph below it without duplicating an existing paragraph and without changing following blocks. The table block reserves only the height of the **+** row strip, so the following block keeps the editor's normal inter-block gap; hidden toolbars, dialogs and status elements do not occupy layout space.
- **Delete table** removes the table immediately without a confirmation modal. It is one editor history operation: Undo restores the table at the same document position with its rows, columns, content, inline formatting, alignment, colors and `table_settings`; Redo removes it again. **Undo/Redo** also covers row/column structure, text and fill changes.
- Selecting a cell on mobile opens the bottom floating panel. **Select** enters multiple-selection mode: tapping cells toggles them and **Done** finishes the mode while keeping the selection (no selected-count label is shown). **Fill** applies to all selected cells. Swiping scrolls a wide table without changing the selection, and the panel stays above the bottom dock or on-screen keyboard.
- Press `|` with a cell focused to open the table Markdown dialog and edit the single GFM table source directly.

## Cell colors

The fixed palette is **No fill**, **Gray**, **Rose** (red), **Amber** (yellow), **Green**, **Blue** and **Purple**. Colors apply to a cell, range, row, column or the whole table and adapt to the light and dark themes. Arbitrary colors, CSS and HTML are not accepted. The dark-theme Gray fill is `#282828`; the same value is used for the header highlight and the palette swatch.

A new table stores the Gray fill (`1`) for every header cell in `fills`, while body cells start without fill (`0`). Adding a header column applies the same default; adding a body row does not. Removing the fill from a header cell stores `0` and makes it transparent like an unfilled body cell. Header styling never restores the gray automatically, so the palette always reflects the stored cell color.

The palette is stored in article metadata `table_settings`, parallel to `code_settings`:

```json
[
  {"fills": [[0, 5], [3, 0]]}
]
```

Each entry corresponds to a table in document order. `fills` is a rectangle of integer color IDs from `0` to `6` (row 0 is the header). The backend rejects unknown colors, non-integer values, ragged rows and extra keys. The editor keeps fills attached to each table through row/column insertion or deletion and ProseMirror Undo/Redo; exported Markdown/GFM never contains colors. Articles published without `table_settings` remain valid and render without fills.

## Nested blocks and responsive layout

Tables work as standalone article blocks and inside bulleted/numbered lists, blockquotes, nested quotes and allowed combinations of lists and quotes. Wide tables scroll horizontally inside their own container at any nesting level, and the page itself never gains horizontal overflow. Tables are not converted into cards on small screens.

## Published articles

Published pages render the same table structure, inline Markdown, alignment, borders, spacing and cell colors using server-side Markdown rendering and the existing sanitizer. Published tables contain no editing controls, plus buttons, selection markers, toolbars or menus. Markdown exported from a table (or downloaded from the table Markdown dialog) remains standard GFM with alignment and without colors.

## Limitations

- **Delete table** is available in cell selection mode, not while editing text.
- Table cell colors are tracked by table position in the article; moving a whole table block keeps its colors because they travel with the table node in the editor, while manually reordering table Markdown in the source dialog does not move colors between separate tables.
- Colors are preserved in Markletto editor/published rendering; exporting Markdown intentionally drops them.
