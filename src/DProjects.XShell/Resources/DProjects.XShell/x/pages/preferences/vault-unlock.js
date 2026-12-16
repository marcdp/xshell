import {MIN_PASSWORD_LENGTH, meetsPasswordMinimum, passkeyEnrollmentSupported} from "../../utils/vault.js";
import {formatSessionDuration} from "../../utils/format.js";

export default {
    meta: {
        title:"Unlock vault",
        icon:"x-key"
    },

    template: `
        <x-notice x-if="state.busy || (!state.ready && !state.error)" type="working" x-attr:label="state.message"></x-notice>
        <x-notice x-if="state.error" type="error" x-attr:label="state.setupPasskey ? 'Passkey setup' : 'Vault authentication'" x-attr:message="state.error"></x-notice>
        <x-form x-if="!state.ready && state.error">
            <x-button slot="footer" class="cancel" label="Cancel" command="cancel"></x-button>
        </x-form>

        <x-form x-if="state.ready && !state.setupPasskey && state.status == 'uninitialized' && !state.busy" command="initialize">
            <p x-text="state.passwordPolicy"></p>
            <x-datafields>
                <x-datafield type="password" label="Master password" autocomplete="new-password" required autofocus x-model="state.password"></x-datafield>
                <x-datafield type="password" label="Confirm master password" autocomplete="new-password" required x-model="state.confirmPassword"></x-datafield>
            </x-datafields>
            <x-details x-if="state.passkeyEnrollmentSupported" label="Advanced">
                <x-datafields>
                    <x-datafield type="checkbox" label="Set up a default passkey" x-model="state.createPasskey"></x-datafield>
                </x-datafields>
                <p x-if="state.ready && !state.busy && state.sessionDescription" x-text="state.sessionDescription"></p>
            </x-details>
            <x-button slot="footer" class="submit" label="Create vault" command="submit" x-attr:disabled="state.busy"></x-button>
            <x-button slot="cancel" class="cancel" label="Cancel" command="cancel" x-attr:disabled="state.busy"></x-button>
        </x-form>

        <x-form x-if="state.ready && state.setupPasskey && !state.busy" command="enrollPasskey">
            <h2>Vault created successfully</h2>
            <p>You can add a passkey to unlock your vault more easily next time. Your master password will remain available for recovery.</p>
            <x-button slot="footer" class="submit" label="Create passkey" command="submit" x-attr:disabled="state.busy"></x-button>
            <x-button slot="cancel" class="cancel" label="Not now" command="skipPasskey" x-attr:disabled="state.busy"></x-button>
        </x-form>

        <x-form x-if="state.ready && !state.setupPasskey && state.status == 'locked' && !state.busy" command="authenticate">
            <x-datafields>
                <x-datafield x-if="state.credentials.length > 1" type="radios" label="Method" x-prop:domain="state.credentials" x-model="state.credential" required></x-datafield>
                <x-datafield x-if="state.credential == 'password'" type="password" label="Master password" autocomplete="current-password" required x-model="state.password"></x-datafield>
            </x-datafields>
            <x-button slot="footer" class="submit" label="Unlock" command="submit" x-attr:disabled="state.busy"></x-button>
            <x-button slot="cancel" class="cancel" label="Cancel" command="cancel" x-attr:disabled="state.busy"></x-button>
        </x-form>
    `,

    state: {
        ready: false,
        busy: false,
        error: "",
        status: "locked",
        message: "Loading Vault...",
        passwordPolicy: `Create a master password with at least ${MIN_PASSWORD_LENGTH} characters.`,
        password: "",
        confirmPassword: "",
        passkeyEnrollmentSupported: false,
        setupPasskey: false,
        createPasskey: true,
        credential: "password",
        credentials: [],
        sessionDescription: ""
    },

    controller({state, page, vault}) {
        let enrollmentPassword;

        return {
            async load() {
                // Discover Vault status and offer the available authentication methods.
                try {
                    await vault.ready();
                    page.context?.vaultGeneration?.throwIfAborted();
                    state.status = vault.status;
                    if (state.status === "unlocked") return await this.closeUnlocked();

                    const passkeySupported = globalThis.isSecureContext === true && typeof globalThis.navigator?.credentials?.get === "function";
                    state.passkeyEnrollmentSupported = passkeyEnrollmentSupported();
                    this.syncSessionDescription();
                    if (state.status === "uninitialized") page.label = "Create vault";
                    else {
                        const passkeys = passkeySupported ? await vault.passkeys.list() : [];
                        state.credentials = [...passkeys.map(item => (
                            {value:"passkey:" + item.id, label:item.label && item.label !== item.id ? item.label : item.id, description:item.description, icon:"x-passkey"})), 
                            {value:"password", label:"Master password", description:"Use your master password to unlock the vault.", icon:"x-password"}
                        ];
                        state.credential = state.credentials[0].value;
                    }
                    state.ready = true;
                } catch (error) {
                    state.error = error?.message || "Unable to load Vault.";
                }
            },

            syncSessionDescription() {
                // Describe the configured duration for initialization.
                const minutes = vault.sessionMinutes;
                state.sessionDescription = minutes === 0 ? "Automatic locking is disabled."
                    : "Vault will automatically lock after " + formatSessionDuration(minutes) + ".";
            },

            async initialize() {
                // Initialize once, then optionally enroll a default passkey.
                if (state.busy) return;
                const password = state.password;
                if (!password) return void (state.error = "Enter a master password.");
                if (!meetsPasswordMinimum(password)) return void (state.error = state.passwordPolicy);
                if (password !== state.confirmPassword) return void (state.error = "Passwords do not match.");
                state.message = "Creating vault...";
                state.error = "";
                state.busy = true;
                this.clearPasswords();
                try {
                    page.context?.vaultGeneration?.throwIfAborted();
                    await vault.initialize({password});
                    state.status = vault.status;
                    if (state.createPasskey && state.passkeyEnrollmentSupported) {
                        enrollmentPassword = password;
                        state.setupPasskey = true;
                    } else await this.closeUnlocked();
                } catch (error) {
                    state.error = error?.message || "Unable to create Vault.";
                } finally {
                    state.busy = false;
                }
                if (state.setupPasskey) await this.enrollPasskey();
            },

            async enrollPasskey() {
                // Enrollment can be retried explicitly or skipped after successful initialization.
                if (state.busy || !state.setupPasskey) return;
                state.message = "Registering passkey...";
                state.error = "";
                state.busy = true;
                try {
                    page.context?.vaultGeneration?.throwIfAborted();
                    await vault.passkeys.add({id:"this-device", label:"This device", description:"Use this device to unlock vault", password:enrollmentPassword});
                    await this.closeUnlocked();
                } catch (error) {
                    state.error = error?.message || "Passkey registration failed.";
                } finally {
                    state.busy = false;
                }
            },

            async authenticate() {
                // Unlock using the selected password or passkey.
                if (state.busy || !state.ready) return;
                const password = state.password;
                if (state.credential === "password" && !password) return void (state.error = "Enter your master password.");
                state.message = "Unlocking...";
                state.error = "";
                state.busy = true;
                this.clearPasswords();
                try {
                    page.context?.vaultGeneration?.throwIfAborted();
                    if (state.credential === "password") await vault.unlock({password});
                    else await vault.unlockWithPasskey({id:state.credential.slice("passkey:".length)});
                    await this.closeUnlocked();
                } catch (error) {
                    state.error = error?.message || "Authentication failed.";
                } finally {
                    state.busy = false;
                }
            },

            clearPasswords() {
                state.password = "";
                state.confirmPassword = "";
            },

            unload() {
                this.clearPasswords();
                enrollmentPassword = undefined;
            },

            closeUnlocked() {
                // Keep the dialog's result contract for interactive Vault callers.
                if (vault.status !== "unlocked") throw new Error("Vault is locked.");
                state.setupPasskey = false;
                this.unload();
                return page.close({unlocked:true});
            },

            skipPasskey() { return this.cancel(); },

            cancel() {
                if (state.busy) return;
                if (state.setupPasskey && vault.status === "unlocked") return this.closeUnlocked();
                this.unload();
                return page.close(null);
            }
        };
    }
};
