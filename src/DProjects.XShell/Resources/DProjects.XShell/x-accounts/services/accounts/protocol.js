import {validAccountId} from "./metadata.js";

export const VERSION = 4;
export const TIMEOUT = 10000;
export const CHANGED = "accounts:changed";
export const INVALIDATED = "accounts:generation-invalidated";
export const changeChannel = name => "xshell:" + CHANGED + ":" + name;
export const writerLockName = name => "xshell:accounts-writer:" + name;

export function accountsWorkerName(database, url) {
    // Let each script generation connect independently. The database-wide Web Lock arbitrates writer ownership.
    return database + ":" + new URL(url).pathname;
}

export function accountsPeerLock(workerName, id) {
    // Namespace the document's connection lifetime independently of the database writer lock.
    if (!validAccountId(id)) throw new TypeError("Invalid Accounts peer ID.");
    return "xshell:accounts-peer:" + workerName + ":" + id;
}

export function accountsError(code, message) {
    // Keep storage and worker failures distinguishable across the MessagePort.
    return Object.assign(new Error(message), {code});
}

export function validChange(detail) {
    // Accept only refresh hints for a valid Account and documented action.
    return validAccountId(detail?.id) && ["created", "updated", "removed"].includes(detail.action);
}

export function wireError(error) {
    // Carry expected diagnostics without exposing database records or stack traces.
    if (error instanceof TypeError || error?.code) return {name:error.name, code:error.code, message:error.message};
    return {code:"accounts-operation-failed", message:"The Accounts operation failed."};
}
