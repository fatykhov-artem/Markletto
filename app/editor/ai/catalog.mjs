import {artifacts} from "./model-artifacts.mjs";

// Keep the effective URL of legacy records and all new references immutable.
const wasmBase = "https://raw.githubusercontent.com/mlc-ai/binary-mlc-llm-libs/b8abdcc3cf23f1ad9ad72c865377d246961ffdc4/web-llm-models/v0_2_87/base/";
const tokenizerHash = "sha256-wDghF+oynN8JcEETL21zWSS2l5JNb2/DlFcT6WzodTk=";

const hf = "https://huggingface.co/";
const general = "General purpose";
const hybrid = "Hybrid reasoning";
const reasoning = "Reasoning";
const apache = "Apache-2.0";
const tokenize = hash => `sha256-${hash}`;
const qwenFamilies = {
    "Qwen3.5": ["201 languages & dialects", "X55NSQGpK5l+RjwfRgVQiLbMpcphplItG59kxLuBy0I=", hybrid],
    "Qwen3": ["119 languages & dialects", "rrEzB6cazY/oGGHZStVKtonfdzMYgJ7tPL55S0SS2uQ=", hybrid],
    "Qwen2.5": ["29+ languages", "wDghF+oynN8JcEETL21zWSS2l5JNb2/DlFcT6WzodTk=", general],
    "Qwen2": ["Multilingual", "98my26SilrGqdsFqNLgiXAwRiXhADUu2a/8JAtcC9bg=", general],
};

function description(stem) {
    const [family, size, mode] = stem.split("-");
    if (qwenFamilies[family]) {
        const [languages, tokenizer, purpose] = qwenFamilies[family];
        const precision = family === "Qwen2.5" && (size === "0.5B" || size === "1.5B") ? " (FP16)" : "";
        return {
            family, parameters: size, name: `${family} ${size}${mode ? " Instruct" : ""}${precision}`,
            languages, tokenizer, purpose, thinking: purpose === hybrid ? "qwen" : null,
            license: stem === "Qwen2.5-3B-Instruct" ? "Qwen Research License" : apache, card: `${hf}Qwen/${stem}`,
        };
    }
    if (family === "Ministral") {
        const thinks = stem.includes("Reasoning");
        return {
            family: "Ministral 3", parameters: "3B", name: `Ministral 3 3B ${thinks ? "Reasoning" : "Instruct"}`,
            languages: "Multilingual", tokenizer: "V3V1YiMksuCZ4mSL4mveteWBX/5m1wBOnj3b9CHba/E=",
            purpose: thinks ? reasoning : general, thinking: thinks ? "ministral" : null,
            license: apache, card: `${hf}mistralai/${stem}`,
        };
    }
    if (family === "DeepSeek") {
        const llama = stem.includes("Llama");
        return {
            family: "DeepSeek R1", parameters: llama ? "8B" : "7B",
            name: `DeepSeek R1 Distill ${llama ? "Llama 8B" : "Qwen 7B"}`,
            languages: null, purpose: reasoning, thinking: "deepseek",
            tokenizer: llama ? "ucnrY6jgMFmRSID5GM0oqIDeyLbhXkRh4f9nfjdD27g=" : "iBRePDJJrcJUbt4nfpgZ1uQF4ZByRW5LUhy8ckvWB3M=",
            license: llama ? "MIT; Llama 3.1 Community License for base model" : "MIT; Apache-2.0 for base model",
            card: `${hf}deepseek-ai/${stem}`,
        };
    }
    if (family === "Phi") return {
        family: "Phi 3.5", parameters: "3.8B", name: "Phi 3.5 Mini Instruct", languages: "23 languages",
        tokenizer: "nirj1mgZ8WPNz+26UHjzo6+BGMJxJJHtYJEvd4hr2m8=", purpose: general, thinking: null,
        license: "MIT", card: `${hf}microsoft/${stem}`,
    };
    if (family === "gemma") return {
        family: "Gemma 4", parameters: "2.3B effective (5.1B with embeddings)", name: "Gemma 4 E2B Instruct",
        languages: "35+ languages", tokenizer: "zI06DONkZszBJ4v5h99fcdsXGbnKa0EYJk9Fy2J7/g8=",
        purpose: hybrid, thinking: "gemma", license: apache, card: `${hf}google/${stem}`,
    };
    throw new Error(`Unknown model family: ${stem}`);
}

