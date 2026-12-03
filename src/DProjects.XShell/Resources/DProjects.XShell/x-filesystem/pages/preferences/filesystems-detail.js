import {DEFINITION_NAME_PATTERN} from "../../utils/path.js";

export default {
    contract: {
        description: "Add or edit one named Filesystem definition.",
        properties: {
            filesystemName: {type: "string", default: "", state: true, query: true}
        }
    },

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
                <x-datafield type="select" label="Provider" required x-model="state.provider" x-prop:domain="state.providerDomain" x-on:change="providerChanged" x-attr:disabled="state.busy || state.editing"></x-datafield>
            </x-datafields>

            <x-schema x-if="state.optionsSchema" ref="optionsEditor" x-prop:schema="state.optionsSchema"
                x-prop:value="state.options" x-on:change="optionsChanged"
                x-attr:disabled="state.busy"></x-schema>

            <x-schema x-if="state.credentialsSchema" ref="credentialsEditor" x-prop:schema="state.credentialsSchema"
                x-prop:value="state.credentials" x-on:change="credentialsChanged"
                x-attr:disabled="state.busy"></x-schema>

            <x-details label="Advanced">
                <x-datafields columns="1">
                    <x-datafield type="text" label="Label" x-model="state.label" description="Optional human-readable name." x-attr:disabled="state.busy"></x-datafield>
                    <x-datafield type="textarea" label="Description" x-model="state.description" description="Optional description of this filesystem registration." x-attr:disabled="state.busy"></x-datafield>
                    <x-datafield type="text" label="Reference" readonly x-prop:value="state.reference" description="Reference used to open this filesystem by name."></x-datafield>
                    <x-datafield type="text" label="URL" readonly x-prop:value="state.url" description="Effective URL generated from provider options."></x-datafield>
                </x-datafields>
            </x-details>

            <x-notice x-if="state.testing" type="working" label="Testing filesystem connection"></x-notice>
            <x-notice x-if="state.testResult" label="Connection test" x-attr:type="state.testResult.success ? 'success' : 'error'" x-attr:message="state.testResult.success ? 'Connection successful. Filesystem root is accessible.' : state.testResult.error"></x-notice>

            <x-button slot="footer" label="Test" x-on:click="testConnection" x-attr:disabled="state.busy || state.testing"></x-button>
            <x-button slot="footer" class="submit" label="Save" x-on:click="save" x-attr:disabled="state.busy || state.testing"></x-button>
            <x-button slot="cancel" class="cancel" label="Cancel" x-on:click="cancel" x-attr:disabled="state.busy"></x-button>
        </x-form>
    `,

    state: {
        filesystemName: "",
        ready: false,
        busy: false,
        testing: false,
        testResult: null,
        editing: false,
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
        credentialsSchema: null,
        options: {},
        credentials: {}
    },

    controller({state, filesystems, page, events}) {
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
                    state.providerDomain = providers.map(provider => ({value: provider.id, label: provider.label}));
                    if (!providers.length) throw new Error("No filesystem providers are configured.");

                    if (state.filesystemName) {
                        const definition = await filesystems.getDefinition(state.filesystemName);
                        if (!alive) return;
                        if (!definition) throw new Error(`Filesystem definition not found: ${state.filesystemName}`);

                        state.editing = true;
                        state.name = definition.name;
                        state.label = definition.label;
                        state.description = definition.description ?? "";
                        this.selectProvider(definition.provider, definition.options, definition.credentials);
                    } else {
                        // Prefer Memory for a new definition when available.
                        const provider = providers.find(value => value.id === "mem") ?? providers[0];
                        this.selectProvider(provider.id);
                    }

                    this.nameChanged();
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
                state.credentials = {};
                state.options = {};
                state.url = "";
                state.reference = "";
            },

            selectProvider(providerId, options = {}, credentials = null) {
                // Apply provider schemas and merge authored values over its configured defaults.
                this.invalidateTest();
                const provider = state.providers.find(value => value.id === providerId);
                if (!provider) throw new Error(`Filesystem provider not found: ${providerId}`);

                state.provider = provider.id;
                state.optionsSchema = structuredClone(provider.optionsSchema);
                state.credentialsSchema = provider.credentialsSchema ? structuredClone(provider.credentialsSchema) : null;
                state.options = {...structuredClone(provider.defaults ?? {}), ...structuredClone(options ?? {})};
                state.credentials = credentials && typeof credentials === "object" ? structuredClone(credentials) : {};
                return this.refreshUrl();
            },

            providerChanged({event} = {}) {
                // A new definition may switch provider; reset configuration to that provider's defaults.
                if (!state.ready || state.editing) return;
                try {
                    state.error = "";
                    return this.selectProvider(event ? event.detail.newValue : state.provider);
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

            credentialsChanged({event}) {
                // Keep sensitive form state detached from the generated editor.
                this.invalidateTest();
                state.credentials = JSON.parse(JSON.stringify(event.detail.newValue));
                state.error = "";
            },

            schemaErrors(ref, label) {
                // Ask the generated schema editor for authoritative field validation.
                const editor = page.host?.querySelector(`x-schema[ref="${ref}"]`);
                if (!editor) return [{label, message: `${label} editor is not available.`}];
                return editor.validate(true).map(error => ({...error, label:error.label || label}));
            },

            configurationErrors() {
                // Validate the same generated editors for both Test and Save.
                const errors = this.schemaErrors("optionsEditor", "Options");
                if (state.credentialsSchema) errors.push(...this.schemaErrors("credentialsEditor", "Credentials"));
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
                    state.testResult = {success: false, error: "Correct the provider options and credentials before testing."};
                    return;
                }

                // Test detached form values and publish only results for the current configuration.
                activeTest = new AbortController();
                const {signal} = activeTest;
                state.testing = true;
                state.testResult = null;
                try {
                    const options = JSON.parse(JSON.stringify(state.options));
                    const credentials = state.credentialsSchema ? JSON.parse(JSON.stringify(state.credentials)) : undefined;
                    const result = await filesystems.test(state.provider, options, credentials, {signal});
                    if (alive && !signal.aborted) state.testResult = result;
                } catch {
                    if (alive && !signal.aborted) state.testResult = {success: false, error: "Unable to test the filesystem connection."};
                } finally {
                    activeTest = null;
                    if (alive && state.testing) state.testing = false;
                }
            },

            async save() {
                // Validate basic identity and both generated schemas before calling the Service.
                if (state.busy || activeTest) return;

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
                        options: JSON.parse(JSON.stringify(state.options))
                    };
                    const credentials = state.credentialsSchema
                        ? JSON.parse(JSON.stringify(state.credentials))
                        : undefined;

                    await filesystems.saveDefinition(definition, credentials);
                    if (alive) {
                        state.credentials = {};
                        await page.close();
                    }
                } catch (error) {
                    if (alive) state.error = error?.message || "Unable to save the filesystem.";
                } finally {
                    if (alive) state.busy = false;
                }
            },

            async cancel() {
                // Clear sensitive state before closing without saving.
                this.stopTest();
                state.credentials = {};
                await page.close();
            }
        };
    }
};
