import {historicalProfileLogName, indexedDBName} from "./storage-names.js";
import {DEFAULT_PROFILE} from "./profile-id.js";
import {inspectIndexedDB} from "./storage-estimation.js";
import {profileDefinition, readProfileRecord} from "../services/profiles-registry.js";

export function profileDatabaseNames(basePath, {id, logNames = []}) {
    // Include only standard databases and previously registered non-default log stores.
    return [
        ...["preferences", "identities", "vault", "logs"].map(service => indexedDBName(service, basePath, id)),
        ...logNames.map(name => historicalProfileLogName(basePath, id, name))
    ];
}

export async function inspectProfileRegistry(basePath, {signal} = {}) {
    // Project ownership and display metadata from the same cursor scan that measures the registry.
    const profiles = [];
    let valid = true;
    const measurement = await inspectIndexedDB(indexedDBName("profiles", basePath), {signal, onRecord(store, key, value) {
        try {
            const record = readProfileRecord(store, key, value);
            if (!record || record.status === "retired") return;
            profiles.push({...profileDefinition(record), deleting:record.status === "deleting",
                databases:profileDatabaseNames(basePath, record)});
        } catch { valid = false; }
    }});
    const complete = measurement.complete && valid && profiles.some(profile => profile.id === DEFAULT_PROFILE);
    return {measurement, profiles, complete};
}
