import {DEFAULT_PROFILE, validProfileId} from "./id.js";
import {validProfileColor} from "./color.js";
import {indexedDBName} from "../../utils/storage-names.js";

const STORE = "profiles";
const VERSION = 3;
const OPEN_TIMEOUT = 8000;
const DEFAULT = Object.freeze({id:DEFAULT_PROFILE, label:"Default", description:""});
const incarnations = new WeakMap();
const incarnationPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const registryError = "Unable to access the Profiles registry. Check that this site can use IndexedDB, close older XShell tabs, and reload.";

export function newProfileRecord({icon, color, ...fields}) {
    // Record creation together.
    const now = new Date().toISOString();
    return {...fields, ...(icon === undefined ? {} : {icon}), ...(color === undefined ? {} : {color}),
        createdAt:now, modifiedAt:now, lastUsedAt:null};
}

export function profileDefinition({id, label, description, icon, color, createdAt, modifiedAt, lastUsedAt, incarnation}) {
    // Project display metadata without exposing registry bookkeeping or adding presentation fallbacks.
    const profile = Object.freeze({id, label, description, ...(icon === undefined ? {} : {icon}), ...(color === undefined ? {} : {color}),
        createdAt, modifiedAt, lastUsedAt});
    if (incarnation !== undefined) incarnations.set(profile, incarnation);
    return profile;
}

export function profileIncarnation(profile) {
    // Read the lifetime captured in this snapshot without consulting a newer registry record.
    return incarnations.get(profile);
}

function validTimestamp(value) {
    return value === null || (typeof value === "string" && Number.isFinite(Date.parse(value)));
}

function validateProfileRecord(value) {
    // A damaged record is not equivalent to a missing profile. Never open a different environment on that assumption.
    if (value === undefined) return value;
    // Expose the former built-in color as absent. Ordinary writes persist the normalized record.
    if (value?.id === DEFAULT_PROFILE && value.color === "var(--x-color-primary)") {
        const {color, ...record} = value;
        value = record;
    }
    const retired = value?.status === "retired";
    if (!validProfileId(value?.id) || (value.status !== undefined && (value.id === DEFAULT_PROFILE || !["deleting", "retired"].includes(value.status))) ||
        (!retired && (typeof value.label !== "string" || !value.label.trim() || typeof value.description !== "string" ||
            (Object.hasOwn(value, "icon") && (typeof value.icon !== "string" || !value.icon.trim())) ||
            (Object.hasOwn(value, "color") && (!validProfileColor(value.color) || value.color !== value.color.toLowerCase())) ||
            !validTimestamp(value.createdAt) || !validTimestamp(value.modifiedAt) || !validTimestamp(value.lastUsedAt))) ||
        (value.incarnation !== undefined && (value.id === DEFAULT_PROFILE || retired || typeof value.incarnation !== "string" ||
            value.incarnation.length !== 36 || !incarnationPattern.test(value.incarnation))) ||
        (value.logNames !== undefined && (value.id === DEFAULT_PROFILE || !Array.isArray(value.logNames) ||
            value.logNames.some(name => typeof name !== "string" || !name.trim())))) {
        throw new Error("The Profiles registry contains an invalid record. Restore access to a valid registry before continuing.");
    }
    return value;
}

export function readProfileRecord(store, key, value) {
    // Diagnostics use the same schema and record validation as registry operations.
    if (store.name !== STORE) return null;
    if (store.keyPath !== "id" || store.autoIncrement || value?.id !== key) throw new Error(registryError);
    return validateProfileRecord(value);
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

    get(id, {existingOnly = false} = {}) { return this.#run("readonly", store => store.get(id), validateProfileRecord, existingOnly); }
    list() { return this.#run("readonly", store => store.getAll(), records => records.map(validateProfileRecord)); }
    edit(id, operation) { return this.#run("readwrite", store => store.get(id), (value, store) => operation(validateProfileRecord(value), store)); }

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
                    else if (event.oldVersion === 1) this.#upgrade(request.transaction.objectStore(STORE));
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
                cursor.update({...value, createdAt:null, modifiedAt:null, lastUsedAt:null});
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
