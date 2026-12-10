import {displayDate} from "../../utils/identity.js";
import {passkeyEnrollmentSupported} from "../../utils/vault.js";

export default {
    contract: {
        description: "Add a passkey or edit its label and description.",
        properties: {
            passkeyId: {type:"string", default:"", state:true, query:true}
        }
    },

    meta: {
        title:"Passkey",
        icon:"x-key",
        classes: ["stack-size-narrow"]
    },

    template: `
        <x-notice x-if="state.error" type="error" label="Passkey editor" x-attr:message="state.error"></x-notice>
        <x-notice x-if="state.busy" type="working" label="Working"></x-notice>

        <x-form x-if="state.ready" command="save">

            <x-datafields>
                <x-datafield type="slug" label="ID" x-model="state.id" required x-attr:autofocus="!state.editing" x-attr:readonly="state.editing" x-attr:disabled="state.busy"></x-datafield>
                <x-datafield x-if="!state.editing" type="password" label="Master password" autocomplete="current-password" required x-model="state.password" description="The master password reauthenticates enrollment and remains the recovery method." x-attr:disabled="state.busy"></x-datafield>
            </x-datafields>

            <x-details label="Advanced" class="datafield">
                <x-datafields columns="2">
                    <x-datafield type="text" label="Label" x-model="state.label" x-attr:autofocus="state.editing" x-attr:disabled="state.busy" ></x-datafield>
                    <x-datafield type="textarea" label="Description" x-model="state.description" x-attr:disabled="state.busy" description="Passkey descriptions are stored as plaintext local metadata. Do not put secrets in this field." columns="2"></x-datafield>
                    <x-datafield x-if="state.editing" type="text" label="Created" readonly x-prop:value="state.createdDisplay"></x-datafield>
                    <x-datafield x-if="state.editing" type="text" label="Modified" readonly x-prop:value="state.modifiedDisplay"></x-datafield>
                    <x-datafield x-if="state.editing" type="text" label="Last used" readonly x-prop:value="state.lastUsedDisplay"></x-datafield>
                    <x-datafield x-if="state.editing" type="number" label="Revision" readonly x-prop:value="state.revision"></x-datafield>
                </x-datafields>
            </x-details>

            <x-button slot="footer" class="submit" x-attr:label="state.editing ? 'Save' : 'Add passkey'" command="submit" x-attr:disabled="state.busy"></x-button>
            <x-button slot="cancel" class="cancel" label="Cancel" command="cancel"></x-button>
        </x-form>
        <x-button x-if="!state.ready" class="cancel" label="Cancel" command="cancel"></x-button>
    `,

    state: {
        ready: false,
        busy: false,
        editing: false,
        error: "",
        id: "",
        label: "",
        description: "",
        createdDisplay: "",
        modifiedDisplay: "",
        lastUsedDisplay: "",
        revision: null,
        password: ""
    },

    controller({state, page, vault}) {
        let registration;

        return {
            async load() {
                // Load registration metadata by caller-defined ID.
                try {
                    await vault.ready();
                    if (vault.status !== "unlocked") throw new Error("Unlock Vault to open this editor.");
                    state.editing = Boolean(state.passkeyId);
                    if (state.editing) {
                        registration = (await vault.passkeys.list()).find(item => item.id === state.passkeyId);
                        if (!registration) throw new Error("Passkey not found.");
                        const {id, label, description, createdAt, modifiedAt, lastUsedAt, revision} = registration;
                        Object.assign(state, {id, label, description, revision, createdDisplay:displayDate(createdAt),
                            modifiedDisplay:displayDate(modifiedAt), lastUsedDisplay:displayDate(lastUsedAt)});
                    } else if (!passkeyEnrollmentSupported()) {
                        throw new Error("Adding a passkey requires a secure origin and browser support for passkeys.");
                    }
                    state.ready = true;
                } catch (error) {
                    state.error = error?.message || "Unable to load the Passkey editor.";
                }
            },

            async save() {
                // Reauthenticate enrollment with the master password.
                if (!state.ready || state.busy) return;
                const {id, description, password} = state;
                const label = state.label.trim();
                state.error = "";
                state.busy = true;
                try {
                    if (registration) {
                        await vault.passkeys.update(registration.id, {label, description},
                            {expectedRegistration:registration.registration, expectedRevision:registration.revision});
                    } else {
                        if (!id) throw new Error("Passkey ID is required.");
                        if (!password) throw new Error("Enter the master password.");
                        await vault.passkeys.add({id, label, description, password});
                    }
                    await this.cancel();
                } catch (error) {
                    state.error = error?.message || "Unable to save the Passkey.";
                } finally {
                    this.unload();
                    state.busy = false;
                }
            },

            unload() { state.password = ""; },

            cancel() {
                this.unload();
                return page.close();
            }
        };
    }
};
