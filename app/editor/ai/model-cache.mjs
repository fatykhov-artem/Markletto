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

function modelFileUrls(model, records = []) {
    const base = model.base;
    const urls = new Set([
        `${base}tensor-cache.json`,
        `${base}tokenizer.json`,
        `${base}tokenizer.model`,
        ...Object.keys(model.integrity.tokenizer).map(file => `${base}${file}`),
    ]);
    for (let i = 0; i < model.shards; ++i) urls.add(`${base}params_shard_${i}.bin`);
    for (const record of records) {
        const dataPath = typeof record === "string" ? record : record?.dataPath;
        if (typeof dataPath !== "string" || !dataPath) continue;
        try { urls.add(new URL(dataPath, base).href); } catch { /* Ignore malformed manifest entries. */ }
    }
    return [...urls];
}

export function modelCacheUrls(model, records = []) {
    return modelFileUrls(model, records);
}

export function configCacheUrls(model) {
    return [
        `${model.base}mlc-chat-config.json`,
        ...(model.packageManifest ? [`${model.base}${model.packageManifest}`] : []),
    ];
}

async function cachedResponse(caches, scope, url) {
    // Let CacheStorage failures propagate so callers can distinguish an
    // uncached file from a check that could not be completed.
    const response = await caches.match(url, {cacheName: `webllm/${scope}`});
    return !!response?.ok;
}

async function anyCached(promises) {
    const settled = await Promise.allSettled(promises);
    const failed = settled.find(result => result.status === "rejected");
    if (failed) throw failed.reason;
    return settled.some(result => result.status === "fulfilled" && result.value === true);
}

async function manifestRecords(caches, model) {
    const manifest = await caches.match(`${model.base}tensor-cache.json`, {cacheName: "webllm/model"});
    if (!manifest?.ok) return null;
    try {
        const data = await manifest.json();
        return Array.isArray(data?.records) ? data.records : [];
    } catch {
        return [];
    }
}

// Verify every artifact required by WebLLM before labeling a model Downloaded.
export async function hasCachedModel(caches, id) {
    const model = models.find(item => item.id === id);
    if (!model || !caches) return false;
    const records = await manifestRecords(caches, model);
    if (records === null || records.length !== model.shards) return false;
    const shardPaths = new Set(records.map(record => record?.dataPath));
    for (let i = 0; i < model.shards; ++i) {
        if (!shardPaths.has(`params_shard_${i}.bin`)) return false;
    }
    const required = [
        cachedResponse(caches, "config", `${model.base}mlc-chat-config.json`),
        ...(model.packageManifest ? [cachedResponse(caches, "config", `${model.base}${model.packageManifest}`)] : []),
        ...Object.keys(model.integrity.tokenizer).map(file =>
            cachedResponse(caches, "model", `${model.base}${file}`)),
        cachedResponse(caches, "wasm", model.library),
        ...[...shardPaths].map(path => cachedResponse(caches, "model", new URL(path, model.base).href)),
    ];
    const settled = await Promise.allSettled(required);
    const failed = settled.find(result => result.status === "rejected");
    if (failed) throw failed.reason;
    return settled.every(result => result.status === "fulfilled" && result.value === true);
}

// Detect all known files of a model, including an interrupted download with
// no tensor-cache manifest. Browser cache API errors are not treated as
// absence: callers catch them and mark the model as unverified.
export async function checkModelData(caches, id) {
    const model = models.find(item => item.id === id);
    if (!model || !caches) return false;
    const tokenizerFiles = new Set(["tokenizer.json", "tokenizer.model", ...Object.keys(model.integrity.tokenizer)]);
    const manifestUrls = [];
    const manifest = await caches.match(`${model.base}tensor-cache.json`, {cacheName: "webllm/model"});
    if (manifest?.ok) {
        try {
            const data = await manifest.json();
            if (Array.isArray(data?.records)) {
                for (const record of data.records) {
                    const dataPath = record?.dataPath;
                    if (typeof dataPath !== "string" || !dataPath) continue;
                    try { manifestUrls.push(new URL(dataPath, model.base).href); } catch { /* Ignore malformed entries. */ }
                }
            }
        } catch { /* Corrupt manifest: known file paths are still checked. */ }
    }
    const checks = [
        ...configCacheUrls(model).map(url => cachedResponse(caches, "config", url)),
        ...[...tokenizerFiles].map(file => cachedResponse(caches, "model", `${model.base}${file}`)),
        cachedResponse(caches, "model", `${model.base}tensor-cache.json`),
        ...Array.from({length: model.shards}, (_, i) =>
            cachedResponse(caches, "model", `${model.base}params_shard_${i}.bin`)),
        ...manifestUrls.map(url => cachedResponse(caches, "model", url)),
    ];
    return anyCached(checks);
}

export async function hasModelData(caches, id) {
    return checkModelData(caches, id);
}

function emptyStatus() {
    return {complete: [], local: [], unknown: []};
}

// Complete models are marked Downloaded; local includes verified partial
// downloads so leftovers can be removed. CacheStorage failures are reported
// separately instead of masquerading as an empty cache.
export async function getModelCacheStatus(caches) {
    if (!caches) return emptyStatus();
    const libraryCounts = new Map();
    for (const model of models) {
        libraryCounts.set(model.library, (libraryCounts.get(model.library) || 0) + 1);
    }
    const complete = [];
    const local = [];
    const unknown = new Set();
    const completeSet = new Set();
    for (const model of models) {
        try {
            if (await hasCachedModel(caches, model.id)) {
                complete.push(model.id);
                completeSet.add(model.id);
            }
        } catch {
            unknown.add(model.id);
        }
    }
    for (const model of models) {
        if (completeSet.has(model.id) || unknown.has(model.id)) continue;
        try {
            if (await checkModelData(caches, model.id)) {
                local.push(model.id);
            } else if (libraryCounts.get(model.library) === 1 &&
                await cachedResponse(caches, "wasm", model.library)) {
                local.push(model.id);
            }
        } catch {
            unknown.add(model.id);
        }
    }
    return {complete, local: [...complete, ...local], unknown: [...unknown]};
}
