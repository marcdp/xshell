import {editorOwnerState, vaultEditorScope} from "../../utils/vault/vault-editor-scope.js";

export default {
    contract: {
        description:"Create or edit a Vault Connection without retrieving its saved provider configuration.",
        properties:{
            identityId:{type:"string", default:null, state:true, query:true, description:"Immutable UUID of the selected record or owner."},
            ownerMode:{type:"string", default:"select", state:true, query:true, enum:["select", "fixed", "unassociated"],
                description:"Creation scope: selectable, fixed to an Identity, or fixed to Unassociated."},
            connectionId:{type:"string", default:null, state:true, query:true, description:"Immutable UUID of the selected record or owner."}
        }
    },

    meta:{title:"Connection", icon:"x-link", classes:["size-narrow"]},

    template: `
        <x-notice x-if="state.error" type="error" label="Connection editor" x-attr:message="state.error"></x-notice>
        <x-notice x-if="state.busy" type="working" label="Working"></x-notice>
        <x-form x-if="state.ready" command="save">
            <x-datafields>
                <x-datafield x-if="state.selectableOwner" type="select" label="Owner" required x-model="state.ownerSelection"
                    x-prop:domain="state.ownerDomain" x-on:change="ownerChanged" x-attr:disabled="state.busy"></x-datafield>
                <x-datafield x-else type="text" label="Owner" readonly x-prop:value="state.ownerDisplay"></x-datafield>
                <x-notice x-if="state.ownerProblem" type="warning" label="Identity ownership" x-attr:message="state.ownerProblem"></x-notice>
                <x-button x-if="state.selectableOwner" label="Manage Identities" command="manageOwners" x-attr:disabled="state.busy"></x-button>
            </x-datafields>
            <x-datafields columns="1">
                <x-datafield x-if="!state.editing" type="slug" label="ID" required autofocus x-model="state.name" x-attr:disabled="state.busy || state.testing || state.editing"></x-datafield>
                <x-datafield x-if="state.editing" type="text" label="ID" disabled x-prop:value="state.name"></x-datafield>
                <x-datafield x-if="!state.editing" type="select" label="Provider" placeholder="Select a provider" required
                    x-prop:domain="state.providerDomain" x-model="state.type" x-on:change="providerChanged"
                    x-attr:disabled="state.busy || state.testing || state.editing"></x-datafield>
                <x-datafield x-if="state.editing" type="text" label="Provider" disabled x-prop:value="state.providerLabel"></x-datafield>
                <x-datafield type="url" label="Realm URL" required x-model="state.realm" x-on:change="resetTest" x-attr:readonly="state.editing" x-attr:disabled="state.busy || state.testing || state.editing"></x-datafield>
                <x-datafield x-if="state.editing" type="select" label="Provider configuration" x-prop:domain="state.configModes" x-model="state.configMode" x-on:change="configModeChanged" x-attr:disabled="state.busy || state.testing "></x-datafield>
            </x-datafields>
            <x-schema x-for="editor in state.editors" x-key="revision" ref="configuration" x-attr:data-revision="editor.revision"
                x-prop:schema="editor.schema" x-on:change="resetTest" x-attr:disabled="state.busy || state.testing"></x-schema>
            <x-details label="Advanced">
                <x-datafields columns="1">
                    <x-datafield type="text" label="Label" description="Optional friendly display name" x-model="state.label" x-attr:disabled="state.busy || state.testing"></x-datafield>
                    <x-datafield type="textarea" label="Description" x-model="state.description" x-attr:disabled="state.busy || state.testing"></x-datafield>
                </x-datafields>
                <x-datafields columns="2" x-if="state.editing">
                    <x-datafield type="text" label="Created" readonly x-prop:value="state.createdDisplay"></x-datafield>
                    <x-datafield type="text" label="Modified" readonly x-prop:value="state.modifiedDisplay"></x-datafield>
                    <x-datafield type="text" label="Last used" readonly x-prop:value="state.lastUsedDisplay"></x-datafield>
                    <x-datafield type="number" label="Revision" readonly x-prop:value="state.revision"></x-datafield>
                </x-datafields>
                <section aria-label="Test connection">
                    <x-datafields columns="1">
                        <x-datafield type="text" label="Test URL" x-model="state.testUrl"
                            x-on:change="resetTest" x-on:keydown.enter="keepTestUrlEditing" x-attr:disabled="state.busy || state.testing"></x-datafield>
                    </x-datafields>
                    <p x-if="state.fallbackTestUrl">Testing the realm URL <code x-text="state.fallbackTestUrl"></code></p>
                    <p>Use a read-only endpoint in this realm that requires authentication to check credentials.</p>
                    <x-button label="Test connection" x-on:click="testConnection" x-attr:disabled="state.busy || state.testing || !state.type || !state.ownerReady"></x-button>
                    <x-notice x-if="state.testing" type="working" label="Testing connection"></x-notice>
                    <x-notice x-if="state.testResult" x-attr:type="state.testResult.type" x-attr:message="state.testResult.message"></x-notice>
                </section>
            </x-details>
            <x-button slot="footer" class="submit" label="Save" command="submit" x-attr:disabled="state.busy || state.testing || !state.type || !state.ownerReady"></x-button>
            <x-button slot="cancel" class="cancel" label="Cancel" command="cancel"></x-button>
        </x-form>
        <x-button x-if="!state.ready" class="cancel" label="Cancel" command="cancel"></x-button>
    `,

    state: {
        ...editorOwnerState,
        ready:false, busy:false, editing:false, error:"", name:"", label:"", description:"", realm:"", type:"",
        createdDisplay:"", modifiedDisplay:"", lastUsedDisplay:"", revision:null,
        providerDomain:[], providerLabel:"", configMode:"keep", editors:[], testUrl:"", fallbackTestUrl:"", testing:false, testResult:null,
        configModes:[{value:"keep", label:"Keep current configuration"}, {value:"replace", label:"Replace entire configuration"}]
    },

    controller({state, page, vault, identities, bus, events, config, loader, navigation}) {
        let alive = true;
        let closing = false;
        let invalid = false;
        let sessionActive = false;
        let original;
        const {connections} = vault;
        const scope = vaultEditorScope({state, page, vault, identities, bus, events, navigation,
            collection:"connections", resourceId:state.connectionId ?? null, ownerRequired:true});
        let providers = [];
        let editorRevision = 0;
        let refreshRevision = 0;
        let recordCheck;
        let testController;
        let normalizeRealm;

        return {
            async load() {
                // Load declarative metadata from the service, never a provider implementation or stored credentials.
                state.editing = scope.editing;
                if (!scope.start(() => this.invalidateGeneration())) return;
                events.on(bus, "vault:status-changed", event => this.onStatusChanged(event));
                events.on(bus, "vault:changed", event => this.onChanged(event));
                events.on(bus, "identities:changed", "onIdentityChanged");
                events.on(state, ["change:realm", "change:testUrl"], () => { this.resetTest(); this.refreshFallbackTestUrl(); });
                try {
                    await vault.ready();
                    if (!alive || closing || invalid) return;
                    if (vault.status !== "unlocked") return this.onStatusChanged();
                    sessionActive = true;
                    await scope.load();
                    if (!this.canAccessVault()) return;
                    const [available, info, normalize] = await Promise.all([
                        connections.listProviders(), scope.readRecord(),
                        loader.load(`esm:${config.xshell.assets.path}/services/vault/connections/realm.js`).catch(() => undefined)
                    ]);
                    if (!this.canAccessVault()) return;
                    providers = available;
                    normalizeRealm = normalize;
                    state.providerDomain = available.map(({id, label}) => ({value:id, label}));
                    original = info;
                    if (info) {
                        const {name, label, description, realm, authType, createdAt, modifiedAt, lastUsedAt, revision} = info;
                        Object.assign(state, {name, label, description, realm, type:authType, revision,
                            createdDisplay:new Date(createdAt).toLocaleString(), modifiedDisplay:new Date(modifiedAt).toLocaleString(),
                            lastUsedDisplay:lastUsedAt == null ? "Never" : new Date(lastUsedAt).toLocaleString(),
                            providerLabel:providers.find(provider => provider.id === authType)?.label ?? authType});
                    }
                    this.refreshFallbackTestUrl();
                    state.ready = true;
                } catch (error) {
                    if (alive && !closing && !invalid) state.error = error?.message || "Unable to load the Connection editor.";
                }
            },

            canAccessVault() {
                return alive && !closing && !invalid && sessionActive && scope.valid();
            },

            ownerChanged({event}) {
                if (scope.select(event.detail?.newValue ?? state.ownerSelection)) this.resetTest();
            },

            async manageOwners() {
                try { await scope.manageOwners(); }
                catch (error) { if (this.canAccessVault()) state.error = error?.message || "Unable to open Identities."; }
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
                if (!this.canAccessVault() || state.editing || state.busy) return;
                this.resetTest();
                this.showEditor();
            },

            configModeChanged() {
                if (!this.canAccessVault() || !state.editing || state.busy) return;
                this.resetTest();
                this.showEditor();
            },

            resetTest() {
                testController?.abort();
                state.testResult = null;
            },

            refreshFallbackTestUrl() {
                // Preview the normalized address. The worker applies the selected provider's transport policy when testing.
                let fallback = "";
                if (normalizeRealm && state.realm && !state.testUrl.trim()) {
                    try { fallback = normalizeRealm(state.realm); }
                    catch { /* Wait for a valid realm before showing a preview. */ }
                }
                state.fallbackTestUrl = fallback;
            },

            keepTestUrlEditing({event}) {
                // The Test URL belongs to the test action, not the surrounding form's Enter-to-save shortcut.
                event.preventDefault();
                event.stopPropagation();
            },

            async testConnection() {
                // Use the saved record's snapshot or validate the current generated credential fields.
                if (!this.canAccessVault() || !state.ready || state.busy || state.testing) return;
                state.testResult = null;
                const url = state.testUrl.trim();
                const endpoint = url || (original?.realm ?? state.realm);
                const options = url ? {url} : {};
                if (original && state.configMode === "keep") {
                    Object.assign(options, {name:original.name, expectedId:original.id, expectedRevision:original.revision});
                } else {
                    const editor = this.editor();
                    if (editor?.validate(true).length !== 0) {
                        state.testResult = {type:"error", message:"Check the provider configuration."};
                        return;
                    }
                    Object.assign(options, {authType:state.type, realm:state.realm, authInfo:JSON.parse(JSON.stringify(editor.value))});
                }

                // Keep the form intact and suppress late results after cancellation or an external change.
                const controller = testController = new AbortController();
                state.testing = true;
                let result;
                try {
                    const owner = await scope.ownerOptions();
                    if (!owner || controller.signal.aborted || !this.canAccessVault()) return;
                    const pending = connections.test({...options, ...owner}, {signal:controller.signal});
                    delete options.authInfo;
                    result = this.testStatus(await pending);
                } catch (error) {
                    result = {type:"error", message:this.testError(error, endpoint)};
                } finally {
                    delete options.authInfo;
                    while (recordCheck && !controller.signal.aborted) await recordCheck.catch(() => {});
                    if (this.canAccessVault() && !controller.signal.aborted) state.testResult = result;
                    testController = undefined;
                    if (alive && !closing) state.testing = false;
                }
            },

            testStatus({status, duration}) {
                const messages = {401:"Authentication rejected", 403:"Access forbidden", 404:"Test endpoint not found"};
                const success = status >= 200 && status < 300;
                const label = success ? "Test request succeeded" : messages[status] ??
                    (status >= 500 ? "Remote server error" : status >= 400 ? "Request rejected by the server" : "Unexpected HTTP response");
                return {type:success ? "success" : "warning", message:`${label} — HTTP ${status} — ${duration} ms`};
            },

            testError(error, endpoint) {
                // Show only known local diagnostics. A failed request never gates saving.
                const message = error?.message;
                if (/^This browser does not support the required Web Crypto operation for ML-DSA-(44|65|87)\.$/u.test(message)) return message;
                switch (message) {
                    case "Connection test timed out.": return "Connection test timed out.";
                    case "Check the provider configuration.":
                    case "Connection configuration cannot be validated or is damaged.": return "Check the provider configuration.";
                    case "Test URL must be within the Connection's realm.": return "Test URL must be within the Connection's realm.";
                    case "This Connection provider requires an HTTPS realm.": return "This Connection provider requires an HTTPS realm.";
                    case "This Connection changed. Reload it before continuing.": return "This Connection changed. Reopen the editor to continue.";
                    case "No Digest challenge is visible. Check the endpoint and expose WWW-Authenticate in the server's CORS response.":
                    case "The server returned a malformed WWW-Authenticate challenge.":
                    case "The server did not offer a supported HTTP Digest challenge (SHA-256 with qop=auth).":
                    case "HTTP Digest requires an HTTP 401 challenge from the endpoint.":
                    case "HTTP Digest supports only bodyless GET and HEAD requests.":
                    case "The HTTP Digest nonce state is invalid.":
                    case "The HTTP Digest nonce count is exhausted.":
                    case "The Vault session has reached its HTTP Digest nonce limit.":
                        return message;
                    default: {
                        // Keep unknown failures private and point to the browser policy that can prevent a test.
                        const origin = globalThis.location?.origin;
                        if (origin && URL.canParse(endpoint) && new URL(endpoint).origin !== origin) {
                            return `The browser could not complete the test. Check that the URL responds directly, that CORS permits ${origin} and the authentication headers, and that it exposes WWW-Authenticate if the server sends a challenge.`;
                        }
                        return "The browser could not complete the test. Check that the URL responds to GET without a redirect and requires authentication.";
                    }
                }
            },

            invalidate(message) {
                // Fail closed on a different session or a stale record; discard all input.
                invalid = true;
                scope.clear();
                this.resetTest();
                this.clearEditor();
                original = undefined;
                Object.assign(state, {ready:false, busy:false, error:message, name:"", label:"", description:"", realm:"",
                    type:"", providerLabel:"", configMode:"keep", testUrl:"", fallbackTestUrl:"", testing:false,
                    createdDisplay:"", modifiedDisplay:"", lastUsedDisplay:"", revision:null});
            },

            onStatusChanged(event) {
                if (!alive || closing || invalid) return;
                const status = event?.detail?.status ?? vault.status;
                if (status !== "unlocked" || sessionActive) this.invalidate("The Vault session changed. Reopen the Connection editor.");
            },

            invalidateGeneration() {
                // A reset invalidates the Connection and any in-flight draft test.
                if (alive && !closing && !invalid) this.invalidate("The Vault storage session ended. Reopen the editor.");
            },

            async onIdentityChanged() {
                // Refresh the public owner domain without replacing an unsaved provider draft.
                await scope.refreshOwners();
                if (!this.canAccessVault() || state.ownerReady) return;
                this.resetTest();
                if (!state.selectableOwner) this.invalidate("Unable to verify the owning Identity. It may have been removed.");
            },

            async onChanged({detail} = {}) {
                // Ignore unrelated changes and stale refreshes, but invalidate an externally modified record.
                if (detail?.kind !== "connection" || !original || !this.canAccessVault() || state.busy) return;
                const revision = ++refreshRevision;
                const snapshot = original;
                try {
                    const verifying = recordCheck = connections.getInfo(snapshot.name, {identityId:snapshot.identityId});
                    let current;
                    try { current = await verifying; }
                    finally { if (recordCheck === verifying) recordCheck = undefined; }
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
                if (!this.canAccessVault() || !state.ready || state.busy || state.testing) return;
                const {name, label, description, realm, type, configMode} = state;
                const snapshot = original;
                if (!snapshot && (!name.trim() || !realm || !type)) return void (state.error = "Enter a name and realm URL and select a provider.");
                const replacing = !snapshot || configMode === "replace";
                const editor = replacing ? this.editor() : null;
                if (replacing && editor?.validate(true).length !== 0) return void (state.error = "Check the provider configuration.");
                const options = {label, description};
                if (editor) options.authInfo = JSON.parse(JSON.stringify(editor.value));
                state.busy = true;
                state.error = "";
                refreshRevision++;
                this.clearEditor();
                try {
                    const owner = await scope.ownerOptions();
                    if (!owner || !this.canAccessVault()) return;
                    if (!snapshot) await connections.create(name, {...options, ...owner, realm, authType:type});
                    else {
                        // Save edits to the original record and require its observed revision.
                        if (label === snapshot.label) delete options.label;
                        if (description === snapshot.description) delete options.description;
                        if (Object.keys(options).length) {
                            await connections.update(snapshot.name, options, scope.preconditions(snapshot, owner));
                        }
                    }
                    if (this.canAccessVault()) await this.cancel();
                } catch (error) {
                    if (error?.code === "identity-not-found") return this.invalidate("The owning Identity was removed.");
                    if (this.canAccessVault()) {
                        state.error = error?.message || "Unable to save the Connection.";
                        this.showEditor();
                    }
                } finally {
                    delete options.authInfo;
                    if (alive && !closing && !invalid) state.busy = false;
                }
            },

            async cancel() {
                // Clear on cancel and after successful persistence, before leaving the stack Page.
                if (!alive || closing) return;
                closing = true;
                scope.clear();
                this.resetTest();
                this.clearEditor();
                original = undefined;
                await page.close();
            },

            unload() {
                alive = false;
                scope.clear();
                this.resetTest();
                this.clearEditor();
                original = undefined;
            }
        };
    }
};
