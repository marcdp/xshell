const claimsSchema = {
    type:"object", required:["claims"], properties:{
        claims:{type:"array", title:"Claims", items:{type:"object", title:"Claim", required:["type", "value"], additionalProperties:false,
            properties:{type:{type:"string", title:"Type"}, value:{type:"string", title:"Value"}}}}
    }
};

export default {
    contract:{
        description:"Create or manage a Vault Identity and its owned Connections.",
        properties:{identityId:{type:"string", default:"", state:true, query:true}}
    },

    meta:{
        title:"Identity", 
        classes: ["stack-size-narrow"]
    },

    template:`
        <x-notice x-if="state.error" type="error" label="Identity editor" x-attr:message="state.error"></x-notice>

        <x-form x-if="state.ready" command="save">
            <x-datafields columns="1">
                <x-datafield type="text" label="Realm" required x-model="state.realm" x-attr:readonly="state.editing" x-attr:disabled="state.busy || state.editing"></x-datafield>
                <x-datafield type="text" label="Issuer" x-model="state.issuer" x-attr:readonly="state.editing" x-attr:disabled="state.busy || state.editing"></x-datafield>
                <x-datafield type="text" label="Subject" required x-model="state.subject" x-attr:readonly="state.editing" x-attr:disabled="state.busy || state.editing"></x-datafield>
            </x-datafields>
            <x-details label="Claims">
                <p>Claims are locally configured information about this subject.</p>
                <x-schema ref="claims" x-prop:schema="state.claimsSchema" x-prop:value="state.claimValues" x-attr:disabled="state.busy"></x-schema>
            </x-details>
            <x-details x-if="state.editing" label="Advanced">
                <x-datafields columns="2">
                    <x-datafield type="text" label="Label" x-model="state.label" x-attr:disabled="state.busy" columns="2"></x-datafield>
                    <x-datafield type="textarea" label="Description" x-model="state.description" x-attr:disabled="state.busy" columns="2"></x-datafield>
                    <x-datafield type="text" label="Created" readonly x-prop:value="state.createdDisplay"></x-datafield>
                    <x-datafield type="text" label="Modified" readonly x-prop:value="state.modifiedDisplay"></x-datafield>
                    <x-datafield type="text" label="Last used" readonly x-prop:value="state.lastUsedDisplay"></x-datafield>
                    <x-datafield type="number" label="Revision" readonly x-prop:value="state.revision"></x-datafield>
                </x-datafields>
            </x-details>
            <x-button slot="footer" class="submit" label="Save" command="submit" x-attr:disabled="state.busy"></x-button>
            <x-button slot="cancel" class="cancel" label="Cancel" command="cancel"></x-button>
        </x-form>
        <x-details x-if="state.ready && state.editing" label="Connections" open>
            <x-notice x-if="state.connectionsError" type="error" label="Unable to load Connections" x-attr:message="state.connectionsError"></x-notice>
            <x-listview x-elseif="state.connections.length" view="details" x-on:activate="editConnection">
                <x-listview-head>
                    <x-listview-column label="Connection"></x-listview-column>
                    <x-listview-column label="Realm"></x-listview-column>
                    <x-listview-column label="Provider"></x-listview-column>
                    <x-listview-column label="Created"></x-listview-column>
                    <x-listview-column label="Last used"></x-listview-column>
                    <x-listview-column label="Actions">
                        <x-button class="anchor" icon="x-add" tooltip="Add Connection" x-on:click="addConnection" x-attr:disabled="state.busy"></x-button>
                    </x-listview-column>
                </x-listview-head>
                <x-listview-body>
                    <x-listview-item x-for="item in state.connections" x-key="id" x-prop:value="item.id" x-attr:path="item.id"
                        x-attr:label="item.name" x-attr:description="item.label" icon="x-link">
                        <span x-text="item.realm"></span>
                        <span x-text="item.authType"></span>
                        <span x-text="item.createdDisplay"></span>
                        <span x-text="item.lastUsedDisplay"></span>
                        <div>
                            <x-button class="anchor" icon="x-edit" tooltip="Edit or test" x-attr:data-id="item.id" x-on:click="editConnection" x-attr:disabled="state.busy"></x-button>
                            <x-button class="anchor" icon="x-close" tooltip="Remove" x-attr:data-id="item.id" x-on:click="removeConnection" x-attr:disabled="state.busy"></x-button>
                        </div>
                    </x-listview-item>
                </x-listview-body>
            </x-listview>
            <x-empty x-elseif="state.connectionsReady" icon="x-link" label="No Connections" message="Add a destination and authentication provider for this Identity.">
                <x-button icon="x-add" label="Add Connection" x-on:click="addConnection" x-attr:disabled="state.busy"></x-button>
            </x-empty>
            <p x-else>Loading Connections…</p>
        </x-details>
        <x-button x-if="!state.ready" label="Close" command="cancel"></x-button>
    `,

    state:{
        ready:false, busy:false, editing:false, error:"", realm:"", issuer:"", subject:"", label:"", description:"",
        claimsSchema, claimValues:{claims:[]}, connections:[], connectionsReady:false, connectionsError:"",
        createdDisplay:"", modifiedDisplay:"", lastUsedDisplay:"", revision:null
    },

    controller({state, page, vault, dialog, bus, events, navigation}) {
        let alive = true;
        let sessionActive = false;
        let owner, original;
        let refresh = 0;
        return {
            async load() {
                // Open only in an unlocked session and retain the saved revision for conditional changes.
                events.on(bus, "vault:status-changed", "onStatusChanged");
                events.on(bus, "vault:changed", "onChanged");
                try {
                    await vault.ready();
                    if (!alive) return;
                    if (vault.status !== "unlocked") return this.invalidate("Unlock the Vault to manage Identities.");
                    sessionActive = true;
                    state.editing = Boolean(state.identityId);
                    if (state.editing) {
                        [owner, original] = await Promise.all([vault.identities.get(state.identityId), vault.identities.getInfo(state.identityId)]);
                        if (!this.canAccess()) return;
                        if (!owner || !original) return this.invalidate("This Identity was removed.");
                        const {realm, issuer, subject, label, description, claims, createdAt, modifiedAt, lastUsedAt, revision} = original;
                        Object.assign(state, {realm, issuer:issuer ?? "", subject, label, description, claimValues:{claims},
                            createdDisplay:new Date(createdAt).toLocaleString(), modifiedDisplay:new Date(modifiedAt).toLocaleString(),
                            lastUsedDisplay:this.formatLastUsed(lastUsedAt), revision});
                    }
                    if (!this.canAccess()) return;
                    state.ready = true;
                    if (owner) await this.refreshConnections();
                } catch (error) {
                    if (alive && sessionActive) this.invalidate(error.message);
                }
            },

            canAccess() {
                return alive && sessionActive && vault.status === "unlocked";
            },

            invalidate(message) {
                // Drop the editor and its metadata when the session or persisted record changes.
                sessionActive = false;
                owner = original = undefined;
                Object.assign(state, {ready:false, busy:false, error:message, realm:"", issuer:"", subject:"", label:"",
                    description:"", claimValues:{claims:[]}, connections:[], connectionsReady:false, connectionsError:"",
                    createdDisplay:"", modifiedDisplay:"", lastUsedDisplay:"", revision:null});
            },

            onStatusChanged() {
                if (alive && (sessionActive || vault.status !== "unlocked")) this.invalidate("The Vault session changed. Reopen the Identity editor.");
            },

            async onChanged({detail} = {}) {
                // Preserve pending local edits while refreshing the independent child list.
                if (!this.canAccess() || !state.editing || !["identity", "connection"].includes(detail?.kind)) return;
                try {
                    if (detail.kind === "identity") {
                        const current = await vault.identities.getInfo(state.identityId);
                        if (!this.canAccess()) return;
                        if (!current) return this.invalidate("This Identity was removed.");
                        if (original && current.revision !== original.revision) return this.invalidate("This Identity changed. Reopen the editor.");
                    }
                    if (detail.kind === "connection" && owner) await this.refreshConnections();
                } catch (error) {
                    if (this.canAccess()) this.invalidate(error.message);
                }
            },

            async refreshConnections() {
                // Keep authenticated Identity metadata editable if its child list is unreadable.
                const current = ++refresh;
                try {
                    const items = await owner.connections.list();
                    if (current !== refresh || !this.canAccess()) return;
                    state.connections = items.map(item => ({...item, createdDisplay:new Date(item.createdAt).toLocaleDateString(),
                        lastUsedDisplay:this.formatLastUsed(item.lastUsedAt)}));
                    state.connectionsReady = true;
                    state.connectionsError = "";
                } catch {
                    if (current !== refresh || !this.canAccess()) return;
                    state.connections = [];
                    state.connectionsReady = false;
                    state.connectionsError = "Connection metadata is unavailable.";
                }
            },

            formatLastUsed(timestamp) {
                return timestamp == null ? "Never" : new Date(timestamp).toLocaleString(undefined, {dateStyle:"short", timeStyle:"short"});
            },

            async save() {
                // Send only editable metadata when updating an existing Identity.
                if (!this.canAccess() || !state.ready || state.busy) return;
                const editor = page.refs.claims;
                if (!editor || editor.validate(true).length) return void (state.error = "Check the Identity claims.");
                const {realm, issuer, subject, label, description} = state;
                const claims = JSON.parse(JSON.stringify(editor.value.claims));
                const metadata = {label, description, claims};
                const snapshot = original;
                state.busy = true;
                state.error = "";
                try {
                    if (snapshot) await vault.identities.update(snapshot.id, metadata, {expectedId:snapshot.id, expectedRevision:snapshot.revision});
                    else await vault.identities.create({realm, issuer:issuer || null, subject, ...metadata});
                    if (alive && vault.status === "unlocked") await this.cancel();
                } catch (error) {
                    if (this.canAccess()) state.error = error.message;
                } finally {
                    if (this.canAccess()) state.busy = false;
                }
            },

            async addConnection() {
                await this.openConnection();
            },

            async editConnection({event}) {
                const id = event.detail?.value ?? event.currentTarget.dataset.id;
                if (state.connections.some(item => item.id === id)) await this.openConnection(id);
            },

            async openConnection(id) {
                // Pass stable UUIDs through stacked navigation.
                if (!this.canAccess() || !owner || state.busy) return;
                const params = {"identity-id":owner.id, ...(id && {"connection-id":id})};
                try { await navigation.navigate({href:"page:x:/pages/preferences/vault-connection.js", page, open:"stack", params}); }
                catch (error) { if (this.canAccess()) state.error = error.message; }
            },

            async removeConnection({event}) {
                // The confirmation applies to the exact record and revision shown in the list.
                if (!this.canAccess() || !owner || state.busy) return;
                const item = state.connections.find(item => item.id === event.currentTarget.dataset.id);
                if (!item) return;
                const {id:expectedId, revision:expectedRevision, name} = item;
                state.busy = true;
                try {
                    if (await dialog.confirm({title:"Remove Connection", message:`Remove Connection '${name}'?`}) === "yes" && this.canAccess()) {
                        await owner.connections.remove(name, {expectedId, expectedRevision});
                    }
                } catch (error) {
                    if (this.canAccess()) state.error = error.message;
                } finally {
                    if (this.canAccess()) state.busy = false;
                }
            },

            async cancel() {
                this.unload();
                await page.close();
            },

            unload() {
                alive = false;
                this.invalidate("");
            }
        };
    }
};
