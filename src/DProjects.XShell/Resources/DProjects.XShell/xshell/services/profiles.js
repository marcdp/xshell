import {checkProfileId, DEFAULT_PROFILE, validProfileId} from "../utils/profile-id.js";
import {validProfileColor} from "../utils/profile-color.js";
import {customProfileLogName, indexedDBName, preferredProfileKey, profileLifecycleName, profileLogStorage} from "../utils/urls.js";
import {maintainStorage, storageMaintenanceAvailable} from "../utils/storage-maintenance.js";
import ProfilesRegistry, {newProfileRecord, profileDefinition} from "./profiles-registry.js";

const changed = "profiles:changed";
const selectionError = "Unable to access the preferred profile. Allow this site to use Local Storage and try again.";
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

function requireUsable(value) {
    if (!value || value.status) throw new Error("Profile does not exist or is being removed.");
    return value;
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

// class
export default class Profiles {
    // options schema
    static optionsSchema = {type:"object", additionalProperties:false};

    // fields
    #basePath;
    #registry;
    #selectionKey;
    #legacyBackup;
    #bus;
    #channel;
    #startup;
    #current;
    #refreshGeneration = 0;

    // ctor
    constructor({config, bus}) {
        this.#basePath = config.app.basePath ?? "";
        this.#registry = new ProfilesRegistry(this.#basePath);
        this.#selectionKey = preferredProfileKey(this.#basePath);
        this.#legacyBackup = Object.hasOwn(config.modules ?? {}, "x-backup") || config.xshell?.services?.backup?.contract === "backup";
        this.#bus = bus;
    }

    // props
    get current() {
        if (!this.#current) throw new Error("The active XShell profile has not been established.");
        return this.#current;
    }
    get preferred() {
        const id = this.#readPreferred();
        return validProfileId(id) ? id : null;
    }

    // methods
    init() { return this.#startup ??= this.#initialize(); }

    async list() { return (await this.#registry.list()).filter(value => !value.status).map(profileDefinition); }
    async get(id) {
        const value = await this.#registry.get(checkProfileId(id));
        return value && !value.status ? profileDefinition(value) : null;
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
            const current = requireUsable(existing);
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
        const persist = () => this.#withSelection(async () => {
            requireUsable(await this.#registry.get(id));
            try {
                globalThis.localStorage.setItem(this.#selectionKey, id);
                if (this.#readPreferred() !== id) throw new Error(selectionError);
            } catch (cause) { throw new Error(selectionError, {cause}); }
        });
        if (id === DEFAULT_PROFILE && typeof globalThis.navigator?.locks?.request !== "function") await persist();
        else await this.#withProfileLock(id, "shared", persist);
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
        void this.#withProfileLock(id, "exclusive", async () => {
            const record = await this.#registry.edit(id, (value, store) => {
                if (!value || value.status === "retired") throw new Error("Profile does not exist.");
                if (!value.status) store.put({...value, status:"deleting"});
                return value;
            });
            this.#notify();
            await this.#repairPreferred(id);

            // Reconstruct exact owned names, including custom log stores used under a previous configuration.
            const names = ["preferences", "vault", "logs"].map(service => indexedDBName(service, this.#basePath, id));
            // Include the retired Identity key database only in explicit profile removal and retries.
            names.push(indexedDBName("x-identity", this.#basePath, id));
            for (const name of record.logNames ?? []) names.push(customProfileLogName(this.#basePath, id, name));
            await maintainStorage(names, undefined, async () => {
                const blocked = () => outcome.reject(Object.assign(
                    new Error("Profile removal is still pending. Close tabs or tools holding its databases open, then check Incomplete removals."),
                    {code:"profile-removal-pending"}
                ));
                const outcomes = await Promise.allSettled([...new Set(names)].map(name => deleteDatabase(name, blocked)));
                if (outcomes.some(item => item.status === "rejected")) {
                    throw new Error("Profile storage cleanup was incomplete. Close other tabs or tools and retry removal.");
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
            requireUsable(value);
            if (!value.logNames?.includes(name)) store.put({...value, logNames:[...(value.logNames ?? []), name]});
        });
        return database;
    }

    // methods private
    async #initialize() {
        // Registry access failures are fatal, not a reason to silently open the default environment.
        await this.#registry.ensureDefault();
        const preferred = this.#readPreferred();
        let id = validProfileId(preferred) ? preferred : DEFAULT_PROFILE;
        if (id !== DEFAULT_PROFILE) {
            const value = await this.#registry.get(id);
            if (!value || value.status) id = DEFAULT_PROFILE;
        }
        if (id !== preferred && preferred !== null) await this.#repairPreferred(preferred);
        this.#checkCompatibility(id);

        if (id === DEFAULT_PROFILE) {
            // Default storage preserves its legacy behavior and is never eligible for profile removal.
            this.#current = requireUsable(await this.#recordUse(id));
        } else {
            // Keep admission until the browser discards this document, including while it rests in the back-forward cache.
            const ready = Promise.withResolvers();
            void this.#withProfileLock(id, "shared", async () => {
                const active = await this.#recordUse(id);
                if (!active) {
                    await this.#repairPreferred(id);
                    this.#current = requireUsable(await this.#recordUse(DEFAULT_PROFILE));
                    ready.resolve();
                    return;
                }
                this.#current = active;
                ready.resolve();
                await new Promise(() => {});
            }).catch(ready.reject);
            await ready.promise;
        }
        if (typeof globalThis.BroadcastChannel === "function") try {
            this.#channel = new BroadcastChannel(`xshell:profiles:${this.#selectionKey}`);
            this.#channel.onmessage = event => {
                if (event.data === changed) void this.#refresh();
            };
        } catch { /* IndexedDB is authoritative; broadcasts only refresh UI snapshots. */ }
        this.#notify();
    }

    #recordUse(id) {
        // Record successful admission separately from an edit and preserve a newer timestamp if the clock moved back.
        return this.#registry.edit(id, (value, store) => {
            if (!value || value.status) return null;
            const now = new Date().toISOString();
            if (value.lastUsedAt !== null && Date.parse(value.lastUsedAt) >= Date.parse(now)) return profileDefinition(value);
            const record = {...value, lastUsedAt:now};
            store.put(record);
            return profileDefinition(record);
        });
    }

    #checkCompatibility(id) {
        if (id === DEFAULT_PROFILE) return;
        if (this.#legacyBackup) {
            throw new Error(`The legacy x-backup module only supports the default profile. Remove x-backup from this application's modules, or clear '${this.#selectionKey}' in this site's Local Storage and reload to use Default.`);
        }
        if (typeof globalThis.navigator?.locks?.request !== "function") {
            throw new Error("Non-default profiles require Web Locks. Use a supported browser in a secure context.");
        }
    }

    #withProfileLock(id, mode, operation) {
        // Never queue a user action indefinitely behind storage cleanup or an active document.
        return navigator.locks.request(profileLifecycleName(this.#basePath, id), {mode, ifAvailable:true}, lock => {
            if (!lock) throw new Error("Profile is in use by another XShell tab or removal is in progress. Close other tabs using it or wait for cleanup.");
            return operation();
        });
    }

    #withSelection(operation) {
        const locks = globalThis.navigator?.locks;
        return typeof locks?.request === "function" ? locks.request(`xshell:profile-selection:${this.#selectionKey}`, operation) : operation();
    }

    #readPreferred() {
        try { return globalThis.localStorage.getItem(this.#selectionKey); }
        catch (cause) { throw new Error(selectionError, {cause}); }
    }

    async #repairPreferred(previous) {
        // Do not erase a newer selection made by another participating tab.
        try {
            await this.#withSelection(() => {
                if (this.#readPreferred() === previous) globalThis.localStorage.removeItem(this.#selectionKey);
            });
        } catch { /* A missing or deleting profile cannot be admitted even if repair is unavailable. */ }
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
