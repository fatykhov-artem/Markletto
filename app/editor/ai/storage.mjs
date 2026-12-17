// Browser storage estimates for the local AI model catalog.
// These values describe CacheStorage/quota, not RAM or GPU VRAM.
export function storageFreeBytes(estimate) {
    const quota = Number(estimate?.quota);
    const usage = Number(estimate?.usage);
    if (!Number.isFinite(quota) || !Number.isFinite(usage) || quota < 0 || usage < 0) return null;
    return Math.max(0, quota - usage);
}

export function formatStorageSize(bytes) {
    if (!Number.isFinite(bytes) || bytes < 0) return null;
    if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
    if (bytes >= 1e6) return `${Math.round(bytes / 1e6)} MB`;
    if (bytes >= 1e3) return `${Math.round(bytes / 1e3)} KB`;
    return "0 MB";
}

export function freeSpaceValue(bytes) {
    const size = formatStorageSize(bytes);
    return size === null ? "Unknown" : `≈ ${size}`;
}

export function freeSpaceText(bytes) {
    return `Free space: ${freeSpaceValue(bytes)}`;
}

export function modelSpaceWarning(model, freeBytes) {
    if (!model || !Number.isFinite(model.bytes) || model.bytes <= 0 || !Number.isFinite(freeBytes)) return "";
    if (model.bytes <= freeBytes) return "";
    const needed = formatStorageSize(model.bytes);
    const available = formatStorageSize(freeBytes);
    if (!needed || !available) return "";
    return `Not enough free space: this model needs ≈ ${needed}, but ≈ ${available} is available.`;
}

export function bytesLabel(bytes) {
    return bytes >= 1e9 ? `${(bytes / 1e9).toFixed(2)} GB` : `${Math.round(bytes / 1e6)} MB`;
}
