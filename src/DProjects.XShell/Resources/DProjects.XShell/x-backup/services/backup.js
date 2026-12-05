import {configurationResources, mappingsFor} from "./configuration-resources.js";
import indexeddb from "../providers/indexeddb.js";
import {compressionAvailable, jsonBytes, openZip, readJson, writeZip} from "../utils/archive.js";
import {cryptoAvailable, decrypt, encrypt, validatePassword} from "../utils/encryption.js";
import {BackupError, checkpoint, invalid, limits, observe, requireBackup} from "../utils/limits.js";
import {validateIdentity} from "../utils/resources.js";
import {newBudget} from "../utils/serialization.js";

const scope = "origin-storage-partition", format = "xshell-backup", version = 1;
const warnings = [
    "Backups cover Preferences and Vault for this XShell application.",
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
        const {names} = await this.#configurationResources();
        const maintenance = await this.#maintenance();
        const {resources: found, ...capability} = await indexeddb.list(names);
        checkpoint(signal);
        const resources = found.map(resource => ({...resource, label: names.get(resource.name)}));
        const capabilities = [{technology: indexeddb.technology, ...capability}];
        capabilities.push({technology: "webcrypto", status: cryptoAvailable() ? "supported" : "unavailable",
            reason: cryptoAvailable() ? "" : "A secure context with Web Crypto is required."});
        capabilities.push({technology: "storage-maintenance", status: maintenance.storageMaintenanceAvailable() ? "supported" : "unavailable",
            reason: maintenance.storageMaintenanceAvailable() ? "" : coordinationUnavailable});
        return {resources, capabilities, warnings: [...warnings, ...(!compressionAvailable(true)
            ? ["This browser cannot read backups that use ZIP DEFLATE."] : [])]};
    }

    async export({resources, password, compression = "auto", signal, onProgress} = {}) {
        // Require an explicit selection. An unsupported value fails the entire export.
        const selected = selection(resources);
        validatePassword(password);
        requireBackup(compression === "auto" || compression === "store", "compression", "Choose Auto or ZIP STORE compression.");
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
            const zip = await writeZip(entries, signal, compression);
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
        const reading = this.#read(file, password, null, signal, onProgress, async ({resource, target, data, reason, mappingRequired}) => {
            const plan = reason ? {reason} : await destination(target, data, signal);
            return {...resource, ...plan, destination: target ?? null, mappingRequired, restorable: !!plan.mode};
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

    async restore(file, {resources, password, authorizeReplacement, mappings, safetyBackup, signal, onProgress} = {}) {
        // Validate every explicit mapping before asking storage consumers to stop.
        requireBackup(authorizeReplacement === true, "authorization", "Explicit authorization is required to replace storage.");
        const selected = selection(resources), mapping = mappingsFor(mappings, selected);
        requireBackup(safetyBackup === undefined || safetyBackup === false ||
            (typeof safetyBackup?.takePassword === "function" && typeof safetyBackup?.save === "function"), "safety-backup",
        "Supply a one-shot safety backup password and a save confirmation, or explicitly decline the safety backup.");
        requireBackup(!this.#restoring, "busy", "Another backup restoration is running.");
        this.#restoring = true;
        try {
            const reading = this.#read(file, password, new Set(selected), signal, onProgress);
            password = null;
            const {items} = await reading;
            const used = new Set();
            for (const item of items) {
                const {resource, target, mappingRequired} = item;
                const mapped = mapping.has(resource.id);
                if (mapped) requireBackup(target && mapping.get(resource.id) === target.id, "mapping",
                    "The requested destination is not authorized for this archive resource.");
                if (mappingRequired && !mapped) item.reason ||= "Select and explicitly approve the proposed destination mapping.";
                if (target && (!mappingRequired || mapped)) {
                    requireBackup(!used.has(target.name), "mapping", "More than one resource maps to the same destination.");
                    used.add(target.name);
                }
            }
            const names = items.filter(item => !item.reason).map(item => item.target.name);
            const run = () => this.#replace(items, selected, safetyBackup, signal, onProgress);
            if (!names.length) return await run();
            const maintenance = await this.#maintenance();
            requireBackup(maintenance.storageMaintenanceAvailable(), "maintenance-unavailable", coordinationUnavailable);
            checkpoint(signal);
            const report = await navigator.locks.request("xshell:x-backup:restore", {ifAvailable: true}, lock => {
                requireBackup(lock, "busy", "Another backup restoration is running in this storage partition.");
                progress(onProgress, "preparing");
                return maintenance.maintainStorage(names, signal, run, () => new BackupError("maintenance-blocked",
                    "Storage consumers did not stop in time. Close other XShell tabs and older Vault workers, then retry."));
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
    async #maintenance() {
        const {url} = this.#resolver.resolve(`esm:${this.#config.xshell.assets.path}/utils/storage-maintenance.js`);
        return import(url);
    }

    async #configurationResources() {
        // Use the same database naming and application mount path as the owning services.
        const {url} = this.#resolver.resolve(`esm:${this.#config.xshell.assets.path}/utils/urls.js`);
        const {indexedDBName} = await import(url);
        return configurationResources(indexedDBName, this.#config.app.basePath ?? "");
    }

    async #read(file, password, selection, signal, onProgress, project) {
        // Authenticate first, then bound and validate all entries. No provider writes during this phase.
        try {
            progress(onProgress, "authenticating");
            const decryption = decrypt(file, password, signal);
            password = null;
            const zip = openZip(await decryption);
            const manifest = readJson(await zip.read("manifest.json", signal));
            const ids = manifestIndex(zip, manifest);
            if (selection) for (const id of selection) requireBackup(ids.has(id), "selection", "A selected resource is not in this backup.");
            const policy = await this.#configurationResources();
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
                const {target, mappingRequired = false, service} = policy.propose(source) ?? {};
                const resource = {id, name, technology, container, serialization, records, bytes, label: target?.label};
                let data, reason;
                if (!target) {
                    reason = "Only supported XShell Preferences and Vault databases can be restored.";
                } else if (indexeddb.serialization !== serialization) {
                    reason = "This backup uses an unsupported IndexedDB serialization version.";
                } else {
                    try {
                        const payload = await indexeddb.validate(resource, entries, budget, signal);
                        if (mappingRequired && !policy.compatible(service, payload.schema)) {
                            reason = "This database layout is not a supported cross-mount configuration profile.";
                        } else if (!selection || selection.has(id)) data = payload;
                    } catch (error) {
                        if (error instanceof BackupError && error.code === "unsupported-value") reason = error.message;
                        else throw error;
                    }
                }
                if (!selection || selection.has(id)) {
                    const item = {resource, target, mappingRequired, data, reason};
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

    async #saveSafetyBackup(items, safetyBackup, signal, onProgress) {
        // Keep maintenance admission from the snapshot through the user's save confirmation and every subsequent commit.
        progress(onProgress, "safety-backup");
        try {
            const resources = items.map(item => item.target.id);
            let password = safetyBackup.takePassword();
            requireBackup(typeof password === "string" && password.length > 0, "password",
                "Enter a safety backup password. Inspect the archive again if destination availability changed.");
            const exporting = this.export({resources, password, compression: "store", signal});
            password = null;
            const archive = await exporting;
            checkpoint(signal);
            progress(onProgress, "saving-safety-backup");
            const deadline = AbortSignal.timeout(120_000);
            const saving = signal ? AbortSignal.any([signal, deadline]) : deadline;
            const interrupted = Promise.withResolvers();
            const stop = () => interrupted.resolve(false);
            saving.addEventListener("abort", stop, {once: true});
            if (saving.aborted) stop();
            try {
                const confirmation = Promise.resolve().then(() => !saving.aborted && safetyBackup.save(
                    {file: archive.file, filename: archive.filename}, saving));
                requireBackup(await Promise.race([confirmation, interrupted.promise]) === true && !saving.aborted, "safety-backup",
                    "Safety backup saving was not confirmed. No destination was changed.");
            } finally { saving.removeEventListener("abort", stop); }
        } catch (error) {
            checkpoint(signal);
            if (error instanceof BackupError) throw error;
            throw new BackupError("safety-backup", "The encrypted safety backup could not be created or saved. No destination was changed.");
        }
    }

    async #replace(items, selected, safetyBackup, signal, onProgress) {
        // Preflight every selected destination before starting the first write.
        const byId = new Map(items.map(item => [item.resource.id, item]));
        const work = selected.map(id => byId.get(id));
        const report = {resources: [], warnings: [...warnings], reloadRequired: false, canceled: false};
        for (const item of work) {
            if (canceled(signal)) break;
            item.plan = item.reason ? {reason: item.reason} : await destination(item.target, item.data, signal)
                .catch(error => { if (!canceled(signal)) throw error; });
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

        const replacements = work.filter(item => item.plan?.mode === "replace");
        if (safetyBackup && replacements.length && !canceled(signal)) await this.#saveSafetyBackup(replacements, safetyBackup, signal, onProgress);

        // A canceled transaction is not reported as complete; a commit that beat cancellation is.
        for (const [i, item] of work.entries()) {
            const {id, name, technology, label} = item.resource;
            const summary = {id, name, technology, label, destination: item.target ?? null, modified: false};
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
