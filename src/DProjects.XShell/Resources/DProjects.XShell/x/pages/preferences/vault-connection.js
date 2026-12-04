export default {
    contract: {
        description:"Create or edit a Vault Connection without retrieving its saved provider configuration.",
        properties:{connectionName:{type:"string", default:"", state:true, query:true}}
    },

    meta:{title:"Connection", icon:"x-link", classes:["size-narrow"]},

    template: `
        <x-notice x-if="state.error" type="error" label="Connection editor" x-attr:message="state.error"></x-notice>
        <x-notice x-if="state.busy" type="working" label="Working"></x-notice>
        <x-form x-if="state.ready" command="save">
            <x-datafields columns="1">
                <x-datafield type="text" label="Name" required autofocus x-model="state.name" x-attr:disabled="state.busy"></x-datafield>
                <x-datafield type="text" label="Label" x-model="state.label" x-attr:disabled="state.busy"></x-datafield>
                <x-datafield type="text" label="Description" x-model="state.description" x-attr:disabled="state.busy"></x-datafield>
                <x-datafield type="text" label="HTTPS realm" required x-model="state.realm" x-attr:readonly="state.editing" x-attr:disabled="state.busy"></x-datafield>
                <x-datafield x-if="!state.editing" type="select" label="Provider" required x-prop:domain="state.providerDomain"
                    x-model="state.type" x-on:change="providerChanged" x-attr:disabled="state.busy"></x-datafield>
                <x-datafield x-if="state.editing" type="text" label="Provider" readonly x-prop:value="state.providerLabel"></x-datafield>
                <x-datafield x-if="state.editing" type="select" label="Provider configuration" x-prop:domain="state.configModes"
                    x-model="state.configMode" x-on:change="configModeChanged" x-attr:disabled="state.busy"></x-datafield>
            </x-datafields>
            <x-schema x-for="editor in state.editors" x-key="revision" ref="configuration"
                x-attr:data-revision="editor.revision" x-prop:schema="editor.schema" x-attr:disabled="state.busy"></x-schema>
            <x-button slot="footer" class="submit" label="Save" command="submit" x-attr:disabled="state.busy"></x-button>
            <x-button slot="cancel" class="cancel" label="Cancel" command="cancel"></x-button>
        </x-form>
        <x-button x-if="!state.ready" class="cancel" label="Cancel" command="cancel"></x-button>
    `,

    state: {
        ready:false, busy:false, editing:false, error:"", name:"", label:"", description:"", realm:"", type:"",
        providerDomain:[], providerLabel:"", configMode:"keep", editors:[],
        configModes:[{value:"keep", label:"Keep current configuration"}, {value:"replace", label:"Replace entire configuration"}]
    },

    controller({state, page, vault, bus, events}) {
        let alive = true;
        let closing = false;
        let invalid = false;
        let sessionActive = false;
        let original;
        let providers = [];
        let editorRevision = 0;
        let refreshRevision = 0;

        return {
            async load() {
                // Load declarative metadata from the service, never a provider implementation or stored credentials.
                const name = state.connectionName;
                state.editing = Boolean(name);
                events.on(bus, "vault:status-changed", "onStatusChanged");
                events.on(bus, "vault:changed", "onChanged");
                try {
                    await vault.ready();
                    if (!alive || closing || invalid) return;
                    if (vault.status !== "unlocked") return this.onStatusChanged();
                    sessionActive = true;
                    const [available, info] = await Promise.all([
                        vault.connections.listProviders(), name ? vault.connections.getInfo(name) : undefined
                    ]);
                    if (!this.canAccessVault()) return;
                    if (name && !info) throw new Error("Connection not found.");
                    providers = available;
                    state.providerDomain = available.map(({id, label}) => ({value:id, label}));
                    original = info;
                    if (info) {
                        const {name, label, description, realm, type} = info;
                        Object.assign(state, {name, label, description, realm, type,
                            providerLabel:providers.find(provider => provider.id === type)?.label ?? type});
                    } else {
                        state.type = available[0]?.id ?? "";
                        this.showEditor();
                    }
                    state.ready = true;
                } catch (error) {
                    if (alive && !closing && !invalid) state.error = error?.message || "Unable to load the Connection editor.";
                }
            },

            canAccessVault() {
                return alive && !closing && !invalid && sessionActive && vault.status === "unlocked";
            },

            editor() {
                return page.host?.querySelector(`x-schema[ref="configuration"][data-revision="${editorRevision}"]`) ?? null;
            },

            clearEditor() {
                // Clear the rendered instance immediately and invalidate any old editor reference.
                const editor = this.editor();
                if (editor) editor.value = {};
                editorRevision++;
                state.editors = [];
            },

            showEditor() {
                // Remount a fresh schema on provider or replacement-mode changes.
                this.clearEditor();
                if (state.editing && state.configMode !== "replace") return;
                const schema = providers.find(provider => provider.id === state.type)?.optionsSchema;
                if (schema) state.editors = [{revision:editorRevision, schema}];
            },

            providerChanged() {
                if (this.canAccessVault() && !state.editing && !state.busy) this.showEditor();
            },

            configModeChanged() {
                if (this.canAccessVault() && state.editing && !state.busy) this.showEditor();
            },

            invalidate(message) {
                // Fail closed on a different session or a stale record; discard all input.
                invalid = true;
                this.clearEditor();
                original = undefined;
                Object.assign(state, {ready:false, busy:false, error:message, name:"", label:"", description:"", realm:"",
                    type:"", providerLabel:"", configMode:"keep"});
            },

            onStatusChanged(event) {
                if (!alive || closing || invalid) return;
                const status = event?.detail?.status ?? vault.status;
                if (status !== "unlocked" || sessionActive) this.invalidate("The Vault session changed. Reopen the Connection editor.");
            },

            async onChanged({detail} = {}) {
                // Ignore unrelated changes and stale refreshes, but invalidate an externally modified record.
                if (detail?.kind !== "connection" || !original || !this.canAccessVault() || state.busy) return;
                const revision = ++refreshRevision;
                const snapshot = original;
                try {
                    const current = await vault.connections.getInfo(snapshot.name);
                    if (revision !== refreshRevision || snapshot !== original || !this.canAccessVault() || state.busy) return;
                    if (current?.id !== snapshot.id || current.revision !== snapshot.revision) {
                        this.invalidate("This Connection changed. Reopen the editor to continue.");
                    }
                } catch {
                    if (revision === refreshRevision && this.canAccessVault() && !state.busy) this.invalidate("Unable to verify this Connection.");
                }
            },

            async save() {
                // Use the current generated form for validation, then drop unsaved values before awaiting any write.
                if (!this.canAccessVault() || !state.ready || state.busy) return;
                const {name, label, description, realm, type, configMode} = state;
                if (!name.trim() || !realm || !type) return void (state.error = "Enter a name and HTTPS realm and select a provider.");
                const replacing = !original || configMode === "replace";
                const editor = replacing ? this.editor() : null;
                if (replacing && editor?.validate(true).length !== 0) return void (state.error = "Check the provider configuration.");
                const options = {label, description};
                if (editor) options.data = JSON.parse(JSON.stringify(editor.value));
                const snapshot = original;
                state.busy = true;
                state.error = "";
                refreshRevision++;
                this.clearEditor();
                let updated = false;
                try {
                    if (!snapshot) await vault.connections.create(name, {...options, realm, type});
                    else {
                        const current = await vault.connections.getInfo(snapshot.name);
                        if (!this.canAccessVault()) return;
                        if (current?.id !== snapshot.id || current.revision !== snapshot.revision) {
                            return this.invalidate("This Connection changed. Reopen the editor to continue.");
                        }
                        if (label === snapshot.label) delete options.label;
                        if (description === snapshot.description) delete options.description;
                        if (Object.keys(options).length) {
                            await vault.connections.update(snapshot.name, options);
                            updated = true;
                            if (!this.canAccessVault()) return;
                        }
                        if (name !== snapshot.name) await vault.connections.rename(snapshot.name, name);
                    }
                    if (this.canAccessVault()) await this.cancel();
                } catch (error) {
                    if (!this.canAccessVault()) return;
                    const message = error?.message || "Unable to save the Connection.";
                    if (updated) {
                        // A failed rename does not roll back a committed update or retain replacement credentials.
                        this.invalidate(`Connection changes were saved under '${snapshot.name}', but the rename failed: ${message}`);
                    } else {
                        state.error = message;
                        this.showEditor();
                    }
                } finally {
                    delete options.data;
                    if (alive && !closing && !invalid) state.busy = false;
                }
            },

            async cancel() {
                // Clear on cancel and after successful persistence, before leaving the stack Page.
                if (!alive || closing) return;
                closing = true;
                this.clearEditor();
                original = undefined;
                await page.close();
            },

            unload() {
                alive = false;
                this.clearEditor();
                original = undefined;
            }
        };
    }
};
