import {checkProfileId, DEFAULT_PROFILE} from "./id.js";
import {validProfileColor} from "./color.js";
import {lastActiveProfileKey, opfsDirectoryName, tabProfileKey} from "../../utils/storage-names.js";
import {listProfileDatabases} from "../../utils/storage-discovery.js";
import {deleteDatabase, maintainProfileStorage, storageMaintenanceAvailable} from "../../utils/storage-maintenance.js";
import {estimateProfileIndexedDBSize, estimateOpfsSize} from "../../utils/storage-estimation.js";
import {removeProfileModuleSelections} from "../../utils/module.js";
import {checkProfileCoordination, initializeProfile, requireUsableProfile, withProfileLock, writeTabProfile} from "./startup.js";
import ProfilesRegistry, {newProfileRecord, profileDefinition} from "./registry.js";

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
    #tabKey;
    #lastActiveKey;
    #activity = new AbortController();
    #selecting = false;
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
        this.#tabKey = tabProfileKey(this.#basePath);
        this.#lastActiveKey = lastActiveProfileKey(this.#basePath);
        this.#bus = bus;
    }

    // props
    get current() {
        if (!this.#current) throw new Error("The active XShell profile has not been established.");
        return this.#current;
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
        // Check the Profile lifetime around the scan so a reused ID cannot inherit an earlier estimate.
        checkProfileId(id);
        signal?.throwIfAborted();
        const {incarnation} = requireUsableProfile(await this.#registry.get(id, {existingOnly:true}));
        const databases = await estimateProfileIndexedDBSize(this.#basePath, id, {signal});
        const opfs = await estimateOpfsSize(this.#basePath, id, {signal});
        const current = requireUsableProfile(await this.#registry.get(id, {existingOnly:true}));
        signal?.throwIfAborted();
        if (current.incarnation !== incarnation) throw new Error("This profile was removed during storage estimation.");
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
            if (existing?.status === "deleting") throw new Error("This profile ID cannot be reused while removal is in progress.");
            if (existing && existing.status !== "retired") throw new Error("This profile ID already exists.");
            // Only a reused ID needs to distinguish itself from an earlier admission.
            const record = newProfileRecord({id, ...fields, ...(existing && {incarnation:crypto.randomUUID()})});
            if (existing) store.put(record);
            else store.add(record);
            return profileDefinition(record);
        });
        this.#notify();
        return profile;
    }
    async update(id, value) {
        const fields = metadata(value, false);
        const profile = await this.#registry.edit(checkProfileId(id), (existing, store) => {
            // Apply only the supplied fields and refresh the metadata timestamp.
            const current = requireUsableProfile(existing);
            const record = {...current, ...fields, modifiedAt:new Date().toISOString()};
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
        // The first selection owns the next startup, even while the browser is starting the reload.
        checkProfileId(id);
        if (this.#selecting || id === this.current.id) return false;
        this.#selecting = true;
        try {
            const persist = async () => {
                requireUsableProfile(await this.#registry.get(id));
                writeTabProfile(this.#tabKey, id);
            };
            if (id === DEFAULT_PROFILE) await persist();
            else {
                checkProfileCoordination(id);
                await withProfileLock(this.#basePath, id, "shared", persist);
            }
            globalThis.location.reload();
            return true;
        } catch (error) {
            this.#selecting = false;
            throw error;
        }
    }
    async remove(id) {
        // Refuse first, then mark the profile unusable durably before any destructive storage work.
        checkProfileId(id);
        if (id === DEFAULT_PROFILE) throw new Error("The default profile cannot be removed.");
        if (id === this.current.id) throw new Error("Switch profiles before removing the active profile.");
        if (!storageMaintenanceAvailable() || typeof globalThis.indexedDB?.deleteDatabase !== "function") throw new Error(coordinationError);
        const outcome = Promise.withResolvers();
        void withProfileLock(this.#basePath, id, "exclusive", async () => {
            await this.#registry.edit(id, (value, store) => {
                if (!value || value.status === "retired") throw new Error("Profile does not exist.");
                if (!value.status) store.put({...value, status:"deleting"});
            });
            this.#notify();
            // Catalog failures leave the Profile unavailable so cleanup can be retried.
            const discover = async () => {
                try { return await listProfileDatabases(this.#basePath, id); }
                catch (cause) {
                    throw new Error("Could not enumerate the profile's databases. Allow access to IndexedDB and retry removal.", {cause});
                }
            };
            const names = await discover();
            await maintainProfileStorage(this.#basePath, id, names, async () => {
                try { removeProfileModuleSelections(this.#basePath, id); }
                catch (cause) {
                    throw new Error("Could not remove the profile's module selections. Allow Local Storage and retry removal.", {cause});
                }
                const blocked = () => outcome.reject(Object.assign(
                    new Error("Profile removal is still pending. Close tabs or tools holding its databases open, then check Incomplete removals."),
                    {code:"profile-removal-pending"}
                ));
                const outcomes = await Promise.allSettled(names.map(name => deleteDatabase(name, blocked)));
                if (outcomes.some(item => item.status === "rejected")) {
                    throw new Error("Profile storage cleanup was incomplete. Close other tabs or tools and retry removal.");
                }
                // Keep the durable deleting state if the owned directory cannot be inspected or removed.
                try { await removeOpfsDirectory(this.#basePath, id); }
                catch (cause) {
                    throw new Error("Profile OPFS cleanup was incomplete. Allow access to origin-private storage and retry removal.", {cause});
                }
                // Check for stores created or missed during cleanup while still holding admission and maintenance locks.
                if ((await discover()).length) throw new Error("Profile storage cleanup was incomplete. Close other tabs or tools and retry removal.");
                await this.#registry.edit(id, (_, store) => store.put({id, status:"retired"}));
                this.#notify();
            }, () => new Error("Could not prepare profile storage for removal. Close other tabs and retry removal."));
        }).then(outcome.resolve, outcome.reject);
        return outcome.promise;
    }

    // methods private
    async #initialize() {
        // A host startup context already holds admission. Never select again from persisted hints.
        const startup = this.#profileStartup ?? await initializeProfile(this.#basePath);
        if (startup.key !== this.#tabKey) throw new Error("The XShell profile startup context does not match the application mount.");
        // Refresh metadata that may have changed during module composition, without changing profile identity.
        this.#current = profileDefinition(requireUsableProfile(await this.#registry.get(startup.profile.id)));
        const {signal} = this.#activity;
        if (signal.aborted) return;
        if (typeof globalThis.BroadcastChannel === "function") try {
            this.#channel = new BroadcastChannel(`xshell:profiles:${this.#tabKey}`);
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
