/* Reusable control markup and DOM helpers for Markletto Table v0.5. */
export const icon = (name, cls = "") => {
    const classes = cls ? ` class="${cls}"` : "";
    return `<svg aria-hidden="true"${classes}><use href="#i-${name}"/></svg>`;
};

export const button = (id, label, ico = "", title = label, cls = "") =>
    `<button type="button" class="${cls}" data-part="${id}" aria-label="${title}" title="${title}">` +
    (ico ? icon(ico) : "") + label + "</button>";

export const divider = '<span class="format-divider" aria-hidden="true"></span>';

export const trigger = (id, label, title, lead = "") =>
    `<button type="button" class="type-trigger table-trigger" data-part="${id}" aria-label="${title}" ` +
    `title="${title}" aria-expanded="false" aria-haspopup="menu">${lead}<span>${label}</span>` +
    icon("chevron-down", "type-chevron") + "</button>";

export function sw(index, cls = "sw") {
    const tile = index === -1
        ? "linear-gradient(135deg,#8883 50%,transparent 50%)"
        : `var(--mkt-fill-${index})`;
    return `<span class="${cls}" style="--tile:${tile}">` +
        (index === 0 ? icon("x") : index === -1 ? icon("minus") : "") + "</span>";
}

export function make(tag, cls = "", text = "") {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text) el.textContent = text;
    return el;
}

export function menuItem(parent, label, ico, fn, disabled = false, checked = null, danger = false) {
    const el = make("button", danger ? "danger" : "");
    el.type = "button";
    el.setAttribute("role", checked === null ? "menuitem" : "menuitemradio");
    if (checked !== null) el.setAttribute("aria-checked", String(checked));
    el.disabled = disabled;
    el.innerHTML = (ico ? icon(ico) : "") + "<span>" + label + "</span>" +
        (checked ? icon("check", "menu-check") : "");
    el.onclick = fn;
    parent.append(el);
    return el;
}

export const dialogs = `
<dialog data-part="md-dialog">
  <h2>Table Markdown</h2>
  <textarea data-part="md-text" aria-label="Table Markdown source" spellcheck="false"></textarea>
  <small>One GFM table. Inline Markdown is supported; extra blocks are not allowed.</small>
  <small data-part="md-error" role="alert"></small>
  <div class="actions">
    <button type="button" data-part="copy">Copy</button>
    <button type="button" data-part="md-cancel">Cancel</button>
    <button type="button" data-part="md-apply" class="primary">Apply</button>
  </div>
</dialog>
<dialog data-part="link-dialog">
  <h2 data-part="link-title">Insert link</h2>
  <label data-part="link-label-text">Link text</label>
  <input data-part="link-label" type="text">
  <label>URL</label>
  <input data-part="link-url" type="text" spellcheck="false">
  <small data-part="link-error" role="alert"></small>
  <div class="actions">
    <button data-part="link-cancel" type="button">Cancel</button>
    <button class="primary" data-part="link-apply" type="button">Insert</button>
  </div>
</dialog>`;
