import {formatBytes} from "../../utils/format-bytes.js";

const encoder = new TextEncoder();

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
        description: "Storage usage for this origin. IndexedDB sizes are estimates; cookie bytes cover only cookies visible to JavaScript"
    },

    template: `

        <x-toolbar slot="header-actions">
            <x-button label="Refresh" icon="x-refresh" command="refresh" x-if="!state.busy"></x-button>
        </x-toolbar>

        <x-notice x-if="state.busy" type="working" label="Working"></x-notice>

        <p x-show="!state.busy && state.error">{{ state.error }}</p>

        <x-form x-if="!state.busy">

            <x-datafields>
                <x-datafield label="Origin">
                    <span>{{ state.origin }}</span>
                </x-datafield>
                <x-datafield label="Browser-reported usage">
                    <span>{{ state.usage }}</span>
                </x-datafield>
                <x-datafield label="Browser-reported quota">
                    <span>{{ state.quota }}</span>
                </x-datafield>
                <x-datafield label="Persistent storage">
                    <span>{{ state.persistent }}</span>
                </x-datafield>
                <x-datafield label="Details" class="no-padding">
                    <x-listview view="details">
                        <x-listview-head>
                            <x-listview-column label="Item" width="10em"></x-listview-column>
                            <x-listview-column label="Size" width="9em" style="text-align:right"></x-listview-column>
                            <x-listview-column label="Count" width="4em" style="text-align:right"></x-listview-column>
                            <x-listview-column label="Notes"></x-listview-column>
                        </x-listview-head>
                        <x-listview-body>
                            <x-listview-item x-for="item in state.items" x-attr:category="item.category" x-attr:label="item.name" icon="x-database">
                                <div style="text-align:right">{{ item.sizeLabel }}</div>
                                <div style="text-align:right">{{ item.countLabel }}</div>
                                <div>{{ item.note }}</div>
                            </x-listview-item>
                        </x-listview-body>
                    </x-listview>
                </x-datafield>
            </x-datafields>

            
            
            
        </x-form>
    `,

    state: {
        busy: false,
        error: "",
        origin: "",
        usage: "Unavailable",
        quota: "Unavailable",
        persistent: "Unknown",
        items: []
    },

    controller({ state, config, resolver }) {
        let refreshRevision = 0, scan;

        const row = (category, name, bytes, count, note = "") => ({
            category,
            name,
            sizeLabel: formatBytes(bytes),
            countLabel: count == null ? "—" : String(count),
            note
        });

        return {
            load() {
                // Collect storage usage when the diagnostics page loads
                this.refresh();
            },

            unload() {
                // Invalidate pending diagnostics and release IndexedDB inspection promptly.
                refreshRevision++;
                scan?.abort();
            },

            async refresh() {
                // Ignore results from older overlapping scans
                const revision = ++refreshRevision;
                scan?.abort();
                scan = new AbortController();
                const {signal} = scan;
                state.busy = true;
                state.error = "";
                state.origin = location.origin;

                const tasks = await Promise.allSettled([
                    this.webStorage("localStorage"),
                    this.webStorage("sessionStorage"),
                    this.cookies(),
                    this.indexedDBs(signal),
                    this.opfs(),
                    this.cacheStorage(),
                    this.estimate()
                ]);

                if (revision !== refreshRevision) return;

                const labels = [
                    "localStorage",
                    "sessionStorage",
                    "Cookies",
                    "IndexedDB",
                    "OPFS",
                    "Cache Storage",
                    "Quota"
                ];

                const rows = [];

                for (let i = 0; i < tasks.length; i++) {
                    const result = tasks[i];

                    if (result.status === "fulfilled") {
                        if (i === 6) {
                            state.usage = formatBytes(result.value.usage);
                            state.quota = formatBytes(result.value.quota);
                            state.persistent = result.value.persistent;
                        } else {
                            rows.push(...result.value);
                        }
                    } else {
                        rows.push(row(
                            labels[i], "Unavailable", null, null,
                            result.reason?.message ?? "Unavailable"
                        ));
                    }
                }

                state.items = rows;
                state.busy = false;
            },

            async webStorage(name) {
                // Calculate approximate UTF-16 key/value payload sizes
                const storage = window[name];
                let bytes = 0;

                for (let i = 0; i < storage.length; i++) {
                    const key = storage.key(i);
                    if (key != null) {
                        bytes += 2 * (key.length + (storage.getItem(key)?.length ?? 0));
                    }
                }

                return [
                    row(name, "Key/value entries", bytes, storage.length,
                        "Approximate UTF-16 payload; excludes browser overhead")
                ];
            },

            async cookies() {
                // Read cookies visible to JavaScript without exposing values
                const value = document.cookie;
                const count = value ? value.split(/;\s*/).length : 0;

                return [
                    row("Cookies", "Visible cookie header",
                        encoder.encode(value).byteLength, count,
                        "Excludes HttpOnly cookies, metadata, and inaccessible cookies")
                ];
            },

            async indexedDBs(signal) {
                // Run the same readonly cursor inspection as Profiles, across the origin inventory.
                const resource = resolver.resolve(`esm:${config.xshell.assets.path}/utils/storage-estimation.js`);
                const {listIndexedDBDatabases, inspectIndexedDB} = await import(resource.url);
                signal.throwIfAborted();
                const databases = await listIndexedDBDatabases();
                if (!databases.length) return [row("IndexedDB", "Databases", 0, 0, "No databases reported")];

                const items = [];
                for (const info of databases) {
                    signal.throwIfAborted();
                    if (info.name == null) {
                        items.push(row("IndexedDB", "Unnamed database", null, null, "Cannot inspect an unnamed database"));
                        continue;
                    }
                    const result = await inspectIndexedDB(info.name, {signal});
                    const note = result.bytes === null ? "Inspection unavailable" :
                        `Version ${info.version ?? "?"}; ${result.stores} stores; estimated keys and values` +
                        (result.limited ? "; record limit reached (partial)" : result.complete ? "" : "; partial");
                    items.push(row("IndexedDB", info.name, result.bytes, result.bytes === null ? null : result.records, note));
                }
                return items;
            },

            async opfs() {
                // Measure files in the origin-private filesystem
                if (!navigator.storage?.getDirectory) {
                    return [
                        row("OPFS", "Origin-private files", null, null,
                            "OPFS API unavailable")
                    ];
                }

                const root = await navigator.storage.getDirectory();
                let bytes = 0;
                let files = 0;
                let directories = 0;

                const visit = async directory => {
                    for await (const [, handle] of directory.entries()) {
                        if (handle.kind === "directory") {
                            directories++;
                            await visit(handle);
                        } else {
                            bytes += (await handle.getFile()).size;
                            files++;
                        }
                    }
                };

                await visit(root);

                return [
                    row("OPFS", "Origin-private files", bytes, files,
                        `${directories} directories; actual file payload bytes`)
                ];
            },

            async cacheStorage() {
                // Read cache names and entry counts without reading responses
                if (!globalThis.caches) {
                    return [
                        row("Cache Storage", "Caches", null, null,
                            "Cache API unavailable")
                    ];
                }

                const names = await caches.keys();
                const result = [];

                for (const name of names) {
                    try {
                        const cache = await caches.open(name);
                        const keys = await cache.keys();

                        result.push(row(
                            "Cache Storage",
                            name,
                            null,
                            keys.length,
                            "Entry count only; exact byte size unavailable"
                        ));
                    } catch (error) {
                        result.push(row("Cache Storage", name, null, null, error.message));
                    }
                }

                return result.length
                    ? result
                    : [row("Cache Storage", "Caches", null, 0, "No caches found")];
            },

            async estimate() {
                // Query the browser's origin-wide storage estimate
                if (!navigator.storage?.estimate) {
                    return { usage: null, quota: null, persistent: "Unknown" };
                }

                const estimate = await navigator.storage.estimate();
                const persistent = navigator.storage.persisted
                    ? await navigator.storage.persisted()
                    : null;

                return {
                    usage: estimate.usage ?? null,
                    quota: estimate.quota ?? null,
                    persistent: persistent == null ? "Unknown" : persistent ? "Yes" : "No"
                };
            }
        };
    }
};
