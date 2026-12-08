import {displayDate, identityError, identityHref, ownerLabel} from "../../utils/identity.js";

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
                    <x-listview-column label="Created" width="7em"></x-listview-column>
                    <x-listview-column label="Last used" width="10em"></x-listview-column>
                    <x-listview-column width="5em" style="text-align:right">
                        <x-button class="anchor" icon="x-add" tooltip="Add Identity" command="add" x-attr:disabled="state.busy"></x-button>
                    </x-listview-column>
                </x-listview-head>
                <x-listview-body>
                    <x-listview-item x-for="item in state.items" x-key="id" x-attr:value="item.id" x-attr:path="item.id" x-attr:label="item.name"
                        x-attr:description="item.label != item.name ? item.label : ''" icon="x-profile">
                        <span slot="bottom" x-if="item.summary" x-text="item.summary"></span>
                        <span x-text="item.createdDisplay"></span>
                        <span x-text="item.lastUsedDisplay"></span>
                        <div style="text-align:right">
                            <x-button class="anchor" icon="x-edit" tooltip="Edit" x-attr:data-id="item.id" x-on:click="edit" x-attr:disabled="state.busy"></x-button>
                            <x-button class="anchor" icon="x-close" tooltip="Remove" x-attr:data-id="item.id" x-on:click="remove" x-attr:disabled="state.busy"></x-button>
                        </div>
                    </x-listview-item>
                </x-listview-body>
            </x-listview>
            <x-empty x-if="!state.items.length" icon="x-profile" label="No Identities" message="Add an Identity to represent a person, account, or other principal."></x-empty>
        </x-datafield>
    `,
    state:{
        items:[],
        loading:true,
        loadError:"",
        busy:false,
        error:""
    },

    controller({state, identities, bus, events, dialog, navigation, page}) {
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
                    const items = await identities.list();
                    state.items = items.map(item => ({
                        ...item,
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

            async open(params = {}) {
                try { await navigation.navigate({href:identityHref, page, open:"stack", params}); }
                catch (error) { state.error = identityError(error, "Unable to open the Identity editor."); }
            },

            add() { 
                return this.open(); 
            },

            edit({event}) {
                const id = event.detail?.value ?? event.currentTarget.dataset.id;
                if (!state.busy && state.items.some(item => item.id === id)) return this.open({"identity-id":id});
            },

            async remove({event}) {
                // Capture the exact UUID and revision before confirmation; repeated labels do not identify records.
                const item = state.items.find(row => row.id === event.currentTarget.dataset.id);
                if (!item || state.busy) return;
                const {id, revision} = item;
                const preconditions = {expectedRevision:revision};
                state.busy = true;
                state.error = "";
                try {
                    const confirmed = await dialog.confirm({title:"Remove Identity?", variant:"yesno",
                        message:`Remove '${ownerLabel(item)}'? An Identity that owns Vault resources cannot be removed. Its resources are never deleted automatically.`});
                    if (confirmed !== "yes") return;
                    await identities.remove(id, preconditions);
                    await this.refresh();
                } catch (error) {
                    state.error = identityError(error, "Identity removal could not be confirmed. Refresh before trying again.");
                    if (["identity-conflict", "identity-not-found"].includes(error?.code)) await this.refresh();
                } finally {
                    state.busy = false;
                }
            }
        };
    }
};
