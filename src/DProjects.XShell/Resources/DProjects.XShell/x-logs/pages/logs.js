import {presentLogRecord} from "../utils/record.js";
import {logFilterEvents, logQueryFilters, inspectLogRecord} from "../utils/log-list.js";

// page
export default {
    meta: {title: "Logs", description: "Query and inspect stored application logs."},
    style: `@import "../styles/log-list.css";`,
    template: `
        <x-button slot="header-actions" class="plain" icon="x-refresh" tooltip="Refresh" x-on:click="refresh"></x-button>
        <x-listview view="details" aria-label="Log records" x-on:activate="inspectRecord">
            <x-listview-head x-on:keydown="searchKeydown">
                <x-listview-column label="Timestamp" width="23em">
                    <div style="display:flex; flex-direction:row;">
                        <x-datafield type="datetime-local" step="1" x-model="state.from" style="width:11.2em"></x-datafield>
                        <x-datafield type="datetime-local" step="1" x-model="state.to" style="width:11.2em"></x-datafield>
                    </div>
                </x-listview-column>
                <x-listview-column width="6em"><x-datafield type="search" x-model="state.level" placeholder="Level"></x-datafield></x-listview-column>
                <x-listview-column width="9em"><x-datafield type="search" x-model="state.category" placeholder="Category"></x-datafield></x-listview-column>
                <x-listview-column><x-datafield type="search" x-model="state.message" placeholder="Message"></x-datafield></x-listview-column>
            </x-listview-head>
            <x-listview-body>
                <x-listview-item x-for="item in state.items" x-key="id" x-prop:value="item.id"
                    x-attr:label="item.time" x-attr:icon="item.icon" x-attr:data-level="item.level">
                    <span class="level" x-text="item.level"></span>
                    <x-truncate x-attr:text="item.category"></x-truncate>
                    <x-truncate x-attr:text="item.preview"></x-truncate>
                </x-listview-item>
            </x-listview-body>
        </x-listview>
        <p role="status" x-if="state.loading" x-text="state.loading"></p>
        <x-notice type="error" role="alert" x-if="state.error" x-prop:message="state.error"></x-notice>
        <x-empty x-if="!state.loading && !state.error && state.items.length == 0" icon="x-file" label="No matching logs" message="No logs match the current filters."></x-empty>
        <x-pager x-prop:index="state.pageIndex" x-prop:size="state.pageSize" x-prop:has-more="state.hasMore" x-on:change="changePage"></x-pager>
    `,
    state: {
        level: "", category: "", message: "", from: "", to: "",
        items: [], pageIndex: 0, pageSize: 100, hasMore: false, loading: "Loading logs…", error: ""
    },
    controller({state, events, logReader, navigation, page}) {
        let active = false;
        let request, debounce;
        let cursors = [undefined];

        return {
            load() {
                // Keep filters in Page state across mounts.
                events.on(state, logFilterEvents, "filtersChanged");
            },
            mount() {
                active = true;
                this.refresh();
            },
            unmount() {
                // Discard pending work before this mount leaves its host.
                active = false;
                clearTimeout(debounce);
                request = undefined;
            },
            unload() {
                this.unmount();
            },
            refresh() {
                // An explicit refresh can run immediately, including during the search debounce.
                clearTimeout(debounce);
                void this.query(state.pageIndex);
            },
            filtersChanged() {
                // Invalidate old results immediately and coalesce rapid filter changes into one read.
                request = undefined;
                clearTimeout(debounce);
                cursors = [undefined];
                state.pageIndex = 0;
                state.hasMore = false;
                state.items = [];
                state.error = "";
                state.loading = "Loading logs…";
                if (active) debounce = setTimeout(() => this.query(0), 250);
            },
            changePage({event}) {
                // Only follow a known continuation for the current search.
                const {index, size} = event.detail ?? {};
                if (state.loading || size !== state.pageSize || !Number.isInteger(index) || index < 0 || index >= cursors.length
                    || index === state.pageIndex || (index > state.pageIndex && !state.hasMore)) return;
                void this.query(index);
            },
            async query(index) {
                if (!active) return;
                const current = request = {};
                state.loading = index === state.pageIndex ? "Loading logs…" : `Loading page ${index + 1}…`;
                state.error = "";

                try {
                    // Query the requested window using the current filters.
                    const cursor = cursors[index];
                    const result = await logReader.query({
                        ...logQueryFilters(state),
                        ...(cursor === undefined ? {} : {cursor}), limit: state.pageSize, order: "desc"
                    });
                    if (request !== current) return;

                    // Commit the page and replace its forward history together.
                    state.items = result.items.map(presentLogRecord);
                    state.pageIndex = index;
                    state.hasMore = result.hasMore;
                    cursors.length = index + 1;
                    if (result.hasMore) cursors.push(result.nextCursor);
                } catch (error) {
                    if (request === current) state.error = error?.message || String(error);
                } finally {
                    if (request === current) state.loading = "";
                }
            },
            searchKeydown({event}) {
                // Keep editing keys within the search fields.
                event.stopPropagation();
            },
            inspectRecord({event}) {
                return inspectLogRecord(state.items, event.detail?.value, navigation, page);
            }
        };
    }
};
