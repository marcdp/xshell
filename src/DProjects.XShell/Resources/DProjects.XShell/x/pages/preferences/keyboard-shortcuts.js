export default {
    contract: {
        description: "View global and contextual keyboard shortcuts.",
        events: {},
        properties: {},
        methods: {}
    },
    meta: {
        title: "Keyboard shortcuts",
        description: "View global and contextual keyboard shortcuts.",
        icon: "x-keyboard-arrow-up"
    },
    template: `
        <x-toolbar slot="header-actions">
            <x-button label="Refresh" icon="x-refresh" x-on:click="refresh"></x-button>
        </x-toolbar>

        <p>Page shortcuts take precedence over menu shortcuts. Contextual shortcuts depend on the current Area and mounted Pages.
            Page shortcuts also depend on focus within the foreground navigation tree. Browser or operating system shortcuts may prevent combinations
            from reaching XShell. Use Refresh to update this diagnostic snapshot.</p>
        <x-notice x-if="state.error" type="error" label="Unable to load keyboard shortcuts" x-attr:message="state.error"></x-notice>
        <x-notice x-if="state.hasConflicts" type="warning" label="Shortcut conflicts"
            message="Multiple actions declare the same keyboard combination within a competing context. XShell suppresses the ambiguous binding."></x-notice>

        <x-datafields>
            <x-datafield label="Search" type="search" placeholder="Search keyboard shortcuts" x-model="state.search"></x-datafield>
            <x-datafield label="Show conflicts only" type="checkbox" x-model="state.conflictsOnly"></x-datafield>
        </x-datafields>

        <x-datafields x-if="!state.error">
            <x-datafield x-for="group in state.groups" x-attr:key="group.scope" x-attr:label="group.label" class="no-padding">
                <x-listview x-if="group.rows.length" view="details">
                    <x-listview-head>
                        <x-listview-column label="Shortcut" width="10em"></x-listview-column>
                        <x-listview-column label="Action"></x-listview-column>
                        <x-listview-column label="Description"></x-listview-column>
                        <x-listview-column label="Context"></x-listview-column>
                        <x-listview-column label="Status" width="8em"></x-listview-column>
                    </x-listview-head>
                    <x-listview-body>
                        <x-listview-item x-for="row in group.rows" x-attr:key="index" x-attr:label="row.key" icon="">
                            <span>
                                <x-icon x-if="row.icon" x-attr:icon="row.icon"></x-icon>
                                <span x-text="row.label"></span>
                            </span>
                            <span x-text="row.description"></span>
                            <span x-text="row.context"></span>
                            <span>
                                <x-chip x-if="row.conflict" label="Conflict"></x-chip>
                                <span x-if="!row.available">Unavailable</span>
                                <span x-elseif="!row.conflict">Available</span>
                            </span>
                        </x-listview-item>
                    </x-listview-body>
                </x-listview>
                <x-empty class="plain" x-else role="status">No matching shortcuts.</x-empty>
            </x-datafield>
        </x-datafields>
    `,
    state: {
        search: "",
        conflictsOnly: false,
        hasConflicts: false,
        groups: [],
        error: ""
    },
    controller({ state, shortcuts, bus, events }) {
        let snapshot = [];

        return {
            load() {
                // Use Page-owned subscriptions so the loader cleans them up on unload.
                events.on(state, "change:search", "filter");
                events.on(state, "change:conflictsOnly", "filter");
                events.on(bus, ["xshell:area:change", "xshell:menus:change", "xshell:navigation:end"], "refresh");
                this.refresh();
            },
            mount() {
                // Recheck the snapshot once this Page and its controls are mounted.
                this.refresh();
            },
            refresh() {
                // Do not display stale registrations after a failed retrieval.
                try {
                    snapshot = shortcuts.list();
                    state.error = "";
                } catch (error) {
                    snapshot = [];
                    state.error = error?.message || "The shortcut snapshot could not be retrieved.";
                }
                state.hasConflicts = snapshot.some(row => row.conflict);
                this.filter();
            },
            filter() {
                // Filter the snapshot locally and keep a section for each scope, even when empty.
                const search = state.search.trim().toLowerCase();
                const rows = snapshot.filter(row => (!state.conflictsOnly || row.conflict) &&
                    [row.key, row.label, row.description, row.context, row.scope].some(value => value.toLowerCase().includes(search)));
                state.groups = [["global", "Global shortcuts"], ["area", "Area shortcuts"], ["page", "Page shortcuts"]]
                    .map(([scope, label]) => ({scope, label, rows: rows.filter(row => row.scope === scope)}));
            }
        };
    }
};
