import {identity, validName} from "../utils/resources.js";
import {requireBackup} from "../utils/limits.js";

// The cross-mount policy recognizes only the current core storage profiles, not arbitrary schemas or record contents.
const primary = name => [name, "id", false];
const named = name => [...primary(name), ["name", "name", true, false]];
const layouts = {
    preferences: [named("preferences")],
    vault: [named("certificates"), [...named("connections"), ["realm", "realm", true, false]], named("keys"),
        primary("metadata"), primary("passkeys"), named("secrets")]
};
const types = [["preferences", "Preferences"], ["vault", "Vault"]];
const byName = (a, b) => a.name < b.name ? -1 : a.name === b.name ? 0 : 1;

export function configurationResources(indexedDBName, basePath) {
    // Discovery accepts only the databases owned by the current mount.
    const destinations = types.map(([service, label]) => ({...identity("indexeddb", indexedDBName(service, basePath)), service, label}));
    return {
        names: new Map(destinations.map(({name, label}) => [name, label])),
        propose(source) {
            if (source.technology !== "indexeddb" || source.container !== null) return;
            for (const {service, ...target} of destinations) {
                if (!validName(target.name)) continue;
                if (source.name === target.name) return {target, mappingRequired: false};
                const root = indexedDBName(service, ""), suffix = "-" + root;
                if (source.name !== root && !source.name.endsWith(suffix)) continue;
                try {
                    const prefix = source.name === root ? "" : source.name.slice(0, -suffix.length);
                    const path = prefix.split("-").map(segment => segment === "%2F" ? "" : decodeURIComponent(segment)).join("/");
                    if (indexedDBName(service, "/" + path) === source.name) return {target, mappingRequired: true, service};
                } catch { /* An archive name is not evidence that XShell generated it. */ }
            }
        },
        compatible(service, schema) {
            if (schema.version !== 1) return false;
            const layout = [...schema.stores].sort(byName).map(store => [store.name, store.keyPath, store.autoIncrement,
                ...[...store.indexes].sort(byName).map(index => [index.name, index.keyPath, index.unique, index.multiEntry])]);
            return JSON.stringify(layout) === JSON.stringify(layouts[service]);
        }
    };
}

export function mappingsFor(mappings, selected) {
    // This is a source-ID to local destination-ID map, not a way to introduce destination names.
    const result = new Map();
    if (mappings === undefined) return result;
    requireBackup(mappings && [Object.prototype, null].includes(Object.getPrototypeOf(mappings)), "mapping", "Invalid destination mapping.");
    for (const [source, target] of Object.entries(mappings)) {
        requireBackup(selected.includes(source) && typeof target === "string" && target.length <= 2112, "mapping",
            "A mapping must refer to a selected archive resource and its proposed local destination.");
        result.set(source, target);
    }
    return result;
}
