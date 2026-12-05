export default {
    meta: {title: "Backup & Restore", description: "Encrypted backups of this application's Preferences and Vault."},

    template: `
        <x-toolbar slot="header-actions">
            <x-anchor href="page:x-backup:/pages/export.js" open="stack">Create backup</x-anchor>
            <x-anchor href="page:x-backup:/pages/import.js" open="stack">Restore backup</x-anchor>
        </x-toolbar>

        <x-notice x-if="state.reloadRequired" type="warning" label="Restored storage has changed"
            message="Reload this application to refresh views. Open Restore backup to review the last report."></x-notice>
        <x-card>
            <h3 slot="header">Application configuration</h3>
            <p>Create encrypted backups of your XShell configuration and restore them in another compatible installation.</p>
            <x-datafields>
                <x-datafield label="Preferences">Application settings and preferences.</x-datafield>
                <x-datafield label="Vault">Secrets, keys, certificates, and identities with their connections.</x-datafield>
            </x-datafields>
            <p>Backups are password-encrypted and never uploaded.</p>
        </x-card>
    `,

    state: {reloadRequired: false},

    controller({state, backup, bus}) {
        let alive = true;
        const restored = () => { if (alive) state.reloadRequired = true; };
        return {
            async load() {
                // Preserve restart guidance when the Restore Page is no longer open.
                bus?.addEventListener("backup:restored", restored);
                const report = await backup.lastRestoreReport();
                if (!alive) return;
                if (report?.reloadRequired) restored();
            },

            unload() {
                alive = false;
                bus?.removeEventListener("backup:restored", restored);
            }
        };
    }
};
