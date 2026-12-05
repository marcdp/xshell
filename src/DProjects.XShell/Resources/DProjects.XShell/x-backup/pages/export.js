import {passwordSource} from "../utils/command-task.js";
import {takePasswordField} from "../utils/password-field.js";

export default {
    meta: {title: "Create encrypted backup", classes: ["stack-size-narrow"]},

    template: `
        <x-notice x-if="state.error" type="error" x-attr:message="state.error"></x-notice>
        <x-card>
            <h3 slot="header">Select storage to back up</h3>
            <x-datafields>
                <x-datafield x-for="item in state.items" type="checkbox" x-attr:label="item.label" x-attr:description="item.reason"
                    x-attr:disabled="state.busy || !item.id" x-model="item.selected" x-on:change="countSelection"></x-datafield>
            </x-datafields>
            <p>{{ state.selectedCount }} resources selected</p>
        </x-card>

        <x-form command="create">
            <p>Use a long, unique passphrase, such as several randomly chosen words. It is not stored and cannot be recovered.</p>
            <x-datafields>
                <x-datafield label="Backup password">
                    <input id="backup-password" type="password" aria-label="Backup password" x-on:input="assessPassword" autocomplete="new-password" x-attr:disabled="state.busy">
                </x-datafield>
                <p x-if="state.shortPassword" role="status">Short passphrase. Aim for at least 16 characters.</p>
                <x-datafield label="Confirm backup password">
                    <input id="confirm-backup-password" type="password" aria-label="Confirm backup password" autocomplete="off"
                        x-attr:disabled="state.busy">
                </x-datafield>
                <x-datafield type="checkbox" label="Use ZIP STORE for maximum compatibility"
                    description="Creates a larger file that does not require ZIP DEFLATE support." x-model="state.store"
                    x-attr:disabled="state.busy"></x-datafield>
            </x-datafields>
            <x-button slot="footer" label="Create backup" command="submit" x-attr:disabled="state.busy"></x-button>
        </x-form>

        <div x-if="state.busy" role="status">
            <p x-text="state.description"></p>
            <x-progress x-attr:unknown="!state.progress" x-attr:value="state.progress && state.progress.value"
                x-attr:max="state.progress && state.progress.max"></x-progress>
            <x-button label="Cancel operation" command="cancel"></x-button>
        </div>
        <x-notice x-if="state.url" type="success" label="Encrypted backup created"></x-notice>
        <p x-if="state.url"><a x-attr:href="state.url" x-attr:download="state.filename">Download encrypted .xbackup</a></p>
        <ul><li x-for="warning in state.warnings" x-text="warning"></li></ul>
    `,

    state: {items: [], selectedCount: 0, busy: false, error: "",
        description: "", progress: null, url: "", filename: "", shortPassword: false, store: false, warnings: []},

    controller({state, backup, commands, page}) {
        const discovery = new AbortController();
        let task, secret, expiry, alive = true, cancelRequested = false;
        return {
            async load() {
                // No resource is selected by default.
                try {
                    const {resources, warnings} = await backup.list({signal: discovery.signal});
                    if (!alive) return;
                    state.items = resources.map(({id, label, reason}) => ({id, label, reason, selected: false}));
                    state.warnings = warnings;
                } catch { if (alive) state.error = "Unable to check Preferences and Vault."; }
            },

            countSelection() { state.selectedCount = state.items.filter(item => item.selected).length; },

            assessPassword({event}) {
                // Keep only a length-based hint in reactive state; do not capture the password or dispatch it.
                const length = event.currentTarget.value.length;
                state.shortPassword = length > 0 && length < 16;
            },

            async create() {
                // Clear both Page password fields before starting the Command.
                if (!alive || state.busy) return;
                const resources = state.items.filter(item => item.selected && item.id).map(item => item.id);
                let password = takePasswordField(page, "backup-password");
                state.shortPassword = false;
                const confirms = password === takePasswordField(page, "confirm-backup-password");
                if (!resources.length || !password || !confirms) {
                    state.error = "Select storage and enter matching backup passwords.";
                    return;
                }
                secret = passwordSource(password);
                password = null;
                this.releaseDownload();
                cancelRequested = false;
                Object.assign(state, {busy: true, error: "", description: "Starting backup…", progress: null});
                const update = () => {
                    if (alive) Object.assign(state, {progress: task.progress, description: task.description});
                };
                try {
                    let download;
                    task = await commands.run({id: "x-backup.export", args: {resources, takePassword: secret.take,
                        compression: state.store ? "store" : "auto", onDownload: metadata => { download = metadata; }}});
                    if (!alive || cancelRequested) await task.cancel();
                    task.addEventListener("change", update);
                    update();
                    const url = await task.getResult();
                    if (alive && download?.expiresAt > Date.now()) {
                        Object.assign(state, {url, filename: download.filename});
                        expiry = setTimeout(() => this.releaseDownload(), Math.max(0, download.expiresAt - Date.now()));
                    } else {
                        URL.revokeObjectURL(url);
                        if (alive) state.error = "The download expired. Create another backup.";
                    }
                } catch (error) {
                    if (alive) state.error = error?.name === "AbortError" ? "Backup canceled." :
                        error?.code ? error.message : "Unable to create the backup.";
                } finally {
                    task?.removeEventListener("change", update);
                    task = null;
                    secret?.clear();
                    secret = null;
                    if (alive) state.busy = false;
                }
            },

            cancel() {
                // Also handle cancellation while Command loading is still in progress.
                cancelRequested = true;
                secret?.clear();
                return task?.cancel();
            },

            releaseDownload() {
                clearTimeout(expiry);
                if (state.url) URL.revokeObjectURL(state.url);
                state.url = "";
            },

            unload() {
                alive = false;
                discovery.abort();
                takePasswordField(page, "backup-password");
                takePasswordField(page, "confirm-backup-password");
                this.cancel();
                this.releaseDownload();
            }
        };
    }
};
