import {formatBytes} from "../../utils/format-bytes.js";
import {profileColorStyle, resolveProfileIcon} from "../../utils/profiles.js";

const application = "Shared application storage";
const origin = "Shared origin storage";
const other = "Other or unclassified storage";
const encoder = new TextEncoder();

function row(group, technology, name, {bytes = null, count = null, complete = bytes !== null, note = ""} = {}) {
    // Keep numeric measurements for subtotals and supply labels for the inventory.
    return {group, technology, name, bytes, complete, note, colorStyle:{},
        sizeLabel:formatBytes(bytes), countLabel:count == null ? "—" : String(count)};
}

// page
export default {
    contract: {
        description: "Read-only browser storage diagnostics for the current origin.",
        events: {},
        properties: {},
        methods: {}
    },

    meta: {
        title: "Storage",
        description: "Origin-wide browser storage usage and a resource inventory grouped by ownership."
    },

    template: `

        <x-toolbar slot="header-actions">
            <x-button label="Refresh" icon="x-refresh" command="refresh"></x-button>
        </x-toolbar>

        <x-notice x-if="state.busy" type="working" label="Scanning storage"></x-notice>
        <x-notice x-if="state.error" type="warning" label="Profile ownership" x-attr:message="state.error"></x-notice>

        <x-form>
            <x-datafields>
                <x-datafield label="Origin">
                    <span>{{ state.origin }}</span>
                </x-datafield>
                <x-datafield label="Browser-reported origin usage">
                    <span>{{ state.usage }}</span>
                </x-datafield>
                <x-datafield label="Browser-reported origin quota">
                    <span>{{ state.quota }}</span>
                </x-datafield>
                <x-datafield label="Origin persistent storage">
                    <span>{{ state.persistent }}</span>
                </x-datafield>
                <x-datafield x-for="group in state.groups" x-key="id" x-attr:label="group.label" class="no-padding">
                    <x-listview view="details" x-attr:aria-label="group.label">
                        <x-listview-head>
                            <x-listview-column label="Resource" width="15em"></x-listview-column>
                            <x-listview-column label="Technology" width="8em"></x-listview-column>
                            <x-listview-column label="Size" width="7em" style="text-align:right"></x-listview-column>
                            <x-listview-column label="Count" width="4em" style="text-align:right"></x-listview-column>
                            <x-listview-column label="Notes"></x-listview-column>
                        </x-listview-head>
                        <x-listview-body>
                            <x-listview-item x-for="item in group.items" x-attr:label="item.name"
                                x-attr:title="item.name" x-attr:icon="item.icon || 'x-database'" x-class:profile-icon="item.icon" x-style="item.colorStyle">
                                <div>{{ item.technology }}</div>
                                <div style="text-align:right">{{ item.sizeLabel }}</div>
                                <div style="text-align:right">{{ item.countLabel }}</div>
                                <div>{{ item.note }}</div>
                            </x-listview-item>
                        </x-listview-body>
                    </x-listview>
                </x-datafield>
            </x-datafields>
        </x-form>
        <p>Profile subtotals estimate logical payloads. Browser-reported usage and quota cover the entire origin, including browser overhead.
            Session Storage covers this tab only.</p>
    `,

    state: {
        busy: false,
        error: "",
        origin: "",
        usage: "Unavailable",
        quota: "Unavailable",
        persistent: "Unknown",
        groups: []
    },

    controller({state, config, resolver, profiles, loader}) {
        const basePath = config.app.basePath ?? "";
        let scan;

        return {
            load() {
                // Start diagnostics only when the Page opens.
                void this.refresh();
            },

            unload() {
                // Cancel native inspection and invalidate pending UI updates.
                scan?.abort();
            },

            async refresh() {
                // Keep the summary independent of resource inspection and discard superseded results.
                scan?.abort();
                scan = new AbortController();
                const {signal} = scan;
                Object.assign(state, {busy:true, error:"", groups:[], origin:location.origin});
                await Promise.all([
                    this.estimate().then(({usage, quota, persistent}) => {
                        if (!signal.aborted) Object.assign(state, {usage:formatBytes(usage), quota:formatBytes(quota), persistent});
                    }),
                    this.inventory(signal).catch(() => {
                        if (!signal.aborted) state.error = "Storage inventory unavailable.";
                    })
                ]);
                if (!signal.aborted) state.busy = false;
            },

            async inventory(signal) {
                // Load the framework utilities through the ordinary assets resolver.
                const frameworkImport = path => import(resolver.resolve(`esm:${config.xshell.assets.path}/${path}`).url);
                const [names, storage, selections, ownership] = await Promise.all([
                    "utils/storage-names.js", "utils/storage-estimation.js", "utils/module-selection-storage.js", "utils/profile-storage.js"
                ].map(frameworkImport));
                signal.throwIfAborted();

                // Read the origin catalog once and use its registry entry to resolve exact ownership.
                const registryName = names.indexedDBName("profiles", basePath);
                const databases = await storage.listIndexedDBDatabases().catch(() => null);
                signal.throwIfAborted();
                const registry = databases?.some(({name}) => name === registryName)
                    ? await ownership.inspectProfileRegistry(basePath, {signal}) : null;
                if (!registry?.complete) state.error = "The Profiles registry could not be fully read. Some resources may be unclassified.";
                const active = profiles.current;
                const known = new Map((registry?.profiles ?? []).map(profile => [profile.id, profile]));
                if (!known.has(active.id)) known.set(active.id, {...active, databases:ownership.profileDatabaseNames(basePath, active)});
                const ordered = [...known.values()].sort((a, b) => Number(b.id === active.id) - Number(a.id === active.id) ||
                    Number(!!a.deleting) - Number(!!b.deleting) || (a.id < b.id ? -1 : 1));
                const databaseOwners = new Map(), directoryOwners = new Map();
                for (const profile of ordered) {
                    for (const name of profile.databases) databaseOwners.set(name, profile.id);
                    directoryOwners.set(names.opfsDirectoryName(basePath, profile.id), profile.id);
                }

                // Bound native work to one IndexedDB and one OPFS traversal at a time.
                const lastActiveKey = names.lastActiveProfileKey(basePath), tabKey = names.tabProfileKey(basePath);
                const tasks = await Promise.allSettled([
                    this.indexedDBs(databases, storage.inspectIndexedDB, databaseOwners, registryName, registry?.measurement, signal),
                    this.opfs(storage.inspectOpfsEntry, directoryOwners, signal),
                    this.webStorage("Local Storage", () => window.localStorage, key => {
                        if (key === lastActiveKey) return [application, "Last active profile", "Application mount"];
                        const selection = selections.parseModuleSelectionKey(basePath, key);
                        if (known.has(selection?.profileId)) return [selection.profileId, "Installed module selections", `Root module ${selection.rootId}`];
                    }),
                    this.webStorage("Session Storage", () => window.sessionStorage, key => key === tabKey
                        ? [application, "Current tab profile", "Application mount and current tab"] : undefined),
                    this.cookies(),
                    this.cacheStorage(signal)
                ]);
                signal.throwIfAborted();

                // Report catalog failures separately and charge each measured resource to exactly one group.
                const technologies = ["IndexedDB", "OPFS", "Local Storage", "Session Storage", "Cookies", "Cache Storage"];
                const groups = new Map([...ordered.map(({id}) => id), application, origin, other].map(group => [group, []]));
                let incomplete = !registry?.complete;
                for (const [index, task] of tasks.entries()) {
                    const technology = technologies[index];
                    if (task.status === "rejected") {
                        if (index < 3) incomplete = true;
                        const group = index >= 4 ? origin : other;
                        groups.get(group).push(row(group, technology, "Inventory", {note:"Inspection unavailable"}));
                        continue;
                    }
                    if (task.value.complete === false && index < 3) incomplete = true;
                    for (const item of task.value.items) groups.get(item.group).push(item);
                }

                // Give each profile its own list with a subtotal and the existing profile icon styling.
                const profileGroups = ordered.map(({id, label, deleting, color}) => {
                    const resources = groups.get(id);
                    const status = deleting ? " — Removal incomplete" : id === active.id ? " — Active" : "";
                    const complete = !incomplete && resources.every(item => item.complete);
                    const measured = resources.filter(item => item.bytes !== null);
                    const bytes = complete || measured.length ? measured.reduce((total, item) => total + item.bytes, 0) : null;
                    const note = complete ? (resources.length ? "Estimated logical payload" : "No owned resources found") :
                        (bytes === null ? "Partial inventory. No sizes available." : "Partial subtotal. Some sizes are unavailable.");
                    const subtotal = row(id, "", "Logical subtotal", {bytes, complete, note});
                    return {id, label:`${label}${status} (${id})`, items:[{...subtotal, icon:"x-profile", colorStyle:profileColorStyle(color)}, ...resources]};
                });
                const sharedGroups = [application, origin, other].map(label => ({id:label, label, items:groups.get(label)}));
                state.groups = [...profileGroups, ...sharedGroups];

                // Resolve custom icons without delaying the inventory.
                void Promise.all(ordered.filter(profile => profile.icon).map(async ({id, icon}) => {
                    const resolved = await resolveProfileIcon(loader, icon);
                    if (!signal.aborted) state.groups.find(group => group.id === id).items[0].icon = resolved;
                }));
            },

            async indexedDBs(databases, inspect, owners, registryName, registryMeasurement, signal) {
                // Inspect each enumerated database once, reusing the measured registry.
                if (!databases) throw new Error("IndexedDB enumeration unavailable");
                const items = [];
                for (const {name, version} of databases) {
                    signal.throwIfAborted();
                    if (name == null) {
                        items.push(row(other, "IndexedDB", "Unnamed database", {note:"Inspection unavailable"}));
                        continue;
                    }
                    const result = name === registryName ? registryMeasurement : await inspect(name, {signal});
                    const group = name === registryName ? application : owners.get(name) ?? other;
                    const {bytes, records, stores, complete} = result;
                    const status = complete ? (records === 0 ? ". Empty" : "") : (bytes === null && !records ? ". Inspection unavailable" : ". Partial");
                    const note = `Version ${version ?? "?"} · ${complete || stores ? stores : "Unknown number of"} stores · estimated keys and values${status}`;
                    items.push(row(group, "IndexedDB", name, {bytes, count:complete || records ? records : null, complete, note}));
                }
                if (!items.length) items.push(row(other, "IndexedDB", "Databases", {bytes:0, count:0, note:"No databases reported"}));
                return {items, complete:databases.every(({name}) => name != null)};
            },

            async opfs(inspect, owners, signal) {
                // Inventory the OPFS root without acquiring or creating any handles by name.
                const root = await navigator.storage.getDirectory();
                const items = [];
                try {
                    signal.throwIfAborted();
                    for await (const [name, handle] of root.entries()) {
                        signal.throwIfAborted();
                        const {bytes, files, directories, complete} = await inspect(handle, {signal});
                        const group = (handle.kind === "directory" && owners.get(name)) || other;
                        const status = complete ? (files === 0 ? ". Empty payload" : "") : (bytes === null ? ". Inspection unavailable" : ". Partial");
                        const note = `${directories} nested directories · file payload bytes${status}`;
                        items.push(row(group, "OPFS", name, {bytes, count:complete || files ? files : null, complete, note}));
                    }
                } catch {
                    signal.throwIfAborted();
                    items.push(row(other, "OPFS", "Origin root", {note:"Root enumeration incomplete"}));
                    return {items, complete:false};
                }
                if (!items.length) items.push(row(other, "OPFS", "Origin root", {bytes:0, count:0, note:"No root entries found"}));
                return {items};
            },

            async webStorage(technology, getStorage, classify) {
                // Measure key/value lengths only. Aggregate unrecognized entries without displaying their keys.
                const storage = getStorage(), items = [];
                let bytes = 0, count = 0, complete = true;
                const note = "Approximate UTF-16 key/value payload";
                for (let i = 0, length = storage.length; i < length; i++) {
                    const key = storage.key(i);
                    if (key == null) continue;
                    const ownership = classify(key);
                    let size;
                    try {
                        const length = storage.getItem(key)?.length;
                        if (length == null) continue;
                        size = 2 * (key.length + length);
                    } catch { size = null; }
                    if (ownership) {
                        const [group, name, scope] = ownership;
                        items.push(row(group, technology, name, {bytes:size, count:1,
                            note:`${scope} · ${size === null ? "Inspection unavailable" : note}`}));
                    } else {
                        if (size === null) complete = false;
                        else bytes += size;
                        count++;
                    }
                }
                if (count || !items.length) items.push(row(other, technology, "Unclassified entries", {
                    bytes:complete || bytes > 0 ? bytes : null, count, complete,
                    note:complete ? (count ? note : "No entries found") : `${note}. Partial`
                }));
                return {items};
            },

            async cookies() {
                // Read only the size and count of the cookie header visible to JavaScript.
                const value = document.cookie;
                return {items:[row(origin, "Cookies", "Visible cookies", {
                    bytes:encoder.encode(value).byteLength, count:value ? value.split(/;\s*/).length : 0,
                    note:"Browser-managed · excludes HttpOnly and inaccessible cookies and metadata"
                })]};
            },

            async cacheStorage(signal) {
                // Listing names is read-only. Opening a cache to count entries can recreate it after concurrent deletion.
                const names = await caches.keys();
                signal.throwIfAborted();
                const items = names.map(name => row(origin, "Cache Storage", name, {note:"Shared cache · entry count and size unavailable in read-only inspection"}));
                if (!items.length) items.push(row(origin, "Cache Storage", "Caches", {bytes:0, count:0, note:"No caches found"}));
                return {items};
            },

            async estimate() {
                // Browser usage, quota and persistence describe the origin and can fail independently.
                const [estimate, persisted] = await Promise.allSettled([
                    Promise.resolve().then(() => navigator.storage?.estimate?.()),
                    Promise.resolve().then(() => navigator.storage?.persisted?.())
                ]);
                return {
                    usage:estimate.value?.usage ?? null,
                    quota:estimate.value?.quota ?? null,
                    persistent:persisted.value == null ? "Unknown" : persisted.value ? "Yes" : "No"
                };
            }
        };
    }
};
