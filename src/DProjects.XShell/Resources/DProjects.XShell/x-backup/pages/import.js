import {passwordSource} from "../utils/command-task.js";
import {takePasswordField} from "../utils/password-field.js";

export default {
    meta: {title: "Restore encrypted backup", classes: ["stack-size-narrow"]},

    template: `
        <x-notice x-if="state.error" type="error" x-attr:message="state.error"></x-notice>
        <x-form command="inspect">
            <x-datafields>
                <x-datafield label="Encrypted backup file">
                    <input type="file" accept=".xbackup" x-on:change="selectFile" x-attr:disabled="state.busy || state.reloadRequired">
                </x-datafield>
                <x-datafield label="Backup password for inspection">
                    <input id="inspect-backup-password" type="password" aria-label="Backup password for inspection" autocomplete="off"
                        x-attr:disabled="state.busy || state.reloadRequired">
                </x-datafield>
            </x-datafields>
            <x-button slot="footer" label="Inspect backup" command="submit"
                x-attr:disabled="state.busy || !state.hasFile || state.reloadRequired"></x-button>
        </x-form>

        <x-card x-if="state.inspected">
            <h3 slot="header">Backup created {{ state.createdAt }}</h3>
            <x-datafields>
                <x-datafield x-for="item in state.items" type="checkbox" x-attr:label="item.label"
                    x-attr:description="item.details" x-attr:disabled="!item.restorable || state.busy || state.reloadRequired"
                    x-model="item.selected" x-on:change="selectionChanged"></x-datafield>
            </x-datafields>
        </x-card>

        <x-form x-if="state.inspected && !state.reloadRequired" command="restore">
            <x-notice type="warning" label="Restore into this application"
                message="Restoration replaces the selected configuration of this XShell application. Existing data in those resources will be removed. Close older XShell tabs and stop other writers before restoring."></x-notice>
            <p><x-anchor x-if="!state.busy" href="page:x-backup:/pages/export.js" open="stack">Back up current configuration first</x-anchor></p>
            <x-notice x-if="!state.maintenanceAvailable" type="error" label="Storage coordination is unavailable"
                message="Use a supported browser in a secure context with Web Locks and BroadcastChannel."></x-notice>
            <x-datafields>
                <x-datafield type="checkbox" label="I authorize restoring the selected configuration into this application"
                    x-model="state.authorized" x-attr:disabled="state.busy"></x-datafield>
                <x-datafield label="Re-enter backup password to restore">
                    <input id="restore-backup-password" type="password" aria-label="Re-enter backup password to restore" autocomplete="off"
                        x-attr:disabled="state.busy">
                </x-datafield>
            </x-datafields>
            <x-button slot="footer" label="Restore selected configuration" command="submit"
                x-attr:disabled="!state.maintenanceAvailable || !state.authorized || state.busy || !state.hasSelection"></x-button>
        </x-form>

        <div x-if="state.busy" role="status">
            <p x-text="state.description"></p>
            <x-progress x-attr:unknown="!state.progress" x-attr:value="state.progress && state.progress.value"
                x-attr:max="state.progress && state.progress.max"></x-progress>
            <x-button label="Cancel operation" command="cancel"></x-button>
        </div>
        <x-card x-if="state.report">
            <h3 slot="header">Restoration report</h3>
            <p x-if="state.report.canceled">Canceled. Completed operations were not rolled back.</p>
            <x-datafields>
                <x-datafield x-for="item in state.report.resources"
                    x-attr:label="item.label">
                    <x-chip x-attr:label="item.status"></x-chip> {{ item.reason }}
                    <span x-if="item.modified">Configuration changed.</span>
                </x-datafield>
            </x-datafields>
            <ul><li x-for="warning in state.report.warnings" x-text="warning"></li></ul>
        </x-card>
        <x-notice x-if="state.reloadRequired" type="warning" label="Reload the application to use restored configuration"></x-notice>
        <x-button x-if="state.reloadRequired && !state.busy" label="Reload application" command="reload"></x-button>
    `,

    state: {busy: false, error: "", hasFile: false, inspected: false, createdAt: "", authorized: false,
        maintenanceAvailable: false, description: "", progress: null, items: [], hasSelection: false, report: null, reloadRequired: false},

    controller({state, backup, commands, page, bus}) {
        let file, inspection, task, secret, restored, alive = true, cancelRequested = false;
        return {
            async load() {
                // A report may outlive this Page; the Bus refreshes views only after the barrier has released.
                restored = async () => {
                    const report = await backup.lastRestoreReport();
                    if (alive && report) Object.assign(state, {report, reloadRequired: true});
                };
                bus?.addEventListener("backup:restored", restored);
                await restored();
            },

            selectFile({event}) {
                // Keep the File outside reactive state and invalidate results from another file.
                if (state.busy || state.reloadRequired) return;
                file = event.currentTarget.files?.[0] ?? null;
                takePasswordField(page, "inspect-backup-password");
                takePasswordField(page, "restore-backup-password");
                Object.assign(state, {hasFile: !!file, inspected: false, items: [], hasSelection: false, authorized: false, report: null, error: ""});
            },

            selectionChanged() {
                // Changing the selected configuration invalidates the previous authorization.
                state.hasSelection = state.items.some(item => item.restorable && item.selected);
                state.authorized = false;
            },

            async inspect() {
                // Inspection does not make the password or any decrypted records available to the restore form.
                if (!alive || state.busy || !file || state.reloadRequired) return;
                const {signal} = (inspection = new AbortController());
                takePasswordField(page, "restore-backup-password");
                Object.assign(state, {busy: true, inspected: false, error: "", report: null, authorized: false,
                    description: "Checking encrypted backup…", progress: null, hasSelection: false});
                try {
                    const metadata = await backup.inspect(file, {password: takePasswordField(page, "inspect-backup-password"), signal, onProgress: detail => {
                        if (alive && detail.stage === "validating") Object.assign(state, {description: "Validating archive…", progress: detail});
                    }});
                    if (!alive || signal.aborted) return;
                    state.items = metadata.resources.map(item => ({...item, selected: false,
                        details: item.reason || (item.mode === "create" ? `Will create new ${item.label} configuration.` :
                            `Will replace existing ${item.label} configuration.`)}));
                    Object.assign(state, {inspected: true, maintenanceAvailable: metadata.maintenanceAvailable, createdAt: metadata.createdAt});
                } catch (error) {
                    if (alive) state.error = signal.aborted ? "Inspection canceled." :
                        error?.code ? error.message : "Unable to inspect the backup.";
                } finally {
                    inspection = null;
                    if (alive) state.busy = false;
                }
            },

            async restore() {
                // Capture authorization and one-shot credentials before opening maintenance.
                if (!alive || state.busy || !state.inspected || !state.maintenanceAvailable || !state.authorized || state.reloadRequired) return;
                const resources = state.items.filter(item => item.restorable && item.selected).map(item => item.id);
                let password = takePasswordField(page, "restore-backup-password");
                if (!resources.length || !password) {
                    state.error = "Select configuration and re-enter the backup password.";
                    return;
                }
                secret = passwordSource(password);
                password = null;
                cancelRequested = false;
                Object.assign(state, {busy: true, error: "", report: null, authorized: false,
                    description: "Starting restoration…", progress: null});
                const accept = report => {
                    if (alive) Object.assign(state, {report, reloadRequired: report.reloadRequired});
                };
                const update = () => {
                    if (alive) Object.assign(state, {progress: task.progress, description: task.description});
                };
                try {
                    task = await commands.run({id: "x-backup.import", args: {file, resources, takePassword: secret.take,
                        authorizeReplacement: true, onReport: accept}});
                    if (!alive || cancelRequested) await task.cancel();
                    task.addEventListener("change", update);
                    update();
                    accept(await task.getResult());
                } catch (error) {
                    if (alive && !state.report) state.error = error?.name === "AbortError" ? "Restoration canceled before storage changed." :
                        error?.code ? error.message : "Unable to restore the backup.";
                } finally {
                    task?.removeEventListener("change", update);
                    task = null;
                    secret?.clear();
                    secret = null;
                    if (alive) state.busy = false;
                }
            },

            cancel() {
                cancelRequested = true;
                inspection?.abort();
                secret?.clear();
                return task?.cancel();
            },

            reload() {
                if (state.reloadRequired && !state.busy) location.reload();
            },

            unload() {
                alive = false;
                bus?.removeEventListener("backup:restored", restored);
                this.cancel();
                file = null;
                takePasswordField(page, "inspect-backup-password");
                takePasswordField(page, "restore-backup-password");
            }
        };
    }
};
