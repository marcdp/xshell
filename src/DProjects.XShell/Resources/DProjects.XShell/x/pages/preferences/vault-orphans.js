import {displayDate} from "../../utils/identity.js";

const kinds = {secrets:"Secret", keys:"Key", certificates:"Certificate", connections:"Connection"};

export default {
    contract:{description:"Inspect and remove individual Vault resources with verified missing owners."},
    meta:{title:"Verified Vault orphans", icon:"x-key"},
    style:`
        x-listview {overflow-x:auto;}
        x-listview-head, x-listview-body {min-width:53em;}
    `,
    template:`
        <x-notice type="info" label="Verified missing ownership"
            message="These resources have authenticated ownership, but their original Identity UUIDs are absent from the registry."></x-notice>
        <x-notice x-if="state.error" type="error" label="Verified orphans" x-attr:message="state.error"></x-notice>
        <x-notice x-if="state.loading" type="working" label="Checking for verified orphans"></x-notice>
        <x-datafield label="Verified orphans" class="no-padding">
            <x-listview view="details" aria-label="Verified Vault orphans">
                <x-listview-head>
                    <x-listview-column label="Resource"></x-listview-column>
                    <x-listview-column label="Collection" width="8em"></x-listview-column>
                    <x-listview-column label="Original Identity UUID" width="20em"></x-listview-column>
                    <x-listview-column label="Last used" width="10em"></x-listview-column>
                    <x-listview-column width="4em" style="text-align:right">
                        <x-button label="Refresh" class="anchor" command="refresh" x-attr:disabled="state.busy || state.loading"></x-button>
                    </x-listview-column>
                </x-listview-head>
                <x-listview-body>
                    <x-listview-item x-for="item in state.items" x-key="rowId" x-attr:path="item.rowId" x-attr:label="item.name"
                        x-attr:description="item.label" icon="x-key">
                        <span x-text="item.kind"></span>
                        <span x-text="item.identityId"></span>
                        <span x-text="item.lastUsed"></span>
                        <div style="text-align:right">
                            <x-button class="anchor" icon="x-close" tooltip="Remove" x-on:click="remove" x-attr:data-id="item.rowId"
                                x-attr:disabled="state.busy"></x-button>
                        </div>
                    </x-listview-item>
                </x-listview-body>
            </x-listview>
            <x-empty class="plain" x-if="!state.loading && !state.error && !state.items.length" label="No verified orphans" icon="x-key"></x-empty>
        </x-datafield>
    `,
    state:{items:[], loading:true, busy:false, error:""},

    controller({state, vault, dialog}) {
        return {
            load() { return this.refresh(); },

            async refresh() {
                // Use the authoritative orphan inventory.
                state.loading = true;
                state.error = "";
                try {
                    const items = await vault.orphans.list();
                    state.items = items.map(({collection, id, identityId, revision, name, label, lastUsedAt}) => ({
                        rowId:collection + ":" + id, collection, id, identityId, revision, name, label:label === name ? "" : label,
                        kind:kinds[collection], lastUsed:displayDate(lastUsedAt)
                    }));
                } catch (error) {
                    state.items = [];
                    state.error = error?.message || "Unable to verify orphan records.";
                } finally {
                    state.loading = false;
                }
            },

            async remove({event}) {
                // Confirm individual removal and supply the Service's required revision.
                const item = state.items.find(row => row.rowId === event.currentTarget.dataset.id);
                if (!item || state.busy) return;
                const {collection, id, identityId, revision, name, kind} = item;
                state.busy = true;
                state.error = "";
                try {
                    const result = await dialog.confirm({title:"Remove verified orphan?", variant:"yesno",
                        message:"Permanently remove " + kind + " '" + name + "' from local Vault storage?"});
                    if (result !== "yes") return;
                    await vault.orphans.remove({collection, id, identityId, expectedRevision:revision});
                    await this.refresh();
                } catch (error) {
                    state.error = error?.message || "Unable to remove the orphan.";
                } finally {
                    state.busy = false;
                }
            }
        };
    }
};
