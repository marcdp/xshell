import indexeddb from "../providers/indexeddb.js";
import {compressionAvailable, jsonBytes, openZip, readJson, writeZip} from "../utils/archive.js";
import {cryptoAvailable, decrypt, encrypt, validatePassword} from "../utils/encryption.js";
import {BackupError, checkpoint, invalid, limits, observe, requireBackup} from "../utils/limits.js";
import {validateIdentity} from "../utils/resources.js";
import {newBudget} from "../utils/serialization.js";

const configurationStores = [["preferences", "Preferences"], ["vault", "Vault"]];
const scope = "origin-storage-partition", format = "xshell-backup", version = 1;
const warnings = [
    "Backups cover Preferences and Vault for this XShell application.",
    "Snapshots and restoration across resources are not atomic. Close other tabs and stop storage writers before restoring.",
    "Browser-bound credentials and sign-in sessions may not work after restoration. IndexedDB internal key-generator state is not backed up."
];
const canceled = signal => signal?.aborted === true;
const message = (error, fallback) => error instanceof BackupError ? error.message : fallback;

function progress(callback, stage, value = null, max = 100) {
    observe(callback, {stage, value, max});
}

function selection(ids) {
    requireBackup(Array.isArray(ids) && ids.length > 0 && ids.length <= limits.resources &&
        ids.every(id => typeof id === "string" && id.length > 0 && id.length <= 2112) &&
        new Set(ids).size === ids.length, "selection", "Select one or more distinct backup resources.");
    return [...ids];
}

function manifestIndex(zip, manifest) {
    // Match every safe ZIP entry exactly once, including entries owned by future profiles.
    invalid(manifest?.format === format && manifest.version === version, "Unsupported backup archive format or version.");
    invalid(typeof manifest.createdAt === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(manifest.createdAt) &&
        Number.isFinite(Date.parse(manifest.createdAt)) && new Date(manifest.createdAt).toISOString() === manifest.createdAt);
    invalid(manifest.compatibility?.scope === scope && manifest.compatibility.crossResourceAtomic === false &&
        manifest.compatibility.portableCredentials === false, "Unsupported backup compatibility metadata.");
    invalid(Array.isArray(manifest.resources) && manifest.resources.length > 0 && manifest.resources.length <= limits.resources);
    const paths = new Set(["manifest.json"]), ids = new Set();
    let records = 0;
    for (const resource of manifest.resources) {
        validateIdentity(resource);
        invalid(!ids.has(resource.id), "Duplicate resource in backup manifest.");
        ids.add(resource.id);
        invalid(Number.isSafeInteger(resource.serialization) && resource.serialization > 0 && Number.isSafeInteger(resource.records) &&
            resource.records >= 0 && (records += resource.records) <= limits.records);
        invalid(Array.isArray(resource.entries) && resource.entries.length > 0 && resource.entries.length < limits.entries);
        for (const entry of resource.entries) {
            invalid(entry && zip.sizes.has(entry.path) && zip.sizes.get(entry.path) === entry.size && !paths.has(entry.path),
                "Missing, duplicate or inconsistent backup entry reference.");
            paths.add(entry.path);
        }
    }
    invalid(paths.size === zip.sizes.size, "Unreferenced backup archive entries.");
    return ids;
}

async function destination(resource, data, signal) {
    // Compatibility checks may be denied or race with another browser client.
    try { return await indexeddb.preflight(resource, data, signal); }
    catch (error) {
        checkpoint(signal);
        return {reason: message(error, "Could not check destination storage access or compatibility.")};
    }
}

// class
export default class Backup {
    // options schema
    static optionsSchema = {type: "object", properties: {}, additionalProperties: false};

    // fields
    #config;
    #resolver;
    #restoring = false;

    // ctor
    constructor({config, resolver}) {
        this.#config = config;
        this.#resolver = resolver;
    }

    // methods
    async list({signal} = {}) {
        // Discover the application stores without opening databases or reading their contents.
        checkpoint(signal);
        const scope = await this.#configurationResources();
        const {resources: found, ...capability} = await indexeddb.list(scope);
        checkpoint(signal);
        const resources = found.map(resource => ({...resource, label: scope.get(resource.name)}));
        const capabilities = [{technology: indexeddb.technology, ...capability}];
        capabilities.push({technology: "webcrypto", status: cryptoAvailable() ? "supported" : "unavailable",
            reason: cryptoAvailable() ? "" : "A secure context with Web Crypto is required."});
        return {resources, capabilities, warnings: [...warnings, ...(!compressionAvailable(true)
            ? ["This browser cannot read backups that use ZIP DEFLATE."] : [])]};
    }

