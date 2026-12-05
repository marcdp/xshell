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
                message="Restoring replaces all records in selected storage; it does not merge them. Participating XShell consumers pause automatically. Close older tabs and stop other writers."></x-notice>
            <x-notice x-if="!state.maintenanceAvailable" type="error" label="Storage coordination is unavailable"
                message="Use a supported browser in a secure context with Web Locks and BroadcastChannel."></x-notice>
            <x-datafields>
                <x-datafield x-if="state.hasMapping" type="checkbox" label="Use the proposed destination mappings"
                    description="Mapped databases are restored into this application, not their original mount."
                    x-model="state.mappingsApproved" x-attr:disabled="state.busy"></x-datafield>
                <x-datafield type="checkbox" label="I authorize replacement of the selected storage" x-model="state.authorized"
                    x-attr:disabled="state.busy"></x-datafield>
                <x-datafield type="checkbox" label="Create a safety backup before restoring" x-model="state.safetyEnabled"
                    description="Protects selected databases that already exist. Save and confirm the encrypted file while other consumers are paused."
                    x-attr:disabled="state.busy"></x-datafield>
                <x-datafield x-if="state.safetyEnabled && state.hasReplacement" label="Separate safety backup password">
                    <input id="safety-backup-password" type="password" aria-label="Separate safety backup password" autocomplete="new-password"
                        x-attr:disabled="state.busy">
                </x-datafield>
                <x-datafield x-if="state.safetyEnabled && state.hasReplacement" label="Confirm safety backup password">
                    <input id="confirm-safety-backup-password" type="password" aria-label="Confirm safety backup password" autocomplete="new-password"
                        x-attr:disabled="state.busy">
                </x-datafield>
                <x-datafield label="Re-enter backup password to restore">
                    <input id="restore-backup-password" type="password" aria-label="Re-enter backup password to restore" autocomplete="off"
                        x-attr:disabled="state.busy">
                </x-datafield>
            </x-datafields>
            <x-button slot="footer" label="Replace selected storage" command="submit"
                x-attr:disabled="!state.maintenanceAvailable || !state.authorized || state.busy || !state.selectedCount ||
                    (state.hasMapping && !state.mappingsApproved)"></x-button>
        </x-form>

        <div x-if="state.busy" role="status">
            <p x-text="state.description"></p>
            <x-progress x-attr:unknown="!state.progress" x-attr:value="state.progress && state.progress.value"
                x-attr:max="state.progress && state.progress.max"></x-progress>
            <x-button label="Cancel operation" command="cancel"></x-button>
        </div>
        <x-card x-if="state.safetyUrl">
            <h3 slot="header">Save the encrypted safety backup</h3>
            <p>Download the file and verify that it was saved before confirming. Storage is paused for up to two minutes while you save it.</p>
            <p><a x-attr:href="state.safetyUrl" x-attr:download="state.safetyFilename">Download encrypted safety backup</a></p>
            <x-button label="I saved the safety backup — continue restoring" command="confirmSafety"></x-button>
        </x-card>
        <x-card x-if="state.report">
            <h3 slot="header">Restoration report</h3>
            <p x-if="state.report.canceled">Canceled. Completed operations were not rolled back.</p>
            <x-datafields>
                <x-datafield x-for="item in state.report.resources"
                    x-attr:label="item.label || item.name || item.technology">
                    <span x-if="item.destination">{{ item.name }} → {{ item.destination.name }}</span>
                    <x-chip x-attr:label="item.status"></x-chip> {{ item.reason }}
                    <span x-if="item.modified">Destination was modified.</span>
                </x-datafield>
            </x-datafields>
            <ul><li x-for="warning in state.report.warnings" x-text="warning"></li></ul>
        </x-card>
        <x-notice x-if="state.reloadRequired" type="warning" label="Reload the application to refresh views using restored storage"></x-notice>
        <x-button x-if="state.reloadRequired && !state.busy" label="Reload application" command="reload"></x-button>
    `,

    state: {busy: false, error: "", hasFile: false, inspected: false, createdAt: "", authorized: false,
        mappingsApproved: false, hasMapping: false, maintenanceAvailable: false, safetyEnabled: true, hasReplacement: false,
        safetyUrl: "", safetyFilename: "", description: "", progress: null, warnings: [], items: [], selectedCount: 0, report: null, reloadRequired: false},

    controller({state, backup, commands, page, bus}) {
        let file, inspection, task, secret, safetySecret, finishSave, restored, alive = true, cancelRequested = false;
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

            clearSafetyPasswords() {
                const password = takePasswordField(page, "safety-backup-password");
                return {password, matches: password === takePasswordField(page, "confirm-safety-backup-password")};
            },

            selectFile({event}) {
                // Keep the File outside reactive state and invalidate results from another file.
                if (state.busy || state.reloadRequired) return;
                file = event.currentTarget.files?.[0] ?? null;
                takePasswordField(page, "inspect-backup-password");
                takePasswordField(page, "restore-backup-password");
                this.clearSafetyPasswords();
                Object.assign(state, {hasFile: !!file, inspected: false, items: [], selectedCount: 0, authorized: false,
                    mappingsApproved: false, hasMapping: false, hasReplacement: false, safetyEnabled: true, report: null, error: ""});
            },

            countSelection() {
                const chosen = state.items.filter(item => item.selected);
                state.selectedCount = chosen.length;
                state.hasMapping = chosen.some(item => item.mappingRequired);
                state.mappingsApproved = false;
                state.hasReplacement = chosen.some(item => item.replaces);
                if (!state.hasReplacement) this.clearSafetyPasswords();
            },

            async inspect() {
                // Inspection does not make the password or any decrypted records available to the restore form.
                if (!alive || state.busy || !file || state.reloadRequired) return;
                const {signal} = (inspection = new AbortController());
                takePasswordField(page, "restore-backup-password");
                this.clearSafetyPasswords();
                Object.assign(state, {busy: true, inspected: false, error: "", report: null, authorized: false,
                    mappingsApproved: false, hasMapping: false, hasReplacement: false, safetyEnabled: true, description: "Checking encrypted backup…", progress: null, selectedCount: 0});
                try {
                    const metadata = await backup.inspect(file, {password: takePasswordField(page, "inspect-backup-password"), signal, onProgress: detail => {
                        if (alive && detail.stage === "validating") Object.assign(state, {description: "Validating archive…", progress: detail});
                    }});
                    if (!alive || signal.aborted) return;
                    state.items = metadata.resources.map(item => ({id: item.id, restorable: item.restorable, selected: false,
                        label: item.label || item.name || item.technology, destinationId: item.destination?.id,
                        replaces: item.mode === "replace", mappingRequired: item.mappingRequired,
                        details: (item.destination ? item.name + " → " + item.destination.name + " · " : item.name + " · ") +
                            item.records + " records · " + item.bytes.toLocaleString() + " bytes · " +
                            (item.reason || (item.mode === "create" ? "Creates a new database." : "Replaces existing storage."))}));
                    Object.assign(state, {inspected: true, maintenanceAvailable: metadata.maintenanceAvailable,
                        createdAt: metadata.createdAt, warnings: metadata.warnings});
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
                if (!alive || state.busy || !state.inspected || !state.maintenanceAvailable || !state.authorized || state.reloadRequired ||
                    (state.hasMapping && !state.mappingsApproved)) return;
                const chosen = state.items.filter(item => item.restorable && item.selected);
                const resources = chosen.map(item => item.id);
                const mappings = Object.fromEntries(chosen.filter(item => item.mappingRequired).map(item => [item.id, item.destinationId]));
                let password = takePasswordField(page, "restore-backup-password");
                let safety = this.clearSafetyPasswords();
                if (!resources.length || !password || (state.safetyEnabled && state.hasReplacement && (!safety.password || !safety.matches))) {
                    state.error = "Select storage, re-enter the backup password and, if enabled, enter matching safety backup passwords.";
                    return;
                }
                secret = passwordSource(password);
                safetySecret = passwordSource(safety.password);
                password = safety = null;
                const safetyBackup = state.safetyEnabled ? {takePassword: safetySecret.take, save: (archive, signal) =>
                    this.offerSafetyDownload(archive, signal)} : false;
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
                        authorizeReplacement: true, mappings, safetyBackup, onReport: accept}});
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
                    safetySecret?.clear();
                    secret = safetySecret = null;
                    if (alive) state.busy = false;
                }
            },

            offerSafetyDownload({file, filename}, signal) {
                // Keep the encrypted Blob URL only while awaiting explicit confirmation; downloads have no success API.
                if (!alive || signal.aborted) return false;
                const url = URL.createObjectURL(file);
                Object.assign(state, {safetyUrl: url, safetyFilename: filename});
                return new Promise(resolve => {
                    const stop = () => finishSave?.(false);
                    finishSave = saved => {
                        finishSave = null;
                        signal.removeEventListener("abort", stop);
                        URL.revokeObjectURL(url);
                        if (alive) Object.assign(state, {safetyUrl: "", safetyFilename: ""});
                        resolve(saved);
                    };
                    signal.addEventListener("abort", stop, {once: true});
                });
            },

            confirmSafety() { finishSave?.(true); },

            cancel() {
                cancelRequested = true;
                inspection?.abort();
                secret?.clear();
                safetySecret?.clear();
                finishSave?.(false);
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
                this.clearSafetyPasswords();
                takePasswordField(page, "inspect-backup-password");
                takePasswordField(page, "restore-backup-password");
            }
        };
    }
};
