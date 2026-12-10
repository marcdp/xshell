import {displayDateTime} from "../../utils/identity.js";
import {readVaultResource, vaultEditorAccess, vaultResourceOptions} from "../../utils/vault.js";

export default {
    contract: {
        description: "Add or edit an individual secret.",
        properties: {
            identityId:{type:"string", default:null, state:true, query:true, description:"Identity UUID for the resource scope."},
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
                <x-datafield type="text" label="Identity" readonly x-prop:value="state.identityDisplay"></x-datafield>
                <x-datafield type="select" label="Type" x-prop:domain="state.valueTypes" x-model="state.valueType" required x-attr:disabled="state.busy"></x-datafield>
                <x-datafield x-if="state.valueType == 'text'" type="password" label="Secret" autocomplete="off" x-model="state.editorValue" x-attr:required="!state.editing" x-attr:disabled="state.busy"></x-datafield>
                <x-datafield x-if="state.valueType == 'json'" type="textarea" label="JSON value" spellcheck="false" x-model="state.editorValue" required x-attr:disabled="state.busy"></x-datafield>
            </x-datafields>
            <x-details label="Advanced" class="datafield">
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
        identityDisplay:"", uuid:"",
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
        let original, secrets, write, ownerSignal, resourceOptions;
        const lifetime = new AbortController();
        let originalValue, originalType;

        return {
            async load() {
                // Bind this editor to its admitted resource scope before reading any values.
                try {
                    await vault.ready();
                    if (vault.status !== "unlocked") throw new Error("Unlock Vault to open this editor.");
                    const id = state.secretId ?? null;
                    const identityId = state.identityId ?? null;
                    state.editing = id !== null;
                    const access = await vaultEditorAccess(vault, identities, "secrets", identityId, lifetime.signal);
                    secrets = access.resources;
                    ownerSignal = access.signal;
                    write = access.write;
                    resourceOptions = access.options;
                    state.identityDisplay = access.identityDisplay;
                    if (state.editing) {
                        original = await readVaultResource(secrets, id, resourceOptions());
                        const {name, label, description, createdAt, modifiedAt, lastUsedAt, revision} = original;
                        Object.assign(state, {uuid:id, name, label, description, revision,
                            createdDisplay:displayDateTime(createdAt), modifiedDisplay:displayDateTime(modifiedAt), lastUsedDisplay:displayDateTime(lastUsedAt)});
                        const info = original;
                        const value = await secrets.get(info.name, resourceOptions({...vaultResourceOptions(info), interactive:false}));
                        ownerSignal?.throwIfAborted();
                        if (value === undefined) throw new Error("Secret not found.");
                        const valueType = typeof value === "string" ? "text" : "json";
                        state.valueType = valueType;
                        state.editorValue = typeof value === "string" ? value : JSON.stringify(value, null, 2);
                        originalValue = state.editorValue;
                        originalType = valueType;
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
                const {name, label, description} = state;
                if (!original && !name.trim()) return void (state.error = "Enter a secret name.");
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

                        ownerSignal?.throwIfAborted();
                        await write("set", name, value, resourceOptions({createOnly:true, label, description}));
                    } else if (editorValue !== originalValue || valueType !== originalType || label !== original.label || description !== original.description) {
                        await write("set", original.name, value, resourceOptions({...vaultResourceOptions(original), label, description}));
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
