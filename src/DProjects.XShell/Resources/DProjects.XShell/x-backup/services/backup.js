import {configurationResources, configurationTypes, sourceType} from "./configuration-resources.js";
import indexeddb, {schemaShape} from "../providers/indexeddb.js";
import {jsonBytes, openZip, readJson, writeZip} from "../utils/archive.js";
import {decrypt, encrypt, validatePassword} from "../utils/encryption.js";
import {BackupError, checkpoint, invalid, limits, observe, requireBackup} from "../utils/limits.js";
import {validateIdentity} from "../utils/resources.js";
import {newBudget} from "../utils/serialization.js";

const scope = "origin-storage-partition", format = "xshell-backup", version = 1;
const warnings = [
    "Restoration is atomic per database, not across databases. Close older XShell tabs and stop any nonparticipating storage writers.",
    "Browser-bound credentials and sign-in sessions may not work after restoration. IndexedDB internal key-generator state is not backed up."
];
const coordinationUnavailable = "Restoration requires Web Locks and BroadcastChannel. Use a supported browser in a secure context.";
const canceled = signal => signal?.aborted === true;
const message = (error, fallback) => error instanceof BackupError ? error.message : fallback;

function progress(callback, stage, value = null, max = 100) {
    observe(callback, {stage, value, max});
}

