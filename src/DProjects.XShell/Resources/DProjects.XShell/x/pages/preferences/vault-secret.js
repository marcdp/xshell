import {editorOwnerState, vaultEditorScope} from "../../utils/vault/vault-editor-scope.js";

export default {
    contract: {
        description: "Add or edit an individual secret.",
        properties: {
            identityId:{type:"string", default:null, state:true, query:true, description:"Immutable UUID of the selected record or owner."},
            ownerMode:{type:"string", default:"select", state:true, query:true, enum:["select", "fixed", "unassociated"],
                description:"Creation scope: selectable, fixed to an Identity, or fixed to Unassociated."},
            secretId:{type:"string", default:null, state:true, query:true, description:"Immutable UUID of the selected record or owner."}
        }
    },

    meta: {
        title:"Secret",
        icon:"x-password",
        classes: ["size-narrow"]
    },

    template: `
        <x-notice x-if="state.error" type="error" label="Secret editor" x-attr:message="state.error"></x-notice>
        <x-notice x-if="state.busy" type="working" label="Working"></x-notice>

        <x-form x-if="state.ready" command="save">
            <x-datafields>
                <x-datafield x-if="state.selectableOwner" type="select" label="Owner" required x-model="state.ownerSelection"
                    x-prop:domain="state.ownerDomain" x-on:change="ownerChanged" x-attr:disabled="state.busy"></x-datafield>
                <x-datafield x-else type="text" label="Owner" readonly x-prop:value="state.ownerDisplay"></x-datafield>
                <x-notice x-if="state.ownerProblem" type="warning" label="Identity ownership" x-attr:message="state.ownerProblem"></x-notice>
                <x-button x-if="state.selectableOwner" label="Manage Identities" command="manageOwners" x-attr:disabled="state.busy"></x-button>
            </x-datafields>
            <x-datafields columns="1">
                <x-datafield type="slug" label="ID" required x-model="state.name" description="Unique identifier for the secret" autofocus x-attr:disabled="state.busy"></x-datafield>
                <x-datafield type="select" label="Type" x-prop:domain="state.valueTypes" x-model="state.valueType" required x-attr:disabled="state.busy"></x-datafield>
                <x-datafield x-if="state.valueType == 'text'" type="password" label="Secret" autocomplete="off" x-model="state.editorValue" x-attr:required="!state.editing" x-attr:disabled="state.busy"></x-datafield>
                <x-datafield x-if="state.valueType == 'json'" type="textarea" label="JSON value" spellcheck="false" x-model="state.editorValue" required x-attr:disabled="state.busy"></x-datafield>
            </x-datafields>
            <x-details label="Advanced">
                <x-datafields columns="2">
                    <x-datafield type="text" label="Label" x-model="state.label" description="Optional friendly display name" x-attr:disabled="state.busy" columns="2"></x-datafield>
                    <x-datafield type="textarea" label="Description" x-model="state.description" x-attr:disabled="state.busy" columns="2"></x-datafield>
                    <x-datafield type="text" x-if="state.editing" label="Created" readonly x-prop:value="state.createdDisplay"></x-datafield>
                    <x-datafield type="text" x-if="state.editing" label="Modified" readonly x-prop:value="state.modifiedDisplay"></x-datafield>
                    <x-datafield type="text" x-if="state.editing" label="Last used" readonly x-prop:value="state.lastUsedDisplay"></x-datafield>
                    <x-datafield type="number" x-if="state.editing" label="Revision" readonly x-prop:value="state.revision"></x-datafield>
                </x-datafields>
            </x-details>
            <x-button slot="footer" class="submit" label="Save" command="submit" x-attr:disabled="state.busy || !state.ownerReady"></x-button>
            <x-button slot="cancel" class="cancel" label="Cancel" command="cancel"></x-button>
        </x-form>
        <x-button x-if="!state.ready" class="cancel" label="Cancel" command="cancel"></x-button>
    `,

    state: {
        ...editorOwnerState,
        ready: false,
        busy: false,
        editing: false,
        error: "",
        name: "",
        label: "",
        description: "",
        createdDisplay: "",
        modifiedDisplay: "",
        lastUsedDisplay: "",
        revision: null,
        valueType: "text",
        editorValue: "",
        valueTypes: [{value:"text", label:"Text"}, {value:"json", label:"JSON"}]
    },

    controller({state, page, vault, bus, events, identities, navigation}) {
        let alive = true;
        let closing = false;
        let locked = false;
        let original = null;
        const scope = vaultEditorScope({state, page, vault, identities, bus, events, navigation,
            collection:"secrets", resourceId:state.secretId ?? null});

        return {
            async load() {
                // Capture the session before awaiting resource metadata and resolve the immutable owner.
                state.editing = scope.editing;
                if (!scope.start(() => this.onStatusChanged(undefined, true))) return;
                events.on(bus, "vault:status-changed", event => this.onStatusChanged(event));
                events.on(bus, "identities:changed", "refreshOwners");
                try {
                    await vault.ready();
                    if (!alive || closing || locked) return;
                    if (vault.status !== "unlocked") return this.onStatusChanged();
                    await scope.load();
                    if (!this.canAccessVault()) return;
                    if (state.editing) {
                        const info = await scope.readRecord();
                        if (!this.canAccessVault()) return;
                        const value = await vault.secrets.get(info.name, {...scope.preconditions(info), interactive:false});
                        if (!this.canAccessVault()) return;
                        if (value === undefined) throw new Error("Secret not found.");
                        const valueType = typeof value === "string" ? "text" : "json";
                        const editorValue = valueType === "text" ? value : JSON.stringify(value, null, 2);
                        original = {id:info.id, revision:info.revision, name:info.name, label:info.label, description:info.description, valueType, editorValue};
                        Object.assign(state, {name:info.name, label:info.label, description:info.description, valueType, editorValue,
                            createdDisplay:new Date(info.createdAt).toLocaleString(),
                            modifiedDisplay:new Date(info.modifiedAt).toLocaleString(),
                            lastUsedDisplay:info.lastUsedAt == null ? "Never" : new Date(info.lastUsedAt).toLocaleString(),
                            revision:info.revision
                        });
                    }
                    state.ready = true;
                } catch (error) {
                    if (alive && !closing && !locked) state.error = error?.message || "Unable to load the secret.";
                }
            },

            ownerChanged({event}) { scope.select(event.detail?.newValue ?? state.ownerSelection); },

            async manageOwners() {
                try { await scope.manageOwners(); }
                catch (error) { if (this.canAccessVault()) state.error = error?.message || "Unable to open Identities."; }
            },

            async refreshOwners() {
                await scope.refreshOwners();
                if (this.canAccessVault() && !state.ownerReady && !state.selectableOwner) this.onStatusChanged(undefined, true);
            },

            canAccessVault() {
                return alive && !closing && !locked && scope.valid();
            },

            clear() {
                scope.clear();
                // Remove the decrypted value, its comparison snapshot, and its metadata from the editor.
                original = null;
                Object.assign(state, {
                    ready:false, busy:false, error:"", name:"", label:"", description:"",
                    createdDisplay:"", modifiedDisplay:"", lastUsedDisplay:"", revision:null, valueType:"text", editorValue:""
                });
            },

            unload() {
                // Discard editor data when its stack Page unloads.
                alive = false;
                this.clear();
            },

            onStatusChanged(event, obsolete = false) {
                // Invalidate this editor on lock, including while the Page is still loading.
                if (!alive || closing || locked || (!obsolete && (event?.detail?.status ?? vault.status) === "unlocked")) return;
                locked = true;
                this.clear();
                state.error = obsolete ? "The Vault storage session ended. Reopen the editor." : "The vault is locked. Unlock it and reopen the editor.";
            },

            async save() {
                // Validate the form and snapshot the submitted fields before starting a write.
                if (!this.canAccessVault() || !state.ready || state.busy) return;
                const {name, label, description, valueType, editorValue} = state;
                if (!name.trim()) return void (state.error = "Secret name is required.");

                let value = editorValue;
                if (valueType === "json") {
                    try { value = JSON.parse(editorValue); }
                    catch { return void (state.error = "The value must contain valid JSON."); }
                } else if (!value && !(original?.valueType === "text" && original.editorValue === "")) {
                    return void (state.error = "Enter a secret value.");
                }

                state.error = "";
                state.busy = true;
                const originalName = original?.name;
                let changesSaved = false;
                try {
                    const owner = await scope.ownerOptions();
                    if (!owner || !this.canAccessVault()) return;
                    if (!originalName) {
                        // An atomic create-only write cannot overwrite another tab's newly created record.
                        await vault.secrets.set(name, value, {...owner, createOnly:true, label, description});
                    } else {
                        // Write edited fields first, then rename the original entry if requested.
                        const metadata = {};
                        if (label !== original.label) metadata.label = label;
                        if (description !== original.description) metadata.description = description;
                        if (valueType !== original.valueType || editorValue !== original.editorValue || Object.keys(metadata).length) {
                            await vault.secrets.set(originalName, value, {...scope.preconditions(original, owner), ...metadata});
                            if (!this.canAccessVault()) return;
                            changesSaved = true;
                            original = {...original, revision:original.revision + 1, label, description, valueType, editorValue};
                            state.revision = original.revision;
                        }
                        if (name !== originalName) await vault.secrets.rename(originalName, name, scope.preconditions(original, owner));
                    }
                    if (this.canAccessVault()) await this.close();
                } catch (error) {
                    if (!this.canAccessVault()) return;
                    const message = error?.message || "Unable to save the secret.";
                    state.error = changesSaved && name !== originalName
                        ? `Secret changes were saved under '${originalName}', but the rename failed: ${message}`
                        : message;
                } finally {
                    if (alive && !closing && !locked) state.busy = false;
                }
            },

            async close() {
                // Clear the editor before closing its stack entry.
                if (!alive || closing) return;
                closing = true;
                this.clear();
                await page.close();
            },

            async cancel() {
                await this.close();
            }
        };
    }
};
