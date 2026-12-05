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
                    x-model="item.selected" x-on:change="countSelection"></x-datafield>
            </x-datafields>
            <p>{{ state.selectedCount }} resources selected</p>
            <ul><li x-for="warning in state.warnings" x-text="warning"></li></ul>
        </x-card>

        <x-form x-if="state.inspected && !state.reloadRequired" command="restore">
            <x-notice type="warning" label="Replacement can remove current data"
                message="Restoring replaces all records in selected storage; it does not merge them. Close other tabs and stop storage writers. Create a safety backup first if you need the current data."></x-notice>
            <x-datafields>
                <x-datafield type="checkbox" label="I authorize replacement of the selected storage" x-model="state.authorized"
                    x-attr:disabled="state.busy"></x-datafield>
                <x-datafield type="checkbox" label="I have stopped storage consumers and closed other tabs" x-model="state.quiescent"
                    description="Required when replacing existing storage. If you cannot stop consumers, use a clean browser profile."
                    x-attr:disabled="state.busy"></x-datafield>
                <x-datafield label="Re-enter backup password to restore">
                    <input id="restore-backup-password" type="password" aria-label="Re-enter backup password to restore" autocomplete="off"
                        x-attr:disabled="state.busy">
                </x-datafield>
            </x-datafields>
            <x-button slot="footer" label="Replace selected storage" command="submit"
                x-attr:disabled="!state.authorized || state.busy || !state.selectedCount"></x-button>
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
                    x-attr:label="item.label || item.name || item.technology">
                    <x-chip x-attr:label="item.status"></x-chip> {{ item.reason }}
                    <span x-if="item.modified">Destination was modified.</span>
                </x-datafield>
            </x-datafields>
            <ul><li x-for="warning in state.report.warnings" x-text="warning"></li></ul>
        </x-card>
        <x-notice x-if="state.reloadRequired" type="warning" label="Reload before using restored storage"></x-notice>
        <x-button x-if="state.reloadRequired && !state.busy" label="Reload application" command="reload"></x-button>
    `,

    state: {busy: false, error: "", hasFile: false, inspected: false, createdAt: "", authorized: false,
        quiescent: false, description: "", progress: null, warnings: [], items: [], selectedCount: 0, report: null, reloadRequired: false},

    controller({state, backup, commands, page}) {
        let file, inspection, task, secret, alive = true, cancelRequested = false;
        return {
            selectFile({event}) {
                // Keep the File outside reactive state and invalidate results from another file.
                if (state.busy || state.reloadRequired) return;
                file = event.currentTarget.files?.[0] ?? null;
                takePasswordField(page, "inspect-backup-password");
                takePasswordField(page, "restore-backup-password");
                Object.assign(state, {hasFile: !!file, inspected: false, items: [], selectedCount: 0, authorized: false, quiescent: false,
                    report: null, error: ""});
            },

            countSelection() { state.selectedCount = state.items.filter(item => item.selected).length; },

            async inspect() {
                // Inspection does not make the password or any decrypted records available to the restore form.
                if (!alive || state.busy || !file || state.reloadRequired) return;
                const {signal} = (inspection = new AbortController());
                takePasswordField(page, "restore-backup-password");
                Object.assign(state, {busy: true, inspected: false, error: "", report: null, authorized: false, quiescent: false,
                    description: "Checking encrypted backup…", progress: null, selectedCount: 0});
                try {
                    const metadata = await backup.inspect(file, {password: takePasswordField(page, "inspect-backup-password"), signal, onProgress: detail => {
                        if (alive && detail.stage === "validating") Object.assign(state, {description: "Validating archive…", progress: detail});
                    }});
                    if (!alive || signal.aborted) return;
                    state.items = metadata.resources.map(item => ({id: item.id, restorable: item.restorable, selected: false,
                        label: item.label || item.name || item.technology,
                        details: item.records + " records · " + item.bytes.toLocaleString() + " bytes · " +
                            (item.reason || (item.mode === "create" ? "Creates a new database." : "Replaces existing storage."))}));
                    Object.assign(state, {inspected: true, createdAt: metadata.createdAt, warnings: metadata.warnings});
                } catch (error) {
                    if (alive) state.error = signal.aborted ? "Inspection canceled." :
                        error?.code ? error.message : "Unable to inspect the backup.";
                } finally {
                    inspection = null;
                    if (alive) state.busy = false;
                }
            },

            async restore() {
                // Require a new password entry and reset confirmation once the operation begins.
                if (!alive || state.busy || !state.inspected || !state.authorized || state.reloadRequired) return;
                const resources = state.items.filter(item => item.restorable && item.selected).map(item => item.id);
                let password = takePasswordField(page, "restore-backup-password");
                if (!resources.length || !password) { state.error = "Select storage and re-enter the backup password."; return; }
                secret = passwordSource(password);
                password = null;
                const quiescent = state.quiescent;
                cancelRequested = false;
                Object.assign(state, {busy: true, error: "", report: null, authorized: false, quiescent: false,
                    description: "Starting restoration…", progress: null});
                const accept = report => {
                    if (alive) Object.assign(state, {report, reloadRequired: report.reloadRequired});
                };
                const update = () => {
                    if (alive) Object.assign(state, {progress: task.progress, description: task.description});
                };
                try {
                    task = await commands.run({id: "x-backup.import", args: {file, resources, takePassword: secret.take,
                        authorizeReplacement: true, quiescent, onReport: accept}});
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
                this.cancel();
                file = null;
                takePasswordField(page, "inspect-backup-password");
                takePasswordField(page, "restore-backup-password");
            }
        };
    }
};
