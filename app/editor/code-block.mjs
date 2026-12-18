import {Fragment} from "prosemirror-model";
import {schema} from "./markdown.mjs";

export const CODE_LANGUAGES = [
    {id: "text", label: "Plain text"},
    {id: "python", label: "Python"},
    {id: "javascript", label: "JavaScript"},
    {id: "typescript", label: "TypeScript"},
    {id: "html", label: "HTML"},
    {id: "css", label: "CSS"},
    {id: "json", label: "JSON"},
    {id: "sql", label: "SQL"},
    {id: "bash", label: "Bash"},
    {id: "yaml", label: "YAML"},
    {id: "xml", label: "XML"},
    {id: "go", label: "Go"},
    {id: "rust", label: "Rust"},
    {id: "java", label: "Java"},
    {id: "csharp", label: "C#"},
    {id: "cpp", label: "C++"},
];

const labels = new Map(CODE_LANGUAGES.map(language => [language.id, language.label]));
const aliases = new Map([
    ["py", "python"], ["python3", "python"], ["py3", "python"],
    ["js", "javascript"], ["ts", "typescript"],
    ["sh", "bash"], ["shell", "bash"],
    ["yml", "yaml"], ["c#", "csharp"], ["cs", "csharp"],
    ["c++", "cpp"], ["cc", "cpp"], ["cxx", "cpp"], ["htm", "html"],
]);

export function normalizeCodeLanguage(value) {
    const identifier = String(value ?? "").trim().split(/\s+/, 1)[0]?.toLowerCase() || "";
    const canonical = aliases.get(identifier) || identifier;
    return labels.has(canonical) ? canonical : "text";
}

export function languageLabel(id) {
    return labels.get(normalizeCodeLanguage(id));
}

export function paramsForLanguage(id) {
    const language = normalizeCodeLanguage(id);
    return language === "text" ? "" : language;
}

export function languageFromParams(params) {
    return normalizeCodeLanguage(params);
}

// Minimal single-range difference keeps code typing undo groups and cursor
// mapping identical to main-document text edits.
export function minimalTextPatch(before, after) {
    if (before === after) return null;
    let start = 0;
    let beforeEnd = before.length;
    let afterEnd = after.length;
    while (start < beforeEnd && start < afterEnd && before[start] === after[start]) start += 1;
    while (beforeEnd > start && afterEnd > start && before[beforeEnd - 1] === after[afterEnd - 1]) {
        beforeEnd -= 1;
        afterEnd -= 1;
    }
    return {from: start, to: beforeEnd, insert: after.slice(start, afterEnd)};
}

export function codeSettingsFromDoc(doc) {
    const settings = [];
    doc.descendants(node => {
        if (node.type !== schema.nodes.code_block) return true;
        settings.push({
            language: languageFromParams(node.attrs.params),
            collapse: node.attrs.collapse !== false,
        });
        return false;
    });
    return settings;
}

function mapCodeBlocks(node, apply) {
    if (node.type === schema.nodes.code_block) return apply(node);
    if (!node.content.childCount) return node;
    const children = [];
    let changed = false;
    node.forEach(child => {
        const next = mapCodeBlocks(child, apply);
        if (next !== child) changed = true;
        children.push(next);
    });
    return changed ? node.copy(Fragment.fromArray(children)) : node;
}

export function applyCodeSettings(doc, settings) {
    if (!Array.isArray(settings) || !settings.length) return doc;
    let index = 0;
    const next = mapCodeBlocks(doc, node => {
        const setting = settings[index++];
        if (!setting || typeof setting !== "object") return node;
        const collapse = setting.collapse !== false;
        const attrs = {...node.attrs};
        let changed = false;
        if (attrs.collapse !== collapse) {
            attrs.collapse = collapse;
            changed = true;
        }
        const language = normalizeCodeLanguage(setting.language);
        const currentLanguage = languageFromParams(attrs.params);
        if (language !== "text" && currentLanguage === "text" && !String(attrs.params || "").trim()) {
            attrs.params = paramsForLanguage(language);
            changed = true;
        }
        return changed ? node.type.create(attrs, node.content, node.marks) : node;
    });
    return next;
}
