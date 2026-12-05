import {formatProfileTimestamp, resolveProfileIcon} from "../../utils/profiles.js";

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
                <x-datafield type="text" label="Icon" placeholder="x-profile" x-model="state.icon" x-attr:disabled="state.busy"></x-datafield>
                <x-datafield label="Icon preview"><x-icon x-attr:icon="state.iconPreview"></x-icon></x-datafield>
            </x-datafields>
            <section x-if="state.editing">
                <h2>Profile history</h2>
                <x-datafields columns="2">
                    <x-datafield type="text" label="Created at" readonly x-prop:value="state.createdDisplay"></x-datafield>
                    <x-datafield type="text" label="Modified at" readonly x-prop:value="state.modifiedDisplay"></x-datafield>
                    <x-datafield type="text" label="Last used at" readonly x-prop:value="state.lastUsedDisplay"></x-datafield>
                    <x-datafield type="number" label="Revision" readonly x-prop:value="state.revision"></x-datafield>
                </x-datafields>
            </section>
            <x-button slot="footer" class="submit" label="Save" command="submit" x-attr:disabled="state.busy"></x-button>
            <x-button slot="cancel" class="cancel" label="Cancel" command="cancel"></x-button>
        </x-form>
        <x-button x-if="!state.ready && state.error" label="Close" command="cancel"></x-button>
    `,
    state: {ready:false, editing:false, id:"", label:"", description:"", icon:"", iconPreview:"x-profile", busy:false, error:"",
        createdDisplay:"", modifiedDisplay:"", lastUsedDisplay:"", revision:null},
    controller({state, page, profiles, events, loader}) {
        let alive = true, originalId, previewGeneration = 0;
        return {
            async load() {
                // Capture identity once; edits only submit metadata, even if a DOM control is altered.
                originalId = state.profileId;
                state.editing = Boolean(originalId);
                events.on(state, "change:icon", "previewIcon");
                try {
                    if (state.editing) {
                        const profile = await profiles.get(originalId);
                        if (!alive) return;
                        if (!profile) throw new Error("Profile is no longer available.");
                        Object.assign(state, {
                            id:profile.id, label:profile.label, description:profile.description, icon:profile.icon ?? "", revision:profile.revision,
                            createdDisplay:formatProfileTimestamp(profile.createdAt), modifiedDisplay:formatProfileTimestamp(profile.modifiedAt),
                            lastUsedDisplay:formatProfileTimestamp(profile.lastUsedAt)
                        });
                    }
                    state.ready = true;
                } catch (error) { if (alive) state.error = error.message; }
            },
            async previewIcon() {
                // Ignore older lookups when the field changes again or the Page closes.
                const generation = ++previewGeneration;
                const icon = await resolveProfileIcon(loader, state.icon);
                if (alive && generation === previewGeneration) state.iconPreview = icon;
            },
            unload() { alive = false; },
            async save() {
                if (!alive || !state.ready || state.busy) return;
                const {id, label, description, icon} = state;
                state.busy = true;
                state.error = "";
                try {
                    // The Service validates the exact displayed slug and atomically detects duplicates.
                    if (state.editing) await profiles.update(originalId, {label, description, icon});
                    else await profiles.create({id, label, description, icon});
                    if (alive) await page.close();
                } catch (error) { if (alive) state.error = error.message; }
                finally { if (alive) state.busy = false; }
            },
            cancel() { return page.close(); }
        };
    }
};
