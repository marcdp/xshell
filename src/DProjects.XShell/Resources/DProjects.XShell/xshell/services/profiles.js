import {checkProfileId, DEFAULT_PROFILE, validProfileId} from "../utils/profile-id.js";
import {validProfileColor} from "../utils/profile-color.js";
import {customProfileLogName, indexedDBName, lastActiveProfileKey, opfsDirectoryName, preferredProfileKey, profileLogStorage} from "../utils/urls.js";
import {maintainStorage, storageMaintenanceAvailable} from "../utils/storage-maintenance.js";
import {estimateIndexedDBSize, estimateOpfsSize} from "../utils/storage-estimation.js";
import {removeProfileModuleSelections} from "../utils/module-selection-storage.js";
import {
    checkProfileCoordination, initializeProfile, persistProfileSelection, readPreferredProfile, repairPreferredProfile,
    requireUsableProfile, withProfileLock, withProfileSelection
} from "./profile-startup.js";
import ProfilesRegistry, {newProfileRecord, profileDefinition} from "./profiles-registry.js";

const changed = "profiles:changed";
const coordinationError = "Profile removal requires Web Locks and BroadcastChannel in a supported browser and secure context.";

function metadata(value, creating) {
    // Only the creation form accepts an identity; metadata edits can never replace it.
    if (!value || ![Object.prototype, null].includes(Object.getPrototypeOf(value)) ||
        Reflect.ownKeys(value).some(key => !["label", "description", "icon", "color", ...(creating ? ["id"] : [])].includes(key))) {
        throw new TypeError("Invalid profile fields. Only the label, description, icon, and color can be edited.");
    }
    const result = {};
    if (creating || Object.hasOwn(value, "label")) {
        if (typeof value.label !== "string" || !value.label.trim()) throw new TypeError("Profile label is required.");
        result.label = value.label.trim();
    }
    if (Object.hasOwn(value, "description")) {
        if (typeof value.description !== "string") throw new TypeError("Profile description must be text.");
        result.description = value.description;
    } else if (creating) result.description = "";

    // Keep an omitted icon distinct from an explicit request to clear it.
    if (Object.hasOwn(value, "icon")) {
        if (typeof value.icon !== "string") throw new TypeError("Profile icon must be text.");
        result.icon = value.icon.trim() || undefined;
    }
    // Normalize RGB input and distinguish omission from explicitly clearing the color.
    if (Object.hasOwn(value, "color")) {
        const color = value.color;
        if (typeof color !== "string" || (color.trim() && !validProfileColor(color))) {
            throw new TypeError("Profile color must be a six-digit hexadecimal color or blank.");
        }
        result.color = color.trim() ? color.toLowerCase() : undefined;
    }
    return result;
}

function deleteDatabase(name, onBlocked) {
    // A blocked request cannot be canceled. Keep awaiting its real outcome under the maintenance locks.
    return new Promise((resolve, reject) => {
        const request = globalThis.indexedDB.deleteDatabase(name);
        request.onblocked = onBlocked;
        request.onsuccess = resolve;
        request.onerror = () => reject(request.error ?? new Error("IndexedDB deletion failed."));
    });
}

async function removeOpfsDirectory(basePath, id) {
    // Resolve the origin separately: an inaccessible origin is not evidence that the directory is absent.
    const storage = globalThis.navigator?.storage;
    if (typeof storage?.getDirectory !== "function") throw new Error("Origin Private File System is unavailable.");
    const origin = await storage.getDirectory(), name = opfsDirectoryName(basePath, id);
    try {
        // Confirm this is a directory before removing anything at the exact owned name.
        await origin.getDirectoryHandle(name);
        await origin.removeEntry(name, {recursive:true});
    } catch (error) {
        if (error?.name !== "NotFoundError") throw error;
    }
}

// class
export default class Profiles {
    // options schema
    static optionsSchema = {type:"object", additionalProperties:false};

    // fields
    #basePath;
    #registry;
    #selectionKey;
    #lastActiveKey;
    #activity = new AbortController();
    #legacyBackup;
    #bus;
    #channel;
    #startup;
    #profileStartup;
    #current;
    #refreshGeneration = 0;

    // ctor
    constructor(dependencies) {
        const {config, bus, services} = dependencies;
        if (services?.has?.("profileStartup") !== false) this.#profileStartup = dependencies.profileStartup;
        this.#basePath = config.app.basePath ?? "";
        this.#registry = new ProfilesRegistry(this.#basePath);
        this.#selectionKey = preferredProfileKey(this.#basePath);
        this.#lastActiveKey = lastActiveProfileKey(this.#basePath);
        this.#legacyBackup = Object.hasOwn(config.modules ?? {}, "x-backup") || config.xshell?.services?.backup?.contract === "backup";
        this.#bus = bus;
    }