    async export({resources, password, signal, onProgress} = {}) {
        // Require an explicit selection. An unsupported value fails the entire export.
        const selected = selection(resources);
        validatePassword(password);
        try {
            progress(onProgress, "discovering");
            const inventory = await this.list({signal});
            const available = new Map(inventory.resources.filter(resource => resource.id).map(resource => [resource.id, resource]));
            const entries = new Map(), metadata = [], budget = newBudget();
            for (const [i, id] of selected.entries()) {
                checkpoint(signal);
                const resource = available.get(id);
                requireBackup(resource, "unavailable-resource", "Select an available Preferences or Vault database for this application.");
                progress(onProgress, "exporting", i, selected.length);
                const output = await indexeddb.export(resource, budget, signal);
                requireBackup(entries.size + output.entries.size < limits.entries, "limit", "Too many backup archive entries.");
                for (const [path, bytes] of output.entries) {
                    invalid(!entries.has(path), "Duplicate exported entry.");
                    entries.set(path, bytes);
                }
                const {name, technology, container} = resource;
                metadata.push({id, name, technology, container, serialization: indexeddb.serialization, records: output.records,
                    entries: Array.from(output.entries, ([path, value]) => ({path, size: value.length}))});
            }
            const createdAt = new Date().toISOString();
            entries.set("manifest.json", jsonBytes({format, version, createdAt, resources: metadata,
                compatibility: {scope, crossResourceAtomic: false, portableCredentials: false}}));
            progress(onProgress, "compressing");
            const zip = await writeZip(entries, signal);
            entries.clear();
            progress(onProgress, "encrypting");
            const encryption = encrypt(zip, password, signal);
            password = null;
            const file = await encryption;
            progress(onProgress, "complete", selected.length, selected.length);
            return {file, filename: "xshell-" + createdAt.replace(/[:.]/g, "-") + ".xbackup", resources: metadata, warnings: [...warnings]};
        } catch (error) {
            checkpoint(signal);
            if (error instanceof BackupError) throw error;
            throw new BackupError("export-failed", "Backup export failed. Check storage access and try again.");
        } finally { password = null; }
    }

    async inspect(file, {password, signal, onProgress} = {}) {
        // Return only a safe projection, with read-only destination compatibility checks.
        const reading = this.#read(file, password, null, signal, onProgress);
        password = null;
        const {createdAt, items} = await reading;
        const resources = [];
        for (const {resource, data, reason} of items) {
            checkpoint(signal);
            const plan = reason ? {reason} : await destination(resource, data, signal);
            resources.push({...resource, ...plan, restorable: !!plan.mode});
        }
        return {version, createdAt, resources, warnings: [...warnings]};
    }

