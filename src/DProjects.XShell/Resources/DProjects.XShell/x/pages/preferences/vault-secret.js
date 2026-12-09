import {displayDate, ownerLabel} from "../../utils/identity.js";
import {readVaultResource, requireVaultIdentity, vaultIdentityName, vaultIdentityOptions, vaultResourceOptions} from "../../utils/vault.js";

export default {
    contract: {
        description: "Add or edit an individual secret.",
        properties: {
            identityId:{type:"string", default:null, state:true, query:true, description:"Identity UUID for the resource scope."},
            fixedOwner:{type:"boolean", default:false, state:true, query:true, description:"Require the Identity UUID as the read-only resource owner."},
            secretId:{type:"string", default:null, state:true, query:true, description:"Immutable resource UUID."}
        }
    },

    meta: {
        title:"Secret",
        icon:"x-password",
        classes: ["stack-size-narrow"]
    },

    template: `
        <x-notice x-if="state.error" type="error" label="Secret editor" x-attr:message="state.error"></x-notice>
        <x-notice x-if="state.busy" type="working" label="Working"></x-notice>

        <x-form x-if="state.ready" command="save">
            <x-datafields>
                <x-datafield type="slug" label="Name" required x-model="state.name" autofocus x-attr:disabled="state.busy" x-attr:readonly="state.editing"></x-datafield>
                <x-datafield x-if="!state.editing && !state.ownerFixed" type="select" label="Identity" required x-model="state.identitySelection"
                    x-prop:domain="state.identityOptions" x-attr:disabled="state.busy"></x-datafield>
                <x-datafield x-else type="text" label="Identity" readonly x-prop:value="state.identityDisplay"></x-datafield>
                <x-datafield type="select" label="Type" x-prop:domain="state.valueTypes" x-model="state.valueType" required x-attr:disabled="state.busy"></x-datafield>
                <x-datafield x-if="state.valueType == 'text'" type="password" label="Secret" autocomplete="off" x-model="state.editorValue" x-attr:required="!state.editing" x-attr:disabled="state.busy"></x-datafield>
                <x-datafield x-if="state.valueType == 'json'" type="textarea" label="JSON value" spellcheck="false" x-model="state.editorValue" required x-attr:disabled="state.busy"></x-datafield>
            </x-datafields>
            <x-details label="Advanced">
                <x-datafields columns="2">
                    <x-datafield type="text" label="Label" x-model="state.label" x-attr:disabled="state.busy" columns="2"></x-datafield>
                    <x-datafield type="textarea" label="Description" x-model="state.description" x-attr:disabled="state.busy" columns="2"></x-datafield>
                    <x-datafield type="text" x-if="state.editing" label="UUID" readonly x-prop:value="state.uuid" columns="2"></x-datafield>
                    <x-datafield type="text" x-if="state.editing" label="Created" readonly x-prop:value="state.createdDisplay"></x-datafield>
                    <x-datafield type="text" x-if="state.editing" label="Modified" readonly x-prop:value="state.modifiedDisplay"></x-datafield>
                    <x-datafield type="text" x-if="state.editing" label="Last used" readonly x-prop:value="state.lastUsedDisplay"></x-datafield>
                    <x-datafield type="number" x-if="state.editing" label="Revision" readonly x-prop:value="state.revision"></x-datafield>
                </x-datafields>
            </x-details>
            <x-button slot="footer" class="submit" label="Save" command="submit" x-attr:disabled="state.busy"></x-button>
            <x-button slot="cancel" class="cancel" label="Cancel" command="cancel"></x-button>
        </x-form>
        <x-button x-if="!state.ready" class="cancel" label="Cancel" command="cancel"></x-button>
    `,

    state: {
        ownerFixed:false, identitySelection:"", identityOptions:[], identityDisplay:"", uuid:"",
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

    controller({state, page, vault, identities}) {
        let original, fixedIdentity, ownerSignal;
        const lifetime = new AbortController();
        let originalValue, originalType;

        return {
            async load() {
                // Load metadata by immutable UUID, or populate the creation selector.
                try {
                    await vault.ready();
                    if (vault.status !== "unlocked") throw new Error("Unlock Vault to open this editor.");
                    const id = state.secretId ?? null;
                    const identityId = state.identityId ?? null;
                    state.editing = id !== null;
                    if (state.fixedOwner === true) {
                        ownerSignal = AbortSignal.any([lifetime.signal, identities.generationSignal, vault.generationSignal, vault.sessionSignal].filter(Boolean));
                        fixedIdentity = await requireVaultIdentity(identities, identityId, ownerSignal);
                        state.ownerFixed = true;
                    }
                    if (state.editing) {
                        original = await readVaultResource(vault.secrets, id, identityId);
                        const {name, label, description, createdAt, modifiedAt, lastUsedAt, revision} = original;
                        Object.assign(state, {uuid:id, name, label, description, revision,
                            createdDisplay:displayDate(createdAt), modifiedDisplay:displayDate(modifiedAt), lastUsedDisplay:displayDate(lastUsedAt),
                            identityDisplay:fixedIdentity ? ownerLabel(fixedIdentity) : await vaultIdentityName(identities, identityId), identitySelection:identityId});
                        const info = original;
                        const value = await vault.secrets.get(info.name, {...vaultResourceOptions(info), interactive:false});
                        ownerSignal?.throwIfAborted();
                        if (value === undefined) throw new Error("Secret not found.");
                        const valueType = typeof value === "string" ? "text" : "json";
                        state.valueType = valueType;
                        state.editorValue = typeof value === "string" ? value : JSON.stringify(value, null, 2);
                        originalValue = state.editorValue;
                        originalType = valueType;
                    } else {
                        if (fixedIdentity) {
                            state.identityDisplay = ownerLabel(fixedIdentity);
                            state.identitySelection = fixedIdentity.id;
                        } else {
                            state.identityOptions = await vaultIdentityOptions(identities);
                            state.identitySelection = state.identityOptions.some(option => option.value === identityId) ? identityId : "unassociated";
                        }
                    }
                    ownerSignal?.throwIfAborted();
                    state.ready = true;
                } catch (error) {
                    state.error = error?.message || "Unable to load the secret.";
                }
            },

            unload() {
                // Release the decrypted value and cancel pending fixed-owner validation.
                lifetime.abort();
                state.editorValue = "";
                originalValue = undefined;
            },

            async save() {
                // Validate the form and let the Service enforce record and ownership preconditions.
                if (!state.ready || state.busy) return;
                const {name, label, description, identitySelection} = state;
                if (!original && !name.trim()) return void (state.error = "Enter a secret name.");
                const identityId = original ? original.identityId : fixedIdentity?.id ?? (identitySelection === "unassociated" ? null : identitySelection);
                state.error = "";
                state.busy = true;
                try {
                    ownerSignal?.throwIfAborted();
                    const {valueType, editorValue} = state;
                    let value = editorValue;
                    if (valueType === "json") {
                        try { value = JSON.parse(editorValue); }
                        catch { throw new Error("The value must contain valid JSON."); }
                    } else if (!value && originalValue !== "") throw new Error("Enter a secret value.");

                    if (!original) {
                        if (fixedIdentity) await requireVaultIdentity(identities, identityId, ownerSignal);
                        ownerSignal?.throwIfAborted();
                        await vault.secrets.set(name, value, {identityId, createOnly:true, label, description});
                    } else if (editorValue !== originalValue || valueType !== originalType || label !== original.label || description !== original.description) {
                        await vault.secrets.set(original.name, value, {...vaultResourceOptions(original), label, description});
                    }
                    await this.cancel();
                } catch (error) {
                    state.error = error?.message || "Unable to save the secret.";
                } finally {
                    state.busy = false;
                }
            },

            cancel() {
                this.unload();
                return page.close();
            }
        };
    }
};
