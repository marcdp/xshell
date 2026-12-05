import {identity, validName} from "../utils/resources.js";

export const configurationTypes = new Map([["preferences", "Preferences"], ["vault", "Vault"]]);

export function configurationResources(indexedDBName, basePath) {
    // Resolve only the two local destinations. Archive names never determine the destination name.
    return new Map(Array.from(configurationTypes, ([id, label]) => {
        const name = indexedDBName(id, basePath);
        return [id, {id, label, storage: validName(name) ? identity("indexeddb", name) : null}];
    }));
}

export function sourceType(source, indexedDBName) {
    // Recognize canonical v1 database names, including encoded mounts, without trusting archive labels.
    if (source.technology !== "indexeddb" || source.container !== null) return;
    for (const id of configurationTypes.keys()) {
        const root = indexedDBName(id, ""), suffix = "-" + root;
        if (source.name === root) return id;
        if (!source.name.endsWith(suffix)) continue;
        try {
            const prefix = source.name.slice(0, -suffix.length);
            const path = prefix.split("-").map(segment => segment === "%2F" ? "" : decodeURIComponent(segment)).join("/");
            if (indexedDBName(id, "/" + path) === source.name) return id;
        } catch { /* Invalid percent encoding is not a canonical mount. */ }
    }
}