function selection(ids) {
    requireBackup(Array.isArray(ids) && ids.length > 0 && ids.length <= configurationTypes.size &&
        ids.every(id => configurationTypes.has(id)) &&
        new Set(ids).size === ids.length, "selection", "Select Preferences, Vault, or both without duplicates.");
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
    #bus;
    #restoring = false;
    #lastReport = null;

    // ctor
    constructor({config, resolver, bus}) {
        this.#config = config;
        this.#resolver = resolver;
        this.#bus = bus;
    }

    // methods
    async list({signal} = {}) {
        // Discover the application stores without opening databases or reading their contents.
        checkpoint(signal);
        const local = await this.#localResources();
        const {available, reason} = await this.#availability(local, signal);
        const resources = Array.from(local.values(), ({id, label, storage}) => available.has(storage?.name) ? {id, label, available: true} :
            {id, label, available: false, reason: reason ?? `No ${label} is available to back up for this application.`});
        return {resources};
    }

    async export({resources, password, signal, onProgress} = {}) {
        // Require an explicit selection of available local configuration.
        const selected = selection(resources);
        validatePassword(password);
        try {
            progress(onProgress, "discovering");
            const local = await this.#localResources();
            const {available, reason} = await this.#availability(local, signal);
            const entries = new Map(), metadata = [], budget = newBudget();
            for (const [i, id] of selected.entries()) {
                checkpoint(signal);
                const {storage: resource, label} = local.get(id);
                requireBackup(available.has(resource?.name), "unavailable-resource", reason ?? `No ${label} is available to back up for this application.`);
                progress(onProgress, "exporting", i, selected.length);
                const output = await indexeddb.export({...resource, version: available.get(resource.name)}, budget, signal);
                requireBackup(entries.size + output.entries.size < limits.entries, "limit", "Too many backup archive entries.");
                for (const [path, bytes] of output.entries) {
                    invalid(!entries.has(path), "Duplicate exported entry.");
                    entries.set(path, bytes);
                }
                metadata.push({...resource, serialization: indexeddb.serialization, records: output.records,
                    entries: Array.from(output.entries, ([path, value]) => ({path, size: value.length}))});
            }
            const createdAt = new Date().toISOString();
            entries.set("manifest.json", jsonBytes({format, version, createdAt, resources: metadata,
                compatibility: {scope, crossResourceAtomic: false, portableCredentials: false}}));
            progress(onProgress, "archiving");
            const zip = await writeZip(entries, signal);
            entries.clear();
            progress(onProgress, "encrypting");
            const encryption = encrypt(zip, password, signal);
            password = null;
            const file = await encryption;
            progress(onProgress, "complete", selected.length, selected.length);
            return {file, filename: "xshell-" + createdAt.replace(/[:.]/g, "-") + ".xbackup"};
        } catch (error) {
            checkpoint(signal);
            if (error instanceof BackupError) throw error;
            throw new BackupError("export-failed", "Backup export failed. Check storage access and try again.");
        } finally { password = null; }
    }

    async inspect(file, {password, signal, onProgress} = {}) {
        // Return only a safe projection, with read-only destination compatibility checks.
        const reading = this.#read(file, password, null, signal, onProgress, async ({id, label, target, data, reason}) => {
            const plan = reason ? {reason} : await destination(target, data, signal);
            return {id, label, ...plan, restorable: !!plan.mode};
        });
        password = null;
        const {createdAt, items: resources} = await reading;
        const maintenance = await this.#maintenance();
        const maintenanceAvailable = maintenance.storageMaintenanceAvailable();
        return {version, createdAt, resources, maintenanceAvailable, warnings: [...warnings, ...(!maintenanceAvailable ? [coordinationUnavailable] : [])]};
    }

    async lastRestoreReport() {
        // Keep the most recent modifying report for this application session, even after its Page is closed.
        return this.#lastReport ? structuredClone(this.#lastReport) : null;
    }

    async restore(file, {resources, password, authorizeReplacement, signal, onProgress} = {}) {
        // Require authorization for the local configuration before asking storage consumers to stop.
        requireBackup(authorizeReplacement === true, "authorization", "Explicit authorization is required to restore this application's configuration.");
        const selected = selection(resources);
        requireBackup(!this.#restoring, "busy", "Another backup restoration is running.");
        this.#restoring = true;
        try {
            const reading = this.#read(file, password, new Set(selected), signal, onProgress);
            password = null;
            const {items} = await reading;
            const names = items.filter(item => !item.reason).map(item => item.target.name);
            const run = () => this.#replace(items, selected, signal, onProgress);
            if (!names.length) return await run();
            const maintenance = await this.#maintenance();
            requireBackup(maintenance.storageMaintenanceAvailable(), "maintenance-unavailable", coordinationUnavailable);
            checkpoint(signal);
            const report = await navigator.locks.request("xshell:x-backup:restore", {ifAvailable: true}, lock => {
                requireBackup(lock, "busy", "Another backup restoration is running in this storage partition.");
                progress(onProgress, "preparing");
                const vault = items.find(item => item.id === "vault" && !item.reason)?.target.name;
                return maintenance.maintainStorage(names, signal, run, () => new BackupError("maintenance-blocked",
                    "Storage consumers did not stop in time. Close other XShell tabs and older Vault workers, then retry."), {vault});
            });
            if (report.reloadRequired) {
                this.#lastReport = structuredClone(report);
                try { this.#bus?.emit("backup:restored", {reloadRequired: true}); } catch { /* The saved report remains available. */ }
            }
            return report;
        } catch (error) {
            checkpoint(signal);
            if (error instanceof BackupError) throw error;
            throw new BackupError("restore-failed", "Backup restoration could not start.");
        } finally { this.#restoring = false; password = null; }
    }

    // methods private
    #frameworkImport(path) {
        const {url} = this.#resolver.resolve(`esm:${this.#config.xshell.assets.path}/${path}`);
        return import(url);
    }

    #maintenance() {
        return this.#frameworkImport("utils/storage-maintenance.js");
    }

    async #localResources() {
        // Use the owning services' mount naming, not an archive-supplied destination.
        const {indexedDBName} = await this.#frameworkImport("utils/storage-names.js");
        return configurationResources(indexedDBName, this.#config.app.basePath ?? "");
    }

    async #availability(local, signal) {
        const names = new Set(Array.from(local.values(), item => item.storage?.name).filter(Boolean));
        const inventory = await indexeddb.available(names);
        checkpoint(signal);
        return inventory;
    }

    async #read(file, password, selection, signal, onProgress, project) {
        // Authenticate first, then bound and validate all entries. No provider writes during this phase.
        try {
            progress(onProgress, "authenticating");
            const decryption = decrypt(file, password, signal);
            password = null;
            const zip = openZip(await decryption);
            const manifest = readJson(await zip.read("manifest.json", signal));
            manifestIndex(zip, manifest);
            const [{indexedDBName}, {preferencesSchema}, {vaultSchema, validVaultOwnership}] = await Promise.all([
                this.#frameworkImport("utils/storage-names.js"), this.#frameworkImport("services/preferences-schema.js"),
                this.#frameworkImport("services/vault/storage-schema.js")
            ]);
            const local = configurationResources(indexedDBName, this.#config.app.basePath ?? "");
            const layouts = {preferences: schemaShape(preferencesSchema), vault: schemaShape(vaultSchema)};
            const sources = new Map(), logicalIds = new Set();
            for (const source of manifest.resources) {
                const id = sourceType(source, indexedDBName);
                invalid(!id || !logicalIds.has(id), "More than one archive resource identifies the same configuration.");
                if (id) logicalIds.add(id);
                sources.set(source, id);
            }
            if (selection) for (const id of selection) requireBackup(logicalIds.has(id), "selection", "A selected resource is not in this backup.");

            const items = [], budget = newBudget();
            for (const [i, source] of manifest.resources.entries()) {
                progress(onProgress, "validating", i, manifest.resources.length);
                const entries = new Map();
                let bytes = 0;
                for (const {path, size} of source.entries) {
                    entries.set(path, await zip.read(path, signal));
                    bytes += size;
                }
                const id = sources.get(source);
                const {storage: target, label = "Unsupported resource"} = local.get(id) ?? {};
                let data, reason;
                if (!id) {
                    reason = "Only supported XShell Preferences and Vault can be restored.";
                } else if (indexeddb.serialization !== source.serialization) {
                    reason = "This backup uses an unsupported IndexedDB serialization version.";
                } else {
                    try {
                        const payload = await indexeddb.validate(source, entries, budget, signal);
                        if (schemaShape(payload.schema) !== layouts[id]) {
                            reason = `This backup does not use a supported ${label} layout.`;
                        } else if (id === "vault" && !validVaultOwnership(payload.contents)) {
                            reason = "This backup contains incompatible Vault resource, Identity, or Connection records.";
                        } else if (!target) {
                            reason = `The local ${label} database name exceeds the backup limits.`;
                        } else if (!selection || selection.has(id)) data = payload;
                    } catch (error) {
                        if (error instanceof BackupError && error.code === "unsupported-value") reason = error.message;
                        else throw error;
                    }
                }
                if (!selection || selection.has(id)) {
                    const item = {id: id ?? null, label, target, bytes, data, reason};
                    items.push(project ? await project(item) : item);
                }
            }
            checkpoint(signal);
            return {createdAt: manifest.createdAt, items};
        } catch (error) {
            checkpoint(signal);
            if (error instanceof BackupError) throw error;
            throw new BackupError("invalid", "The encrypted backup could not be read or contains invalid data.");
        } finally { password = null; }
    }

    async #replace(items, selected, signal, onProgress) {
        // Preflight every selected destination before starting the first write.
        const byId = new Map(items.map(item => [item.id, item]));
        const work = selected.map(id => byId.get(id));
        const report = {resources: [], warnings: [...warnings], reloadRequired: false, canceled: false};
        for (const item of work) {
            if (canceled(signal)) break;
            item.plan = item.reason ? {reason: item.reason} : await destination(item.target, item.data, signal)
                .catch(error => { if (!canceled(signal)) throw error; });
        }
        if (!canceled(signal)) {
            // Quota is origin-wide and only advisory; free space can change and replacement can reuse space.
            const expected = work.reduce((sum, item) => sum + (item.plan?.mode ? item.bytes : 0), 0);
            try {
                const {usage, quota} = await globalThis.navigator?.storage?.estimate?.() ?? {};
                if (Number.isFinite(usage) && Number.isFinite(quota) && quota - usage < expected) {
                    report.warnings.push("Estimated available storage is smaller than the selected backup payload. A write may fail.");
                }
            } catch { report.warnings.push("The browser could not estimate available storage quota."); }
        }

        // A canceled transaction is not reported as complete; a commit that beat cancellation is.
        for (const [i, item] of work.entries()) {
            const {id, label} = item;
            const summary = {id, label, modified: false};
            if (canceled(signal)) Object.assign(summary, {status: "unattempted", reason: "Restoration was canceled before this resource started."});
            else if (!item.plan?.mode) Object.assign(summary, {status: "skipped", reason: item.plan?.reason});
            else {
                progress(onProgress, "restoring", i, work.length);
                try { Object.assign(summary, await indexeddb.restore(item.target, item.data, item.plan, signal)); }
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