    async restore(file, {resources, password, authorizeReplacement, quiescent, signal, onProgress} = {}) {
        // No target can be changed without explicit service-level authorization.
        requireBackup(authorizeReplacement === true, "authorization", "Explicit authorization is required to replace storage.");
        const selected = selection(resources);
        requireBackup(!this.#restoring, "busy", "Another backup restoration is running.");
        this.#restoring = true;
        try {
            const reading = this.#read(file, password, new Set(selected), signal, onProgress);
            password = null;
            const {items} = await reading;
            const run = () => this.#replace(items, selected, quiescent, signal, onProgress);
            const locks = globalThis.navigator?.locks;
            if (!locks) return await run();
            return await locks.request("xshell:x-backup:restore", {ifAvailable: true}, lock => {
                requireBackup(lock, "busy", "Another backup restoration is running in this origin.");
                return run();
            });
        } catch (error) {
            checkpoint(signal);
            if (error instanceof BackupError) throw error;
            throw new BackupError("restore-failed", "Backup restoration could not start.");
        } finally { this.#restoring = false; password = null; }
    }

    // methods private
    async #configurationResources() {
        // Use the same database naming and application mount path as the owning services.
        const {url} = this.#resolver.resolve(`esm:${this.#config.xshell.assets.path}/utils/urls.js`);
        const {indexedDBName} = await import(url);
        return new Map(configurationStores.map(([service, label]) => [indexedDBName(service, this.#config.app.basePath ?? ""), label]));
    }

    async #read(file, password, selection, signal, onProgress) {
        // Authenticate first, then bound and validate all entries. No provider writes during this phase.
        try {
            progress(onProgress, "authenticating");
            const decryption = decrypt(file, password, signal);
            password = null;
            const zip = openZip(await decryption);
            const manifest = readJson(await zip.read("manifest.json", signal));
            const ids = manifestIndex(zip, manifest);
            if (selection) for (const id of selection) requireBackup(ids.has(id), "selection", "A selected resource is not in this backup.");
            const scope = await this.#configurationResources();
            const items = [], budget = newBudget();
            for (const [i, source] of manifest.resources.entries()) {
                progress(onProgress, "validating", i, manifest.resources.length);
                const {id, name, technology, container, serialization, records} = source;
                const entries = new Map();
                let bytes = 0;
                for (const {path, size} of source.entries) {
                    entries.set(path, await zip.read(path, signal));
                    bytes += size;
                }
                const label = technology === indexeddb.technology && container === null ? scope.get(name) : undefined;
                const resource = {id, name, technology, container, serialization, records, bytes, label};
                let data, reason;
                if (!label) {
                    reason = "Only this application's Preferences and Vault databases can be restored.";
                } else if (indexeddb.serialization !== serialization) {
                    reason = "This backup uses an unsupported IndexedDB serialization version.";
                } else {
                    try {
                        const payload = await indexeddb.validate(resource, entries, budget, signal);
                        if (!selection || selection.has(id)) data = payload;
                    } catch (error) {
                        if (error instanceof BackupError && error.code === "unsupported-value") reason = error.message;
                        else throw error;
                    }
                }
                if (!selection || selection.has(id)) items.push({resource, data, reason});
            }
            checkpoint(signal);
            return {createdAt: manifest.createdAt, items};
        } catch (error) {
            checkpoint(signal);
            if (error instanceof BackupError) throw error;
            throw new BackupError("invalid", "The encrypted backup could not be read or contains invalid data.");
        } finally { password = null; }
    }

    async #replace(items, selected, quiescent, signal, onProgress) {
        // Preflight every selected destination before starting the first write.
        const byId = new Map(items.map(item => [item.resource.id, item]));
        const work = selected.map(id => byId.get(id));
        const report = {resources: [], warnings: [...warnings], reloadRequired: false, canceled: false};
        if (!globalThis.navigator?.locks) report.warnings.push("This browser cannot coordinate simultaneous restores across tabs.");
        for (const item of work) {
            if (canceled(signal)) break;
            item.plan = item.reason ? {reason: item.reason} : await destination(item.resource, item.data, signal)
                .catch(error => { if (!canceled(signal)) throw error; });
            if (item.plan?.mode === "replace" && quiescent !== true) item.plan = {
                reason: "Stop storage consumers and confirm they are inactive before replacing existing data."
            };
        }
        if (!canceled(signal)) {
            // Quota is origin-wide and only advisory; free space can change and replacement can reuse space.
            const expected = work.reduce((sum, item) => sum + (item.plan?.mode ? item.resource.bytes : 0), 0);
            try {
                const {usage, quota} = await globalThis.navigator?.storage?.estimate?.() ?? {};
                if (Number.isFinite(usage) && Number.isFinite(quota) && quota - usage < expected) {
                    report.warnings.push("Estimated available storage is smaller than the selected backup payload. A write may fail.");
                }
            } catch { report.warnings.push("The browser could not estimate available storage quota."); }
        }

        // A canceled transaction is not reported as complete; a commit that beat cancellation is.
        for (const [i, item] of work.entries()) {
            const {id, name, technology, label} = item.resource;
            const summary = {id, name, technology, label, modified: false};
            if (canceled(signal)) Object.assign(summary, {status: "unattempted", reason: "Restoration was canceled before this resource started."});
            else if (!item.plan?.mode) Object.assign(summary, {status: "skipped", reason: item.plan?.reason});
            else {
                progress(onProgress, "restoring", i, work.length);
                try { Object.assign(summary, await indexeddb.restore(item.resource, item.data, item.plan, signal)); }
                catch (error) {
                    const aborted = canceled(signal) && error?.name === "AbortError";
                    Object.assign(summary, {status: aborted ? "canceled" : "failed", reason: aborted
                        ? "Restoration was canceled before this resource committed."
                        : message(error, "Could not restore this resource. Check destination access and quota.")});
                }
            }
            report.reloadRequired ||= summary.modified;
            report.resources.push(summary);
        }
        report.canceled = canceled(signal);
        if (!report.canceled) progress(onProgress, "complete", work.length, work.length);
        return report;
    }
}
