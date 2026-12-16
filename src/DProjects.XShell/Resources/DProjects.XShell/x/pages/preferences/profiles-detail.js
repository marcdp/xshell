import {formatProfileTimestamp} from "../../utils/profiles.js";

export default {
    contract: {
        description:"Create a profile or edit its display metadata without changing its ID.",
        properties: {profileId:{type:"string", default:"", state:true, query:true}}
    },
    meta: {title:"Profile", icon:"x-admin", classes:["size-narrow"]},
    template: `
        <x-notice x-if="state.error" type="error" label="Profile editor" x-attr:message="state.error"></x-notice>
        <x-form x-if="state.ready" command="save">
            <x-datafields columns="1">
                <x-datafield type="slug" label="ID" required x-model="state.id" x-attr:readonly="state.editing" x-attr:disabled="state.busy || state.editing" autofocus></x-datafield>
                <x-datafield type="text" label="Label" required x-model="state.label" x-attr:disabled="state.busy"></x-datafield>
                <x-datafield type="textarea" label="Description" x-model="state.description" x-attr:disabled="state.busy"></x-datafield>
                <x-datafield type="picker" label="Icon" placeholder="x-profile" x-model="state.icon" domain="query:x.icons" x-attr:disabled="state.busy"></x-datafield>
                <x-datafield type="radios" class="palette cno-border cno-padding" label="Color"
                    description="Defines the application's primary accent color when this profile is active."
                    x-prop:domain="state.colors" x-model="state.color" x-attr:disabled="state.busy"></x-datafield>
                <x-button x-if="state.color" class="anchor" label="Use default blue" x-attr:disabled="state.busy" x-on:click="clearColor"></x-button>
            </x-datafields>            
            <x-details label="Advanced" class="datafield">
                <x-datafields columns="2">
                    <x-datafield type="text" label="Created at" readonly x-prop:value="state.createdDisplay"></x-datafield>
                    <x-datafield type="text" label="Modified at" readonly x-prop:value="state.modifiedDisplay"></x-datafield>
                    <x-datafield type="text" label="Last used at" readonly x-prop:value="state.lastUsedDisplay"></x-datafield>
                </x-datafields>
            </x-details>
            <x-button slot="footer" class="submit" label="Save" command="submit" x-attr:disabled="state.busy"></x-button>
            <x-button slot="cancel" class="cancel" label="Cancel" command="cancel"></x-button>
        </x-form>
        <x-button x-if="!state.ready && state.error" label="Close" command="cancel"></x-button>
    `,
    state: {
        ready:false, editing:false, id:"", label:"", description:"", icon:"", color:"", busy:false, error:"",
        colors:[
            {value:"#64748b", label:"Slate"}, {value:"#2563eb", label:"Blue"}, {value:"#16a34a", label:"Green"}, {value:"#dc2626", label:"Red"},
            {value:"#9333ea", label:"Purple"}, {value:"#ea580c", label:"Orange"}, {value:"#eab308", label:"Yellow"}, {value:"#0891b2", label:"Cyan"}
        ],
        createdDisplay:"", modifiedDisplay:"", lastUsedDisplay:""
    },
    controller({state, page, profiles}) {
        let alive = true, originalId, originalColor = "";
        return {
            async load() {
                // Capture identity once; edits only submit metadata, even if a DOM control is altered.
                originalId = state.profileId;
                state.editing = Boolean(originalId);
                try {
                    if (state.editing) {
                        const profile = await profiles.get(originalId);
                        if (!alive) return;
                        if (!profile) throw new Error("Profile is no longer available.");
                        originalColor = profile.color ?? "";
                        // Keep a saved color selectable even when it is outside the preset palette.
                        if (originalColor && !state.colors.some(option => option.value === originalColor)) {
                            state.colors = [...state.colors, {value:originalColor, label:`Saved color (${originalColor})`}];
                        }
                        Object.assign(state, {
                            id:profile.id, label:profile.label, description:profile.description, icon:profile.icon ?? "", color:originalColor,
                            createdDisplay:formatProfileTimestamp(profile.createdAt), modifiedDisplay:formatProfileTimestamp(profile.modifiedAt),
                            lastUsedDisplay:formatProfileTimestamp(profile.lastUsedAt)
                        });
                    }
                    state.ready = true;
                } catch (error) { if (alive) state.error = error.message; }
            },
            clearColor() {
                // A blank value clears a saved customization when the form is submitted.
                if (!state.busy) state.color = "";
            },
            unload() { 
                alive = false; 
            },
            async save() {
                if (!alive || !state.ready || state.busy) return;
                const {id, label, description, icon, color} = state;
                // The picker clears to null; the metadata API clears customization with a blank string.
                const metadata = {label, description, icon:icon ?? "", ...(color === originalColor ? {} : {color})};
                state.busy = true;
                state.error = "";
                try {
                    // The Service validates the exact displayed slug and atomically detects duplicates.
                    if (state.editing) await profiles.update(originalId, metadata);
                    else await profiles.create({id, ...metadata});
                    if (alive) await page.close();
                } catch (error) { if (alive) state.error = error.message; }
                finally { if (alive) state.busy = false; }
            },
            cancel() { 
                return page.close(); 
            }
        };
    }
};
