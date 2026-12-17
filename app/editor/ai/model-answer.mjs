const traces = {
    qwen: ["<think>", "</think>"],
    deepseek: ["<think>", "</think>"],
    ministral: ["[THINK]", "[/THINK]"],
    gemma: ["<|channel>thought", "<channel|>"],
};

// Model-specific leading trace wrappers, not a general Markdown/HTML filter.
export function finalModelText(content, thinking) {
    if (typeof content !== "string") return "";
    if (!thinking) return content;
    const [open, close] = traces[thinking];
    let text = content;
    while (text.trimStart().startsWith(open)) {
        const trace = text.trimStart();
        const end = trace.indexOf(close, open.length);
        if (end === -1) return "";
        // Remove the blank lines separating the trace from the answer, not
        // the Markdown indentation on the answer's first content line.
        text = trace.slice(end + close.length).replace(/^(?:[ \t]*\r?\n)+/, "");
    }
    return text;
}
