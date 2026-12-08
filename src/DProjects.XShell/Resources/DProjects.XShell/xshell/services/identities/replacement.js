import {indexedDBName} from "../../utils/storage-names.js";
import {maintainIdentityStorage, storageMaintenanceAvailable} from "../../utils/storage-maintenance.js";
import {DEFAULT_PROFILE} from "../profiles/id.js";
import ProfilesRegistry from "../profiles/registry.js";
import {requireUsableProfile, withProfileLock} from "../profiles/startup.js";
import {resetLockName} from "../vault/reset.js";
import {identityReplacementContext} from "./identities.js";
import {identityInventorySnapshot} from "./metadata.js";
import IdentitiesRegistry from "./registry.js";

export async function replaceIdentityStorage(identities, inventory, cancellation) {
    // Internal only: callers must authorize the snapshot and ensure historical document runtimes are closed.
    const records = identityInventorySnapshot(inventory);
    const {basePath, profileId, generationSignal, lifetime, admit} = identityReplacementContext(identities);
    const signal = cancellation ? AbortSignal.any([lifetime, cancellation]) : lifetime;
    signal.throwIfAborted();
    if (!storageMaintenanceAvailable() || typeof globalThis.indexedDB?.open !== "function") {
        throw new Error("Identity replacement requires coordinated IndexedDB storage.");
    }

    // Never queue a destructive intent. Vault reset uses this same exact exclusive intent lock.
    const identityDatabase = indexedDBName("identities", basePath, profileId);
    const vault = indexedDBName("vault", basePath, profileId);
    const validateProfile = async () => {
        if (profileId !== DEFAULT_PROFILE) {
            requireUsableProfile(await new ProfilesRegistry(basePath).get(profileId, {existingOnly:true}));
        }
        signal.throwIfAborted();
    };
    const replace = () => navigator.locks.request(resetLockName(vault), {ifAvailable:true}, async lock => {
        signal.throwIfAborted();
        if (!lock) throw Object.assign(new Error("Storage maintenance is already in progress."), {code:"identity-maintenance-busy"});
        await validateProfile();
        await admit();
        generationSignal.throwIfAborted();
        await maintainIdentityStorage(basePath, profileId, signal, async admission => {
            // Generation invalidation is expected, but the original document and Profile must still authorize this submission.
            await validateProfile();
            await new IdentitiesRegistry(identityDatabase, signal, () => {}).replaceUnderMaintenance(records, admission);
        }, () => Object.assign(new Error("Could not prepare Identity storage for replacement. Close other XShell tabs and retry."),
            {code:"identity-replacement-preparation-failed"}));
    });
    await (profileId === DEFAULT_PROFILE ? replace() : withProfileLock(basePath, profileId, "shared", replace));
}
