const claimsSchema = {
    type: "object",
    properties: {
        claims: {type: "array", title: "Configured claims", items: {
            type: "object", title: "Claim", required: ["type", "value"],
            properties: {type: {type: "string", title: "Type"}, value: {type: "string", title: "Value"}},
            additionalProperties: false
        }}
    }
};

const statuses = {
    unavailable: "The credential or provider is unavailable locally.",
    invalid: "The stored definition is invalid.",
    removing: "Removal is pending."
};

export default {
    contract: {
        description: "Inspect, add, or edit an identity for an exact realm.",
        properties: {identityRealm: {type: "string", default: "", state: true, query: true}}
    },
    meta: {title: "Identity", icon: "x-lock", classes: ["size-narrow"]},

    template: `
        <x-notice x-if="!state.ready && !state.error" type="working" label="Loading identity"></x-notice>
        <x-notice x-if="state.error" type="error" label="Identity" x-attr:message="state.error"></x-notice>
        <x-notice x-if="state.warning" type="warning" x-attr:message="state.warning"></x-notice>
        <x-notice x-if="state.notice" type="success" x-attr:message="state.notice"></x-notice>

        <x-form x-if="state.ready" ref="form">
            <x-datafields columns="1">
                <x-datafield type="text" label="Realm URL" required x-model="state.realm"
                    x-attr:readonly="state.editing" x-attr:disabled="state.busy"></x-datafield>
                <x-datafield x-if="!state.editing" type="select" label="Authentication" required x-model="state.provider"
                    x-prop:domain="state.providerDomain" x-on:change="providerChanged" x-attr:disabled="state.busy"></x-datafield>
                <x-datafield x-else type="text" label="Authentication" x-prop:value="state.providerLabel" readonly></x-datafield>
            </x-datafields>
            <p x-if="state.providerDescription" x-text="state.providerDescription"></p>

            <x-schema ref="claimsEditor" x-prop:schema="state.claimsSchema" x-prop:value="state.claims"
                x-on:change="claimsChanged" x-attr:disabled="state.busy || !state.canSave"></x-schema>
            <p>Claims are local metadata. The remote server decides which permissions to grant.</p>

            <x-datafields x-if="state.modeDomain.length > 1 || state.referenceName" columns="1">
                <x-datafield x-if="state.modeDomain.length > 1" type="select" label="Credentials"
                    x-model="state.mode" x-prop:domain="state.modeDomain" x-on:change="modeChanged" x-attr:disabled="state.busy"></x-datafield>
                <x-datafield x-if="state.referenceName && state.mode == 'keep'" type="text" label="Current Secrets entry"
                    x-prop:value="state.referenceName" readonly></x-datafield>
            </x-datafields>
            <x-schema x-if="state.optionsSchema" ref="optionsEditor" x-prop:schema="state.optionsSchema"
                x-prop:value="state.options" x-on:change="optionsChanged" x-attr:disabled="state.busy"></x-schema>
            <div x-if="state.mode == 'replace' && state.credentialsSchema">
                <x-schema x-for="editor in state.credentialEditors" x-key="revision" ref="credentialsEditor"
                    x-attr:data-revision="editor.revision" x-prop:schema="state.credentialsSchema" x-prop:value="state.credentials"
                    x-on:change="credentialsChanged" x-attr:disabled="state.busy"></x-schema>
            </div>

            <p x-if="!state.editing && state.generatesPublicKey">A key pair is generated when the identity is created.</p>
            <x-datafields x-if="state.publicKey" columns="1">
                <x-datafield type="text" label="Public-key fingerprint" x-prop:value="state.publicKey.fingerprint" readonly></x-datafield>
                <p>Register the public key with each remote server that should accept signatures from this identity.</p>
                <div>
                    <x-button label="Copy public key as PEM" data-format="pem" x-on:click="copyPublicKey"></x-button>
                    <x-button label="Copy public key as JWK" data-format="jwk" x-on:click="copyPublicKey"></x-button>
                </div>
            </x-datafields>

            <x-button x-if="state.canSave" slot="footer" class="submit" label="Save"
                x-on:click="save" x-attr:disabled="state.busy || state.saved"></x-button>
            <x-button slot="cancel" class="cancel" label="Cancel" x-on:click="cancel" x-attr:disabled="state.busy"></x-button>
        </x-form>
    `,

    state: {
        identityRealm: "", realm: "", ready: false, busy: false, saved: false, editing: false, canSave: false,
        error: "", notice: "", warning: "", providers: [], providerDomain: [], provider: "", providerLabel: "", providerDescription: "",
        claimsSchema, claims: {claims: []}, optionsSchema: null, options: {}, credentialsSchema: null, credentials: {},
        credentialEditors: [{revision: 0}], referenceName: "", mode: "", modeDomain: [], publicKey: null, generatesPublicKey: false
    },

    controller({state, principal, page, bus, events}) {
        let alive = true, loadRevision = 0, credentialRevision = 0, definition = null, provider = null, options = {};

        return {
            async load() {
                // Discard sensitive input when the existing vault signals a lock.
                events.on(bus, "secrets:status-changed", event => this.onVaultStatusChanged(event));
                const revision = ++loadRevision;
                const realm = state.identityRealm;
                try {
                    const [providers, stored] = await Promise.all([
                        principal.listProviders({availableOnly: true}), realm ? principal.getDefinition(realm) : null
                    ]);
                    if (!alive || revision !== loadRevision) return;
                    if (realm && !stored) throw new Error("Identity could not be found.");
                    if (!realm && !providers.length) throw new Error("No Identity providers are available.");
                    definition = stored;
                    state.editing = Boolean(stored);
                    state.canSave = stored ? stored.editable : true;
                    state.providers = providers;
                    state.providerDomain = providers.map(item => ({value: item.id, label: item.label}));
                    state.realm = stored?.realm ?? "";
                    state.claims = {claims: stored?.claims ?? []};
                    state.publicKey = stored?.publicKey ?? null;
                    state.warning = statuses[stored?.status] ?? "";
                    if (stored?.cleanupPending) state.warning += (state.warning ? " " : "") + "Cleanup of a replaced credential is pending.";
                    this.selectProvider(stored ? stored.authenticationType : providers[0].id);
                    state.ready = true;
                } catch {
                    if (alive && revision === loadRevision) state.error = "Unable to open the identity editor.";
                }
            },

            unload() {
                alive = false;
                loadRevision++;
                this.clearCredentials();
            },

            selectProvider(id) {
                // Use authored defaults for creation and the provider projection for an existing registration.
                this.clearCredentials();
                provider = state.providers.find(item => item.id === id);
                state.provider = id ?? "";
                state.providerLabel = provider?.label ?? id ?? "Unknown";
                state.providerDescription = provider?.description ?? "";
                state.generatesPublicKey = Boolean(provider?.generatesPublicKey);
                const authored = state.editing ? definition.options : provider?.defaults;
                options = authored ? JSON.parse(JSON.stringify(authored)) : {};
                const reference = provider?.referenceOption;
                state.referenceName = reference ? options[reference] ?? "" : "";
                state.credentialsSchema = state.canSave ? provider?.credentialsSchema ?? null : null;
                state.mode = "";
                state.modeDomain = [];
                if (state.credentialsSchema) {
                    if (state.editing) state.modeDomain.push({value: "keep", label: "Keep current credential"});
                    if (reference) state.modeDomain.push({value: "reference", label: "Reference a Secrets entry"});
                    state.modeDomain.push({value: "replace", label: state.editing ? "Replace credential" : "Supply credential"});
                    state.mode = state.editing ? "keep" : state.referenceName ? "reference" : "replace";
                }
                this.showOptions();
            },

            providerChanged() {
                if (alive && !state.editing && !state.busy) this.selectProvider(state.provider);
            },

            modeChanged() {
                if (!alive || state.busy) return;
                this.clearCredentials();
                const reference = provider?.referenceOption;
                if (reference && state.mode === "keep") {
                    if (state.referenceName) options[reference] = state.referenceName;
                    else delete options[reference];
                }
                this.showOptions();
            },

            showOptions() {
                // The selected credential source controls which non-secret fields the form shows.
                const schema = JSON.parse(JSON.stringify(provider?.optionsSchema ?? {}));
                const reference = provider?.referenceOption;
                const visible = {...options};
                if (reference && state.mode !== "reference") {
                    delete schema.properties?.[reference];
                    delete visible[reference];
                    if (schema.required) schema.required = schema.required.filter(name => name !== reference);
                } else if (reference) {
                    schema.required = [...new Set([...(schema.required ?? []), reference])];
                }
                const editable = state.canSave && (!state.editing || definition.options !== null);
                state.optionsSchema = editable && Object.keys(schema.properties ?? {}).length ? schema : null;
                if (state.editing) {
                    for (const name of Object.keys(schema.properties ?? {})) {
                        if (!Object.hasOwn(visible, name)) visible[name] = undefined;
                    }
                }
                state.options = visible;
            },

            optionsChanged({event}) {
                if (!alive || state.busy) return;
                const value = JSON.parse(JSON.stringify(event.detail.newValue));
                for (const name of Object.keys(state.optionsSchema?.properties ?? {})) {
                    if (Object.hasOwn(value, name)) options[name] = value[name];
                    else delete options[name];
                }
            },

            claimsChanged({event}) {
                if (alive && !state.busy) state.claims = JSON.parse(JSON.stringify(event.detail.newValue));
            },

            credentialsChanged({event}) {
                // Accept changes only from the editor mounted for the current credential input.
                if (!alive || state.busy || state.saved || state.mode !== "replace" ||
                    !event.currentTarget || event.currentTarget !== this.credentialEditor()) return;
                state.credentials = JSON.parse(JSON.stringify(event.detail.newValue));
            },

            credentialEditor() {
                return page.host?.querySelector(`x-schema[ref="credentialsEditor"][data-revision="${credentialRevision}"]`) ?? null;
            },

            clearCredentials() {
                // Invalidate queued changes, clear the rendered value immediately, and remount a blank editor.
                const editor = this.credentialEditor();
                state.credentialEditors = [{revision: ++credentialRevision}];
                state.credentials = {};
                if (editor) editor.value = {};
            },

            onVaultStatusChanged({detail}) {
                if (alive && (detail?.status === "locked" || detail?.status === "uninitialized")) this.clearCredentials();
            },

            schemaValid(ref) {
                const editor = page.host?.querySelector(`x-schema[ref="${ref}"]`);
                return editor?.validate(true).length === 0;
            },

            async save() {
                // Validate rendered editors without forwarding diagnostics that can include credentials.
                if (!alive || state.busy || state.saved || !state.canSave) return;
                const realm = state.realm.trim();
                if (!realm || !state.provider) return void (state.error = "Enter a realm URL and select an authentication provider.");
                if (!this.schemaValid("claimsEditor")) return void (state.error = "Check the configured claims.");
                if (state.optionsSchema && !this.schemaValid("optionsEditor")) return void (state.error = "Check the provider options.");
                const replacing = state.mode === "replace" && Boolean(state.credentialsSchema);
                if (replacing && this.credentialEditor()?.validate(true).length !== 0) return void (state.error = "Check the supplied credentials.");

                // Omit unchanged settings on edit and suppress a configured reference when supplying a credential.
                const input = {realm, authenticationType: state.provider, claims: JSON.parse(JSON.stringify(state.claims.claims))};
                const suppliedOptions = {...options};
                const reference = provider?.referenceOption;
                if (reference && replacing) {
                    delete suppliedOptions[reference];
                    if (!state.editing) suppliedOptions[reference] = undefined;
                }
                if (!state.editing || definition.options !== null && JSON.stringify(suppliedOptions) !== JSON.stringify(definition.options)) {
                    input.options = suppliedOptions;
                }
                const credentials = replacing ? JSON.parse(JSON.stringify(state.credentials)) : undefined;
                state.busy = true;
                state.error = "";
                try {
                    if (state.editing) await principal.updateIdentity(definition.realm, {...input, revision: definition.revision}, credentials);
                    else await principal.addIdentity(input, credentials);
                    if (alive) {
                        this.clearCredentials();
                        state.saved = true;
                        await page.close();
                    }
                } catch (error) {
                    if (alive) {
                        this.clearCredentials();
                        state.error = state.saved ? "Identity saved. Close the editor to continue." :
                            error?.message === "Identity changed since it was opened. Reopen it before saving." ? error.message :
                            "Unable to save the identity. Check the realm, provider settings, and vault access.";
                    }
                } finally {
                    if (alive) state.busy = false;
                }
            },

            async cancel() {
                if (!alive || state.busy) return;
                this.clearCredentials();
                await page.close();
            },

            async copyPublicKey({event}) {
                // Use the browser clipboard while the copy action still has user activation.
                const format = event.currentTarget.dataset.format;
                if (!alive || !state.publicKey || !["pem", "jwk"].includes(format)) return;
                try {
                    await navigator.clipboard.writeText(format === "jwk" ? JSON.stringify(state.publicKey.jwk, null, 2) : state.publicKey.pem);
                    if (alive) state.notice = "Public key copied.";
                } catch {
                    if (alive) state.error = "Unable to copy the public key.";
                }
            }
        };
    }
};
