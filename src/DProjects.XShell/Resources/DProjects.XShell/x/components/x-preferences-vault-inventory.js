export default {
    contract:{
        description:"Presents unlocked Vault resource inventories and emits exact-row management actions.",
        properties:{
            fixed:{type:"boolean", default:false, state:true},
            ownerFilter:{type:"string", default:"all", state:true},
            ownerFilters:{type:"array", default:[], state:true},
            ownerError:{type:"string", default:"", state:true},
            groups:{type:"array", default:[], state:true},
            busy:{type:"boolean", default:false, state:true}
        },
        events:{
            "change-owner":{description:"Request inventory for a different ownership scope."},
            "resource-add":{description:"Request creation in the selected collection."},
            "resource-edit":{description:"Request editing by collection and immutable resource UUID."},
            "resource-remove":{description:"Request removal by collection and immutable resource UUID."},
            "orphans-open":{description:"Request verified orphan administration."}
        },
        examples:[{
            name:"empty-identity-secrets", description:"Show the empty Secrets collection for a fixed owner.",
            template:`<x-preferences-vault-inventory x-prop:fixed="true"
                x-prop:groups="[{key:'secrets',kind:'secret',label:'Secrets',icon:'x-password',phase:'empty',items:[]}]"></x-preferences-vault-inventory>`
        }]
    },
    template: `
        <x-datafields>
            <x-datafield x-if="!state.fixed" label="Owner" type="select" x-model="state.ownerFilter" x-prop:domain="state.ownerFilters" x-on:change="changeOwnerFilter"></x-datafield>
            <x-notice x-if="!state.fixed && state.ownerError" type="warning" label="Unable to load Vault owners" x-attr:message="state.ownerError"></x-notice>
            <x-datafield x-for="group in state.groups" x-key="key" x-attr:label="group.label" class="no-padding">
                <x-button icon="x-add" x-attr:label="'Add ' + group.kind" x-attr:data-key="group.key" x-on:click="addResource"
                    x-attr:disabled="state.busy || group.phase == 'unavailable'"></x-button>
                <x-notice x-if="group.phase == 'loading'" type="working" x-attr:label="'Loading ' + group.label"></x-notice>
                <x-notice x-elseif="group.phase == 'unavailable'" type="info" label="Identity ownership required"
                    message="Connections are available under All owners or a specific Identity."></x-notice>
                <x-notice x-elseif="group.error" type="error" x-attr:label="'Unable to load ' + group.label" x-attr:message="group.error"></x-notice>
                <x-empty x-elseif="group.phase == 'empty'" x-attr:icon="group.icon" x-attr:label="'No ' + group.label"></x-empty>
                <x-listview x-elseif="group.phase == 'loaded'" view="list" x-attr:aria-label="group.label" x-attr:data-key="group.key" x-on:activate="editResource">
                    <x-listview-body>
                        <x-listview-item x-for="item in group.items" x-key="id" x-prop:value="item.id" x-attr:path="item.id" x-attr:label="item.name"
                            x-attr:description="item.summary" x-attr:icon="group.icon">
                            <span slot="bottom" x-text="item.summary"></span>
                            <x-toolbar slot="right">
                                <x-button icon="x-edit" label="Edit" x-attr:data-key="group.key" x-attr:data-id="item.id" x-on:click="editResource" x-attr:disabled="state.busy"></x-button>
                                <x-button icon="x-close" label="Remove" x-attr:data-key="group.key" x-attr:data-id="item.id" x-on:click="removeResource" x-attr:disabled="state.busy"></x-button>
                            </x-toolbar>
                        </x-listview-item>
                    </x-listview-body>
                </x-listview>
            </x-datafield>
            <x-datafield x-if="!state.fixed" label="Orphans" description="Inspect verified resources whose original Identity is absent.">
                <x-button label="Manage verified orphans" x-on:click="openOrphans" x-attr:disabled="state.busy"></x-button>
            </x-datafield>
        </x-datafields>
    `,

    controller({host, state}) {
        return {
            changeOwnerFilter({event}) {
                // Forward the UI selector without allowing sentinels to leave the management layer.
                host.dispatchEvent(new CustomEvent("change-owner", {detail:{newValue:event.detail?.newValue ?? state.ownerFilter}}));
            },

            dispatchRow(type, {event}) {
                // Send only row identifiers, never resource metadata, values, or credentials.
                const {key, id} = event.currentTarget.dataset;
                host.dispatchEvent(new CustomEvent(type, {detail:{key, id:event.detail?.value ?? id}}));
            },

            addResource(args) { this.dispatchRow("resource-add", args); },
            editResource(args) { this.dispatchRow("resource-edit", args); },
            removeResource(args) { this.dispatchRow("resource-remove", args); },
            openOrphans() { host.dispatchEvent(new CustomEvent("orphans-open")); }
        };
    }
};