function legacyModel(size, revision, bytes, shards, vramMB, config, wasm) {
    const id = `Qwen2.5-${size}B-Instruct-q4f32_1-MLC`;
    const {tokenizer, ...metadata} = description(`Qwen2.5-${size}B-Instruct`);
    return {
        ...metadata, id, name: `Qwen2.5 ${size}B Instruct`, bytes, shards, vramMB,
        features: [], bufferBytes: 0, f16: false,
        base: `https://huggingface.co/mlc-ai/${id}/resolve/${revision}/`,
        library: `${wasmBase}Qwen2-${size}B-Instruct-q4f32_1_cs1k-webgpu.wasm`,
        integrity: {config, model_lib: wasm, tokenizer: {"tokenizer.json": tokenizerHash}},
    };
}

function releasedModel([stem, revision, bytes, shards, vramMB, config, wasm, wasmStem = stem]) {
    const id = `${stem}-q4f16_1-MLC`;
    const {tokenizer, ...metadata} = description(stem);
    const gemma = metadata.family === "Gemma 4";
    return {
        ...metadata, id, bytes, shards, vramMB,
        features: gemma ? ["shader-f16"] : [], bufferBytes: gemma ? 201326592 : 0, f16: true,
        packageManifest: gemma ? "mlc-model-manifest.json" : undefined,
        base: `${hf}mlc-ai/${id}/resolve/${revision}/`,
        library: `${wasmBase}${wasmStem}-q4f16_1_cs${gemma ? "512" : "1k"}-webgpu.wasm`,
        integrity: {config: tokenize(config), model_lib: tokenize(wasm), tokenizer: {"tokenizer.json": tokenize(tokenizer)}},
    };
}

// Presentation order is separate from the service's stable first-run default.
const recommendations = [
    "Qwen3-1.7B-q4f16_1-MLC",
    "Qwen3-4B-q4f16_1-MLC",
    "Phi-3.5-mini-instruct-q4f16_1-MLC",
    "Qwen2.5-1.5B-Instruct-q4f16_1-MLC",
];
export const models = [
    legacyModel("0.5", "8e6ec5f417c7d0e1414703ef619b8a24686e3ab0", 290_845_588, 8, 1060.20,
        "sha256-asELWAWyLILxhn2b5hUw0DdV6HQcK3M18SD/ocFa6PE=",
        "sha256-a6i4+Fvi6G98oWRU0Zm/yD5nLsAQ9PbiZSQMIlBfWCk="),
    legacyModel("1.5", "a822ee410075710c9673005eafa017b90136b85d", 881_809_552, 30, 1888.97,
        "sha256-AJeMU16DrFeX+j5uHRBpf5X0+NCje99j60OCBArbLPc=",
        "sha256-jo5he7dldXq4ZVVwVGlnmIDpY22xDCGY0mqg89HujpA="),
    ...artifacts.map(releasedModel),
].map(model => ({
    ...model, recommended: recommendations.includes(model.id),
    resource: model.vramMB < 2000 ? "Lightweight" : model.vramMB < 4000 ? "Balanced" : "Advanced",
}));

export const orderedModels = [
    ...recommendations.map(id => models.find(model => model.id === id)),
    ...models.filter(model => !model.recommended),
];

export function modelTags(model) {
    return [
        model.languages && {label: model.languages, tone: "neutral"},
        {label: model.purpose, tone: "neutral"},
        model.recommended ? {label: "Recommended", tone: "recommended"} :
            {label: model.resource, tone: model.resource.toLowerCase()},
    ].filter(Boolean);
}
