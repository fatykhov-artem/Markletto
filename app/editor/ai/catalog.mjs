// WebLLM 0.2.89 prebuilt records, with immutable MLC artifact revisions.
// Sizes include shards, index, config, tokenizer and model WASM (not GPU RAM).
const wasmBase = "https://raw.githubusercontent.com/mlc-ai/binary-mlc-llm-libs/b8abdcc3cf23f1ad9ad72c865377d246961ffdc4/web-llm-models/v0_2_87/base/";
const tokenizerHash = "sha256-wDghF+oynN8JcEETL21zWSS2l5JNb2/DlFcT6WzodTk=";

function model(size, revision, bytes, shards, config, wasm) {
    const id = `Qwen2.5-${size}B-Instruct-q4f32_1-MLC`;
    return {
        id, name: `Qwen2.5 ${size}B Instruct`, bytes, shards,
        base: `https://huggingface.co/mlc-ai/${id}/resolve/${revision}/`,
        library: `${wasmBase}Qwen2-${size}B-Instruct-q4f32_1_cs1k-webgpu.wasm`,
        integrity: {config, model_lib: wasm, tokenizer: {"tokenizer.json": tokenizerHash}},
    };
}

export const models = [
    model("0.5", "8e6ec5f417c7d0e1414703ef619b8a24686e3ab0", 290_845_588, 8,
        "sha256-asELWAWyLILxhn2b5hUw0DdV6HQcK3M18SD/ocFa6PE=",
        "sha256-a6i4+Fvi6G98oWRU0Zm/yD5nLsAQ9PbiZSQMIlBfWCk="),
    model("1.5", "a822ee410075710c9673005eafa017b90136b85d", 881_809_552, 30,
        "sha256-AJeMU16DrFeX+j5uHRBpf5X0+NCje99j60OCBArbLPc=",
        "sha256-jo5he7dldXq4ZVVwVGlnmIDpY22xDCGY0mqg89HujpA="),
];
