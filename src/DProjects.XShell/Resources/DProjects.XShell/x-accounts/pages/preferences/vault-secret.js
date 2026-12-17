import {accountError, confirmResourceRemoval, displayDateTime, recordPreconditions, vaultEditorAccess, watchVaultResource} from "./shared.js";

export default {
    contract: {
        description: "Add or edit an individual secret.",
        properties: {
            accountId:{type:"string", default:null, state:true, query:true, description:"Account UUID for the resource scope."},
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
        <x-notice x-if="state.busy || (!state.ready && !state.error)" type="working" x-attr:label="state.busy ? 'Working' : 'Loading secret...'"></x-notice>

        <x-form x-if="!state.ready && state.error">
            <x-button slot="footer" label="Close" command="cancel"></x-button>
        </x-form>
        <x-form x-if="state.ready" command="save">
            <x-datafields>
                <x-datafield type="slug" label="Name" required x-model="state.name" autofocus x-attr:disabled="state.busy" x-attr:readonly="state.editing"></x-datafield>
                <x-datafield type="text" label="Account" readonly x-prop:value="state.accountDisplay"></x-datafield>
                <x-datafield type="select" label="Type" x-prop:domain="state.valueTypes" x-model="state.valueType" required x-attr:disabled="state.busy"></x-datafield>
                <x-datafield x-if="state.valueType == 'text'" type="password" ref="secretValue" label="Secret" autocomplete="off" x-model="state.editorValue" x-attr:required="!state.editing" x-attr:disabled="state.busy"></x-datafield>
                <x-datafield x-if="state.valueType == 'json'" type="textarea" ref="jsonValue" label="JSON value" spellcheck="false" x-model="state.editorValue" required x-attr:disabled="state.busy"></x-datafield>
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
            <x-button x-if="state.editing" label="Remove secret" command="removeRecord" x-attr:disabled="state.busy"></x-button>
            <x-button slot="footer" class="cancel" label="Cancel" command="cancel"></x-button>
            <x-button slot="footer" class="submit" label="Save" command="submit" x-attr:disabled="state.busy"></x-button>
        </x-form>
    `,

    state: {
        accountDisplay:"", uuid:"",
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

    controller({state, page, services, bus, events, dialog}) {
        const accounts = services.resolve("accounts");
        const accountId = state.accountId ?? null;
        let original, secrets, write, ownerSignal, editorSignal;
        const resourceOptions = (fields = {}) => ({...fields, interactive:false});
        const readOptions = (fields = {}) => ({...resourceOptions(fields), signal:editorSignal});
        const lifetime = new AbortController();
        const retirement = new AbortController();
        let originalValue, originalType;

        return {
            async load() {
                // Bind this editor to its admitted resource scope before reading any values.
                try {
                    events.on(bus, "accounts:changed", event => {
                        if (!lifetime.signal.aborted && event.detail.id === accountId && event.detail.action === "removed") {
                            this.invalidate("This Account no longer exists.");
                            lifetime.abort();
                        }
                    });
                    const id = state.secretId ?? null;
                    state.editing = id !== null;
                    const access = await vaultEditorAccess(accounts, "secrets", accountId, lifetime.signal, message => this.invalidate(message));
                    secrets = access.resources;
                    ownerSignal = access.signal;
                    editorSignal = AbortSignal.any([ownerSignal, retirement.signal]);
                    write = access.write;
                    state.accountDisplay = access.accountDisplay;
                    if (state.editing) {
                        original = await watchVaultResource(bus, {accountId, kind:"secret", resources:secrets, id, signal:editorSignal},
                            message => this.invalidate(message));
                        editorSignal.throwIfAborted();
                        const {name, label, description, createdAt, modifiedAt, lastUsedAt, revision} = original;
                        Object.assign(state, {uuid:id, name, label, description, revision,
                            createdDisplay:displayDateTime(createdAt), modifiedDisplay:displayDateTime(modifiedAt), lastUsedDisplay:displayDateTime(lastUsedAt)});
                        const info = original;
                        const value = await secrets.get(info.name, readOptions(recordPreconditions(info)));
                        editorSignal.throwIfAborted();
                        if (value === undefined) throw new Error("Secret not found.");
                        const valueType = typeof value === "string" ? "text" : "json";
                        state.valueType = valueType;
                        state.editorValue = typeof value === "string" ? value : JSON.stringify(value, null, 2);
                        originalValue = state.editorValue;
                        originalType = valueType;
                    }
                    editorSignal.throwIfAborted();
                    state.ready = true;
                } catch (error) {
                    if (!lifetime.signal.aborted && !editorSignal?.aborted) state.error = accountError(error, "Unable to load the secret. Check that the Account is available and editable.");
                }
            },

            async removeRecord() {
                // Confirm deletion of this exact record in the original Account and session.
                if (!state.ready || state.busy || !original || editorSignal.aborted) return;
                state.busy = true;
                state.error = "";
                try {
                    if (!await confirmResourceRemoval(dialog, "secret", original, editorSignal)) return;
                    editorSignal.throwIfAborted();
                    await write("remove", original.name, resourceOptions(recordPreconditions(original)));
                    if (!ownerSignal.aborted) await this.cancel();
                } catch (error) {
                    if (!lifetime.signal.aborted && error?.code === "accounts-mutation-indeterminate") this.invalidate(accountError(error));
                    else if (!editorSignal.aborted) state.error = accountError(error, "Unable to remove the secret.");
                } finally {
                    if (!lifetime.signal.aborted) state.busy = false;
                }
            },

            invalidate(message) {
                // Remove the protected form and cancel reads and pending confirmations.
                retirement.abort();
                this.clearSecret();
                Object.assign(state, {ready:false, error:message});
            },

            unload() {
                // Release the decrypted value and cancel pending fixed-owner validation.
                lifetime.abort();
                this.clearSecret();
            },

            clearSecret() {
                // Clear the bound field before the template removes it.
                const refs = page.host ? page.refs : null;
                for (const name of ["secretValue", "jsonValue"]) {
                    const field = refs?.[name];
                    if (field) field.value = "";
                }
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
                    editorSignal.throwIfAborted();
                    const {valueType, editorValue} = state;
                    let value = editorValue;
                    if (valueType === "json") {
                        try { value = JSON.parse(editorValue); }
                        catch { throw new Error("The value must contain valid JSON."); }
                    } else if (!value && originalValue !== "") throw new Error("Enter a secret value.");

                    if (!original) {
                        await write("set", name, value, resourceOptions({createOnly:true, label, description}));
                    } else if (editorValue !== originalValue || valueType !== originalType || label !== original.label || description !== original.description) {
                        await write("set", original.name, value, resourceOptions({...recordPreconditions(original), label, description}));
                    }
                    if (!ownerSignal.aborted) await this.cancel();
                } catch (error) {
                    if (!lifetime.signal.aborted && error?.code === "accounts-mutation-indeterminate") this.invalidate(accountError(error));
                    else if (!editorSignal.aborted) state.error = accountError(error, "Unable to save the secret.");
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
