export default {
    meta: {title: "Backup & Restore", description: "Encrypted backups of this application's Preferences and Vault."},

    template: `
        <x-toolbar slot="header-actions">
            <x-anchor href="page:x-backup:/pages/export.js" open="stack">Create backup</x-anchor>
            <x-anchor href="page:x-backup:/pages/import.js" open="stack">Restore backup</x-anchor>
            <x-button label="Refresh" icon="x-refresh" command="refresh" x-attr:disabled="state.busy"></x-button>
        </x-toolbar>

        <x-notice x-if="state.reloadRequired" type="warning" label="Restored storage has changed"
            message="Reload this application to refresh views. Open Restore backup to review the last report."></x-notice>
        <x-notice x-if="state.busy" type="working" label="Checking Preferences and Vault"></x-notice>
        <x-notice x-if="state.error" type="error" x-attr:message="state.error"></x-notice>
        <x-card>
            <h3 slot="header">Application configuration</h3>
            <p>Backups are encrypted with a separate password and never uploaded. Keep the password somewhere safe.</p>
            <x-datafields>
                <x-datafield x-for="item in state.resources" x-attr:label="item.label">
                    <span x-if="item.version">IndexedDB version {{ item.version }}</span>
                    <span x-if="item.reason">{{ item.reason }}</span>
                </x-datafield>
            </x-datafields>
            <p x-if="!state.busy && !state.resources.length">No Preferences or Vault database is available yet.</p>
        </x-card>

        <x-card>
            <h3 slot="header">Browser capabilities</h3>
            <x-datafields>
                <x-datafield x-for="item in state.capabilities" x-attr:label="item.technology">
                    <x-chip x-attr:label="item.status"></x-chip> {{ item.reason }}
                </x-datafield>
            </x-datafields>
            <ul><li x-for="warning in state.warnings" x-text="warning"></li></ul>
        </x-card>
    `,

    state: {busy: false, error: "", resources: [], capabilities: [], warnings: [], reloadRequired: false},

    controller({state, backup, bus}) {
        let discovery;
        let alive = true;
        const restored = () => { if (alive) state.reloadRequired = true; };
        return {
            async load() {
                // Preserve restart guidance when the Restore Page is no longer open.
                bus?.addEventListener("backup:restored", restored);
                const report = await backup.lastRestoreReport();
                if (!alive) return;
                if (report?.reloadRequired) restored();
                return this.refresh();
            },

            unload() {
                alive = false;
                bus?.removeEventListener("backup:restored", restored);
                discovery?.abort();
            },
            async refresh() {
                // A stale discovery result must not overwrite the current inventory.
                discovery?.abort();
                const {signal} = (discovery = new AbortController());
                state.busy = true;
                state.error = "";
                try {
                    const {resources, capabilities, warnings} = await backup.list({signal});
                    if (!signal.aborted) Object.assign(state, {resources, capabilities, warnings});
                } catch {
                    if (!signal.aborted) state.error = "Unable to check Preferences and Vault.";
                } finally {
                    if (!signal.aborted) state.busy = false;
                }
            }
        };
    }
};
