import {models} from "./catalog.mjs";

export async function evictRejectedArtifact(caches, id, url) {
    const model = models.find(item => item.id === id);
    if (!model || !caches) return false;
    const scope = url === model.library ? "wasm" :
        url === `${model.base}mlc-chat-config.json` ? "config" :
        Object.keys(model.integrity.tokenizer).some(file => url === `${model.base}${file}`) ? "model" : null;
    if (!scope) return false;
    return (await caches.open(`webllm/${scope}`)).delete(url);
}

// WebLLM's hasModelInCache only covers weights. Check the versioned config,
// tokenizer and WASM too, without starting a worker or making a network request.
export async function hasCachedModel(caches, id) {
    const model = models.find(item => item.id === id);
    if (!model || !caches) return false;
    const match = (cache, url) => caches.match(url, {cacheName: `webllm/${cache}`});
    const manifest = await match("model", `${model.base}tensor-cache.json`);
    if (!manifest?.ok) return false;
    const required = await Promise.all([
        match("config", `${model.base}mlc-chat-config.json`),
        ...Object.keys(model.integrity.tokenizer).map(file => match("model", `${model.base}${file}`)),
        match("wasm", model.library),
        ...(model.packageManifest ? [match("config", `${model.base}${model.packageManifest}`)] : []),
    ]);
    if (!required.every(response => response?.ok)) return false;
    const {records} = await manifest.json();
    if (!Array.isArray(records) || records.length !== model.shards) return false;
    const shards = new Set(records.map(record => record?.dataPath));
    for (let i = 0; i < model.shards; ++i) {
        if (!shards.has(`params_shard_${i}.bin`)) return false;
    }
    const cached = await Promise.all([...shards].map(file => match("model", `${model.base}${file}`)));
    return cached.every(response => response?.ok);
}
