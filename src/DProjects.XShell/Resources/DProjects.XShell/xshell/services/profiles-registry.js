import {DEFAULT_PROFILE, validProfileId} from "../utils/profile-id.js";
import {validProfileColor} from "../utils/profile-color.js";
import {indexedDBName} from "../utils/urls.js";

const STORE = "profiles";
const VERSION = 2;
const OPEN_TIMEOUT = 8000;
const DEFAULT = Object.freeze({id:DEFAULT_PROFILE, label:"Default", description:"", icon:"x-profile", color:"var(--x-color-primary)"});
const registryError = "Unable to access the Profiles registry. Check that this site can use IndexedDB, close older XShell tabs, and reload.";

export function newProfileRecord({icon, color, ...fields}) {
    // Record creation and the first revision together.
    const now = new Date().toISOString();
    return {...fields, ...(icon === undefined ? {} : {icon}), ...(color === undefined ? {} : {color}),
        createdAt:now, modifiedAt:now, lastUsedAt:null, revision:1};
}

export function profileDefinition({id, label, description, icon, color, createdAt, modifiedAt, lastUsedAt, revision}) {
    // Project display metadata without exposing registry bookkeeping or adding presentation fallbacks.
    return Object.freeze({id, label, description, ...(icon === undefined ? {} : {icon}), ...(color === undefined ? {} : {color}),
        createdAt, modifiedAt, lastUsedAt, revision});
}

function validTimestamp(value) {
    return value === null || (typeof value === "string" && Number.isFinite(Date.parse(value)));
}

function validate(value) {
    // A damaged record is not equivalent to a missing profile. Never open a different environment on that assumption.
    if (value === undefined) return value;
    const retired = value?.status === "retired";
    const usesDefaultColor = value?.id === DEFAULT_PROFILE && value.color === DEFAULT.color;
    if (!validProfileId(value?.id) || (value.status !== undefined && (value.id === DEFAULT_PROFILE || !["deleting", "retired"].includes(value.status))) ||
        (!retired && (typeof value.label !== "string" || !value.label.trim() || typeof value.description !== "string" ||
            (Object.hasOwn(value, "icon") && (typeof value.icon !== "string" || !value.icon.trim())) ||
            (Object.hasOwn(value, "color") && !usesDefaultColor && (!validProfileColor(value.color) || value.color !== value.color.toLowerCase())) ||
            !validTimestamp(value.createdAt) || !validTimestamp(value.modifiedAt) || !validTimestamp(value.lastUsedAt) ||
            !Number.isSafeInteger(value.revision) || value.revision < 1)) ||
        (value.logNames !== undefined && (value.id === DEFAULT_PROFILE || !Array.isArray(value.logNames) ||
            value.logNames.some(name => typeof name !== "string" || !name.trim())))) {
        throw new Error("The Profiles registry contains an invalid record. Restore access to a valid registry before continuing.");
    }
    return value;
}

// class
export default class ProfilesRegistry {
    // fields
    #name;

    // ctor
    constructor(basePath) {
        this.#name = indexedDBName("profiles", basePath);
    }

    // methods
    ensureDefault() {
        // A read/write transaction serializes concurrent initialization without overwriting existing metadata.
        return this.edit(DEFAULT_PROFILE, (value, store) => {
            if (!value) store.add(newProfileRecord(DEFAULT));
        });
    }

    get(id, {existingOnly = false} = {}) { return this.#run("readonly", store => store.get(id), validate, existingOnly); }
    list() { return this.#run("readonly", store => store.getAll(), records => records.map(validate)); }
    edit(id, operation) { return this.#run("readwrite", store => store.get(id), (value, store) => operation(validate(value), store)); }

    // methods private
    #open(existingOnly) {
        // A request queued behind another context may never get its own blocked event.
        return new Promise((resolve, reject) => {
            let stale = false;
            const fail = cause => {
                stale = true;
                clearTimeout(timer);
                reject(new Error(registryError, {cause}));
            };
            const timer = setTimeout(fail, OPEN_TIMEOUT);
            try {
                const request = globalThis.indexedDB.open(this.#name, VERSION);
                request.onupgradeneeded = event => {
                    // Diagnostics may read the current registry but never create or migrate it.
                    if (stale || existingOnly) return request.transaction.abort();
                    if (event.oldVersion === 0) request.result.createObjectStore(STORE, {keyPath:"id"});
                    else this.#upgrade(request.transaction.objectStore(STORE));
                };
                request.onerror = () => fail(request.error);
                request.onblocked = () => fail();
                request.onsuccess = () => {
                    // Closing a late connection prevents a previously reported failure from blocking recovery.
                    clearTimeout(timer);
                    const database = request.result;
                    if (stale) return void database.close();
                    database.onversionchange = () => database.close();
                    resolve(database);
                };
            } catch (cause) { fail(cause); }
        });
    }

    #upgrade(store) {
        // Version 1 did not record dates. Preserve metadata, cleanup status, and custom log ownership.
        const request = store.openCursor();
        request.onsuccess = () => {
            const cursor = request.result;
            if (!cursor) return;
            const value = cursor.value;
            if (value?.status !== "retired") {
                cursor.update({...value, createdAt:null, modifiedAt:null, lastUsedAt:null, revision:1});
            }
            cursor.continue();
        };
    }

    async #run(mode, read, operation, existingOnly = false) {
        // Use short-lived connections and resolve only after the transaction commits.
        const database = await this.#open(existingOnly);
        try {
            return await new Promise((resolve, reject) => {
                let transaction, result, failure;
                try {
                    transaction = database.transaction(STORE, mode);
                    const store = transaction.objectStore(STORE);
                    if (store.keyPath !== "id" || store.autoIncrement) throw new Error("Invalid Profiles store schema.");
                    transaction.oncomplete = () => resolve(result);
                    transaction.onabort = () => reject(failure ?? new Error(registryError, {cause:transaction.error}));
                    const request = read(store);
                    request.onsuccess = () => {
                        try { result = operation(request.result, store); }
                        catch (error) {
                            failure = error;
                            transaction.abort();
                        }
                    };
                } catch (cause) {
                    transaction?.abort();
                    reject(new Error(registryError, {cause}));
                }
            });
        } finally { database.close(); }
    }
}
