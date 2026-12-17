export default {
    contract:{
        properties:{name:{type:"string", default:"", state:true, context:true}}
    },
    meta:{title:"Remove Account?", classes:["size-small"]},
    state:{cascade:false},
    template:`
        <x-form command="remove">
            <p x-if="!state.cascade">Remove the Account "<span x-text="state.name"></span>"?</p>
            <p x-else>Remove the Account "<span x-text="state.name"></span>" and all its associated Vault resources?</p>
            <x-datafield type="checkbox" label="Remove all associated Vault resources" x-model="state.cascade"></x-datafield>
            <p x-if="!state.cascade">This option requires an Account with no associated Vault resources.</p>
            <x-button slot="footer" class="cancel" label="Cancel" command="cancel" autofocus></x-button>
            <x-button slot="footer" class="submit" label="Remove" command="submit"></x-button>
        </x-form>
    `,
    controller({state, page}) {
        return {
            remove() {
                return page.close({confirmed:true, cascade:state.cascade === true});
            },
            cancel() {
                return page.close();
            }
        };
    }
};