    // props
    get current() {
        if (!this.#current) throw new Error("The active XShell profile has not been established.");
        return this.#current;
    }
    get preferred() {
        const id = readPreferredProfile(this.#selectionKey);
        return validProfileId(id) ? id : null;
    }

    // methods
    init() { return this.#startup ??= this.#initialize(); }

    dispose() {
        // Release activity listeners and registry notifications with the runtime.
        this.#activity.abort();
        this.#channel?.close();
        this.#channel = undefined;
    }

    async list() { return (await this.#registry.list()).filter(value => !value.status).map(profileDefinition); }
    async get(id) {
        const value = await this.#registry.get(checkProfileId(id));
        return value && !value.status ? profileDefinition(value) : null;
    }
    async estimateStorage(id, {signal} = {}) {
        // Check membership around the read so an estimate cannot outlive profile removal.
        checkProfileId(id);
        signal?.throwIfAborted();
        const record = requireUsableProfile(await this.#registry.get(id, {existingOnly:true}));
        const databases = await estimateIndexedDBSize(this.#ownedDatabases(record), {signal});
        const opfs = await estimateOpfsSize(this.#basePath, id, {signal});
        requireUsableProfile(await this.#registry.get(id, {existingOnly:true}));
        signal?.throwIfAborted();
        const complete = databases.complete && opfs.complete, bytes = (databases.bytes ?? 0) + (opfs.bytes ?? 0);
        return {bytes:complete || bytes > 0 ? bytes : null, complete};
    }
    async listPendingRemovals() {
        // Expose only IDs for cleanup retries, not internal records or retired profiles.
        return (await this.#registry.list()).filter(value => value.status === "deleting").map(value => value.id);
    }
    async create(value) {
        const fields = metadata(value, true);
        const id = checkProfileId(Object.hasOwn(value, "id") ? value.id : undefined);
        if (id === DEFAULT_PROFILE) throw new Error("The default profile is already reserved.");
        const profile = await this.#registry.edit(id, (existing, store) => {
            if (existing) throw new Error(existing.status ? "This profile ID was used for a removed or deleting profile and cannot be reused." : "This profile ID already exists.");
            const record = newProfileRecord({id, ...fields});
            store.add(record);
            return profileDefinition(record);
        });
        this.#notify();
        return profile;
    }
    async update(id, value) {
        const fields = metadata(value, false);
        const profile = await this.#registry.edit(checkProfileId(id), (existing, store) => {
            // Advance the edit revision in the same transaction that applies the metadata.
            const current = requireUsableProfile(existing);
            if (current.revision === Number.MAX_SAFE_INTEGER) throw new Error("Profile revision cannot be incremented.");
            const record = {...current, ...fields, modifiedAt:new Date().toISOString(), revision:current.revision + 1};
            if (Object.hasOwn(fields, "icon") && fields.icon === undefined) delete record.icon;
            if (Object.hasOwn(fields, "color") && fields.color === undefined) delete record.color;
            store.put(record);
            return profileDefinition(record);
        });
        if (id === this.#current?.id) {
            this.#refreshGeneration++;
            this.#current = profile;
        }
        this.#notify();
        return profile;
    }
    async select(id) {
        // A selection only controls a subsequent startup. Do not reload if validation or persistence fails.
        checkProfileId(id);
        if (id === this.current.id) return false;
        this.#checkCompatibility(id);
        const persist = () => withProfileSelection(this.#selectionKey, async () => {
            requireUsableProfile(await this.#registry.get(id));
            persistProfileSelection(this.#selectionKey, id);
        });
        if (id === DEFAULT_PROFILE && typeof globalThis.navigator?.locks?.request !== "function") await persist();
        else await withProfileLock(this.#basePath, id, "shared", persist);
        globalThis.location.reload();
        return true;
    }
    async remove(id) {
        // Refuse first, then mark the profile unusable durably before any destructive storage work.
        checkProfileId(id);
        if (id === DEFAULT_PROFILE) throw new Error("The default profile cannot be removed.");
        if (id === this.current.id) throw new Error("Switch profiles before removing the active profile.");
        if (!storageMaintenanceAvailable() || typeof globalThis.indexedDB?.deleteDatabase !== "function") throw new Error(coordinationError);
        const outcome = Promise.withResolvers();
        void withProfileLock(this.#basePath, id, "exclusive", async () => {
            const record = await this.#registry.edit(id, (value, store) => {
                if (!value || value.status === "retired") throw new Error("Profile does not exist.");
                if (!value.status) store.put({...value, status:"deleting"});
                return value;
            });
            this.#notify();
            await repairPreferredProfile(this.#selectionKey, id);
            // Check the shared value immediately before removing it to preserve a newer choice where possible.
            try {
                if (globalThis.localStorage.getItem(this.#lastActiveKey) === id) globalThis.localStorage.removeItem(this.#lastActiveKey);
            } catch { /* Startup will reject the unavailable profile even if cleanup failed. */ }
            try { removeProfileModuleSelections(this.#basePath, id); }
            catch (cause) {
                throw new Error("Could not remove the profile's module selections. Allow Local Storage and retry removal.", {cause});
            }

            // Reconstruct exact owned names, including custom log stores used under a previous configuration.
            const names = this.#ownedDatabases(record);
            // Include the retired Identity key database only in explicit profile removal and retries.
            names.push(indexedDBName("x-identity", this.#basePath, id));
            await maintainStorage(names, undefined, async () => {
                const blocked = () => outcome.reject(Object.assign(
                    new Error("Profile removal is still pending. Close tabs or tools holding its databases open, then check Incomplete removals."),
                    {code:"profile-removal-pending"}
                ));
                const outcomes = await Promise.allSettled([...new Set(names)].map(name => deleteDatabase(name, blocked)));
                if (outcomes.some(item => item.status === "rejected")) {
                    throw new Error("Profile storage cleanup was incomplete. Close other tabs or tools and retry removal.");
                }
                // Keep the durable deleting state if the owned directory cannot be inspected or removed.
                try { await removeOpfsDirectory(this.#basePath, id); }
                catch (cause) {
                    throw new Error("Profile OPFS cleanup was incomplete. Allow access to origin-private storage and retry removal.", {cause});
                }
                // Keep a minimal retirement marker; never admit stale clients or reattach an ID to unresolved prior storage.
                await this.#registry.edit(id, (_, store) => store.put({id, status:"retired"}));
                this.#notify();
            }, () => new Error("Could not prepare profile storage for removal. Close other tabs and retry removal."));
        }).then(outcome.resolve, outcome.reject);
        return outcome.promise;
    }

    async [profileLogStorage](name) {
        // Record a custom log store before a provider can open it, so cleanup needs no browser-wide enumeration.
        const {id} = this.current;
        const database = customProfileLogName(this.#basePath, id, name);
        if (id !== DEFAULT_PROFILE) await this.#registry.edit(id, (value, store) => {
            requireUsableProfile(value);
            if (!value.logNames?.includes(name)) store.put({...value, logNames:[...(value.logNames ?? []), name]});
        });
        return database;
    }

    // methods private
    #ownedDatabases({id, logNames = []}) {
        // Default's raw custom log names may be shared and are never registered as owned.
        return [
            ...["preferences", "vault", "logs"].map(service => indexedDBName(service, this.#basePath, id)),
            ...logNames.map(name => customProfileLogName(this.#basePath, id, name))
        ];
    }

    async #initialize() {
        // A host startup context already holds admission. Never select again from browser preferences.
        const startup = this.#profileStartup ?? await initializeProfile(this.#basePath, id => this.#checkCompatibility(id));
        if (startup.key !== this.#selectionKey) throw new Error("The XShell profile startup context does not match the application mount.");
        this.#checkCompatibility(startup.profile.id);
        // Refresh metadata that may have changed during module composition, without changing profile identity.
        this.#current = profileDefinition(requireUsableProfile(await this.#registry.get(startup.profile.id)));
        const {signal} = this.#activity;
        if (signal.aborted) return;
        if (typeof globalThis.BroadcastChannel === "function") try {
            this.#channel = new BroadcastChannel(`xshell:profiles:${this.#selectionKey}`);
            this.#channel.onmessage = event => {
                if (event.data === changed) void this.#refresh();
            };
        } catch { /* IndexedDB is authoritative; broadcasts only refresh UI snapshots. */ }
        // Record foreground activity before native link activation, without changing navigation.
        const window = globalThis.window;
        window?.addEventListener("focus", this.#recordActivity, {signal});
        for (const type of ["pointerdown", "keydown"]) window?.addEventListener(type, this.#recordActivity, {capture:true, signal});
        this.#recordActivity();
        this.#notify();
    }

    #recordActivity = event => {
        // Check the live document and shared value on every interaction; another tab may have written since the last one.
        const document = globalThis.window?.document;
        if ((event && !event.isTrusted) || document?.visibilityState !== "visible" || !document.hasFocus()) return;
        try {
            const {id} = this.current;
            if (globalThis.localStorage.getItem(this.#lastActiveKey) !== id) globalThis.localStorage.setItem(this.#lastActiveKey, id);
        } catch { /* Optional Local Storage must not interrupt profile use. */ }
    };

    #checkCompatibility(id) {
        if (id === DEFAULT_PROFILE) return;
        if (this.#legacyBackup) {
            throw new Error(`The legacy x-backup module only supports the default profile. Remove x-backup from this application's modules, or clear '${this.#selectionKey}' in this site's Session Storage and Local Storage and '${this.#lastActiveKey}' in Local Storage and reload to use Default.`);
        }
        checkProfileCoordination(id);
    }

    async #refresh() {
        // Refresh active metadata, never its identity or its storage context.
        const generation = ++this.#refreshGeneration;
        try {
            const value = await this.get(this.current.id);
            if (value && generation === this.#refreshGeneration) this.#current = value;
        } catch { /* Leave the active context untouched and let consumers report registry read failures. */
        } finally { this.#bus?.emit(changed); }
    }

    #notify() {
        this.#bus?.emit(changed);
        try { this.#channel?.postMessage(changed); }
        catch { /* A committed change remains valid even when notifications are unavailable. */ }
    }
}
