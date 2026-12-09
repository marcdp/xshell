import {displayDate, identityError, isPreferenceUuid} from "../../utils/identity.js";

export default {
    contract:{
        description:"Create or edit an independent Identity and its claims.",
        properties:{
            identityId:{type:"string", default:null, state:true, query:true, reflect:true, description:"Immutable UUID of the selected Identity."},
            initialName:{type:"string", default:"", state:true, query:true, description:"Suggested name for a new Identity."}
        }
    },
    meta:{
        title:"Identity",
        classes: ["stack-size-narrow"]
    },
    template:`
        <x-notice x-if="state.loading" type="working" label="Loading Identity"></x-notice>
        <x-notice x-if="state.error" type="error" label="Identity editor" x-attr:message="state.error"></x-notice>

        <x-form x-if="state.ready" command="save">

            <x-datafields>
                <x-datafield label="Name" type="slug" x-model="state.name" required x-attr:disabled="!!state.persistedId || state.busy"></x-datafield>
                <x-datafield label="Issuer" type="text" x-model="state.issuer" x-attr:disabled="state.busy"></x-datafield>
                <x-datafield label="Subject" type="text" x-model="state.subject" x-attr:disabled="state.busy"></x-datafield>
                <x-datafield type="list" label="Claims" description="Ordered informational attributes. Types may repeat, and values may be empty."
                    x-model="state.claims" item-default='{"type":"","value":""}' x-attr:add="!state.busy">
                    <x-datafields x-for="claim in state.claims" class="grid" columns="2" x-attr:move="!state.busy" x-attr:remove="!state.busy">
                        <x-datafield type="text" label="Type" required x-model="claim.type" x-attr:disabled="state.busy"></x-datafield>
                        <x-datafield type="text" label="Value" x-model="claim.value" x-attr:disabled="state.busy" style="flex:1"></x-datafield>
                    </x-datafields>
                </x-datafield>
            </x-datafields>
            
            <x-details x-if="state.persistedId" label="Advanced">
                <x-datafields columns="2">
                    <x-datafield label="Label" type="text" x-model="state.label" x-attr:disabled="state.busy" columns="2"></x-datafield>
                    <x-datafield label="Description" type="textarea" x-model="state.description" x-attr:disabled="state.busy" columns="2"></x-datafield>
                    <x-datafield type="text" label="UUID" readonly x-prop:value="state.persistedId" columns="2"></x-datafield>
                    <x-datafield type="text" label="Created" readonly x-prop:value="state.createdDisplay"></x-datafield>
                    <x-datafield type="text" label="Modified" readonly x-prop:value="state.modifiedDisplay"></x-datafield>
                    <x-datafield type="number" label="Revision" readonly x-prop:value="state.revision"></x-datafield>
                </x-datafields>
            </x-details>

            <x-button slot="cancel" class="cancel" label="Cancel" command="cancel"></x-button>
            <x-button slot="footer" class="submit" label="Save" command="submit" x-attr:disabled="state.busy"></x-button>
        </x-form>
    `,
    state:{
        ready:false, 
        loading:true, 
        busy:false, 
        error:"", 
        persistedId:null, 
        name:"", 
        label:"", 
        description:"", 
        issuer:"", 
        subject:"", 
        claims:[],
        createdDisplay:"", 
        modifiedDisplay:"", 
        revision:null
    },

    controller({state, identities, page}) {
        let id = null, original;
        return {
            async load() {
                // Capture the route once; an explicitly empty or invalid UUID must not become a create operation.
                id = state.identityId ?? null;
                if (id !== null) await this.loadIdentity();
                else {
                    // A standalone create draft also belongs to the generation active when its editor opens.
                    try {
                        await identities.ready?.();
                        Object.assign(state, {name:state.initialName || "", loading:false, ready:true});
                    } catch (error) {
                        Object.assign(state, {loading:false, error:identityError(error, "Unable to admit the Identity editor.")});
                    }
                }
            },

            apply(info) {
                // Establish the draft and revision from the stored Identity.
                original = info;
                Object.assign(state, {ready:true, error:"", persistedId:info.id,
                    name:info.name, label:info.label, description:info.description, issuer:info.issuer ?? "", subject:info.subject ?? "",
                    claims:info.claims.map(claim => ({...claim})),
                    createdDisplay:displayDate(info.createdAt), modifiedDisplay:displayDate(info.modifiedAt),
                    revision:info.revision});
            },

            async loadIdentity() {
                if (!isPreferenceUuid(id)) {
                    Object.assign(state, {loading:false, error:"The Identity route must include a valid Identity UUID."});
                    return;
                }

                state.busy = true;
                try {
                    const info = await identities.getInfo(id);
                    if (!info) throw Object.assign(new Error(), {code:"identity-not-found"});
                    this.apply(info);
                } catch (error) {
                    state.error = identityError(error, "Unable to load Identity metadata.");
                } finally {
                    state.loading = state.busy = false;
                }
            },

            async save() {
                // Close only after the registry accepts the changes.
                if (state.busy || !state.ready) return;
                const {name, description, issuer, subject} = state;
                const label = state.label.trim();
                const claims = state.claims.map(({type, value}) => ({type, value}));
                if (id === null && !name.trim()) return void (state.error = "Enter an Identity name.");
                if (claims.some(claim => !claim.type.trim())) return void (state.error = "Enter a nonblank type for every claim.");
                const fields = {label, description, issuer:issuer === "" ? null : issuer, subject:subject === "" ? null : subject, claims};
                state.busy = true;
                state.error = "";
                try {
                    if (id === null) {
                        const identity = await identities.create({name, ...fields});
                        id = identity.id;
                    } else if (original) {
                        const changes = Object.fromEntries(Object.entries(fields).filter(([key, value]) => key === "claims"
                            ? JSON.stringify(value) !== JSON.stringify(original.claims) : value !== original[key]));
                        if (Object.keys(changes).length) original = await identities.update(id, changes, {expectedRevision:original.revision});
                    }
                    await page.close();
                } catch (error) {
                    state.error = identityError(error, "Unable to save Identity metadata.");
                } finally {
                    state.busy = false;
                }
            },
            cancel() { 
                return page.close(); 
            }
        };
    }
};
