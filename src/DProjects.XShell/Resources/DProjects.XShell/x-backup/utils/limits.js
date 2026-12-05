export const limits = Object.freeze({
    zip: 64 * 1024 * 1024,
    expanded: 64 * 1024 * 1024,
    entry: 32 * 1024 * 1024,
    json: 2 * 1024 * 1024,
    entries: 1024,
    resources: 256,
    records: 100_000,
    atoms: 2_000_000,
    graphNodes: 200_000,
    graphEntries: 500_000,
    arraySlots: 2_000_000,
    bigintDigits: 1_000_000,
    recordAtoms: 200_000,
    graphDepth: 128,
    name: 255,
    keyPath: 1024
});

// class
export class BackupError extends Error {
    // ctor
    constructor(code, message) {
        super(message);
        this.code = code;
    }
}

export function requireBackup(condition, code, message) {
    if (!condition) throw new BackupError(code, message);
}

export function checkpoint(signal) {
    // Never propagate an arbitrary abort reason into Task diagnostics.
    if (signal?.aborted) throw new DOMException("Backup operation canceled.", "AbortError");
}

export function observe(callback, value) {
    // Progress and report observers must not interrupt storage operations.
    try { callback?.(value); } catch { /* Observers do not control the operation. */ }
}

export const invalid = (condition, message = "Invalid backup data.") => requireBackup(condition, "invalid", message);

// Yield a browser event-loop turn during CPU-heavy work so a running Task can be canceled.
export const pause = () => new Promise(resolve => setTimeout(resolve, 0));
