import {displayDate, ownerLabel} from "../../utils/identity.js";
import {connectionTestDisplay, readVaultResource, requireVaultIdentity, vaultIdentityName, vaultIdentityOptions, vaultResourceOptions} from "../../utils/vault.js";

export default {
    contract: {
        description:"Create or edit a Vault Connection without retrieving its saved provider configuration.",
        properties:{
            identityId:{type:"string", default:null, state:true, query:true, description:"Identity UUID for the resource scope."},
            fixedOwner:{type:"boolean", default:false, state:true, query:true, description:"Require the Identity UUID as the read-only resource owner."},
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
        <x-notice x-if="state.busy" type="working" label="Working"></x-notice>
        <x-form x-if="state.ready" command="save">
            <x-notice x-if="!state.editing && !state.ownerFixed && !state.identityOptions.length" type="info" label="Create an Identity before adding a Connection."></x-notice>
            <x-datafields>
                <x-datafield x-if="!state.editing" type="slug" label="Name" required autofocus x-model="state.name" x-attr:disabled="state.busy || state.testing || state.editing"></x-datafield>
                <x-datafield x-if="state.editing" type="text" label="Name" readonly x-prop:value="state.name"></x-datafield>
                <x-datafield x-if="!state.editing && !state.ownerFixed" type="select" class="rich-options" label="Identity" required x-model="state.identitySelection"
                    x-prop:domain="state.identityOptions" x-attr:disabled="state.busy"></x-datafield>
                <x-datafield x-else type="text" label="Identity" readonly x-prop:value="state.identityDisplay"></x-datafield>
                <x-datafield x-if="!state.editing" type="select" class="rich-options" label="Provider" placeholder="Select a provider" required
                    x-prop:domain="state.providerDomain" x-model="state.type" x-on:change="providerChanged"
                    x-attr:disabled="state.busy || state.testing || state.editing"></x-datafield>
                <x-datafield x-if="state.editing" type="text" label="Provider" readonly x-prop:value="state.providerLabel"></x-datafield>
                <x-datafield type="url" label="Realm URL" required x-model="state.realm" x-on:change="clearTest" x-attr:readonly="state.editing" x-attr:disabled="state.busy || state.testing"></x-datafield>
                <x-datafield x-if="state.editing" type="select" label="Provider configuration" x-prop:domain="state.configModes" x-model="state.configMode" x-on:change="configModeChanged" x-attr:disabled="state.busy || state.testing"></x-datafield>
            </x-datafields>
            
            <x-schema x-for="provider in state.configurationProviders" x-key="id" ref="configuration" x-prop:schema="provider.optionsSchema" x-on:change="clearTest" x-attr:disabled="state.busy || state.testing"></x-schema>

            <x-details label="Advanced">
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
                    <x-notice x-if="!state.editing || state.configMode == 'replace'" type="info" label="Draft test"
                        message="Testing unsaved configuration leaves the saved test timestamp and result unchanged."></x-notice>
                    <div class="test-connection">
                        <x-datafield type="text" label="Test URL" placeholder="Uses the realm URL" x-model="state.testUrl" x-on:change="clearTest" x-attr:disabled="state.busy || state.testing"></x-datafield>
                        <x-button label="Test" tooltip="Test connection" command="testConnection" x-attr:disabled="state.busy || state.testing || !state.type || !state.identitySelection"></x-button>
                    </div>
                    <x-notice x-if="state.testing" type="working" label="Testing connection"></x-notice>
                    <x-notice x-if="state.testResult" x-attr:type="state.testResult.type" x-attr:message="state.testResult.message"></x-notice>
                </x-datafields>
            </x-details>

            <x-button slot="footer" class="submit" label="Save" command="submit" x-attr:disabled="state.busy || state.testing || !state.type || !state.identitySelection"></x-button>
            <x-button slot="cancel" class="cancel" label="Cancel" command="cancel"></x-button>
        </x-form>
        <x-button x-if="!state.ready" class="cancel" label="Cancel" command="cancel"></x-button>
    `,

    state: {
        ownerFixed:false, identitySelection:"", identityOptions:[], identityDisplay:"", uuid:"",
        ready:false, busy:false, editing:false, error:"", name:"", label:"", description:"", realm:"", type:"",
        createdDisplay:"", modifiedDisplay:"", lastUsedDisplay:"", revision:null,
        lastTested:"Never", lastTestSucceeded:null, lastTestResult:"Not tested",
        providerDomain:[], providerLabel:"", configMode:"keep", configurationProviders:[], testUrl:"", testing:false, testResult:null,
        configModes:[{value:"keep", label:"Keep current configuration"}, {value:"replace", label:"Replace entire configuration"}]
    },

    controller({state, page, vault, identities}) {
        let original, fixedIdentity, ownerSignal;
        const lifetime = new AbortController();
        const {connections} = vault;
        let providers = [];

        return {
            async load() {
                // Load metadata by immutable UUID, or populate the creation selector.
                try {
                    await vault.ready();
                    if (vault.status !== "unlocked") throw new Error("Unlock Vault to open this editor.");
                    const id = state.connectionId ?? null;
                    const identityId = state.identityId ?? null;
                    state.editing = id !== null;
                    if (state.fixedOwner === true) {
                        ownerSignal = AbortSignal.any([lifetime.signal, identities.generationSignal, vault.generationSignal, vault.sessionSignal].filter(Boolean));
                        fixedIdentity = await requireVaultIdentity(identities, identityId, ownerSignal);
                        state.ownerFixed = true;
                    }
                    providers = await connections.listProviders();
                    state.providerDomain = providers.map(({id, label, icon, description}) => ({value:id, label, icon, description}));
                    if (state.editing) {
                        original = await readVaultResource(vault.connections, id, identityId);
                        const {name, label, description, createdAt, modifiedAt, lastUsedAt, revision} = original;
                        Object.assign(state, {uuid:id, name, label, description, revision,
                            createdDisplay:displayDate(createdAt), modifiedDisplay:displayDate(modifiedAt), lastUsedDisplay:displayDate(lastUsedAt),
                            ...connectionTestDisplay(original),
                            identityDisplay:fixedIdentity ? ownerLabel(fixedIdentity) : await vaultIdentityName(identities, identityId), identitySelection:identityId});
                        state.type = original.authType;
                        state.realm = original.realm;
                        state.providerLabel = providers.find(provider => provider.id === original.authType)?.label ?? original.authType;
                    } else {
                        state.name = state.initialName || "";
                        state.realm = state.initialRealm || "";
                        if (fixedIdentity) {
                            state.identityDisplay = ownerLabel(fixedIdentity);
                            state.identitySelection = fixedIdentity.id;
                        } else {
                            state.identityOptions = await vaultIdentityOptions(identities, true);
                            state.identitySelection = state.identityOptions.some(option => option.value === identityId) ? identityId : "";
                        }
                    }
                    ownerSignal?.throwIfAborted();
                    state.ready = true;
                } catch (error) {
                    state.error = error?.message || "Unable to load the connection.";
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

            async testConnection() {
                // Keep testing independent of Save and use the stored configuration only by reference.
                if (state.testing || state.busy || !state.ready) return;
                state.testing = true;
                this.clearTest();
                let savedTest = false;
                try {
                    const identityId = original?.identityId ?? fixedIdentity?.id ?? state.identitySelection;
                    if (fixedIdentity) await requireVaultIdentity(identities, identityId, ownerSignal);
                    ownerSignal?.throwIfAborted();
                    if (!identityId || !state.realm || !state.type) throw new Error("Select an Identity and provider and enter a realm URL.");
                    const options = original && state.configMode === "keep"
                        ? {name:original.name, ...vaultResourceOptions(original)}
                        : {identityId, authType:state.type, realm:state.realm, authInfo:this.configuration()};
                    if (state.testUrl.trim()) options.url = state.testUrl.trim();
                    savedTest = Object.hasOwn(options, "name");
                    const {status, duration} = await connections.test(options, {signal:ownerSignal ?? lifetime.signal});
                    state.testResult = {type:status >= 200 && status < 300 ? "success" : "warning", message:"HTTP " + status + " · " + duration + " ms"};
                } catch (error) {
                    // Network failures can contain browser or endpoint details.
                    const message = error?.message;
                    const visible = ["Select an Identity and provider and enter a realm URL.", "Check the provider configuration.",
                        "Test URL must be within the Connection's realm.", "Connection test timed out.",
                        "This Connection provider requires an HTTPS realm.", "This Identity no longer exists."];
                    state.testResult = {type:"error", message:visible.includes(message) ? message
                        : "The connection test failed. Check the URL, provider configuration, and server CORS settings."};
                } finally {
                    if (savedTest && !lifetime.signal.aborted && !ownerSignal?.aborted) await this.refreshUsage();
                    state.testing = false;
                }
            },

            async refreshUsage() {
                // Refresh operational metadata without replacing the editor's configuration snapshot or unsaved fields.
                try {
                    const current = await connections.getInfo(original.name, {identityId:original.identityId});
                    if (current?.id !== original.id || lifetime.signal.aborted || ownerSignal?.aborted) return;
                    Object.assign(state, {lastUsedDisplay:displayDate(current.lastUsedAt), ...connectionTestDisplay(current)});
                } catch { /* The test can fail while Vault or the owner becomes unavailable. */ }
            },

            async save() {
                // Validate the form and let the Service enforce record and ownership preconditions.
                if (!state.ready || state.busy || state.testing) return;
                const {name, label, description, identitySelection} = state;
                if (!name.trim()) return void (state.error = "Enter a connection name.");
                const identityId = original ? original.identityId : fixedIdentity?.id ?? (identitySelection === "unassociated" ? null : identitySelection);
                state.error = "";
                state.busy = true;
                try {
                    ownerSignal?.throwIfAborted();
                    if (!identityId) throw new Error("Select an Identity.");
                    if (!state.type || !state.realm) throw new Error("Select a provider and enter a realm URL.");
                    const options = {};
                    if (!original || label !== original.label) options.label = label;
                    if (!original || description !== original.description) options.description = description;
                    if (!original || state.configMode === "replace") options.authInfo = this.configuration();
                    if (original) {
                        if (Object.keys(options).length) await connections.update(original.name, options, vaultResourceOptions(original));
                    } else {
                        if (fixedIdentity) await requireVaultIdentity(identities, identityId, ownerSignal);
                        ownerSignal?.throwIfAborted();
                        await connections.create(name, {...options, identityId, realm:state.realm, authType:state.type});
                    }
                    await this.cancel();
                } catch (error) {
                    state.error = error?.message || "Unable to save the connection.";
                } finally {
                    state.busy = false;
                }
            },

            unload() {
                lifetime.abort();
            },

            cancel() {
                this.unload();
                return page.close();
            }
        };
    }
};
