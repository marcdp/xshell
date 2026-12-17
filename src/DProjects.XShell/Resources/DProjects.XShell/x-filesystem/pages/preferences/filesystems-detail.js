import {DEFINITION_NAME_PATTERN} from "../../utils/path.js";
import {readConnectionReference} from "../../utils/connection-reference.js";

export default {
    contract: {
        description: "Add, edit, or inspect a named Filesystem definition.",
        properties: {
            filesystemName: {type: "string", default: "", state: true, query: true}
        }
    },

    style: `
        .connection-field {display:flex; gap:.5em; align-items:end;}
        .connection-field > x-datafield {flex:1; min-width:0;}
    `,

    meta: {
        title: "Filesystem",
        description: "Configure a named filesystem connection.",
        icon: "x-folder",
        classes: ["size-narrow"]
    },

    template: `
        <x-notice x-if="state.error" type="error" label="Filesystem" x-attr:message="state.error"></x-notice>
        <x-notice x-if="state.busy" type="working" label="Working"></x-notice>

        <x-form x-if="state.ready" ref="form">
            <x-datafields columns="1">
                <x-datafield type="slug" label="Name" required x-model="state.name" x-on:change="nameChanged" description="Stable identifier used by the application." x-attr:disabled="state.busy || state.editing"></x-datafield>
                <x-datafield type="select" class="rich-options" label="Provider" required x-model="state.provider" x-prop:domain="state.providerDomain" x-on:change="providerChanged" x-attr:disabled="state.busy || state.editing"></x-datafield>
            </x-datafields>

            <x-schema x-if="state.optionsSchema" ref="optionsEditor" x-prop:schema="state.optionsSchema"
                x-prop:value="state.options" x-on:change="optionsChanged"
                x-attr:disabled="state.busy || state.configured"></x-schema>

            <x-datafields x-if="state.authentication != 'none'" columns="1">
                <div class="connection-field">
                    <x-datafield type="select" label="Connection" x-model="state.connection" x-prop:domain="state.connectionDomain"
                        x-attr:placeholder="state.authentication == 'required' ? 'Select a Connection' : 'None'"
                        x-attr:required="state.authentication == 'required'" x-on:change="connectionChanged"
                        x-attr:disabled="state.busy || state.testing || state.configured"></x-datafield>
                    <x-button x-if="state.canUnlock" class="anchor" icon="x-lock" tooltip="Unlock Vault to list Connections"
                        command="unlockVault" x-attr:disabled="state.busy || state.testing"></x-button>
                    <x-button x-if="!state.configured" class="anchor" icon="x-edit" tooltip="Manage Connection"
                        command="manageConnection" x-attr:disabled="state.busy || state.testing"></x-button>
                </div>
            </x-datafields>

            <x-notice x-if="state.registrationNote" type="info" x-attr:message="state.registrationNote"></x-notice>

            <x-details label="Advanced">
                <x-datafields columns="1">
                    <x-datafield type="text" label="Label" x-model="state.label" description="Optional human-readable name." x-attr:disabled="state.busy || state.configured"></x-datafield>
                    <x-datafield type="textarea" label="Description" x-model="state.description" description="Optional description of this filesystem registration." x-attr:disabled="state.busy || state.configured"></x-datafield>
                    <x-datafield type="text" label="Reference" readonly x-prop:value="state.reference" description="Reference used to open this filesystem by name."></x-datafield>
                    <x-datafield type="text" label="URL" readonly x-prop:value="state.url" description="Effective URL generated from provider options."></x-datafield>
                </x-datafields>
            </x-details>

            <x-notice x-if="state.testing" type="working" label="Testing filesystem connection"></x-notice>
            <x-notice x-if="state.testResult" label="Connection test" x-attr:type="state.testResult.success ? 'success' : 'error'" x-attr:message="state.testResult.success ? 'Connection successful. Filesystem root is accessible.' : state.testResult.error"></x-notice>

            <x-button slot="footer" label="Test" x-on:click="testConnection" x-attr:disabled="state.busy || state.testing"></x-button>
            <x-button slot="footer" class="cancel" x-attr:label="state.configured ? 'Close' : 'Cancel'" x-on:click="cancel" x-attr:disabled="state.busy"></x-button>
            <x-button x-if="!state.configured" slot="footer" class="submit" label="Save" x-on:click="save" x-attr:disabled="state.busy || state.testing"></x-button>
        </x-form>
    `,

    state: {
        filesystemName: "",
        ready: false,
        busy: false,
        testing: false,
        testResult: null,
        editing: false,
        configured: false,
        registrationNote: "",
        error: "",
        providers: [],
        providerDomain: [],
        name: "",
        label: "",
        description: "",
        provider: "",
        url: "",
        reference: "",
        optionsSchema: null,
        options: {},
        authentication: "none",
        connection: "",
        connectionDomain: [],
        canUnlock: false
    },

    controller({state, filesystems, page, events, dialog, accounts, bus, config, resolver, navigation}) {
        const vault = accounts.vault;
        let alive = true;
        let urlRevision = 0;
        let activeTest = null;

        return {
            async load() {
                // Load provider metadata and initialize either an existing or new definition.
                try {
                    const providers = await filesystems.listProviders();
                    if (!alive) return;

                    state.providers = providers;
                    state.providerDomain = providers.map(provider => ({
                        value: provider.id,
                        label: provider.label ?? provider.id,
                        icon: provider.icon,
                        description: provider.description
                    }));
                    if (!providers.length) throw new Error("No filesystem providers are configured.");

                    if (state.filesystemName) {
                        const definition = await filesystems.getDefinition(state.filesystemName);
                        if (!alive) return;
                        if (!definition) throw new Error(`Filesystem definition not found: ${state.filesystemName}`);

                        state.editing = true;
                        state.configured = definition.source === "configured";
                        state.registrationNote = definition.conflict ? "A stored registration with this name is hidden by the configured definition."
                            : state.configured ? "This definition is managed in application configuration." : "";
                        state.name = definition.name;
                        state.label = definition.label;
                        state.description = definition.description ?? "";
                        await this.selectProvider(definition.provider, definition.options, definition.connection);
                    } else {
                        // Prefer Memory for a new definition when available.
                        const provider = providers.find(value => value.id === "mem") ?? providers[0];
                        await this.selectProvider(provider.id);
                    }

                    this.nameChanged();
                    events.on(bus, "accounts:changed", "refreshConnections");
                    events.on(bus, "accounts:vault-status-changed", "refreshConnections");
                    events.on(bus, "accounts:vault-generation-invalidated", "refreshConnections");
                    events.on(bus, "accounts:resources-changed", event => {
                        if (event.detail.kind === "connection") return this.refreshConnections();
                    });
                    state.ready = true;
                } catch (error) {
                    if (alive) state.error = error?.message || "Unable to load the filesystem editor.";
                }
            },

            mount() {
                // Cancel on the owning Page's close event before stack teardown runs.
                events.on(page.host, "close", event => {
                    if (event.composedPath()[0] === page.host) this.stopTest();
                });
            },

            unload() {
                // Discard the previews and provider form values when the editor closes.
                alive = false;
                this.stopTest();
                state.description = "";
                state.options = {};
                state.url = "";
                state.reference = "";
            },

            async selectProvider(providerId, options = {}, connection = null) {
                // Apply provider defaults and clear authentication when the provider cannot use it.
                this.invalidateTest();
                const provider = state.providers.find(value => value.id === providerId);
                if (!provider) throw new Error(`Filesystem provider not found: ${providerId}`);

                state.provider = provider.id;
                state.optionsSchema = structuredClone(provider.optionsSchema);
                state.options = {...structuredClone(provider.defaults ?? {}), ...structuredClone(options ?? {})};
                state.authentication = provider.authentication;
                state.connection = provider.authentication === "none" || connection === null ? "" : connection;
                await Promise.all([this.refreshUrl(), this.refreshConnections()]);
            },

            async providerChanged({event} = {}) {
                // A new definition may switch provider; reset configuration to that provider's defaults.
                if (!state.ready || state.editing) return;
                try {
                    state.error = "";
                    await this.selectProvider(event ? event.detail.newValue : state.provider, {}, this.connectionReference());
                } catch (error) {
                    urlRevision++;
                    state.url = "";
                    state.error = error?.message || "Unable to select the filesystem provider.";
                }
            },

            nameChanged({event} = {}) {
                // Use the field event value even if its model binding has not run yet.
                const name = event ? event.detail.newValue : state.name;
                state.reference = typeof name === "string" && DEFINITION_NAME_PATTERN.test(name) ? `named:${name}` : "";
            },

            optionsChanged({event}) {
                // Keep a detached JSON representation and omit undefined optional fields.
                this.invalidateTest();
                state.options = JSON.parse(JSON.stringify(event.detail.newValue));
                state.error = "";
                return this.refreshUrl();
            },

            async refreshUrl() {
                // Clear the old preview immediately and publish only the latest valid projection.
                if (!alive) return;
                const revision = ++urlRevision;
                state.url = "";
                try {
                    const url = await filesystems.getUrl(state.provider, JSON.parse(JSON.stringify(state.options)));
                    if (alive && revision === urlRevision) state.url = url;
                } catch {
                    // Incomplete options are expected while editing. Save reports authoritative validation errors.
                }
            },

            connectionChanged() {
                // A result applies only to the Connection reference used for that test.
                this.invalidateTest();
                state.error = "";
            },

            connectionReference() {
                return state.connection === "" ? null : state.connection;
            },

            async refreshConnections() {
                // Account routing remains available without Vault access.
                if (state.authentication === "none") {
                    state.connectionDomain = [];
                    state.canUnlock = false;
                    return;
                }
                const owners = await accounts.list().catch(() => null);
                let unlocked = false, canUnlock = false;
                if (owners?.length) {
                    try {
                        await vault.ready();
                        unlocked = vault.status === "unlocked";
                        canUnlock = ["locked", "uninitialized"].includes(vault.status) && !!vault.options.pageUnlock;
                    } catch { /* Keep Account choices when Vault is unavailable. */ }
                }

                // Read each Account's Connection metadata independently.
                const sortedOwners = [...(owners ?? [])].sort((a, b) => a.name.localeCompare(b.name));
                const inventory = await Promise.all(sortedOwners.map(async owner => ({
                    owner,
                    connections: unlocked ? await accounts.get(owner.id).then(account => account?.connections.list({interactive:false})).catch(() => null) : null
                })));
                if (!alive || state.authentication === "none") return;
                const domain = [];
                for (const {owner, connections} of inventory) {
                    domain.push({value:owner.name, label:owner.name + " — Automatic"});
                    for (const {name, label} of (connections ?? []).sort((a, b) => a.name.localeCompare(b.name))) {
                        const value = owner.name + ":" + name;
                        domain.push({value, label:label && label !== name ? value + " — " + label : value});
                    }
                }
                const selected = this.connectionReference();
                if (selected !== null && !domain.some(item => item.value === selected)) {
                    const {account} = await readConnectionReference(selected, config, resolver);
                    const scope = inventory.find(({owner}) => owner.name === account);
                    const availability = owners && !scope ? "Account missing" : scope?.connections ? "Connection missing" : "metadata unavailable";
                    domain.push({value:selected, label:selected + " — " + availability});
                }
                if (!alive || state.authentication === "none") return;
                state.connectionDomain = domain;
                state.canUnlock = canUnlock;
            },

            async unlockVault() {
                // Open the configured Vault workflow only in response to an explicit action.
                try {
                    await vault.ready();
                    if (!alive) return false;
                    if (vault.status === "unlocked") return true;
                    const href = vault.options.pageUnlock;
                    if (!href) throw new Error("Accounts Vault unlock Page is not configured.");
                    await dialog.open({href, context:{vaultGeneration:vault.generationSignal}});
                    await this.refreshConnections();
                    return alive && vault.status === "unlocked";
                } catch (error) {
                    if (alive) state.error = error?.message || "Unable to unlock Accounts Vault.";
                    return false;
                }
            },

            async manageConnection() {
                // Resolve the owning Account without changing the Filesystem draft.
                if (!alive || state.busy) return;
                state.busy = true;
                state.error = "";
                try {
                    const owners = await accounts.list();
                    const selected = this.connectionReference();
                    const reference = selected === null ? null : await readConnectionReference(selected, config, resolver);
                    const owner = reference ? owners.find(item => item.name === reference.account) : owners.length === 1 ? owners[0] : null;
                    if ((reference && !owner) || !owners.length) {
                        const draft = await dialog.open({href:"page:x-accounts:/pages/preferences/accounts-detail.js",
                            params:{"initial-name":reference?.account ?? ""}, context:{create:true}});
                        if (draft && alive) await accounts.create(draft);
                        return this.refreshConnections();
                    }

                    // Pass immutable IDs to the existing editor, or suggest fields for a new Connection.
                    const domain = owners.map(({id, name, label}) => ({value:id, label:label || name}));
                    const id = owner?.id ?? await dialog.picker({title:"Manage Connection", message:"Account", inputType:"radios", domain, required:true});
                    if (!id || !alive || !await this.unlockVault()) return;
                    const account = await accounts.get(id);
                    if (!account) throw new Error("The selected Account does not exist.");
                    const record = reference?.connection ? await account.connections.getInfo(reference.connection, {interactive:false}) : null;
                    const initialName = reference?.connection ?? state.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
                    const initialRealm = /^https?:/.test(state.url) ? state.url.replace(/\/$/, "") + "/" : "";
                    const params = record ? {"account-id":id, "connection-id":record.id}
                        : {"account-id":id, "initial-name":initialName, "initial-realm":initialRealm};
                    if (!alive) return;
                    await navigation.navigate({href:"page:x-accounts:/pages/preferences/accounts-vault-connection.js",
                        page, open:"stack", waitForClose:true, params});
                    await this.refreshConnections();
                } catch (error) {
                    if (alive) state.error = error?.message || "Unable to open the Connection editor.";
                } finally {
                    if (alive) state.busy = false;
                }
            },

            schemaErrors(ref, label) {
                // Ask the generated schema editor for authoritative field validation.
                const editor = page.host?.querySelector(`x-schema[ref="${ref}"]`);
                if (!editor) return [{label, message: `${label} editor is not available.`}];
                return editor.validate(true).map(error => ({...error, label:error.label || label}));
            },

            configurationErrors() {
                // Validate the generated options and require a selection for providers that need one.
                const errors = this.schemaErrors("optionsEditor", "Options");
                if (state.authentication === "required" && this.connectionReference() === null) {
                    errors.push({label:"Connection", message:"Select a Connection reference."});
                }
                return errors;
            },

            invalidateTest() {
                // Retire results for the previous configuration while its temporary instance is being cleaned up.
                state.testResult = null;
                activeTest?.abort();
            },

            stopTest() {
                // Clear connection test state synchronously when the editor closes.
                this.invalidateTest();
                state.testing = false;
            },

            async testConnection() {
                // Validate the provider fields independently of the registration name.
                if (!alive || !state.ready || state.busy || activeTest) return;
                if (!state.provider || this.configurationErrors().length) {
                    state.testResult = {success: false, error: "Check the provider options and Connection selection before testing."};
                    return;
                }

                // Test detached form values and publish only results for the current configuration.
                activeTest = new AbortController();
                const {signal} = activeTest;
                state.testing = true;
                state.testResult = null;
                try {
                    const options = JSON.parse(JSON.stringify(state.options));
                    const result = await filesystems.test(state.provider, options, this.connectionReference(), {signal});
                    if (alive && !signal.aborted) state.testResult = result;
                    if (alive && !signal.aborted && state.canUnlock && vault.status === "unlocked") {
                        await this.refreshConnections().catch(() => {});
                    }
                } catch {
                    if (alive && !signal.aborted) state.testResult = {success: false, error: "Unable to test the filesystem connection."};
                } finally {
                    activeTest = null;
                    if (alive && state.testing) state.testing = false;
                }
            },

            async save() {
                // Validate the draft before sending it to the Service.
                if (state.configured || state.busy || activeTest) return;

                if (state.editing && !state.filesystemName) return void (state.error = "Filesystem registration identity is missing.");
                const name = state.editing ? state.filesystemName : state.name.trim();
                if (!name) return void (state.error = "Name is required.");
                if (!state.provider) return void (state.error = "Provider is required.");

                const errors = this.configurationErrors();
                if (errors.length) {
                    state.error = errors.map(error => `${error.label || error.path || "Field"}: ${error.message}`).join("; ");
                    return;
                }

                state.busy = true;
                state.error = "";
                try {
                    const definition = {
                        name,
                        label: state.label.trim(),
                        description: state.description.trim(),
                        provider: state.provider,
                        connection: this.connectionReference(),
                        options: JSON.parse(JSON.stringify(state.options))
                    };
                    await filesystems.saveDefinition(definition);
                    if (alive) await page.close();
                } catch (error) {
                    if (alive) state.error = error?.message || "Unable to save the filesystem.";
                } finally {
                    if (alive) state.busy = false;
                }
            },

            async cancel() {
                // Cancel any running test before closing the draft.
                this.stopTest();
                await page.close();
            }
        };
    }
};
