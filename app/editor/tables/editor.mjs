/* Stateful table editor adapted from Markletto Table v0.5 for the Markletto host. */
import {Fragment, Slice} from "prosemirror-model";
import {EditorState, Plugin, TextSelection} from "prosemirror-state";
import {EditorView} from "prosemirror-view";
import {button, dialogs, divider, icon, make, menuItem, sw, trigger} from "./controls.mjs";
import {
    cellValue, clone, fills, inline as modelInline, normalizeDoc,
    resizeSettings, rowCount, setValue, tableModel,
} from "./model.mjs";
import {parseGfm as parseTable, exportGfm as exportTable} from "./model.mjs";
import {paint} from "./surface.mjs";
import {parseInlineContent, schema, serializeCellInline} from "../markdown.mjs";
import {activeFormat, applyFormat, closeExternalLink, openExternalLink} from "../format.mjs";
import {dispatchBlockChange} from "../blocks.mjs";
import {cellIsFullyBold, defaultTableFills, TABLE_HEADER_FILL, toggleCellBold} from "../table-data.mjs";
import {createHistoryPlugin, historyShortcut, historyShortcutPlugin} from "../undo-history.mjs";
import {isMacPlatform, MARK_ACTIONS, matchShortcut} from "../shortcuts.mjs";

const clamp = (value, min, max) => Math.max(min, Math.min(value, Math.max(min, max)));
const CELL_BREAK = /<br(?:\s*\/)?>/gi;
export const displayCellValue = value => String(value ?? "").replace(CELL_BREAK, "\n");
export const storeCellValue = value => String(value ?? "").replace(/\r\n?/g, "\n").replace(/\n/g, "<br>");
let nextInstance = 0;

