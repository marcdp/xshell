import {presentLogRecord} from "../utils/record.js";
import {logFilterEvents, logQueryFilters, inspectLogRecord} from "../utils/log-list.js";

const recordLimit = 200;

// page
export default {
    meta: {title: "Live Logs", description: "Monitor the latest persisted application logs."},
    style: `@import "../styles/log-list.css";`,
    template: `
        <x-toolbar slot="header-actions" aria-label="Live log controls">
            <span role="status" x-text="state.live ? 'Live' : 'Paused'"></span>
            <x-button class="plain" x-attr:label="state.live ? 'Pause' : 'Resume'" x-on:click="toggleLive"></x-button>
            <x-button class="plain" icon="x-refresh" tooltip="Refresh" x-on:click="refresh"></x-button>
            <label><input type="checkbox" x-model="state.autoScroll"> Auto-scroll</label>
        </x-toolbar>
        <x-listview view="details" aria-label="Log records" x-attr:auto-scroll="state.autoScroll" x-on:activate="inspectRecord">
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
        <p role="status" x-if="state.loading">Loading logs…</p>
        <x-notice type="error" role="alert" x-if="state.error" x-prop:message="state.error"></x-notice>
        <x-notice type="error" role="alert" x-if="state.subscriptionError" x-prop:message="state.subscriptionError"></x-notice>
        <x-empty x-if="!state.loading && !state.error && !state.subscriptionError && state.items.length == 0"
            icon="x-file" label="No matching logs" message="No logs match the current filters."></x-empty>
    `,
    state: {
        level: "", category: "", message: "", from: "", to: "",
        items: [], live: true, autoScroll: true, loading: true, error: "", subscriptionError: ""
    },
    controller({state, events, logReader, navigation, page, postRender}) {
        let active = false, visible = false;
        let observer, subscription, debounce;
        let generation = 0;
        let filtering = false, pending = false, running = false, scheduled = false;

        return {
            load() {
                // Apply the same filter fields while monitoring or paused.
                events.on(state, logFilterEvents, "filtersChanged");
            },
            mount() {
                // Observe tab layout changes without tying monitoring to the scroll position.
                active = true;
                observer = new ResizeObserver(() => this.updateVisibility());
                observer.observe(page.host);
                this.updateVisibility();
            },
            unmount() {
                // Cancel pending filter work and release both established and late subscriptions.
                active = visible = false;
                observer?.disconnect();
                observer = undefined;
                clearTimeout(debounce);
                debounce = undefined;
                this.stopLive();
            },
            unload() {
                this.unmount();
            },
            updateVisibility() {
                // Keep explicit pause separate from the visibility of the tab.
                if (!active) return;
                const shown = page.host.checkVisibility();
                if (shown === visible) return;
                visible = shown;
                if (!shown) this.stopLive();
                else if (state.live) void this.startLive();
                else if (filtering) this.refresh();
            },
            async startLive() {
                // Subscribe before reading so new writes cannot fall between registration and the first snapshot.
                const registration = subscription = {ready: false};
                state.subscriptionError = "";
                this.refresh();
                try {
                    const unsubscribe = await logReader.subscribe(() => {
                        if (subscription !== registration) return;
                        pending = true;
                        this.schedule();
                    });
                    if (subscription !== registration) unsubscribe();
                    else registration.unsubscribe = unsubscribe;
                } catch (error) {
                    if (subscription !== registration) return;
                    subscription = undefined;
                    state.live = false;
                    state.subscriptionError = error?.message || String(error);
                } finally {
                    registration.ready = true;
                    this.schedule();
                }
            },
            stopLive() {
                // Invalidate obsolete live reads and make late callbacks inert.
                const registration = subscription;
                subscription = undefined;
                generation++;
                pending = false;
                registration?.unsubscribe?.();
            },
            toggleLive() {
                state.live = !state.live;
                if (state.live && visible) void this.startLive();
                else {
                    this.stopLive();
                    // Finish an explicit filter edit even when monitoring is paused.
                    if (!filtering) state.loading = false;
                    else if (debounce === undefined) this.refresh();
                }
            },
            filtersChanged() {
                // Clear stale rows immediately and coalesce typing and live notifications into one read.
                generation++;
                filtering = true;
                state.items = [];
                state.loading = true;
                state.error = "";
                clearTimeout(debounce);
                if (active) debounce = setTimeout(() => this.refresh(), 250);
            },
            refresh() {
                // An explicit refresh uses the latest criteria immediately.
                clearTimeout(debounce);
                debounce = undefined;
                generation++;
                pending = true;
                this.schedule();
            },
            schedule() {
                // Allow only one read at a time and wait for any filter debounce or subscription registration.
                if (!visible || !pending || running || scheduled || debounce !== undefined || (subscription && !subscription.ready)) return;
                scheduled = true;
                queueMicrotask(() => {
                    scheduled = false;
                    void this.read();
                });
            },
            async read() {
                if (!visible || !pending || debounce !== undefined || (subscription && !subscription.ready)) return;

                // A notification during the read leaves one follow-up reconciliation pending.
                const version = generation;
                pending = false;
                running = true;
                try {
                    const result = await logReader.query({...logQueryFilters(state), limit: recordLimit, order: "desc"});
                    if (generation !== version) return;
                    const previous = state.items;
                    state.items = result.items.toReversed().map(presentLogRecord);
                    state.error = "";

                    // The list follows growth. Also follow the first window and a moving tail at capacity.
                    const tail = state.items.at(-1), previousTail = previous.at(-1);
                    const tailChanged = tail && (tail.id !== previousTail?.id || tail.timestamp !== previousTail?.timestamp);
                    if (state.autoScroll && tailChanged && (!previousTail || state.items.length <= previous.length)) postRender("followTail");
                } catch (error) {
                    if (generation === version) state.error = error?.message || String(error);
                } finally {
                    if (generation === version) {
                        filtering = false;
                        state.loading = false;
                        if (state.subscriptionError === state.error) state.subscriptionError = "";
                    }
                    running = false;
                    this.schedule();
                }
            },
            followTail() {
                if (!visible || !state.autoScroll || !page.host.checkVisibility()) return;
                page.host.querySelector("x-listview-body > x-listview-item:last-child")?.scrollIntoView({block: "end", behavior: "smooth"});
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
