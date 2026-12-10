export default {
    contract:{
        properties:{name:{type:"string", default:"", state:true, context:true}}
    },
    meta:{title:"Remove Identity?", classes:["size-small"]},
    state:{cascade:false},
    template:`
        <x-form command="remove">
            <p x-if="!state.cascade">Remove the Identity "<span x-text="state.name"></span>"?</p>
            <p x-else>Remove the Identity "<span x-text="state.name"></span>" and all its associated Vault resources?</p>
            <x-datafield type="checkbox" label="Remove all associated Vault resources" x-model="state.cascade"></x-datafield>
            <p>The Identity can only be removed if it has no associated Vault resources.</p>
            <p>This removes the local Identity. Any provider cleanup runs separately.</p>
            <x-button slot="footer" class="submit" label="Remove" command="submit"></x-button>
            <x-button slot="cancel" class="cancel" label="Cancel" command="cancel"></x-button>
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
