import {displayDate, identityError, identityHref} from "../../utils/identity.js";

export default {
    contract:{description:"Manage independent Identity metadata and informational claims."},
    meta:{
        title:"Identities", 
        description:"Manage identities."
    },
    template:`
        <x-notice x-if="state.error" type="error" label="Identity management" x-attr:message="state.error"></x-notice>
        <x-notice x-if="state.loading" type="working" label="Loading Identities"></x-notice>

        <x-notice x-elseif="state.loadError" type="error" label="Unable to load Identities" x-attr:message="state.loadError"></x-notice>

        <x-datafield x-if="!state.loading && !state.loadError" label="Identities" class="no-padding">
            <x-listview view="details" aria-label="Identities" x-on:activate="edit">
                <x-listview-head>
                    <x-listview-column label="Identity"></x-listview-column>
                    <x-listview-column label="Provider"></x-listview-column>
                    <x-listview-column label="Created" width="7em"></x-listview-column>
                    <x-listview-column label="Last used" width="10em"></x-listview-column>
                    <x-listview-column width="5em" style="text-align:right">
                        <x-button class="anchor" icon="x-add" tooltip="Add Identity" command="add" x-attr:disabled="state.busy"></x-button>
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
                            <x-button class="anchor" icon="x-edit" x-attr:tooltip="item.providerAvailable ? 'Manage Identity' : 'Inspect Identity'" x-attr:data-id="item.id" x-on:click="edit" x-attr:disabled="state.busy"></x-button>
                            <x-button class="anchor" icon="x-close" tooltip="Remove" x-attr:data-id="item.id" x-on:click="remove" x-attr:disabled="state.busy"></x-button>
                        </div>
                    </x-listview-item>
                </x-listview-body>
            </x-listview>
            <x-empty x-if="!state.items.length" icon="x-profile" label="No Identities" message="Add an Identity to represent a person, account, or other principal.">

                <x-button label="Add identity" command="add" x-attr:disabled="state.busy"></x-button>
            </x-empty>
        </x-datafield>
    `,
    state:{
        items:[],
        loading:true,
        loadError:"",
        busy:false,
        error:""
    },

    controller({state, identities, bus, events, navigation, page, dialog}) {
        return {
            async load() {
                // Refresh the inventory when the registry reports a change.
                events.on(bus, "identities:changed", "refresh");
                await this.refresh();
            },

            async refresh() {
                // Read the current Identity rows from the registry.
                state.loading = true;
                try {
                    const [items, providers] = await Promise.all([identities.list(), identities.listProviders()]);
                    const available = new Map(providers.map(provider => [provider.id, provider]));
                    state.items = items.map(item => ({
                        ...item,
                        providerAvailable:available.has(item.provider),
                        providerLabel:available.get(item.provider)?.label ?? item.provider + " (unavailable)",
                        providerIcon:available.get(item.provider)?.icon ?? "x-profile",
                        createdDisplay:new Date(item.createdAt).toLocaleDateString(),
                        lastUsedDisplay:displayDate(item.lastUsedAt),
                        summary:[item.description, item.issuer && `Issuer: ${item.issuer}`, item.subject && `Subject: ${item.subject}`].filter(Boolean).join(" · ")
                    }));
                    state.loadError = "";
                } catch (error) {
                    state.items = [];
                    state.loadError = identityError(error, "Unable to read the Identity registry.");
                } finally {
                    state.loading = false;
                }
            },

            async runWorkflow(workflow) {
                if (state.busy) return;
                state.busy = true;
                state.error = "";
                try { if (await workflow()) await this.refresh(); }
                catch (error) { state.error = identityError(error, "The Identity workflow failed."); }
                finally { state.busy = false; }
            },

            add() {
                return this.runWorkflow(async () => {
                    // Display every available provider through the standard selection dialog.
                    const providers = await identities.listProviders();
                    if (!providers.length) throw new Error("No Identity Providers are available.");
                    const domain = providers.map(({id, ...metadata}) => ({value:id, ...metadata}));
                    const provider = await dialog.picker({title:"Add Identity", message:"Identity Provider", inputType:"radios", domain, required:true});
                    return provider ? identities.createWithProvider(provider) : undefined;
                });
            },

            edit({event}) {
                const id = event.detail?.value ?? event.currentTarget.dataset.id;
                const item = state.items.find(item => item.id === id);
                if (!item) return;
                return this.runWorkflow(async () => {
                    if (item.providerAvailable) await identities.manage(id);
                    else await navigation.navigate({href:identityHref, page, open:"stack", nav:{title:"Inspect Identity"}, params:{"identity-id":id}});
                    return true;
                });
            },

            async remove({event}) {
                // Capture the exact UUID and revision before confirmation; repeated labels do not identify records.
                const item = state.items.find(row => row.id === event.currentTarget.dataset.id);
                if (!item || state.busy) return;
                const {id, revision} = item;
                state.busy = true;
                state.error = "";
                try {
                    const selection = await dialog.open({href:"page:x:/pages/preferences/identities-remove.js", context:{name:item.name}});
                    if (!selection?.confirmed) return;
                    await identities.remove(id, {cascade:selection.cascade === true, expectedRevision:revision});
                    await this.refresh();
                } catch (error) {
                    state.error = identityError(error, "Identity removal could not be confirmed. Refresh before trying again.");
                    if (["identity-conflict", "identity-not-found", "identity-removal-partial"].includes(error?.code)) await this.refresh();
                } finally {
                    state.busy = false;
                }
            }
        };
    }
};
