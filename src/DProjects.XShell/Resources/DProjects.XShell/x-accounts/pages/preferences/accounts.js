import {accountError, accountPage, displayDate, manualProvider, openUnlock} from "./shared.js";

export default {
    contract:{description:"Manage independent Account metadata and informational claims."},
    meta:{
        title:"Accounts",
        description:"Manage accounts.",
        classes: ["no-title"]
    },
    template:`
        <x-notice x-if="state.error" type="error" label="Account management" x-attr:message="state.error"></x-notice>

        <x-notice x-elseif="state.loadError" type="error" label="Unable to load Accounts" x-attr:message="state.loadError"></x-notice>

        <x-notice x-if="state.loading" type="working" label="Loading Accounts"></x-notice>

        <x-tabs >
            <x-tab label="Accounts">
                <x-datafield label="Accounts" description="List of all accounts registered in the active profile" class="no-padding" x-if="!state.loading">
                    <x-listview view="details" aria-label="Accounts" x-on:activate="edit" x-if="!state.loadError && !state.loading">
                        <x-listview-head>
                            <x-listview-column label="Account"></x-listview-column>
                            <x-listview-column label="Provider"></x-listview-column>
                            <x-listview-column label="Created" width="7em"></x-listview-column>
                            <x-listview-column label="Last used" width="10em"></x-listview-column>
                            <x-listview-column width="5em" style="text-align:right">
                                <x-button class="anchor" icon="x-add" tooltip="Add Account" command="add" x-attr:disabled="state.busy"></x-button>
                            </x-listview-column>
                        </x-listview-head>
                        <x-listview-body>
                            <x-listview-item x-for="item in state.items" x-key="id" x-attr:value="item.id" x-attr:path="item.id" x-attr:label="item.name"
                                x-attr:description="item.label != item.name ? item.label : ''" x-attr:icon="item.providerIcon">
                                <span slot="bottom" x-if="item.summary" x-text="item.summary"></span>
                                <span x-text="item.providerLabel"></span>
                                <span x-text="item.createdDisplay"></span>
                                <span x-text="item.lastUsedDisplay"></span>
                                <div style="text-align:right">
                                    <x-button class="anchor" icon="x-edit" x-attr:tooltip="item.editable ? 'Manage Account' : 'Inspect Account'" x-attr:data-id="item.id" x-on:click="edit" x-attr:disabled="state.busy"></x-button>
                                    <x-button class="anchor" icon="x-close" tooltip="Remove" x-attr:data-id="item.id" x-on:click="remove" x-attr:disabled="state.busy"></x-button>
                                </div>
                            </x-listview-item>
                        </x-listview-body>
                    </x-listview>
                    <x-empty x-if="!state.items.length" icon="x-profile" label="No Accounts" message="Add an Account to organize metadata and confidential resources.">
                        <x-button label="Add account" command="add" x-attr:disabled="state.busy"></x-button>
                    </x-empty>
                </x-datafield>
            </x-tab>
            <x-tab label="Vault">
                <x-page ref="vault" src="x-accounts:/pages/preferences/accounts-vault.js" layout="embed" ></x-page>
            </x-tab>
        </x-tabs>
    `,
    state:{
        items:[],
        loading:true,
        loadError:"",
        busy:false,
        error:""
    },

    controller({state, accounts, bus, navigation, page, dialog}) {
        const lifetime = new AbortController();
        const signal = AbortSignal.any([lifetime.signal, accounts.generationSignal]);
        let mount;
        let refreshVersion = 0;

        return {
            mount() {
                // Observe metadata only while the Preferences outlet is mounted.
                mount = new AbortController();
                const invalidate = () => {
                    Object.assign(state, {items:[], loading:false, loadError:accountError(accounts.generationSignal.reason, "Accounts storage is unavailable.")});
                };
                if (accounts.generationSignal.aborted) return invalidate();
                accounts.generationSignal.addEventListener("abort", invalidate, {signal:mount.signal});
                const refresh = () => this.refresh();
                bus.addEventListener("accounts:changed", refresh);
                mount.signal.addEventListener("abort", () => bus.removeEventListener("accounts:changed", refresh), {once:true});
                // Allow the Vault Page to mount while Account metadata is loading.
                void this.refresh();
            },

            async refresh() {
                // Replace the inventory with the latest snapshot, including Accounts of missing Providers.
                const mounted = mount.signal;
                if (mounted.aborted) return;
                const version = ++refreshVersion;
                const current = () => !signal.aborted && !mounted.aborted && version === refreshVersion;
                try {
                    const [items, providers] = await Promise.all([accounts.list(), accounts.listProviders()]);
                    if (!current()) return;
                    const available = new Map(providers.map(provider => [provider.id, provider]));
                    state.items = items.map(item => ({
                        ...item,
                        editable:item.provider === manualProvider,
                        providerLabel:item.provider === manualProvider ? "Manual (built-in)"
                            : available.has(item.provider) ? available.get(item.provider).label + " (configured)" : item.provider + " (unavailable)",
                        providerIcon:available.get(item.provider)?.icon ?? "x-profile",
                        createdDisplay:displayDate(item.createdAt),
                        lastUsedDisplay:displayDate(item.lastUsedAt),
                        summary:[item.description, item.issuer && `Issuer: ${item.issuer}`, item.subject && `Subject: ${item.subject}`].filter(Boolean).join(" · ")
                    }));
                    state.loadError = "";
                } catch (error) {
                    if (current()) Object.assign(state, {items:[], loadError:accountError(error, "Unable to read the Account registry.")});
                } finally {
                    if (current()) state.loading = false;
                }
            },

            async add() {
                // Select a configured Provider or use the existing manual editor.
                if (state.busy || signal.aborted) return;
                state.busy = true;
                state.error = "";
                try {
                    const providers = accounts.listProviders();
                    const selected = providers.length > 1 ? await dialog.picker({title:"Add Account", label:"Account Provider",
                        inputType:"radios", domain:providers.map(({id, label, description, icon}) =>
                            ({value:id, label, description, icon:icon ?? "x-profile"})), required:true})
                        : manualProvider;
                    signal.throwIfAborted();
                    const provider = providers.find(({id}) => id === selected);
                    if (!provider) return;
                    if (provider.id === manualProvider) {
                        const draft = await dialog.open({href:accountPage("accounts-detail"), context:{create:true}});
                        signal.throwIfAborted();
                        if (draft) await accounts.create(draft);
                    } else if (provider.page) {
                        await dialog.open({href:provider.page, params:{provider:provider.id}, context:{providerId:provider.id, signal}});
                    } else {
                        await accounts.createWithProvider(provider.id, undefined, {signal});
                    }
                    await this.refresh();
                } catch (error) {
                    if (!signal.aborted) {
                        state.error = accountError(error, "The Account workflow failed.");
                        await this.refresh();
                    }
                } finally {
                    if (!lifetime.signal.aborted) state.busy = false;
                }
            },

            edit({event}) {
                // Navigate by the immutable Account UUID from the current row.
                if (state.busy || signal.aborted) return;
                const id = event.detail?.value ?? event.currentTarget.dataset.id;
                if (!state.items.some(item => item.id === id)) return;
                return navigation.navigate({href:accountPage("accounts-detail"), page, open:"stack", params:{"account-id":id}});
            },

            async remove({event}) {
                // Bind both the confirmation and the mutation to the observed UUID and revision.
                if (state.busy || signal.aborted) return;
                const item = state.items.find(row => row.id === event.currentTarget.dataset.id);
                if (!item) return;
                state.busy = true;
                state.error = "";
                try {
                    const selection = await dialog.open({href:accountPage("accounts-remove"), context:{name:item.name}});
                    signal.throwIfAborted();
                    if (!selection?.confirmed) return;
                    await accounts.vault.ready();
                    signal.throwIfAborted();
                    if (accounts.vault.status === "locked" && !await openUnlock(accounts, dialog, signal)) return;
                    signal.throwIfAborted();
                    await accounts.remove(item.id, {cascade:selection.cascade === true, expectedRevision:item.revision});
                    await this.refresh();
                } catch (error) {
                    // Reconcile against current metadata if the outcome is uncertain.
                    if (!signal.aborted) {
                        state.error = accountError(error, "The Account workflow failed.");
                        await this.refresh();
                    }
                } finally {
                    if (!lifetime.signal.aborted) state.busy = false;
                }
            },

            unmount() {
                // Release the inventory listeners and finalize the embedded Page before the host is discarded.
                mount?.abort();
                return page.host?.querySelector('x-page[ref="vault"]')?.removePage();
            },

            unload() {
                lifetime.abort();
                return this.unmount();
            }
        };
    }
};
