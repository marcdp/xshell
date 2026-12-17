import {accountError, confirmResourceRemoval, displayDateTime, recordPreconditions, vaultEditorAccess, watchVaultResource, connectionTestDisplay} from "./shared.js";

export default {
    contract: {
        description:"Create or edit a Vault Connection without retrieving its saved provider configuration.",
        properties:{
            accountId:{type:"string", default:null, state:true, query:true, description:"Account UUID for the resource scope."},
            connectionId:{type:"string", default:null, state:true, query:true, description:"Immutable resource UUID."},
            initialName:{type:"string", default:"", state:true, query:true, description:"Suggested name for a new Connection."},
            initialRealm:{type:"string", default:"", state:true, query:true, description:"Suggested realm for a new Connection."}
        }
    },

    meta:{
        title:"Connection",
        classes:["stack-size-narrow"]
    },

    style:`
        .test-connection {display:flex;gap:.5em; align-items:end;}
        .test-connection > x-datafield {flex:1;}
    `,

    template: `
        <x-notice x-if="state.error" type="error" label="Connection editor" x-attr:message="state.error"></x-notice>
        <x-notice x-if="state.busy || (!state.ready && !state.error)" type="working" x-attr:label="state.busy ? 'Working' : 'Loading connection...'"></x-notice>
        <x-form x-if="!state.ready && state.error">
            <x-button slot="footer" label="Close" command="cancel"></x-button>
        </x-form>
        <x-form x-if="state.ready" command="save">
            <x-datafields>
                <x-datafield x-if="!state.editing" type="slug" label="Name" required autofocus x-model="state.name" x-attr:disabled="state.busy || state.testing || state.editing"></x-datafield>
                <x-datafield x-if="state.editing" type="text" label="Name" readonly x-prop:value="state.name"></x-datafield>
                <x-datafield type="text" label="Account" readonly x-prop:value="state.accountDisplay"></x-datafield>
                <x-datafield x-if="!state.editing" type="select" class="rich-options" label="Provider" placeholder="Select a provider" required
                    x-prop:domain="state.providerDomain" x-model="state.type" x-on:change="providerChanged"
                    x-attr:disabled="state.busy || state.testing || state.editing"></x-datafield>
                <x-datafield x-if="state.editing" type="text" label="Provider" readonly x-prop:value="state.providerLabel"></x-datafield>
                <x-datafield type="url" label="Realm URL" required x-model="state.realm" x-on:change="clearTest" x-attr:readonly="state.editing" x-attr:disabled="state.busy || state.testing"></x-datafield>
                <x-datafield x-if="state.editing" type="select" label="Provider configuration" x-prop:domain="state.configModes" x-model="state.configMode" x-on:change="configModeChanged" x-attr:disabled="state.busy || state.testing"></x-datafield>
            </x-datafields>

            <x-schema x-for="provider in state.configurationProviders" x-key="id" ref="configuration" x-prop:schema="provider.optionsSchema" x-on:change="clearTest" x-attr:disabled="state.busy || state.testing"></x-schema>

            <x-details label="Advanced"  class="datafield">
                <x-datafields>
                    <x-datafield type="text" label="Label" x-model="state.label" x-attr:disabled="state.busy || state.testing"></x-datafield>
                    <x-datafield type="textarea" label="Description" x-model="state.description" x-attr:disabled="state.busy || state.testing"></x-datafield>
                </x-datafields>
                <x-datafields columns="2" x-if="state.editing">
                    <x-datafield type="text" x-if="state.editing" label="UUID" readonly x-prop:value="state.uuid" columns="2"></x-datafield>
                    <x-datafield type="text" label="Created" readonly x-prop:value="state.createdDisplay"></x-datafield>
                    <x-datafield type="text" label="Modified" readonly x-prop:value="state.modifiedDisplay"></x-datafield>
                    <x-datafield type="text" label="Last used" readonly x-prop:value="state.lastUsedDisplay"></x-datafield>
                    <x-datafield type="number" label="Revision" readonly x-prop:value="state.revision"></x-datafield>
                    <x-datafield type="text" label="Last tested" readonly x-prop:value="state.lastTested"></x-datafield>
                    <x-datafield label="Test result">
                        <x-icon x-if="state.lastTestSucceeded == true" icon="x-success" style="color:var(--x-notice-color-success)"></x-icon>
                        <x-icon x-if="state.lastTestSucceeded == false" icon="x-error" style="color:var(--x-notice-color-error)"></x-icon>
                        <span x-text="state.lastTestResult"></span>
                    </x-datafield>
                </x-datafields>
                <x-datafields>
                    <div class="test-connection">
                        <x-datafield type="text" label="Test URL" placeholder="Uses the realm URL" x-model="state.testUrl" x-on:change="clearTest" x-attr:disabled="state.busy || state.testing"></x-datafield>
                        <x-button label="Test" tooltip="Test connection" command="testConnection" x-attr:disabled="state.busy || state.testing || !state.type"></x-button>
                    </div>
                    <x-notice x-if="!state.editing || state.configMode == 'replace'" type="info" label="Draft test" message="Testing unsaved configuration leaves the saved test timestamp and result unchanged."></x-notice>
                    <x-notice x-if="state.testing" type="working" label="Testing connection"></x-notice>
                    <x-notice x-if="state.testResult" x-attr:type="state.testResult.type" x-attr:message="state.testResult.message"></x-notice>
                </x-datafields>
            </x-details>

            <x-button x-if="state.editing" label="Remove connection" command="removeRecord" x-attr:disabled="state.busy || state.testing"></x-button>
            <x-button slot="footer" class="cancel" label="Cancel" command="cancel"></x-button>
            <x-button slot="footer" class="submit" label="Save" command="submit" x-attr:disabled="state.busy || state.testing || !state.type"></x-button>
        </x-form>
    `,

    state: {
        accountDisplay:"", uuid:"",
        ready:false, busy:false, editing:false, error:"", name:"", label:"", description:"", realm:"", type:"",
        createdDisplay:"", modifiedDisplay:"", lastUsedDisplay:"", revision:null,
        lastTested:"Never", lastTestSucceeded:null, lastTestResult:"Not tested",
        providerDomain:[], providerLabel:"", configMode:"keep", configurationProviders:[], testUrl:"", testing:false, testResult:null,
        configModes:[{value:"keep", label:"Keep current configuration"}, {value:"replace", label:"Replace entire configuration"}]
    },

    controller({state, page, services, bus, events, dialog}) {
        const accounts = services.resolve("accounts");
        const accountId = state.accountId ?? null;
        let original, connections, write, ownerSignal, editorSignal;
        const resourceOptions = (fields = {}) => ({...fields, interactive:false});
        const readOptions = (fields = {}) => ({...resourceOptions(fields), signal:editorSignal});
        const lifetime = new AbortController();
        const retirement = new AbortController();
        let providers = [];

        return {
            async load() {
                // Bind this editor to its admitted resource scope before reading any values.
                try {
                    events.on(bus, "accounts:changed", event => {
                        if (!lifetime.signal.aborted && event.detail.id === accountId && event.detail.action === "removed") {
                            this.invalidate("This Account no longer exists.");
                            lifetime.abort();
                        }
                    });
                    const id = state.connectionId ?? null;
                    state.editing = id !== null;
                    const access = await vaultEditorAccess(accounts, "connections", accountId, lifetime.signal, message => this.invalidate(message));
                    connections = access.resources;
                    ownerSignal = access.signal;
                    editorSignal = AbortSignal.any([ownerSignal, retirement.signal]);
                    write = access.write;
                    state.accountDisplay = access.accountDisplay;
                    providers = await accounts.listConnectionProviders();
                    ownerSignal.throwIfAborted();
                    state.providerDomain = providers.map(({id, label, icon, description}) => ({value:id, label, icon, description}));
                    if (state.editing) {
                        original = await watchVaultResource(bus, {accountId, kind:"connection", resources:connections, id, signal:editorSignal},
                            message => this.invalidate(message));
                        editorSignal.throwIfAborted();
                        const {name, label, description, createdAt, modifiedAt, lastUsedAt, revision} = original;
                        Object.assign(state, {uuid:id, name, label, description, revision,
                            createdDisplay:displayDateTime(createdAt), modifiedDisplay:displayDateTime(modifiedAt), lastUsedDisplay:displayDateTime(lastUsedAt),
                            ...connectionTestDisplay(original)});
                        state.type = original.authType;
                        state.realm = original.realm;
                        state.providerLabel = providers.find(provider => provider.id === original.authType)?.label ?? original.authType;
                    } else {
                        state.name = state.initialName || "";
                        state.realm = state.initialRealm || "";
                    }
                    editorSignal.throwIfAborted();
                    state.ready = true;
                } catch (error) {
                    if (!lifetime.signal.aborted && !editorSignal?.aborted) state.error = accountError(error, "Unable to load the connection. Check that the Account is available and editable.");
                }
            },

            providerChanged() {
                // Render a blank form from the provider's metadata.
                this.clearTest();
                state.configurationProviders = providers.filter(provider => provider.id === state.type);
            },

            configModeChanged() {
                if (state.configMode === "replace") this.providerChanged();
                else {
                    this.clearTest();
                    state.configurationProviders = [];
                }
            },

            configuration() {
                // Read only the provider configuration entered in this form.
                const editor = page.refs.configuration;
                if (!editor || editor.validate(true).length) throw new Error("Check the provider configuration.");
                return JSON.parse(JSON.stringify(editor.value));
            },

            clearTest() { state.testResult = null; },

            clearConfiguration() {
                const editor = page.host ? page.refs.configuration : null;
                if (editor) editor.value = {};
                state.configurationProviders = [];
                this.clearTest();
            },

            async testConnection() {
                // Keep testing independent of Save and use the stored configuration only by reference.
                if (state.testing || state.busy || !state.ready) return;
                state.testing = true;
                this.clearTest();
                let savedTest = false;
                try {
                    editorSignal.throwIfAborted();
                    if (!state.realm || !state.type) throw new Error("Select a provider and enter a realm URL.");
                    const options = original && state.configMode === "keep"
                        ? {name:original.name, ...recordPreconditions(original)}
                        : {authType:state.type, realm:state.realm, authInfo:this.configuration()};
                    if (state.testUrl.trim()) options.url = state.testUrl.trim();
                    savedTest = Object.hasOwn(options, "name");
                    const {status, duration} = await connections.test(options, {interactive:false, signal:editorSignal});
                    if (editorSignal.aborted) return;
                    state.testResult = {type:status >= 200 && status < 300 ? "success" : "warning", message:"HTTP " + status + " · " + duration + " ms"};
                } catch (error) {
                    // Never render network errors or configuration values from a request.
                    if (!lifetime.signal.aborted && error?.code === "connection-outcome-indeterminate" && ownerSignal.aborted) {
                        this.invalidate(accountError(error));
                    } else if (!editorSignal.aborted) state.testResult = {type:"error", message:accountError(error,
                        "The connection test failed. Check the URL, provider configuration, and server CORS settings.")};
                } finally {
                    if (savedTest && !lifetime.signal.aborted && !editorSignal.aborted) await this.refreshUsage();
                    state.testing = false;
                }
            },

            async refreshUsage() {
                // Refresh operational metadata without replacing the editor's configuration snapshot or unsaved fields.
                try {
                    const current = await connections.getInfo(original.name, readOptions());
                    if (current?.id !== original.id || current.revision !== original.revision || editorSignal.aborted) return;
                    Object.assign(state, {lastUsedDisplay:displayDateTime(current.lastUsedAt), ...connectionTestDisplay(current)});
                } catch { /* The test can fail while Vault or the owner becomes unavailable. */ }
            },

            async save() {
                // Validate the form and let the Service enforce record and ownership preconditions.
                if (!state.ready || state.busy || state.testing) return;
                const {name, label, description} = state;
                if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(name)) return void (state.error = "Enter a local connection name with lowercase letters, digits and hyphens.");
                state.error = "";
                state.busy = true;
                try {
                    editorSignal.throwIfAborted();
                    if (!state.type || !state.realm) throw new Error("Select a provider and enter a realm URL.");
                    const options = {};
                    if (!original || label !== original.label) options.label = label;
                    if (!original || description !== original.description) options.description = description;
                    if (!original || state.configMode === "replace") options.authInfo = this.configuration();
                    if (original) {
                        if (Object.keys(options).length) await write("update", original.name, options, resourceOptions(recordPreconditions(original)));
                    } else {

                        await write("create", name, resourceOptions({...options, realm:state.realm, authType:state.type}));
                    }
                    if (!ownerSignal.aborted) await this.cancel();
                } catch (error) {
                    if (!lifetime.signal.aborted && error?.code === "accounts-mutation-indeterminate") this.invalidate(accountError(error));
                    else if (!editorSignal.aborted) state.error = accountError(error, "Unable to save the connection.");
                } finally {
                    state.busy = false;
                }
            },

            async removeRecord() {
                // Confirm deletion of this exact record in the original Account and session.
                if (!state.ready || state.busy || state.testing || !original || editorSignal.aborted) return;
                state.busy = true;
                state.error = "";
                try {
                    if (!await confirmResourceRemoval(dialog, "connection", original, editorSignal)) return;
                    editorSignal.throwIfAborted();
                    await write("remove", original.name, resourceOptions(recordPreconditions(original)));
                    if (!ownerSignal.aborted) await this.cancel();
                } catch (error) {
                    if (!lifetime.signal.aborted && error?.code === "accounts-mutation-indeterminate") this.invalidate(accountError(error));
                    else if (!editorSignal.aborted) state.error = accountError(error, "Unable to remove the connection.");
                } finally {
                    if (!lifetime.signal.aborted) state.busy = false;
                }
            },

            invalidate(message) {
                // Remove the protected form and cancel reads and pending confirmations.
                retirement.abort();
                this.clearConfiguration();
                Object.assign(state, {ready:false, error:message});
            },

            unload() {
                lifetime.abort();
                this.clearConfiguration();
            },

            cancel() {
                this.unload();
                return page.close();
            }
        };
    }
};
