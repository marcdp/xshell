import {accountError, meetsPasswordMinimum, MIN_PASSWORD_LENGTH, watchVaultSession} from "./shared.js";

export default {
    contract: {
        description: "Change the current master password and lock Vault in all tabs."
    },

    meta: {
        title:"Change master password",
        icon:"x-password",
        classes:["size-compact"]
    },

    template: `
        <x-notice x-if="state.error" type="error" label="Change master password" x-attr:message="state.error"></x-notice>
        <x-notice x-if="state.busy" type="working" label="Changing password"></x-notice>
        <x-form x-if="!state.ready && state.error">
            <x-button slot="footer" label="Close" command="cancel"></x-button>
        </x-form>
        <x-form x-if="state.ready" command="save">
            <p x-text="state.passwordPolicy"></p>
            <p>Your existing Vault items and passkeys will remain unchanged. Vault will lock in all tabs after changing your password.</p>
            <x-datafields>
                <x-datafield ref="currentPassword" type="password" label="Current password" autocomplete="current-password" required autofocus x-attr:disabled="state.busy"></x-datafield>
                <x-datafield ref="newPassword" type="password" label="New password" autocomplete="new-password" required x-attr:disabled="state.busy"></x-datafield>
                <x-datafield ref="confirmPassword" type="password" label="Confirm new password" autocomplete="new-password" required x-attr:disabled="state.busy"></x-datafield>
            </x-datafields>
            <x-button slot="footer" class="cancel" label="Cancel" command="cancel" x-attr:disabled="state.busy"></x-button>
            <x-button slot="footer" class="submit" label="Change password" command="submit" x-attr:disabled="state.busy"></x-button>
        </x-form>
    `,

    state: {ready:false, busy:false, error:"", passwordPolicy:`Use at least ${MIN_PASSWORD_LENGTH} Unicode code points for the new password.`},

    controller({state, page, services}) {
        const accounts = services.resolve("accounts");
        const vault = accounts.vault;
        const lifetime = new AbortController();
        let session;
        return {
            async load() {
                // Only an unlocked Vault can change its master password.
                try {
                    const generation = vault.generationSignal;
                    await vault.ready();
                    generation.throwIfAborted();
                    if (vault.status !== "unlocked") throw Object.assign(new Error(), {code:"authentication-required"});
                    session = watchVaultSession(accounts, lifetime.signal, message => {
                        this.clearPasswords();
                        Object.assign(state, {ready:false, error:message});
                    });
                    session.throwIfAborted();
                    state.ready = true;
                } catch (error) {
                    if (!lifetime.signal.aborted) state.error = accountError(error, "Unable to open the password editor.");
                }
            },

            clearPasswords() {
                // Keep passwords in the form fields only.
                for (const name of ["currentPassword", "newPassword", "confirmPassword"]) {
                    const field = page.refs[name];
                    if (field) field.value = "";
                }
            },

            async save() {
                // Submit the exact credentials, then close after Vault acknowledges the change.
                if (!state.ready || state.busy || session?.aborted) return;
                const currentPassword = page.refs.currentPassword?.value;
                const newPassword = page.refs.newPassword?.value;
                if (!currentPassword) return void (state.error = "Enter the current master password.");
                if (!meetsPasswordMinimum(newPassword ?? "")) return void (state.error = state.passwordPolicy);
                if (newPassword !== page.refs.confirmPassword?.value) return void (state.error = "The new passwords do not match.");
                if (currentPassword === newPassword) return void (state.error = "Choose a password different from the current password.");

                state.error = "";
                state.busy = true;
                this.clearPasswords();
                try {
                    await vault.changePassword({currentPassword, newPassword});
                    if (!lifetime.signal.aborted && !accounts.generationSignal.aborted) await page.close();
                } catch (error) {
                    if (!lifetime.signal.aborted) state.error = accountError(error, "Unable to change the master password. Check the current password and try again.");
                } finally {
                    state.busy = false;
                }
            },

            unload() {
                lifetime.abort();
                this.clearPasswords();
            },

            cancel() {
                if (state.busy) return;
                this.clearPasswords();
                return page.close();
            }
        };
    }
};
