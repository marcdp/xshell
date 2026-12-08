import {currentVaultSession, observeVaultGeneration, vaultSessionSignal} from "../../utils/vault/vault.js";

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
        classes: ["size-narrow"]
    },

    template: `
        <x-notice x-if="state.error" type="error" label="Passkey editor" x-attr:message="state.error"></x-notice>
        <x-notice x-if="state.busy" type="working" label="Working"></x-notice>

        <x-form x-if="state.ready" command="save">

            <x-notice type="warning" x-if="state.warning">
                Register a passkey using another device, security key or passkey provider. Previously registered credentials cannot be registered again.
            </x-notice>

            <x-datafields>
                <x-datafield type="slug" label="ID" x-model="state.id" x-attr:required="!state.editing" x-attr:autofocus="!state.editing" x-attr:disabled="state.busy || state.editing"></x-datafield>
                <x-datafield x-if="!state.editing" type="password" label="Master password" autocomplete="current-password" required x-model="state.password" description="The master password reauthenticates enrollment and remains the recovery method." x-attr:disabled="state.busy"></x-datafield>
            </x-datafields>

            <x-details label="Advanced">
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
        warning: false,
        password: ""
    },

    controller({state, page, vault, bus, events}) {
        let alive = true;
        let closing = false;
        let locked = false;
        let session;
        let preconditions;

        return {
            async load() {
                // Require an unlocked vault and use the query identity to select a registration.
                const id = state.passkeyId;
                state.editing = Boolean(id);
                session = vaultSessionSignal(vault, page.context?.vaultGeneration);
                if (!observeVaultGeneration(page, vault, bus, events, () => this.onStatusChanged(undefined, true), session)) return;
                events.on(bus, "vault:status-changed", event => this.onStatusChanged(event));
                try {
                    await vault.ready();
                    if (!this.canAccessVault()) return;

                    if (state.editing) {
                        // Load editable metadata and display the immutable registration ID.
                        const passkey = (await vault.passkeys.list()).find(item => item.id === id);
                        if (!this.canAccessVault()) return;
                        if (!passkey) throw new Error("Passkey not found.");
                        const opened = page.context?.passkey;
                        if (opened && (opened.id !== id || opened.registration !== passkey.registration || opened.revision !== passkey.revision)) {
                            throw new Error("The selected Vault passkey registration changed. Reopen it or refresh the inventory.");
                        }
                        preconditions = {expectedRegistration:passkey.registration, expectedRevision:passkey.revision};
                        state.id = passkey.id;
                        state.label = passkey.label;
                        state.description = passkey.description;
                        state.createdDisplay = new Date(passkey.createdAt).toLocaleString();
                        state.modifiedDisplay = new Date(passkey.modifiedAt).toLocaleString();
                        state.lastUsedDisplay = passkey.lastUsedAt == null ? "Never" : new Date(passkey.lastUsedAt).toLocaleString();
                        state.revision = passkey.revision;
                    } else {
                        // Require WebAuthn and show the enrollment guidance when passkeys already exist.
                        const credentials = globalThis.navigator?.credentials;
                        if (globalThis.isSecureContext !== true || typeof credentials?.get !== "function" ||
                            typeof credentials?.create !== "function") {
                            throw new Error("Adding a passkey requires a secure origin and WebAuthn credential support.");
                        }
                        const passkeys = await vault.passkeys.list();
                        if (!this.canAccessVault()) return;
                        state.warning = passkeys.length > 0;
                    }
                    state.ready = true;
                } catch (error) {
                    if (this.canAccessVault()) state.error = error?.message || "Unable to load the passkey editor.";
                }
            },

            canAccessVault() {
                if (!alive || closing || locked) return false;
                if (currentVaultSession(vault, session)) return true;
                this.onStatusChanged(undefined, session?.aborted || !!vault.resetProgress || vault.status === "unlocked");
                return false;
            },

            clear() {
                // Discard credentials and form fields when the editor is invalidated or closed.
                preconditions = undefined;
                Object.assign(state, {ready:false, busy:false, error:"", passkeyId:"", id:"", label:"", description:"",
                    createdDisplay:"", modifiedDisplay:"", lastUsedDisplay:"", revision:null, warning:false, password:""});
            },

            unload() {
                // Clear editor state when the layout disposes the Page.
                alive = false;
                this.clear();
            },

            onStatusChanged(event, obsolete = false) {
                // Prevent late enrollment or metadata results from completing a locked editor.
                if (!alive || closing || locked || (!obsolete && (event?.detail?.status ?? vault.status) === "unlocked")) return;
                locked = true;
                this.clear();
                state.error = obsolete ? "The Vault storage session ended. Reopen the editor." : "The vault is locked. Unlock it and reopen the editor.";
            },

            async save() {
                // Validate the form and prevent simultaneous submissions.
                if (!this.canAccessVault() || !state.ready || state.busy) return;
                const {id, description, passkeyId} = state;
                const label = state.label.trim() || id;
                if (!label) return void (state.error = "Passkey label is required.");
                if (!state.editing) {
                    if (!id) return void (state.error = "Passkey ID is required.");
                    if (!state.password) return void (state.error = "Enter the master password.");
                }

                state.error = "";
                state.busy = true;
                try {
                    if (state.editing) {
                        await vault.passkeys.update(passkeyId, {label, description}, preconditions);
                    } else {
                        // Keep the disabled password field populated while enrollment is pending.
                        await vault.passkeys.add({id, label, description, password:state.password});
                    }
                    if (this.canAccessVault()) await this.close();
                } catch (error) {
                    if (this.canAccessVault()) {
                        state.error = error?.message || (state.editing ? "Unable to update the passkey." : "Passkey enrollment failed.");
                    }
                } finally {
                    // Clear the password before making an open editor available for retry.
                    if (alive && !closing && !locked) {
                        state.password = "";
                        state.busy = false;
                    }
                }
            },

            async close() {
                // Clear the form before closing its stack entry.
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
