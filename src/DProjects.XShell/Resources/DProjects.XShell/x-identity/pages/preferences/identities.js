const statuses = {available: "Available locally", registered: "Registered", unavailable: "Unavailable", invalid: "Invalid definition", removing: "Removal pending"};

export default {
    contract: {description: "Manage realm-scoped identity registrations."},
    meta: {title: "Identities", description: "Manage local credentials and realm scopes.", icon: "x-lock"},

    template: `
        <x-notice x-if="!state.ready" type="working" label="Loading identities"></x-notice>
        <x-notice x-if="state.error" type="error" label="Identities" x-attr:message="state.error"></x-notice>
        <x-datafields x-if="state.ready">
            <x-datafield label="Identities" class="no-padding">
                <x-listview view="details" x-on:activate="edit">
                    <x-listview-head>
                        <x-listview-column label="Realm"></x-listview-column>
                        <x-listview-column label="Authentication" width="13em"></x-listview-column>
                        <x-listview-column label="Local status" width="14em"></x-listview-column>
                        <x-listview-column label="Actions" width="5em" style="text-align:right">
                            <x-button class="anchor" icon="x-add" tooltip="Add identity" command="add" x-attr:disabled="state.busy"></x-button>
                        </x-listview-column>
                    </x-listview-head>
                    <x-listview-body>
                        <x-listview-item x-for="item in state.items" x-key="realm" x-prop:value="item.realm" x-attr:label="item.realm">
                            <span x-text="item.provider"></span>
                            <span x-text="item.localStatus"></span>
                            <div style="text-align:right">
                                <x-button class="anchor" icon="x-edit" tooltip="Edit" x-attr:data-realm="item.realm"
                                    x-on:click="edit" x-attr:disabled="state.busy"></x-button>
                                <x-button class="anchor" icon="x-close" tooltip="Remove" x-attr:data-realm="item.realm"
                                    x-on:click="remove" x-attr:disabled="state.busy"></x-button>
                            </div>
                        </x-listview-item>
                    </x-listview-body>
                </x-listview>
                <x-empty x-if="!state.error && state.items.length == 0" icon="x-lock" label="No identities"
                    message="Add an identity for a URL realm.">
                    <x-button slot="actions" label="Add identity" icon="x-add" command="add"></x-button>
                </x-empty>
            </x-datafield>
        </x-datafields>
    `,

    state: {ready: false, busy: false, error: "", items: []},

    controller({state, principal, dialog, bus, events, navigation, page}) {
        let alive = true, refreshRevision = 0;

        return {
            async load() {
                // Subscribe before loading so concurrent changes can refresh the list.
                events.on(bus, "identity:definitions-changed", "onDefinitionsChanged");
                await this.refresh();
            },

            unload() { alive = false; },

            async refresh() {
                // Keep the latest list response, even if an earlier read finishes after a mutation.
                const revision = ++refreshRevision;
                try {
                    const [definitions, providers] = await Promise.all([principal.listDefinitions(), principal.listProviders({availableOnly: true})]);
                    if (!alive || revision !== refreshRevision) return;
                    const labels = new Map(providers.map(provider => [provider.id, provider.label]));
                    state.items = definitions.map(item => ({...item, provider: labels.get(item.authenticationType) ?? item.authenticationType ?? "Unknown",
                        localStatus: item.status !== "removing" && item.cleanupPending ? `${statuses[item.status]} (cleanup pending)` : statuses[item.status]}));
                    state.error = "";
                } catch {
                    if (alive && revision === refreshRevision) state.error = "Unable to load identities.";
                } finally {
                    if (alive && revision === refreshRevision) state.ready = true;
                }
            },

            async onDefinitionsChanged() { await this.refresh(); },

            async add() { await this.openEditor(); },

            async edit({event}) {
                const realm = event.detail?.value ?? event.currentTarget.dataset.realm;
                if (realm) await this.openEditor(realm);
            },

            async openEditor(realm) {
                // Pass only the normalized realm to the stacked editor.
                if (!alive || state.busy) return;
                try {
                    await navigation.navigate({href: "page:x-identity:/pages/preferences/identities-detail.js", page, open: "stack",
                        params: realm ? {"identity-realm": realm} : {}});
                } catch {
                    if (alive) state.error = "Unable to open the identity editor.";
                }
            },

            async remove({event}) {
                // Confirm against the exact realm and explain the local scope of key removal.
                const item = state.items.find(value => value.realm === event.currentTarget.dataset.realm);
                if (!alive || state.busy || !item) return;
                const {realm, authenticationType, revision} = item;
                const expected = {id: revision.id, revision: revision.revision};
                state.busy = true;
                state.error = "";
                try {
                    let message = `Remove the identity for '${realm}'?`;
                    if (authenticationType === "httpSignature") {
                        message += " This deletes the local private key. Revoke the enrolled public key separately on each remote server.";
                    }
                    if (await dialog.confirm({title: "Remove identity", message}) !== "yes" || !alive) return;
                    if (!await principal.removeIdentity(realm, {revision: expected})) await this.refresh();
                } catch (error) {
                    if (alive) {
                        await this.refresh();
                        if (alive) state.error = error?.code === "IDENTITY_REMOVAL_CONFLICT" ? error.message : "Identity removal could not be completed.";
                    }
                } finally {
                    if (alive) state.busy = false;
                }
            }
        };
    }
};