export function createEditor(root, options = {}) {
    if (!(root instanceof HTMLElement)) throw new TypeError("Expected root element");
    const uid = "mkt-" + (++nextInstance);
    const abort = new AbortController();
    const signal = abort.signal;
    const listen = (target, type, fn, opts = {}) => target?.addEventListener(type, fn, {...opts, signal});
    const $ = selector => root.querySelector(selector.startsWith("#")
        ? '[data-part="' + selector.slice(1) + '"]' : selector);
    const $$ = selector => [...root.querySelectorAll(selector)];
    const images = options.images || {};
    const inline = value => modelInline(value, images);
    const externalHistory = options.externalHistory === true;
    let d = normalizeDoc(options.document);
    let back = [];
    let forward = [];
    let read = !!options.read;
    let phone = !!options.mobilePreview;
    let active = null;
    let editing = null;
    let menu = null;
    let rangeMode = false;
    let drag = null;
    let touchCandidate = null;
    let anchor = null;
    let lastReported = JSON.stringify(d);
    let statusTimer = null;
    let selected = new Set();

    root.classList.add("mk-table-ui", "markletto-editor");
    root.dataset.theme = options.theme === "light" ? "light" : "dark";
    root.innerHTML =
        '<div class="table-article" data-part="article"></div>' +
        '<div class="floating-toolbar table-toolbar" data-part="toolbar" role="toolbar" ' +
        'aria-label="Table formatting" hidden></div>' +
        '<div class="status" data-part="status" role="status"></div>' + dialogs;
    const bar = $("#toolbar");
    const article = $("#article");
    const mdDialog = $("#md-dialog");
    const mdTitle = mdDialog.querySelector("h2");
    mdTitle.id = uid + "-md-dialog-title";
    mdDialog.setAttribute("aria-labelledby", mdTitle.id);
    const page = root.ownerDocument;
    const win = page.defaultView;
    const isMac = isMacPlatform(win);
    const media = matchMedia("(max-width: 768px), (max-width: 1024px) and (max-height: 480px) and (orientation: landscape)");
    const mobile = () => phone || media.matches;
    const getTable = id => d.tables.find(table => table.id === id);
    const liveTables = () => d.tables.filter(table => !table.deleted);
    const cellEl = (id, row, column) =>
        root.querySelector('table[data-id="' + id + '"] [data-r="' + row + '"][data-c="' + column + '"]');
    const blockEl = id => root.querySelector('.table-block[data-id="' + id + '"]');
    const linkPopoverEl = () => page.getElementById?.("editor-link") || null;

    function serializeCellEditor(edit) {
        const paragraph = edit.view.state.doc.firstChild;
        return serializeCellInline(schema.nodes.table_cell.create(null, paragraph.content));
    }

    function closeEditingLink(edit) {
        if (!edit?.linkAdapter) return;
        const adapter = edit.linkAdapter;
        closeExternalLink(linkPopoverEl(), adapter);
        edit.linkAdapter = null;
        edit.linkTarget = null;
    }

    function discardEditing({keepUpload = false} = {}) {
        if (!editing) return;
        const edit = editing;
        const view = edit.view;
        editing = null;
        if (!keepUpload) edit.upload?.slot.destroy();
        closeEditingLink(edit);
        try { view.destroy(); } catch { /* Already destroyed. */ }
    }

    function refreshEditingToolbar() {
        if (!editing?.view) return;
        for (const [id, kind] of [["strong", "strong"], ["em", "em"], ["strike", "strike"],
            ["underline", "underline"], ["code", "code"]]) {
            const control = $("#" + id);
            if (control) control.setAttribute("aria-pressed", String(activeFormat(editing.view.state, kind)));
        }
    }

    function moveEditingCell(id, row, column, step) {
        if (!editing) return;
        const table = getTable(id);
        if (!table) return;
        commit();
        const next = row * table.head.length + column + step;
        if (next < 0 || next >= rowCount(table) * table.head.length) {
            syncSelection();
            $("#strong")?.focus({preventScroll: true});
            return;
        }
        single(id, Math.floor(next / table.head.length), next % table.head.length);
        syncSelection();
        startEdit(true);
    }

    function applyCellMark(kind) {
        if (!editing) return;
        const tr = applyFormat(editing.view.state, kind);
        if (!tr) return;
        editing.view.dispatch(tr);
        refreshEditingToolbar();
    }

    function cellEditPlugin(id, row, column) {
        return new Plugin({
            props: {
                handleKeyDown(view, event) {
                    if (event.defaultPrevented || event.isComposing) return false;
                    if (event.key === "Escape") {
                        event.preventDefault();
                        event.stopPropagation();
                        if (menu) {
                            closeMenu(true);
                            return true;
                        }
                        cancelEdit();
                        syncSelection();
                        cellEl(id, row, column)?.focus({preventScroll: true});
                        return true;
                    }
                    if (event.key === "Enter" && !event.isComposing) {
                        event.preventDefault();
                        if (event.shiftKey) {
                            const tr = view.state.tr.replaceSelectionWith(schema.nodes.hard_break.create());
                            view.dispatch(tr.scrollIntoView());
                            return true;
                        }
                        commit();
                        syncSelection();
                        cellEl(id, row, column)?.focus({preventScroll: true});
                        return true;
                    }
                    if (event.key === "Tab") {
                        event.preventDefault();
                        moveEditingCell(id, row, column, event.shiftKey ? -1 : 1);
                        return true;
                    }
                    const primary = (event.ctrlKey || event.metaKey) && !event.altKey;
                    const key = typeof event.key === "string" ? event.key.toLowerCase() : "";
                    if (primary && !event.shiftKey && (event.code === "KeyA" || key === "a" || key === "ф")) {
                        event.preventDefault();
                        const maxPos = Math.max(1, view.state.doc.content.size - 1);
                        view.dispatch(view.state.tr.setSelection(
                            TextSelection.create(view.state.doc, 1, maxPos)));
                        return true;
                    }
                    const action = matchShortcut(event, {mac: isMac});
                    if (action === "link") {
                        event.preventDefault();
                        openCellLink();
                        return true;
                    }
                    const mark = MARK_ACTIONS[action];
                    if (mark) {
                        event.preventDefault();
                        applyCellMark(mark);
                        return true;
                    }
                    return false;
                },
                handlePaste(view, event) {
                    const data = event.clipboardData;
                    if (!data?.getData) return false;
                    const types = data.types ? [...data.types] : null;
                    if (types && !types.includes("text/plain")) return false;
                    const text = data.getData("text/plain");
                    if (text == null) return false;
                    event.preventDefault();
                    if (!text) {
                        view.dispatch(view.state.tr.deleteSelection());
                        return true;
                    }
                    const marks = view.state.storedMarks || view.state.selection.$from.marks() || [];
                    const nodes = [];
                    text.replace(/\r\n?/g, "\n").split("\n").forEach((part, index) => {
                        if (index) nodes.push(schema.nodes.hard_break.create());
                        if (part) nodes.push(schema.text(part, marks));
                    });
                    const tr = view.state.tr.replaceSelection(new Slice(Fragment.fromArray(nodes), 0, 0));
                    view.dispatch(tr.scrollIntoView());
                    return true;
                },
            },
        });
    }

    function mountCellEditor(el, id, row, column, options = {}) {
        const label = "Edit " + (row === 0 ? "header" : "cell") + ", column " + (column + 1);
        const initial = options.value ?? cellValue(getTable(id), row, column);
        const mount = make("div", "cell-input-host");
        el.replaceChildren(mount);
        const paragraph = schema.nodes.paragraph.create(null, parseInlineContent(initial));
        const doc = schema.nodes.doc.create(null, [paragraph]);
        const maxPos = Math.max(1, doc.content.size - 1);
        let shared;
        let chooseSelection = state => {
            if (options.selectText) return TextSelection.create(state.doc, 1, maxPos);
            if (options.selection) {
                const from = clamp(options.selection.from, 1, maxPos);
                const to = clamp(options.selection.to, 1, maxPos);
                return TextSelection.create(state.doc, Math.min(from, to), Math.max(from, to));
            }
            return TextSelection.create(state.doc, maxPos, maxPos);
        };
        const initialSelection = chooseSelection({doc});
        const state = EditorState.create({
            doc, selection: initialSelection, storedMarks: options.storedMarks || null,
            plugins: [createHistoryPlugin(), historyShortcutPlugin(), cellEditPlugin(id, row, column)],
        });
        let view;
        view = new EditorView(mount, {
            state,
            attributes: {class: "cell-input cell-rich", role: "textbox", "aria-label": label,
                "aria-multiline": "false", spellcheck: "false"},
            dispatchTransaction(tr) {
                const next = view.state.apply(tr);
                view.updateState(next);
                if (tr.docChanged && shared?.upload) {
                    shared.upload.selection = mapImageSelection(shared.upload.selection, tr);
                }
                if (tr.docChanged && shared?.linkTarget) {
                    const from = tr.mapping.map(shared.linkTarget.range.from, 1);
                    const to = tr.mapping.map(shared.linkTarget.range.to, -1);
                    shared.linkTarget.range = {from: Math.min(from, to), to: Math.max(from, to)};
                }
                refreshEditingToolbar();
                pin();
            },
        });
        shared = {id, r: row, c: column, el, mount, view, upload: options.upload,
            original: options.original ?? initial};
        if (shared.upload) mount.append(shared.upload.slot.dom);
        editing = shared;
        if (options.focus !== false) {
            view.focus({preventScroll: true});
            if (options.selection) {
                try {
                    const selection = chooseSelection(view.state);
                    if (!view.state.selection.eq(selection)) {
                        view.dispatch(view.state.tr.setSelection(selection));
                    }
                } catch { /* Keep the default end selection. */ }
            }
        }
        return shared;
    }

    function setStatus(status) {
        const el = $("#status");
        if (!el) return;
        el.textContent = status;
        clearTimeout(statusTimer);
        statusTimer = setTimeout(() => {
            const current = $("#status");
            if (current) current.textContent = "";
        }, 2500);
    }
    function snapshot() { return JSON.stringify(d); }
    function notify() {
        const now = snapshot();
        if (now !== lastReported) {
            lastReported = now;
            options.onChange?.(clone(d));
        }
        if (!externalHistory) options.onHistoryChange?.({canUndo: !read && back.length > 0, canRedo: !read && forward.length > 0});
        else options.onHistoryChange?.({canUndo: !!options.canUndo, canRedo: !!options.canRedo});
    }
    function save() {
        if (externalHistory) return;
        back.push(snapshot());
        forward = [];
    }
    function history(undo) {
        if (externalHistory) {
            if (read) return;
            if (undo) options.onUndo?.();
            else options.onRedo?.();
            return;
        }
        commit();
        const from = undo ? back : forward;
        const to = undo ? forward : back;
        if (!from.length || read) return;
        to.push(snapshot());
        d = JSON.parse(from.pop());
        resetSelection();
        render();
    }
    function resetSelection() {
        active = null;
        selected.clear();
        anchor = null;
        rangeMode = false;
        drag = null;
    }
    function clearSelection() {
        commit();
        resetSelection();
        closeMenu();
        syncSelection();
    }
    const key = (row, column) => row + "," + column;
    function coords() { return [...selected].map(k => k.split(",").map(Number)); }
    function single(id, row, column) {
        active = {id, r: row, c: column, kind: "cell"};
        selected = new Set([key(row, column)]);
        anchor = [row, column];
        rangeMode = false;
    }
    function rectangle(id, row, column) {
        if (!anchor || active?.id !== id) anchor = [row, column];
        selected.clear();
        for (let i = Math.min(row, anchor[0]); i <= Math.max(row, anchor[0]); i++) {
            for (let j = Math.min(column, anchor[1]); j <= Math.max(column, anchor[1]); j++) {
                selected.add(key(i, j));
            }
        }
        active = {id, r: row, c: column, kind: "range"};
    }
    function bounds() {
        const values = coords();
        if (!values.length) return [active.r, active.r, active.c, active.c];
        return [
            Math.min(...values.map(value => value[0])), Math.max(...values.map(value => value[0])),
            Math.min(...values.map(value => value[1])), Math.max(...values.map(value => value[1])),
        ];
    }
    function selectionFill() {
        const table = getTable(active.id);
        const values = coords().map(([row, column]) => fills(d, table)[row][column]);
        return values.every(value => value === values[0]) ? values[0] ?? 0 : -1;
    }
    function selectionBold() {
        const table = getTable(active.id);
        const values = coords()
            .map(([row, column]) => cellValue(table, row, column))
            .filter(value => value.trim().length > 0);
        return values.length > 0 && values.every(cellIsFullyBold);
    }
    function applyFill(color) {
        if (!validActive() || !selected.size || !Number.isInteger(color) || color < 0 || color > 6) return;
        const table = getTable(active.id);
        if (coords().some(([row, column]) => fills(d, table)[row][column] !== color)) {
            save();
            coords().forEach(([row, column]) => { fills(d, table)[row][column] = color; });
        }
        render();
        if (!editing) $("#fill")?.focus({preventScroll: true});
    }
    function boldCells() {
        commit();
        const table = getTable(active.id);
        const bold = selectionBold();
        let saved = false;
        coords().forEach(([row, column]) => {
            const value = cellValue(table, row, column);
            if (!value.trim()) return;
            const next = toggleCellBold(value, !bold);
            if (next === value) return;
            if (!saved) {
                save();
                saved = true;
            }
            setValue(table, row, column, next);
        });
        render();
        $("#strong")?.focus({preventScroll: true});
    }
    function render() {
        const scrolls = new Map($$(".table-block").map(block =>
            [block.dataset.id, block.querySelector(".table-scroll")?.scrollLeft || 0]));
        const editSnapshot = editing && !read ? {
            id: editing.id,
            upload: editing.upload,
            content: serializeCellEditor(editing),
            selection: {from: editing.view.state.selection.from, to: editing.view.state.selection.to},
            storedMarks: editing.view.state.storedMarks ? [...editing.view.state.storedMarks] : null,
        } : null;
        closeMenu();
        discardEditing({keepUpload: !!editSnapshot?.upload});
        root.classList.toggle("read", read);
        root.classList.toggle("mobile-ui", mobile());
        paint(article, d, {
            read, images, active, onScroll: pin,
            onRestore: id => {
                const table = getTable(id);
                save();
                table.deleted = false;
                table.head = ["", ""];
                table.rows = [["", ""]];
                table.align = ["", ""];
                resizeSettings(d, table, defaultTableFills(table.head.length, table.rows.length));
                single(id, 0, 0);
                render();
            },
            onAdd: (id, axis) => {
                const table = getTable(id);
                if (active?.id !== id) single(id, 0, 0);
                change(axis, axis === "row" ? rowCount(table) : table.head.length, "insert");
            },
        });
        for (const block of $$(".table-block")) {
            const scroll = block.querySelector(".table-scroll");
            if (scroll) scroll.scrollLeft = scrolls.get(block.dataset.id) || 0;
        }
        let restored = false;
        if (editSnapshot && active && active.id === editSnapshot.id) {
            const table = getTable(active.id);
            if (table && !table.deleted && active.r >= 0 && active.r < rowCount(table) &&
                active.c >= 0 && active.c < table.head.length) {
                const el = cellEl(active.id, active.r, active.c);
                if (el) {
                    mountCellEditor(el, active.id, active.r, active.c, {
                        original: cellValue(table, active.r, active.c),
                        value: editSnapshot.content,
                        selection: editSnapshot.selection,
                        storedMarks: editSnapshot.storedMarks,
                        upload: editSnapshot.upload,
                        focus: false,
                    });
                    restored = true;
                }
            }
        }
        if (!restored) editSnapshot?.upload?.slot.destroy();
        syncSelection();
        updateMode();
        if (restored && editing) {
            try {
                editing.view.focus({preventScroll: true});
                const maxPos = Math.max(1, editing.view.state.doc.content.size - 1);
                const first = clamp(Math.min(editSnapshot.selection.from, editSnapshot.selection.to), 1, maxPos);
                const last = clamp(Math.max(editSnapshot.selection.from, editSnapshot.selection.to), 1, maxPos);
                const desired = TextSelection.create(editing.view.state.doc, first, last);
                if (!editing.view.state.selection.eq(desired)) {
                    editing.view.dispatch(editing.view.state.tr.setSelection(desired));
                }
            } catch { /* Keep the restored editor usable even if selection fails. */ }
            refreshEditingToolbar();
            pin();
        }
        notify();
    }
    function validActive() {
        const table = active && getTable(active.id);
        return !!(table && !table.deleted && active.r >= 0 && active.r < rowCount(table) &&
            active.c >= 0 && active.c < table.head.length && (selected.size || rangeMode));
    }
    function syncSelection() {
        $$(".cell-selected,.cell-editing,.selection-end,.demo-table-hover,.demo-cell-hover")
            .forEach(el => {
                el.classList.remove("cell-selected", "cell-editing", "selection-end",
                    "demo-table-hover", "demo-cell-hover");
                el.removeAttribute("data-selected");
            });
        if (read || !validActive()) {
            bar.hidden = true;
            closeMenu();
            if (!read) {
                $$("table").forEach(table => {
                    table.querySelectorAll("td,th").forEach(el => { el.tabIndex = -1; });
                    if (table.rows[0]?.cells[0]) table.rows[0].cells[0].tabIndex = 0;
                });
            }
            options.onSelectionChange?.(null);
            return;
        }
        const {id, r, c} = active;
        const table = getTable(id);
        for (let ri = 0; ri < rowCount(table); ri++) {
            for (let ci = 0; ci < table.head.length; ci++) {
                const el = cellEl(id, ri, ci);
                if (!el) continue;
                el.tabIndex = ri === r && ci === c ? 0 : -1;
                if (!selected.has(key(ri, ci))) continue;
                el.classList.add("cell-selected");
                el.dataset.selected = "true";
                el.style.setProperty("--selection-edges",
                    [[ri - 1, ci], [ri, ci + 1], [ri + 1, ci], [ri, ci - 1]]
                        .map(([a, b]) => selected.has(key(a, b)) ? "0" : "2px").join(" "));
            }
        }
        if (selected.size) cellEl(id, r, c)?.classList.add("selection-end");
        if (editing) editing.el.classList.add("cell-editing");
        bar.classList.toggle("dragging", !!drag);
        toolbar();
        pin();
        options.onSelectionChange?.({tableId: id, cells: coords(), rangeMode});
    }
    function toolbar() {
        if (!validActive() || read || editing?.linkOpen) {
            bar.hidden = true;
            return;
        }
        bar.hidden = false;
        if (rangeMode && !selected.size) {
            if (!mobile()) {
                bar.hidden = true;
                return;
            }
            bar.innerHTML = button("range", "Done", "", "Finish selection", "range-button");
            $("#range").setAttribute("aria-pressed", "true");
            $("#range").onclick = () => clearSelection();
            return;
        }
        const bold = button("strong", "", "bold", "Bold", "format-button");
        const editExtra = editing
            ? button("em", "", "italic", "Italic", "format-button") +
                button("strike", "", "strikethrough", "Strikethrough", "format-button") +
                button("underline", "", "underline", "Underline", "format-button") +
                button("code", "", "code-xml", "Inline code", "format-button") +
                button("link", "", "link", "Insert link", "format-button") +
                button("image", "", "image", "Insert image", "format-button")
            : "";
        const range = mobile() ? button("range", rangeMode ? "Done" : "Select", "", rangeMode
            ? "Finish selection" : "Select multiple cells", "range-button") : "";
        bar.dataset.blockKind = editing ? "table-text" : "table";
        bar.setAttribute("aria-label", editing ? "Cell text and table formatting" : "Table formatting");
        const fillButton = trigger("fill", "Fill", "Cell fill", sw(selectionFill(), "fill-indicator"));
        const structural = trigger("rows", "Row", "Row actions", icon("rows-3", "trigger-icon")) +
            trigger("cols", "Column", "Column actions", icon("columns-3", "trigger-icon"));
        const table = getTable(active.id);
        const currentAlign = ["left", "center", "right"].includes(table?.align?.[active.c])
            ? table.align[active.c] : "left";
        const alignIcon = {left: "text-align-start", center: "text-align-center", right: "text-align-end"}[currentAlign];
        const extra = trigger("align", "Align", "Column alignment", icon(alignIcon, "trigger-icon")) +
            (editing ? "" : button("delete-table", "", "trash-2", "Delete table", "format-button"));
        bar.innerHTML = rangeMode && mobile()
            ? range + divider + fillButton + divider + bold + structural + extra
            : mobile() && !editing
                ? bold + divider + fillButton + range + divider + structural + extra
                : mobile()
                    ? bold + editExtra + divider + fillButton + divider + structural + range + extra
                    : bold + editExtra + divider + fillButton + divider + structural + extra;
        $("#strong").setAttribute("aria-pressed", String(editing
            ? activeFormat(editing.view.state, "strong") : selectionBold()));
        $("#strong").onclick = () => editing ? applyCellMark("strong") : boldCells();
        if ($("#range")) {
            $("#range").setAttribute("aria-pressed", String(rangeMode));
            $("#range").onclick = () => {
                commit();
                rangeMode = !rangeMode;
                closeMenu();
                syncSelection();
                $("#range").focus({preventScroll: true});
            };
        }
        for (const id of ["rows", "cols", "align", "fill"]) $("#" + id).onclick = () => popup(id);
        if (!editing) $("#delete-table").onclick = deleteActiveTable;
        if (editing) {
            for (const [id, kind] of [["em", "em"], ["strike", "strike"],
                ["underline", "underline"], ["code", "code"]]) {
                $("#" + id).onclick = () => applyCellMark(kind);
            }
            $("#link").onclick = () => openCellLink();
            $("#image").onclick = openCellImage;
            refreshEditingToolbar();
        }
    }
    function closeMenu(focus = false) {
        const current = menu;
        $(".table-popup")?.remove();
        menu = null;
        if (current) {
            const triggerButton = $("#" + current);
            triggerButton?.setAttribute("aria-expanded", "false");
            if (focus) {
                if (editing?.view) editing.view.focus({preventScroll: true});
                else triggerButton?.focus({preventScroll: true});
            }
        }
    }
    function popup(kind) {
        if (!validActive() || !selected.size) return;
        if (menu === kind) {
            closeMenu(true);
            return;
        }
        closeMenu();
        menu = kind;
        const panel = make("div", "type-menu table-popup");
        panel.id = uid + "-menu";
        panel.setAttribute("role", "menu");
        panel.setAttribute("aria-label", $("#" + kind).getAttribute("aria-label"));
        root.append(panel);
        $("#" + kind).setAttribute("aria-controls", panel.id);
        $("#" + kind).setAttribute("aria-expanded", "true");
        const table = getTable(active.id);
        const [r, R, c, C] = bounds();
        if (kind === "fill") {
            panel.classList.add("table-palette");
            if (mobile() && viewport().right - viewport().left < 356) {
                panel.style.gridTemplateColumns = "repeat(4,44px)";
            }
            tableModel.colorNames.forEach((name, index) => {
                const el = make("button");
                el.type = "button";
                el.setAttribute("role", "menuitemradio");
                el.setAttribute("aria-label", name);
                el.title = name;
                el.setAttribute("aria-checked", String(selectionFill() === index));
                el.innerHTML = sw(index);
                el.onclick = () => applyFill(index);
                panel.append(el);
            });
        } else if (kind === "rows") {
            menuItem(panel, "Select row", "", () => selectKind("row"));
            menuItem(panel, "Select table", "", () => selectKind("table"));
            panel.append(make("span", "menu-divider"));
            menuItem(panel, "Insert above", "arrow-up-from-line", () => change("row", r, "insert"), r === 0);
            menuItem(panel, "Insert below", "arrow-down-from-line", () => change("row", R + 1, "insert"));
            menuItem(panel, "Delete row", "trash-2", () => deleteSelected("row"), r === 0, null, true);
        } else if (kind === "cols") {
            menuItem(panel, "Select column", "", () => selectKind("col"));
            panel.append(make("span", "menu-divider"));
            menuItem(panel, "Insert left", "arrow-left-from-line", () => change("col", c, "insert"));
            menuItem(panel, "Insert right", "arrow-right-from-line", () => change("col", C + 1, "insert"));
            menuItem(panel, "Delete column", "trash-2", () => deleteSelected("col"), false, null, true);
        } else {
            const columns = [...new Set(coords().map(value => value[1]))];
            for (const [align, label, alignIcon] of [
                ["left", "Align left", "text-align-start"],
                ["center", "Align center", "text-align-center"],
                ["right", "Align right", "text-align-end"],
            ]) {
                menuItem(panel, label, alignIcon, () => alignColumn(align), false,
                    columns.every(column => (table.align[column] || "left") === align));
            }
        }
        panel.addEventListener("keydown", event => {
            const options = [...panel.querySelectorAll("button:not(:disabled)")];
            const index = options.indexOf(document.activeElement);
            if (["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) {
                event.preventDefault();
                const next = event.key === "Home" ? 0 : event.key === "End" ? options.length - 1
                    : (index + (["ArrowDown", "ArrowRight"].includes(event.key) ? 1 : -1) + options.length) % options.length;
                options[next]?.focus({preventScroll: true});
            }
            if (event.key === "Tab") closeMenu();
        });
        placePopup();
        if (!editing) panel.querySelector('button[aria-checked="true"]')?.focus({preventScroll: true});
        if (!editing && !panel.contains(document.activeElement)) {
            panel.querySelector("button:not(:disabled)")?.focus({preventScroll: true});
        }
    }
    function selectKind(kind) {
        const table = getTable(active.id);
        const {r, c} = active;
        selected.clear();
        for (let i = 0; i < rowCount(table); i++) {
            for (let j = 0; j < table.head.length; j++) {
                if (kind === "table" || (kind === "row" && i === r) || (kind === "col" && j === c)) {
                    selected.add(key(i, j));
                }
            }
        }
        active.kind = kind;
        closeMenu(!!editing);
        syncSelection();
        revealCell();
    }
    function alignColumn(align) {
        const table = getTable(active.id);
        const columns = [...new Set(coords().map(value => value[1]))];
        if (columns.some(column => table.align[column] !== align)) {
            save();
            columns.forEach(column => { table.align[column] = align; });
        }
        render();
        revealCell();
        setStatus("Column aligned " + align);
    }
    function deleteSelected(axis) {
        const table = getTable(active.id);
        const tableFills = fills(d, table);
        const indices = [...new Set(coords().map(value => value[axis === "row" ? 0 : 1]))]
            .sort((a, b) => b - a);
        if (!indices.length || (axis === "row" && indices.includes(0))) return;
        if (axis === "col" && indices.length === table.head.length) {
            closeMenu();
            deleteActiveTable();
            return;
        }
        const editCell = editing ? {r: active.r, c: active.c} : null;
        const deletesEdited = !!editCell && indices.includes(axis === "row" ? editCell.r : editCell.c);
        save();
        const {id, r, c} = active;
        for (const index of indices) {
            if (axis === "row") {
                table.rows.splice(index - 1, 1);
                tableFills.splice(index, 1);
            } else {
                [table.head, ...table.rows].forEach(row => row.splice(index, 1));
                tableFills.forEach(row => row.splice(index, 1));
                table.align.splice(index, 1);
            }
        }
        if (editCell && !deletesEdited) {
            const removedBefore = indices.filter(index => index < (axis === "row" ? editCell.r : editCell.c)).length;
            single(id,
                axis === "row" ? editCell.r - removedBefore : editCell.r,
                axis === "col" ? editCell.c - removedBefore : editCell.c);
        } else {
            if (deletesEdited) discardEditing();
            single(id, Math.min(r, rowCount(table) - 1), Math.min(c, table.head.length - 1));
        }
        render();
        revealCell();
        if (deletesEdited) cellEl(active.id, active.r, active.c)?.focus({preventScroll: true});
        setStatus("Deleted " + (axis === "row" ? "row" : "column"));
    }
    function change(axis, index, action, count = 1) {
        const table = getTable(active.id);
        const tableFills = fills(d, table);
        if (axis === "row" && index === 0) return;
        if (axis === "col" && action === "delete" && count >= table.head.length) {
            closeMenu();
            deleteActiveTable();
            return;
        }
        const editCell = editing ? {r: active.r, c: active.c} : null;
        let deletesEdited = false;
        if (editCell) {
            if (action === "insert") {
                // Inserting before the edited cell shifts its coordinates; afterwards it stays put.
            } else if (axis === "row") {
                deletesEdited = editCell.r >= index && editCell.r < index + count;
            } else {
                deletesEdited = editCell.c >= index && editCell.c < index + count;
            }
        }
        save();
        let {id, r, c} = active;
        if (axis === "row") {
            if (action === "insert") {
                table.rows.splice(index - 1, 0, Array(table.head.length).fill(""));
                tableFills.splice(index, 0, Array(table.head.length).fill(0));
            } else {
                table.rows.splice(index - 1, count);
                tableFills.splice(index, count);
            }
            if (editCell) r = action === "insert" && editCell.r >= index ? editCell.r + 1 : editCell.r;
            else r = Math.min(index, rowCount(table) - 1);
            if (editCell && !deletesEdited && action !== "insert") {
                r = editCell.r >= index + count ? editCell.r - count : editCell.r;
            }
            if (editCell) c = editCell.c;
        } else {
            const rows = [table.head, ...table.rows];
            if (action === "insert") {
                rows.forEach(row => row.splice(index, 0, ""));
                tableFills.forEach((row, rowIndex) => row.splice(index, 0, rowIndex === 0 ? TABLE_HEADER_FILL : 0));
                table.align.splice(index, 0, "");
            } else {
                rows.forEach(row => row.splice(index, count));
                tableFills.forEach(row => row.splice(index, count));
                table.align.splice(index, count);
            }
            if (editCell) c = action === "insert" && editCell.c >= index ? editCell.c + 1 : editCell.c;
            else c = Math.min(index, table.head.length - 1);
            if (editCell && !deletesEdited && action !== "insert") {
                c = editCell.c >= index + count ? editCell.c - count : editCell.c;
            }
            if (editCell) r = editCell.r;
        }
        if (deletesEdited) {
            discardEditing();
            single(id, Math.min(r, rowCount(table) - 1), Math.min(c, table.head.length - 1));
        } else if (editCell) {
            single(id, r, c);
        } else {
            single(id, r, c);
        }
        render();
        revealCell();
        if (deletesEdited) cellEl(id, active.r, active.c)?.focus({preventScroll: true});
        setStatus((action === "insert" ? "Added " : "Deleted ") + (axis === "row" ? "row" : "column"));
    }
    function deleteActiveTable() {
        const id = active?.id;
        if (!id) return;
        const table = getTable(id);
        if (!table || table.deleted) return;
        if (editing) cancelEdit();
        closeMenu();
        save();
        table.deleted = true;
        resetSelection();
        render();
        setStatus("Table deleted");
    }
    function linkSegments(state) {
        const paragraph = state.doc.firstChild;
        const segments = [];
        if (!paragraph) return segments;
        const linkType = schema.marks.link;
        let position = 1;
        paragraph.forEach(child => {
            const from = position;
            const to = position + child.nodeSize;
            position = to;
            const mark = linkType.isInSet(child.marks || []);
            if (!mark?.attrs?.href) return;
            const last = segments[segments.length - 1];
            if (last && last.href === mark.attrs.href && last.to === from) last.to = to;
            else segments.push({href: mark.attrs.href, from, to});
        });
        return segments;
    }

    function findLinkSelection(state) {
        const {selection, doc} = state;
        const segments = linkSegments(state);
        if (selection.empty) {
            const hrefs = [];
            const addMarks = marks => {
                const mark = schema.marks.link.isInSet(marks || []);
                if (mark?.attrs?.href && !hrefs.includes(mark.attrs.href)) hrefs.push(mark.attrs.href);
            };
            const $pos = selection.$from;
            addMarks($pos.marks?.());
            addMarks(state.storedMarks);
            addMarks($pos.nodeBefore?.marks);
            addMarks($pos.nodeAfter?.marks);
            const pos = selection.from;
            let segment = segments.find(item => item.from <= pos && pos <= item.to &&
                (!hrefs.length || hrefs.includes(item.href)));
            if (!segment && hrefs.length) {
                segment = segments.find(item => item.href === hrefs[0] && item.from <= pos && pos <= item.to);
            }
            return segment ? {href: segment.href, range: {from: segment.from, to: segment.to}} : null;
        }
        if (selection.to <= selection.from) return null;
        let href = null;
        let allLinked = true;
        let hasText = false;
        doc.nodesBetween(selection.from, selection.to, (node, pos) => {
            if (!node.isText) return;
            const start = Math.max(selection.from, pos);
            const end = Math.min(selection.to, pos + node.nodeSize);
            if (end <= start) return;
            if (!node.text.slice(start - pos, end - pos).trim()) return;
            hasText = true;
            const mark = schema.marks.link.isInSet(node.marks);
            if (!mark?.attrs?.href) {
                allLinked = false;
                return;
            }
            if (href && href !== mark.attrs.href) allLinked = false;
            else href = mark.attrs.href;
        });
        const range = {from: selection.from, to: selection.to};
        if (hasText && allLinked && href) {
            const container = segments.find(item => item.href === href &&
                item.from <= selection.from && item.to >= selection.to);
            return {href, range: container ? {from: container.from, to: container.to} : range};
        }
        return {href: null, range};
    }

    function createCellLinkAdapter(edit, target) {
        const view = edit.view;
        let stableRect = null;
        const adapter = {
            anchorRect() {
                if (stableRect) return stableRect;
                try {
                    const selection = win.getSelection?.();
                    if (selection?.rangeCount) {
                        const range = selection.getRangeAt(0);
                        if (view.dom.contains(range.commonAncestorContainer)) {
                            const rect = range.getBoundingClientRect?.();
                            if (rect && (rect.width || rect.height)) {
                                stableRect = rect;
                                return rect;
                            }
                        }
                    }
                } catch { /* Fall back to the cell rectangle. */ }
                const cellRect = edit.el?.getBoundingClientRect?.();
                if (cellRect && (cellRect.width || cellRect.height)) {
                    stableRect = cellRect;
                    return cellRect;
                }
                stableRect = view.dom.getBoundingClientRect?.() || {left: 0, right: 0, top: 0, bottom: 0};
                return stableRect;
            },
            onShow() {
                edit.linkOpen = true;
                closeMenu();
                bar.hidden = true;
            },
            onClose() {
                edit.linkOpen = false;
                if (edit.linkAdapter === adapter) {
                    edit.linkAdapter = null;
                    edit.linkTarget = null;
                }
                if (editing !== edit) return;
                syncSelection();
                view.focus({preventScroll: true});
            },
            applyLink(href) {
                if (editing !== edit) return false;
                const state = view.state;
                const maxPos = Math.max(1, state.doc.content.size - 1);
                const from = clamp(Math.min(target.range.from, target.range.to), 1, maxPos);
                const to = clamp(Math.max(target.range.from, target.range.to), 1, maxPos);
                if (to <= from) return false;
                if (target.href && href === target.href) {
                    try { view.dispatch(view.state.tr.setSelection(
                        TextSelection.create(view.state.doc, from, to))); } catch { /* Ignore. */ }
                    return true;
                }
                const range = TextSelection.create(state.doc, from, to);
                const tr = applyFormat(state, "link", href, range);
                if (!tr) return false;
                try { tr.setSelection(TextSelection.create(tr.doc, from, to)); } catch { /* Ignore. */ }
                target.range = {from, to};
                target.href = href;
                view.dispatch(tr);
                view.focus({preventScroll: true});
                return true;
            },
            removeLink() {
                if (editing !== edit) return false;
                const state = view.state;
                const maxPos = Math.max(1, state.doc.content.size - 1);
                const from = clamp(Math.min(target.range.from, target.range.to), 1, maxPos);
                const to = clamp(Math.max(target.range.from, target.range.to), 1, maxPos);
                if (to <= from) return false;
                const range = TextSelection.create(state.doc, from, to);
                const tr = applyFormat(state, "link", "", range);
                if (!tr) return false;
                try { tr.setSelection(TextSelection.create(tr.doc, from, to)); } catch { /* Ignore. */ }
                view.dispatch(tr);
                view.focus({preventScroll: true});
                target.href = "";
                return true;
            },
        };
        return adapter;
    }

    function openCellLink() {
        if (!editing) return false;
        const edit = editing;
        const info = findLinkSelection(edit.view.state);
        if (!info) return false;
        const target = {href: info.href || "", range: {from: info.range.from, to: info.range.to}};
        try {
            edit.view.dispatch(edit.view.state.tr.setSelection(
                TextSelection.create(edit.view.state.doc, target.range.from, target.range.to)));
        } catch { /* Selection is already close enough. */ }
        const adapter = createCellLinkAdapter(edit, target);
        edit.linkAdapter = adapter;
        edit.linkTarget = target;
        const mode = target.href ? "view" : "add";
        const opened = openExternalLink(linkPopoverEl(), adapter, {mode, href: target.href});
        if (!opened) {
            edit.linkAdapter = null;
            edit.linkTarget = null;
        }
        return opened;
    }

    function mapImageSelection(bookmark, tr) {
        const selection = bookmark.resolve(tr.before);
        if (selection.empty) return bookmark.map(tr.mapping);
        // Keep typing at either edge out of the replacement. If the selected
        // content itself changed, insert next to it instead of overwriting edits.
        const from = tr.mapping.map(selection.from, 1);
        const to = tr.mapping.map(selection.to, -1);
        if (to <= from || !tr.before.slice(selection.from, selection.to).eq(tr.doc.slice(from, to))) {
            return TextSelection.create(tr.doc, Math.max(from, to)).getBookmark();
        }
        if (selection.anchor > selection.head) return TextSelection.create(tr.doc, to, from).getBookmark();
        return TextSelection.create(tr.doc, from, to).getBookmark();
    }

    function openCellImage() {
        if (!editing || !options.mountInlineImage) return;
        const selection = editing.view.state.selection.getBookmark();
        if (editing.upload) {
            if (editing.upload.slot.open()) editing.upload.selection = selection;
            return;
        }
        // A table repaint can replace the view while the same cell is still being edited.
        const upload = {selection};
        function finish(src) {
            if (editing?.upload !== upload) return;
            const {view} = editing;
            editing.upload = null;
            upload.slot.destroy();
            const selection = upload.selection.resolve(view.state.doc);
            if (src) {
                const image = schema.nodes.image.create({src, alt: ""});
                const tr = view.state.tr.replaceWith(selection.from, selection.to, image);
                if (!editing.linkOpen) tr.setSelection(TextSelection.create(tr.doc, selection.from + image.nodeSize));
                dispatchBlockChange(view, tr);
            } else {
                view.dispatch(view.state.tr.setSelection(selection));
            }
            if (!editing.linkOpen) view.focus();
            pin();
        }
        upload.slot = options.mountInlineImage(finish, () => finish(null));
        editing.upload = upload;
        editing.mount.append(upload.slot.dom);
        pin();
        upload.slot.open();
    }

    function startEdit(selectText = false) {
        if (read || !validActive() || !selected.size) return;
        commit();
        const table = getTable(active.id);
        single(active.id, active.r, active.c);
        const {id, r, c} = active;
        const el = cellEl(id, r, c);
        if (!el) return;
        const original = cellValue(table, r, c);
        mountCellEditor(el, id, r, c, {original, value: original, selectText});
        syncSelection();
        refreshEditingToolbar();
        pin();
    }

    function finishEdit(apply) {
        if (!editing) return;
        const edit = editing;
        const {id, r, c, el, original} = edit;
        const table = getTable(id);
        const value = apply ? serializeCellEditor(edit) : original;
        discardEditing();
        if (apply && value !== original) {
            save();
            setValue(table, r, c, value);
        }
        const content = make("div", "cell-content");
        content.innerHTML = inline(value);
        el.replaceChildren(content);
        el.classList.remove("cell-editing");
        notify();
    }

    function commit() { finishEdit(true); }
    function cancelEdit() { finishEdit(false); }

    function openDialog(dialog) {
        closeMenu();
        dialog.showModal();
    }
    let mdTarget = null;
    function openMarkdown() {
        commit();
        const table = (active && getTable(active.id)) || liveTables()[0];
        if (!table) {
            setStatus("Add a table first");
            return;
        }
        mdTarget = table.id;
        $("#md-text").value = exportTable(table);
        $("#md-error").textContent = "";
        $("#copy").textContent = "Copy";
        openDialog(mdDialog);
        $("#md-text").focus();
    }
    $("#md-cancel").onclick = () => mdDialog.close();
    $("#md-apply").onclick = () => {
        const parsed = parseTable($("#md-text").value);
        if (!parsed) {
            $("#md-error").textContent = "Enter one GFM table with matching header and delimiter columns. No extra block elements.";
            return;
        }
        const table = getTable(mdTarget);
        save();
        const old = fills(d, table);
        Object.assign(table, parsed);
        resizeSettings(d, table, old);
        single(table.id, 0, 0);
        mdDialog.close();
        render();
    };
    $("#copy").onclick = async () => {
        try {
            await navigator.clipboard.writeText($("#md-text").value);
            $("#copy").textContent = "Copied";
        } catch {
            $("#md-text").select();
            $("#copy").textContent = document.execCommand("copy") ? "Copied" : "Use Ctrl+C";
        }
    };
    $("#md-text").addEventListener("keydown", event => {
        if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
            event.preventDefault();
            $("#md-apply").click();
        }
    });
    function activate(el, extend = false, focus = true) {
        const id = el.closest("table").dataset.id;
        const row = Number(el.dataset.r);
        const column = Number(el.dataset.c);
        if (editing?.el === el) return;
        if (editing) commit();
        closeMenu();
        if (extend && active?.id === id) rectangle(id, row, column);
        else single(id, row, column);
        syncSelection();
        if (focus) el.focus({preventScroll: true});
    }
    function tapCell(el, repeat) {
        const id = el.closest("table").dataset.id;
        const row = +el.dataset.r;
        const column = +el.dataset.c;
        const same = active && active.id === id && active.r === row && active.c === column && selected.size === 1;
        if (rangeMode && active?.id === id) {
            closeMenu();
            const cellKey = key(row, column);
            if (selected.has(cellKey)) selected.delete(cellKey);
            else selected.add(cellKey);
            const last = selected.has(cellKey) ? [row, column] : (coords().at(-1) || [row, column]);
            active = {id, r: last[0], c: last[1], kind: "range"};
            syncSelection();
            el.focus({preventScroll: true});
            requestAnimationFrame(revealCell);
            return;
        }
        activate(el);
        if (repeat && same) startEdit();
        else if (mobile()) requestAnimationFrame(revealCell);
    }
    listen(document, "pointerdown", event => {
        if (read) return;
        const target = event.target?.nodeType === 1 ? event.target : event.target?.parentElement;
        if (target?.closest?.("#editor-link, .link-popover")) return;
        const within = root.contains(event.target);
        const el = within ? target?.closest?.("td[data-r],th[data-r]") : null;
        if (el) {
            if (target.closest(".image-cell-upload")) return;
            if (target.closest(".cell-input")) return;
            if (editing && editing.el === el) {
                // A click in the cell padding keeps editing active and moves the
                // caret near the pointer instead of starting a cell range drag.
                const view = editing.view;
                const rect = view.dom.getBoundingClientRect?.();
                const point = rect ? {
                    left: clamp(event.clientX, rect.left + 1, Math.max(rect.left + 1, rect.right - 1)),
                    top: clamp(event.clientY, rect.top + 1, Math.max(rect.top + 1, rect.bottom - 1)),
                } : {left: event.clientX, top: event.clientY};
                const coords = view.posAtCoords?.(point);
                if (coords && Number.isInteger(coords.pos)) {
                    try {
                        const maxPos = Math.max(1, view.state.doc.content.size - 1);
                        const pos = clamp(coords.pos, 1, maxPos);
                        view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, pos)));
                    } catch { /* Keep the current caret if the click cannot be mapped. */ }
                }
                event.preventDefault();
                view.focus({preventScroll: true});
                return;
            }
            if (event.pointerType === "touch" || phone) {
                touchCandidate = {id: event.pointerId, x: event.clientX, y: event.clientY, el};
                return;
            }
            if (event.button !== 0) return;
            event.preventDefault();
            if (rangeMode) {
                tapCell(el, false);
                return;
            }
            activate(el, event.shiftKey);
            drag = {id: event.pointerId, tableId: active.id};
            bar.classList.add("dragging");
            return;
        }
        if (within && event.target.closest(".table-toolbar,.table-popup")) {
            if (editing) event.preventDefault();
            return;
        }
        if (within && event.target.closest("dialog,.add,.empty-slot")) return;
        if (options.isExternalControl?.(event.target)) return;
        if (active) clearSelection();
    });
    listen(document, "pointermove", event => {
        if (editing || drag?.id !== event.pointerId || read) return;
        const el = document.elementFromPoint(event.clientX, event.clientY)?.closest("td[data-r],th[data-r]");
        if (el && root.contains(el) && el.closest("table").dataset.id === drag.tableId &&
            (+el.dataset.r !== active.r || +el.dataset.c !== active.c)) {
            rectangle(drag.tableId, +el.dataset.r, +el.dataset.c);
            syncSelection();
        }
    });
    listen(document, "pointerup", event => {
        if (drag?.id === event.pointerId) {
            drag = null;
            syncSelection();
        }
        if (touchCandidate?.id !== event.pointerId) return;
        const candidate = touchCandidate;
        touchCandidate = null;
        if (Math.hypot(event.clientX - candidate.x, event.clientY - candidate.y) < 9 &&
            candidate.el.isConnected) tapCell(candidate.el, true);
    });
    listen(document, "pointercancel", () => {
        touchCandidate = null;
        if (drag) {
            drag = null;
            syncSelection();
        }
    });
    listen(root, "dblclick", event => {
        if (read || editing || rangeMode || event.target.closest(".cell-input")) return;
        const el = event.target.closest("td[data-r],th[data-r]");
        if (el) {
            activate(el);
            startEdit();
        }
    });
    listen(root, "click", event => {
        if (read) return;
        const anchor = event.target.closest?.("table a");
        if (!anchor) return;
        event.preventDefault();
        const href = anchor.getAttribute("href") || "";
        const openAnchorLink = () => {
            if (!editing) return;
            const segment = linkSegments(editing.view.state).find(item => item.href === href);
            if (!segment) return;
            try {
                editing.view.dispatch(editing.view.state.tr.setSelection(
                    TextSelection.create(editing.view.state.doc, segment.from, segment.to)));
            } catch { /* Ignore positions that cannot be selected. */ }
            openCellLink();
        };
        if (editing) {
            openAnchorLink();
            return;
        }
        const el = anchor.closest("td[data-r],th[data-r]");
        if (!el) return;
        activate(el);
        startEdit(false);
        openAnchorLink();
    });
    // After menu actions focus can move off the table root; Escape still cancels
    // the current cell selection while no dialog is open.
    listen(document, "keydown", event => {
        if (event.defaultPrevented || read || mdDialog.open) return;
        if (event.key !== "Escape") return;
        if (menu) return;
        if (!active || editing) return;
        event.preventDefault();
        clearSelection();
    });
    listen(root, "beforeinput", event => {
        if (read || editing) return;
        if (event.inputType !== "historyUndo" && event.inputType !== "historyRedo") return;
        event.preventDefault();
        history(event.inputType === "historyUndo");
    });
    listen(root, "keydown", event => {
        if (mdDialog.open || read) return;
        if (event.key === "Escape") {
            if (menu) {
                event.preventDefault();
                closeMenu(true);
            } else if (!editing) {
                event.preventDefault();
                clearSelection();
            }
            return;
        }
        if (!editing) {
            const action = historyShortcut(event);
            if (action) {
                event.preventDefault();
                history(action === "undo");
                return;
            }
        }
        if ((event.ctrlKey || event.metaKey) && !editing && event.key.toLowerCase() === "b" && validActive()) {
            event.preventDefault();
            boldCells();
            return;
        }
        if (editing || event.target.closest(".table-popup,.table-toolbar")) return;
        const cell = event.target.closest("td[data-r],th[data-r]");
        if (!cell) return;
        if (!active || active.id !== cell.closest("table").dataset.id) activate(cell);
        if (["Enter", "F2"].includes(event.key)) {
            event.preventDefault();
            startEdit();
            return;
        }
        if (event.key.startsWith("Arrow")) {
            event.preventDefault();
            const table = getTable(active.id);
            let row = active.r;
            let column = active.c;
            row = Math.max(0, Math.min(rowCount(table) - 1,
                row + (event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0)));
            column = Math.max(0, Math.min(table.head.length - 1,
                column + (event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0)));
            activate(cellEl(table.id, row, column), event.shiftKey);
            revealCell();
        }
        if (event.key === "|" && !editing) {
            event.preventDefault();
            openMarkdown();
        }
    });
    function viewport() {
        const v = window.visualViewport;
        const width = document.documentElement.clientWidth;
        const height = document.documentElement.clientHeight;
        const frame = options.viewportElement?.getBoundingClientRect() || root.getBoundingClientRect();
        return {
            left: Math.max(v?.offsetLeft || 0, phone ? frame.left : 0),
            right: Math.min((v?.offsetLeft || 0) + (v?.width || width), phone ? frame.right : width),
            top: v?.offsetTop || 0,
            bottom: (v?.offsetTop || 0) + (v?.height || height),
        };
    }
    function placePopup() {
        if (!menu) return;
        const panel = $(".table-popup");
        const anchorButton = $("#" + menu);
        if (!panel || !anchorButton) return;
        const target = anchorButton.getBoundingClientRect();
        const barRect = bar.getBoundingClientRect();
        const v = viewport();
        const above = barRect.top - panel.offsetHeight - 8;
        const below = barRect.bottom + 8;
        let y = mobile() || menu === "fill" || below + panel.offsetHeight > v.bottom - 8 ? above : below;
        if (!mobile() && y < v.top + 8) y = below;
        panel.style.maxHeight = Math.max(70, v.bottom - v.top - 16) + "px";
        panel.style.left = clamp(target.left, v.left + 8, v.right - panel.offsetWidth - 8) + "px";
        panel.style.top = clamp(y, v.top + 8, v.bottom - panel.offsetHeight - 8) + "px";
    }
    function pin() {
        if (read || !validActive() || editing?.linkOpen) {
            bar.hidden = true;
            return;
        }
        const cell = cellEl(active.id, active.r, active.c);
        const scroll = blockEl(active.id)?.querySelector(".table-scroll");
        if (!cell || !scroll) return;
        const v = viewport();
        const cellRect = cell.getBoundingClientRect();
        const scrollRect = scroll.getBoundingClientRect();
        const [br, bR, bc, bC] = bounds();
        const br1 = cellEl(active.id, br, bc).getBoundingClientRect();
        const br2 = cellEl(active.id, bR, bC).getBoundingClientRect();
        if (!mobile() && (br2.bottom < v.top || br1.top > v.bottom ||
            br2.right < scrollRect.left || br1.left > scrollRect.right)) {
            bar.hidden = true;
            closeMenu();
            return;
        }
        bar.hidden = false;
        if (mobile()) {
            const keyboard = root.dataset.keyboard === "true";
            const dock = options.dockElement?.getBoundingClientRect();
            const bottom = keyboard ? Math.max(8, innerHeight - v.bottom + 8)
                : Math.max(8, dock ? innerHeight - dock.top + 4 : innerHeight - v.bottom + 8);
            bar.style.left = (v.left + 8) + "px";
            bar.style.right = "auto";
            bar.style.top = "auto";
            bar.style.bottom = bottom + "px";
            bar.style.width = Math.max(0, v.right - v.left - 16) + "px";
        } else {
            bar.style.right = "auto";
            bar.style.bottom = "auto";
            bar.style.width = "max-content";
            const [r, R, col, C] = bounds();
            const first = cellEl(active.id, r, col).getBoundingClientRect();
            const last = cellEl(active.id, R, C).getBoundingClientRect();
            const x1 = Math.max(first.left, scrollRect.left, v.left);
            const x2 = Math.min(last.right, scrollRect.right, v.right);
            const x = (x1 + x2 - bar.offsetWidth) / 2;
            const above = first.top - bar.offsetHeight - 8;
            const y = above >= v.top + 8 ? above : last.bottom + 8;
            bar.style.left = clamp(x, v.left + 8, v.right - bar.offsetWidth - 8) + "px";
            bar.style.top = clamp(y, v.top + 8, v.bottom - bar.offsetHeight - 8) + "px";
        }
        placePopup();
    }
    function revealCell() {
        if (!validActive()) return;
        const el = cellEl(active.id, active.r, active.c);
        if (!el) return;
        const scroll = blockEl(active.id).querySelector(".table-scroll");
        const r = el.getBoundingClientRect();
        const scrollRect = scroll.getBoundingClientRect();
        if (r.right > scrollRect.right) scroll.scrollLeft += r.right - scrollRect.right + 3;
        else if (r.left < scrollRect.left) scroll.scrollLeft += r.left - scrollRect.left - 3;
        if (mobile()) {
            pin();
            const now = el.getBoundingClientRect();
            const v = viewport();
            const limit = bar.getBoundingClientRect().top - 10;
            if (now.bottom > limit) window.scrollBy(0, Math.min(now.bottom - limit, now.top - v.top - 10));
            else if (now.top < v.top + 10) window.scrollBy(0, now.top - v.top - 10);
        }
        pin();
    }
    function keyboard() {
        const v = window.visualViewport;
        const offset = v && Math.abs(v.scale - 1) < 0.01 ? Math.max(0, innerHeight - v.height - v.offsetTop) : 0;
        const was = root.dataset.keyboard === "true";
        root.dataset.keyboard = String(offset >= 60 && !!editing);
        options.onKeyboardChange?.(root.dataset.keyboard === "true");
        pin();
        if (!was && root.dataset.keyboard === "true") revealCell();
    }
    function updateMode() {
        root.classList.toggle("mobile-ui", mobile());
        pin();
    }
    listen(window, "scroll", pin, {passive: true});
    listen(window, "resize", () => {
        updateMode();
        keyboard();
    });
    listen(window.visualViewport, "resize", keyboard);
    listen(window.visualViewport, "scroll", keyboard);
    listen(bar, "scroll", placePopup, {passive: true});
    document.fonts?.ready?.then?.(() => { if (!signal.aborted) pin(); });

    const api = {
        getDocument() {
            commit();
            return clone(d);
        },
        peekDocument() {
            return clone(d);
        },
        setDocument(next) {
            if (externalHistory) cancelEdit();
            else commit();
            d = normalizeDoc(next);
            back = [];
            forward = [];
            lastReported = snapshot();
            resetSelection();
            render();
        },
        setTheme(theme) {
            root.dataset.theme = theme === "dark" ? "dark" : "light";
            closeMenu();
            syncSelection();
        },
        setRead(value) {
            commit();
            read = !!value;
            resetSelection();
            render();
        },
        setMobilePreview(value) {
            phone = !!value;
            updateMode();
            closeMenu();
            syncSelection();
        },
        undo() { history(true); },
        redo() { history(false); },
        clearSelection,
        selectCells(id, cells, {mode = false, reveal = false} = {}) {
            const table = getTable(id);
            if (read || !table || table.deleted) return false;
            const valid = cells.filter(([row, column]) =>
                Number.isInteger(row) && Number.isInteger(column) &&
                row >= 0 && row < rowCount(table) && column >= 0 && column < table.head.length);
            if (!valid.length) {
                clearSelection();
                return false;
            }
            commit();
            closeMenu();
            const [r, c] = valid.at(-1);
            active = {id, r, c, kind: "range"};
            anchor = valid[0];
            selected = new Set(valid.map(([row, column]) => key(row, column)));
            rangeMode = mode;
            syncSelection();
            if (reveal) revealCell();
            return true;
        },
        editCell(id, row, column, {selectText = false} = {}) {
            if (api.selectCells(id, [[row, column]], {reveal: true})) startEdit(selectText);
        },
        openMenu(which) {
            if (["rows", "cols", "fill", "align"].includes(which)) popup(which);
        },
        openMarkdown,
        confirmDelete() { if (validActive()) deleteActiveTable(); },
        applyFill,
        destroy() {
            clearTimeout(statusTimer);
            discardEditing();
            abort.abort();
            root.replaceChildren();
            root.classList.remove("mk-table-ui", "markletto-editor", "read", "mobile-ui");
            delete root.dataset.theme;
            delete root.dataset.keyboard;
        },
    };
    render();
    return api;
}
