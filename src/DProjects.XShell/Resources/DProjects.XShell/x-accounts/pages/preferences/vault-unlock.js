import {accountError, formatSessionDuration, meetsPasswordMinimum, MIN_PASSWORD_LENGTH, passkeyEnrollmentSupported} from "./shared.js";

const passwordMethod = {value:"password", label:"Master password", description:"Use your master password to unlock the vault.", icon:"x-password"};

export default {
    meta: {
        title:"Unlock Accounts Vault",
        icon:"x-key"
    },

    template: `
        <x-notice x-if="state.busy || (!state.ready && !state.error)" type="working" x-attr:label="state.message"></x-notice>
        <x-notice x-if="state.error" type="error" x-attr:label="state.setupPasskey ? 'Passkey setup' : 'Vault authentication'" x-attr:message="state.error"></x-notice>
        <x-notice x-if="state.passkeyWarning" type="warning" label="Passkeys unavailable" message="Unable to list Passkeys. You can still unlock with your master password."></x-notice>
        <x-form x-if="!state.ready && state.error">
            <x-button slot="footer" class="cancel" label="Cancel" command="cancel"></x-button>
        </x-form>

        <x-form x-if="state.ready && !state.setupPasskey && state.status == 'uninitialized' && !state.busy" command="initialize">
            <p x-text="state.passwordPolicy"></p>
            <x-datafields>
                <x-datafield type="password" ref="password" label="Master password" autocomplete="new-password" required autofocus></x-datafield>
                <x-datafield type="password" ref="confirmPassword" label="Confirm master password" autocomplete="new-password" required></x-datafield>
            </x-datafields>
            <x-details x-if="state.passkeyEnrollmentSupported" label="Advanced">
                <x-datafields>
                    <x-datafield type="checkbox" label="Set up a default passkey" x-model="state.createPasskey"></x-datafield>
                </x-datafields>
                <p x-if="state.ready && !state.busy && state.sessionDescription" x-text="state.sessionDescription"></p>
            </x-details>
            <x-button slot="footer" class="cancel" label="Cancel" command="cancel" x-attr:disabled="state.busy"></x-button>
            <x-button slot="footer" class="submit" label="Create vault" command="submit" x-attr:disabled="state.busy"></x-button>
        </x-form>

        <x-form x-if="state.ready && state.setupPasskey && !state.busy" command="enrollPasskey">
            <h2>Vault created successfully</h2>
            <p>You can add a passkey to unlock your vault more easily next time. Your master password will remain available for recovery.</p>
            <x-button slot="footer" class="cancel" label="Not now" command="cancel" x-attr:disabled="state.busy"></x-button>
            <x-button slot="footer" class="submit" label="Create passkey" command="submit" x-attr:disabled="state.busy"></x-button>
        </x-form>

        <x-form x-if="state.ready && !state.setupPasskey && state.status == 'locked' && !state.busy" command="authenticate">
            <x-datafields>
                <x-datafield x-if="state.credentials.length > 1" type="radios" label="Method" x-prop:domain="state.credentials" x-model="state.credential" required></x-datafield>
                <x-datafield x-if="state.credential == 'password'" type="password" ref="password" label="Master password" autocomplete="current-password" required></x-datafield>
            </x-datafields>
            <x-button slot="footer" class="cancel" label="Cancel" command="cancel" x-attr:disabled="state.busy"></x-button>
            <x-button slot="footer" class="submit" label="Unlock" command="submit" x-attr:disabled="state.busy"></x-button>
        </x-form>
    `,

    state: {
        ready: false,
        busy: false,
        error: "",
        passkeyWarning: false,
        status: "locked",
        message: "Loading Vault...",
        passwordPolicy: `Create a master password with at least ${MIN_PASSWORD_LENGTH} characters.`,
        passkeyEnrollmentSupported: false,
        setupPasskey: false,
        createPasskey: false,
        credential: "password",
        credentials: [],
        sessionDescription: ""
    },

    controller({state, page, services, bus, events}) {
        const accounts = services.resolve("accounts");
        const vault = accounts.vault;
        const lifetime = new AbortController();
        const generation = page.context?.vaultGeneration ?? vault.generationSignal;
        const signal = AbortSignal.any([lifetime.signal, generation, accounts.generationSignal]);
        let enrollmentPassword, lockedSession;

        return {
            async load() {
                // Invalidate the prompt and clear any credential draft when its backing generation is lost.
                const invalidate = () => {
                    if (lifetime.signal.aborted) return;
                    this.clearCredentials();
                    Object.assign(state, {ready:false, setupPasskey:false, passkeyWarning:false, error:"The Accounts Vault context changed. Reopen this dialog."});
                };
                if (signal.aborted) return invalidate();
                signal.addEventListener("abort", invalidate, {once:true, signal:lifetime.signal});
                events.on(bus, "accounts:vault-status-changed", () => {
                    if (!signal.aborted && !state.busy && !state.setupPasskey) return this.sync();
                });
                try {
                    signal.throwIfAborted();
                    await vault.ready();
                    await this.sync();
                } catch (error) {
                    if (!signal.aborted) state.error = accountError(error, "Unable to load Accounts Vault.");
                }
            },

            mount() {
                // A tab can unlock the Vault before this prompt has a host to close.
                if (!signal.aborted && vault.status === "unlocked") return this.closeUnlocked();
            },

            sync() {
                // Build the password form from the current status without waiting for Passkey discovery.
                signal.throwIfAborted();
                const session = vault.sessionSignal;
                if (vault.status === "locked" && lockedSession === session) return;
                if (state.status !== vault.status || lockedSession) this.clearPasswords();
                lockedSession = vault.status === "locked" ? session : undefined;
                state.status = vault.status;
                state.passkeyWarning = false;
                if (state.status === "unlocked") {
                    if (page.host) return this.closeUnlocked();
                    return;
                }
                state.passkeyEnrollmentSupported = passkeyEnrollmentSupported();
                const minutes = vault.sessionMinutes;
                state.sessionDescription = minutes === 0 ? "Automatic locking is disabled."
                    : "Vault will automatically lock after " + formatSessionDuration(minutes) + ".";
                if (state.status === "uninitialized") page.label = "Create Accounts Vault";
                else if (state.status === "locked") {
                    page.label = "Unlock Accounts Vault";
                    state.credentials = [passwordMethod];
                    state.credential = passwordMethod.value;
                    if (globalThis.isSecureContext && typeof navigator.credentials?.get === "function") void this.discoverPasskeys(session);
                } else {
                    Object.assign(state, {ready:false, error:"Accounts Vault is unavailable."});
                    return;
                }
                state.ready = true;
            },

            async discoverPasskeys(session) {
                // Apply discovery only to the same locked session and keep a password draft intact.
                const current = () => !signal.aborted && !session.aborted && lockedSession === session && vault.status === "locked";
                try {
                    const passkeys = await vault.passkeys.list();
                    if (!current()) return;
                    state.credentials = [...passkeys.map(item => (
                        {value:"passkey:" + item.id, label:item.label || item.id, description:item.description, icon:"x-passkey"})), passwordMethod];
                    if (!state.busy && !state.error && !(page.host && page.refs.password?.value)) state.credential = state.credentials[0].value;
                } catch {
                    if (current()) state.passkeyWarning = true;
                }
            },

            async initialize() {
                // Initialize once and offer optional enrollment as a separate user action.
                if (signal.aborted || state.busy || state.status !== "uninitialized") return;
                const password = page.refs.password?.value ?? "";
                if (!meetsPasswordMinimum(password)) return void (state.error = state.passwordPolicy);
                if (password !== page.refs.confirmPassword?.value) return void (state.error = "Passwords do not match.");
                this.clearPasswords();
                Object.assign(state, {busy:true, error:"", message:"Creating vault..."});
                try {
                    await vault.initialize({password});
                    signal.throwIfAborted();
                    if (vault.status !== "unlocked") throw new Error();
                    state.status = vault.status;
                    if (state.createPasskey && state.passkeyEnrollmentSupported) {
                        const session = vault.sessionSignal;
                        enrollmentPassword = password;
                        state.setupPasskey = true;
                        session.addEventListener("abort", () => {
                            this.clearCredentials();
                            Object.assign(state, {ready:false, setupPasskey:false, error:"The Accounts Vault session ended. Reopen this dialog."});
                        }, {once:true, signal});
                    } else await this.closeUnlocked();
                } catch (error) {
                    if (!signal.aborted) {
                        state.error = accountError(error, "Unable to create Accounts Vault. Check its current status before trying again.");
                        if (vault.status === "locked") this.sync();
                    }
                } finally {
                    if (!lifetime.signal.aborted) state.busy = false;
                }
            },

            async enrollPasskey() {
                // Enrollment requires the original setup session and forgets the password on exit.
                if (signal.aborted || state.busy || !state.setupPasskey || vault.status !== "unlocked") return;
                Object.assign(state, {busy:true, error:"", message:"Registering passkey..."});
                try {
                    await vault.passkeys.add({id:"this-device", label:"This device", description:"Use this device to unlock Accounts Vault", password:enrollmentPassword});
                    if (!signal.aborted) await this.closeUnlocked();
                } catch (error) {
                    if (!signal.aborted && state.setupPasskey) {
                        state.error = accountError(error, "Passkey registration did not finish. You can continue with the master password.");
                        if (error?.code === "accounts-mutation-indeterminate") {
                            this.clearCredentials();
                            Object.assign(state, {ready:false, setupPasskey:false});
                        }
                    }
                } finally {
                    if (!lifetime.signal.aborted) state.busy = false;
                }
            },

            async authenticate() {
                // Use the selected password or registration for one explicit authentication attempt.
                if (signal.aborted || state.busy || !state.ready || state.status !== "locked") return;
                const password = page.refs.password?.value;
                if (state.credential === "password" && !password) return void (state.error = "Enter your master password.");
                this.clearPasswords();
                Object.assign(state, {busy:true, error:"", message:"Unlocking..."});
                try {
                    if (state.credential === "password") await vault.unlock({password});
                    else await vault.unlockWithPasskey({id:state.credential.slice("passkey:".length)});
                    if (!signal.aborted) await this.closeUnlocked();
                } catch (error) {
                    if (!signal.aborted) {
                        state.error = accountError(error, "Authentication failed or was canceled. Check your password or select another method.");
                    }
                } finally {
                    if (!lifetime.signal.aborted) {
                        state.busy = false;
                        if (!signal.aborted && (vault.status !== "locked" || lockedSession !== vault.sessionSignal)) this.sync();
                    }
                }
            },

            clearPasswords() {
                // The Page exposes refs only once it has mounted.
                if (!page.host) return;
                for (const name of ["password", "confirmPassword"]) {
                    const field = page.refs[name];
                    if (field) field.value = "";
                }
            },

            clearCredentials() {
                this.clearPasswords();
                enrollmentPassword = undefined;
            },

            unload() {
                lifetime.abort();
                this.clearCredentials();
            },

            closeUnlocked() {
                signal.throwIfAborted();
                if (vault.status !== "unlocked") throw Object.assign(new Error(), {code:"authentication-required"});
                this.unload();
                return page.close({unlocked:true});
            },

            cancel() {
                if (state.busy) return;
                if (!signal.aborted && vault.status === "unlocked") return this.closeUnlocked();
                this.unload();
                return page.close();
            }
        };
    }
};
