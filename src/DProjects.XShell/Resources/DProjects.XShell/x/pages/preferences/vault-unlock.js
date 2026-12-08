import {MIN_PASSWORD_LENGTH, currentVaultSession, meetsPasswordMinimum, observeVaultGeneration, vaultGenerationSignal, vaultSessionSignal} from "../../utils/vault/vault.js";
import {formatVaultSessionDuration} from "../../utils/format.js";

export default {
    meta: {
        title:"Unlock vault",
        icon:"x-key"
    },

    template: `
        <x-notice x-if="!state.obsolete && (!state.ready || state.busy)" type="working" x-attr:label="state.message"></x-notice>
        <x-notice x-if="state.obsolete" type="warning" label="Vault storage session ended" message="Close this dialog and reopen Vault to continue."></x-notice>
        <x-button x-if="state.obsolete" slot="cancel" class="cancel" label="Close" command="cancel"></x-button>
        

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
            <x-notice x-if="state.error && !state.busy" type="error" x-attr:label="state.setupPasskey ? 'Passkey setup error' : 'Authentication error'" x-attr:message="state.error"></x-notice>
            <x-button slot="footer" class="submit" label="Create vault" command="submit" x-attr:disabled="state.busy"></x-button>
            <x-button slot="cancel" class="cancel" label="Cancel" command="cancel" x-attr:disabled="state.busy"></x-button>
        </x-form>

        <x-form x-if="state.ready && state.setupPasskey && !state.busy" command="enrollPasskey">
            <h2>Vault created successfully</h2>
            <p>You can add a passkey to unlock your vault more easily next time. Your master password will remain available for recovery.</p>
            <x-notice x-if="state.error && !state.busy" type="error" x-attr:label="state.setupPasskey ? 'Passkey setup error' : 'Authentication error'" x-attr:message="state.error"></x-notice>
            <x-button slot="footer" class="submit" label="Create passkey" command="submit" x-attr:disabled="state.busy"></x-button>
            <x-button slot="cancel" class="cancel" label="Not now" command="skipPasskey" x-attr:disabled="state.busy"></x-button>
        </x-form>

        <x-form x-if="state.ready && !state.setupPasskey && state.status == 'locked' && !state.busy" command="authenticate">
            <x-datafields>
                <x-datafield x-if="state.credentials.length > 1" type="radios" label="Method" x-prop:domain="state.credentials" x-model="state.credential" required></x-datafield>
                <x-datafield x-if="state.credential == 'password'" type="password" label="Master password" autocomplete="current-password" required x-model="state.password"></x-datafield>
            </x-datafields>
            <x-notice x-if="state.error && !state.busy" type="error" x-attr:label="state.setupPasskey ? 'Passkey setup error' : 'Authentication error'" x-attr:message="state.error"></x-notice>
            <x-button slot="footer" class="submit" label="Unlock" command="submit" x-attr:disabled="state.busy"></x-button>
            <x-button slot="cancel" class="cancel" label="Cancel" command="cancel" x-attr:disabled="state.busy"></x-button>
        </x-form>
    `,

    state: {
        ready: false,
        obsolete: false,
        busy: false,
        error: "",
        status: "locked",
        message: "Working...",
        passwordPolicy: `Create a master password with at least ${MIN_PASSWORD_LENGTH} characters.`,
        password: "",
        confirmPassword: "",
        passkeySupported: false,
        passkeyEnrollmentSupported: false,
        setupPasskey: false,
        createPasskey: true,
        credential: "password",
        credentials: [],
        sessionDescription: ""
    },

    controller({state, page, vault, bus, events, postRender}) {
        let alive = true;
        let closing = false;
        let initializing = false;
        let enrollmentPassword = null;
        let enrollmentSession;
        const generation = vaultGenerationSignal(vault, page.context?.vaultGeneration);

        return {
            clearPasswords() {
                // Clear sensitive credentials from Page state.
                state.password = "";
                state.confirmPassword = "";
            },

            clearEnrollmentPassword() {
                // Release the master password retained for optional passkey enrollment.
                enrollmentPassword = null;
                enrollmentSession = undefined;
            },

            invalidateEnrollment() {
                // A fresh unlocked session cannot reuse the previous session's enrollment password.
                if (!this.canAuthenticate() || !state.setupPasskey) return;
                this.clearEnrollmentPassword();
                state.setupPasskey = false;
                state.status = vault.status;
                state.error = vault.status === "unlocked" ? "The Vault session changed before passkey setup completed."
                    : "The vault was locked before passkey setup completed. Unlock it to continue.";
            },

            canAuthenticate() {
                // Check the captured generation before using credentials or accepting asynchronous results.
                if (generation?.aborted || vault.resetProgress) this.invalidateGeneration();
                return alive && !closing && !state.obsolete;
            },

            invalidateGeneration() {
                // Discard password and passkey state without completing an old authentication interaction.
                if (!alive || closing || state.obsolete) return;
                this.clearPasswords();
                this.clearEnrollmentPassword();
                Object.assign(state, {obsolete:true, ready:false, busy:false, setupPasskey:false,
                    credentials:[], credential:"", sessionDescription:""});
            },

            async closeUnlocked() {
                // Close the dialog only when the Vault Service confirms an unlocked vault.
                if (!this.canAuthenticate() || initializing || state.setupPasskey || !currentVaultSession(vault)) return false;
                closing = true;
                this.clearPasswords();
                this.clearEnrollmentPassword();
                await page.close({unlocked:true});
                return true;
            },

            async execute(operation) {
                // Run one authentication operation and prevent duplicate submissions.
                if (!this.canAuthenticate() || state.busy) return;
                state.busy = true;
                state.error = "";

                try {
                    await operation();
                    if (alive && !closing) await this.closeUnlocked();
                } catch (error) {
                    if (this.canAuthenticate()) state.error = error?.message || "Authentication failed.";
                } finally {
                    this.clearPasswords();
                    if (alive) {
                        state.busy = false;
                        if (!closing && vault.status === "unlocked") await this.closeUnlocked();
                    }
                }
            },

            async load() {
                // Observe vault lifecycle changes.
                if (!observeVaultGeneration(page, vault, bus, events, () => this.invalidateGeneration(), generation)) return;
                events.on(bus, "vault:status-changed", "onStatusChanged");

                events.on(bus, "vault:settings-changed", "syncSessionDescription");

                // Detect browser support for WebAuthn authentication and enrollment.
                state.passkeySupported = globalThis.isSecureContext === true && typeof globalThis.navigator?.credentials?.get === "function";
                state.passkeyEnrollmentSupported = state.passkeySupported && typeof globalThis.navigator?.credentials?.create === "function";

                try {
                    // Wait for the vault to discover its state.
                    await vault.ready();
                    if (!this.canAuthenticate() || await this.closeUnlocked() || !this.canAuthenticate()) return;
                    this.syncSessionDescription();
                    state.status = vault.status;

                    // Load registered vault passkeys and append the master-password alternative.
                    const passkeys = state.status === "uninitialized" ? [] : await vault.passkeys.list();
                    if (!this.canAuthenticate() || await this.closeUnlocked() || !this.canAuthenticate()) return;

                    state.credentials = state.passkeySupported
                        ? passkeys.map(item => ({
                            value:`passkey:${item.id}`,
                            label:item.label,
                            description:item.description,
                            icon:"x-passkey"
                        }))
                        : [];
                    state.credentials.push({value:"password", label:"Master password", description:"Lorem ipsum", icon:"x-password"});
                    state.credential = state.credentials[0].value;

                    state.status = vault.status;
                    state.ready = true;
                    state.error = "";
                    if (state.status == "uninitialized") {
                        page.label = "Create vault";
                    } else if (state.status === "locked" && state.passkeySupported && passkeys.length === 1) {
                        postRender("authenticate");
                    }
                } catch (error) {
                    if (!this.canAuthenticate()) return;
                    state.status = vault.status;
                    state.credentials = [{value:"password", label:"Master password", description:"Lorem ipsum", "icon":"x-password"}];
                    state.credential = "password";
                    state.error = error?.message || "Unable to load the vault.";
                    state.ready = true;
                }
            },

            syncSessionDescription() {
                // Read the synchronized duration from Vault after the worker handshake or a settings event.
                if (!alive || closing || state.obsolete) return;
                const minutes = vault.sessionMinutes;
                state.sessionDescription = minutes === 0 ? "Vault will remain unlocked until explicitly locked or its SharedWorker terminates."
                    : `Vault will automatically lock after ${formatVaultSessionDuration(minutes)}.`;
            },

            unload() {
                // Clear sensitive Page state without locking the vault.
                alive = false;
                this.clearPasswords();
                this.clearEnrollmentPassword();
                state.setupPasskey = false;
                state.credentials = [];
            },

            async onStatusChanged() {
                // Handle external unlocking without interrupting an active operation.
                if (!this.canAuthenticate()) return;
                if (vault.status === "unlocked") {
                    if (!initializing && !state.setupPasskey && !state.busy) await this.closeUnlocked();
                } else {
                    // Terminate optional enrollment if the initialized vault becomes locked.
                    this.invalidateEnrollment();
                    state.status = vault.status;
                }
            },

            async initialize() {
                // Validate the master password and confirmation.
                if (!this.canAuthenticate() || state.busy) return;
                state.error = "";
                if (!state.password) return void (state.error = "Enter a master password.");
                if (!meetsPasswordMinimum(state.password)) {
                    return void (state.error = `The master password must contain at least ${MIN_PASSWORD_LENGTH} characters.`);
                }
                if (state.password !== state.confirmPassword) return void (state.error = "Passwords do not match.");

                // Preserve the password temporarily for initialization and optional passkey enrollment.
                const password = state.password;
                const createPasskey = state.createPasskey && state.passkeyEnrollmentSupported;
                enrollmentPassword = createPasskey ? password : null;
                this.clearPasswords();
                initializing = true;
                state.busy = true;

                try {
                    // Initialize the vault before offering passkey setup.
                    await vault.initialize({password});
                    if (!this.canAuthenticate()) return;
                    if (!currentVaultSession(vault)) throw new Error("The vault was locked during initialization.");
                    state.status = vault.status;

                    // Prepare optional passkey enrollment.
                    state.setupPasskey = createPasskey;
                    if (createPasskey) {
                        const session = enrollmentSession = vaultSessionSignal(vault, generation);
                        if (session) events.on(session, "abort", () => {
                            if (session === enrollmentSession) this.invalidateEnrollment();
                        });
                    }
                } catch (error) {
                    this.clearEnrollmentPassword();
                    if (this.canAuthenticate()) {
                        state.status = vault.status;
                        state.error = error?.message || "Vault initialization failed.";
                    }
                } finally {
                    initializing = false;
                    if (alive) {
                        state.busy = false;

                        // Continue passkey enrollment or complete initialization.
                        if (!closing && state.setupPasskey && vault.status === "unlocked") {
                            await this.enrollPasskey();
                        } else if (!closing && vault.status === "unlocked") {
                            await this.closeUnlocked();
                        }
                    }
                }
            },

            async enrollPasskey() {
                // Register the default passkey automatically or retry from the setup form.
                if (!this.canAuthenticate() || state.busy || !state.setupPasskey) return;
                const session = enrollmentSession;
                if (!currentVaultSession(vault, session)) return this.invalidateEnrollment();

                state.busy = true;
                state.error = "";
                state.message = "Registering passkey...";

                try {
                    await vault.passkeys.add({id:"this-device", label:"This device", description:"Use this device to unlock vault", password:enrollmentPassword});
                    if (!this.canAuthenticate()) return;
                    if (!currentVaultSession(vault, session)) return this.invalidateEnrollment();

                    state.setupPasskey = false;
                    this.clearEnrollmentPassword();
                    await this.closeUnlocked();
                } catch (error) {
                    if (this.canAuthenticate() && state.setupPasskey && currentVaultSession(vault, session)) {
                        state.error = error?.message || "Passkey registration failed.";
                    }
                } finally {
                    if (alive) state.busy = false;
                }
            },

            async skipPasskey() {
                // Finish a successful initialization without registering a passkey.
                if (!alive || closing || state.busy || !state.setupPasskey) return;
                state.setupPasskey = false;
                this.clearEnrollmentPassword();
                if (vault.status === "unlocked") await this.closeUnlocked();
                else {
                    state.status = vault.status;
                    state.error = "The vault was locked before setup completed. Unlock it to continue.";
                }
            },

            async authenticate() {
                // Validate the selected credential.
                if (!this.canAuthenticate() || state.busy) return;
                state.error = "";
                state.message = "Unlocking...";

                const credential = state.credentials.find(item => item.value === state.credential);
                if (!credential) return void (state.error = "Select a valid authentication method.");

                // Unlock with the selected master password.
                if (credential.value === "password") {
                    if (!state.password) return void (state.error = "Enter your master password.");
                    const password = state.password;
                    await this.execute(() => vault.unlock({password}));
                    return;
                }

                // Unlock with the selected registered passkey.
                if (!state.passkeySupported || !credential.value.startsWith("passkey:")) {
                    state.error = "Passkey authentication is not available.";
                    return;
                }

                const id = credential.value.substring("passkey:".length);
                await this.execute(() => vault.unlockWithPasskey({id}));
            },

            async cancel() {
                // Cancel authentication without changing the shared vault state.
                if (!alive || closing || state.busy) return;
                if (state.setupPasskey) return await this.skipPasskey();
                closing = true;
                this.clearPasswords();
                this.clearEnrollmentPassword();
                await page.close(null);
            }
        };
    }
};
