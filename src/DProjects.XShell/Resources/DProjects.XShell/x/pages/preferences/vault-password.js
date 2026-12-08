import {MIN_PASSWORD_LENGTH, meetsPasswordMinimum} from "../../utils/vault/vault.js";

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
        <x-form x-if="state.ready" command="save">
            <p x-text="state.passwordPolicy"></p>
            <p>Your existing Vault items and passkeys will remain unchanged. Vault will lock in all tabs after changing your password.</p>
            <x-datafields>
                <x-datafield ref="currentPassword" type="password" label="Current password" autocomplete="current-password" required autofocus x-attr:disabled="state.busy"></x-datafield>
                <x-datafield ref="newPassword" type="password" label="New password" autocomplete="new-password" required x-attr:disabled="state.busy"></x-datafield>
                <x-datafield ref="confirmPassword" type="password" label="Confirm new password" autocomplete="new-password" required x-attr:disabled="state.busy"></x-datafield>
            </x-datafields>
            <x-button slot="footer" class="submit" label="Change password" command="submit" x-attr:disabled="state.busy"></x-button>
            <x-button slot="cancel" class="cancel" label="Cancel" command="cancel" x-attr:disabled="state.busy"></x-button>
        </x-form>
        <x-button x-if="!state.ready" class="cancel" label="Cancel" command="cancel" x-attr:disabled="state.busy"></x-button>
    `,

    state: {ready:false, busy:false, error:"", passwordPolicy:`Use at least ${MIN_PASSWORD_LENGTH} Unicode code points for the new password.`},

    controller({state, page, vault}) {
        return {
            async load() {
                // Only an unlocked Vault can change its master password.
                try {
                    await vault.ready();
                    if (vault.status !== "unlocked") throw new Error("Unlock Vault before changing the master password.");
                    state.ready = true;
                } catch (error) {
                    state.error = error?.message || "Unable to open the password editor.";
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
                if (!state.ready || state.busy) return;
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
                    await page.close();
                } catch (error) {
                    state.error = error?.message === "Invalid master password or damaged Vault."
                        ? "The current password could not be verified." : error?.message || "Unable to change the master password.";
                } finally {
                    state.busy = false;
                }
            },

            cancel() {
                if (state.busy) return;
                this.clearPasswords();
                return page.close();
            }
        };
    }
};
