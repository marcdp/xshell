import {deleteDatabase, maintainStorage, storageMaintenanceAvailable} from "../../utils/storage-maintenance.js";
import {DEFAULT_PROFILE} from "../../utils/profile-id.js";
import ProfilesRegistry from "../profiles/registry.js";
import {withProfileLock} from "../profiles/startup.js";
import {storageError} from "./protocol.js";

export const resetLockName = database => "xshell:vault-reset:" + database;

export async function resetVaultStorage(database, basePath, profileId, signal, progress) {
    // Take Profile admission before reset intent and the existing worker generation barrier.
    if (!storageMaintenanceAvailable() || typeof globalThis.indexedDB?.deleteDatabase !== "function") {
        throw storageError("vault-coordination-unavailable");
    }

    const prepareFailed = () => storageError("vault-reset-preparation-failed");
    const admit = () => navigator.locks.request(resetLockName(database), {ifAvailable:true}, async lock => {
        signal.throwIfAborted();
        if (!lock) throw storageError("vault-reset-busy");
        if (profileId !== DEFAULT_PROFILE) {
            const profile = await new ProfilesRegistry(basePath).get(profileId, {existingOnly:true}).catch(() => { throw prepareFailed(); });
            if (!profile || profile.status) throw storageError("vault-context-invalid");
        }
        signal.throwIfAborted();
        progress("preparing");

        await maintainStorage([], signal, async () => {
            // From submission onward the native request owns completion, including after a blocked notification.
            signal.throwIfAborted();
            const deletion = deleteDatabase(database, () => progress("blocked"));
            progress("deleting");
            try { await deletion; }
            catch { throw storageError("vault-reset-failed"); }
        }, prepareFailed, {vault:database});
    });

    try {
        await (profileId === DEFAULT_PROFILE ? admit() : withProfileLock(basePath, profileId, "shared", admit));
    } catch (error) {
        if (error.code?.startsWith("vault-")) throw error;
        if (signal.aborted) throw signal.reason;
        throw prepareFailed();
    }
}
