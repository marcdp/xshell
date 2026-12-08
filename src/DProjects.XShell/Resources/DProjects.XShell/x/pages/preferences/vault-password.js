import {MIN_PASSWORD_LENGTH, currentVaultSession, meetsPasswordMinimum, observeVaultGeneration, vaultGenerationSignal, vaultSessionSignal} from "../../utils/vault/vault.js";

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

    controller({state, page, vault, bus, events}) {
        let alive = true;
        let closing = false;
        let observing = false;
        let invalidated = false;
        const generation = vaultGenerationSignal(vault, page.context?.vaultGeneration);
        const session = vaultSessionSignal(vault, generation, page.context?.vaultSession);
        const guardClose = event => {
            // Back, backdrop and Escape share this event before the host handles it.
            if (state.busy) event.stopImmediatePropagation();
        };

        return {
            async load() {
                // Do not display credential inputs without an unlocked session.
                if (!observeVaultGeneration(page, vault, bus, events, () => this.invalidateGeneration(), generation)) return;
                if (session) events.on(session, "abort", () => this.onStatusChanged());
                events.on(bus, "vault:status-changed", event => this.onStatusChanged(event));
                try {
                    await vault.ready();
                    if (!alive || closing || invalidated) return;
                    observing = true;
                    if (!currentVaultSession(vault, session)) return this.onStatusChanged();
                    state.ready = true;
                } catch {
                    if (alive && !closing && !invalidated) state.error = "Unable to open the Vault password editor.";
                }
            },

            clearPasswords() {
                // Keep passwords in the fields only, never in Page state, context or a close result.
                if (!page.host) return;
                for (const name of ["currentPassword", "newPassword", "confirmPassword"]) {
                    const field = page.refs[name];
                    if (field) field.value = "";
                }
            },

            mount() {
                // Intercept the stack's close request before the host's default listener.
                page.host.addEventListener("queryClose", guardClose, true);
            },

            unmount() {
                // Release the close guard and invalidate pending work if navigation removed the editor.
                page.host?.removeEventListener("queryClose", guardClose, true);
                this.clearPasswords();
                if (!alive || !state.busy) return;
                invalidated = true;
                state.ready = state.busy = false;
                state.error = "The change was not confirmed in this editor. Check which password unlocks Vault.";
            },

            unload() {
                // Clear the form and ignore completions once the stack entry is disposed.
                alive = false;
                this.unmount();
            },

            onStatusChanged(event) {
                // Always discard the form on session changes, even when a new session is already unlocked.
                if (!alive || closing || !observing || invalidated) return;
                const locked = (event?.detail?.status ?? vault.status) !== "unlocked";
                this.clearPasswords();
                state.ready = false;
                if (locked && state.busy) return; // Only the RPC acknowledgement can confirm this submission committed.
                invalidated = true;
                state.error = locked ? "Vault is locked. Unlock it and reopen the editor." : "The Vault session changed. Reopen the editor.";
            },

            invalidateGeneration() {
                // Suppress late acknowledgements and release all credential inputs.
                if (!alive || closing || invalidated) return;
                invalidated = true;
                this.clearPasswords();
                state.ready = state.busy = false;
                state.error = "The Vault storage session ended. Reopen the editor.";
            },

            async save() {
                // Read the fields directly and submit precisely the two Service credentials.
                if (!alive || closing || invalidated || !page.host || !state.ready || state.busy) return;
                if (!currentVaultSession(vault, session)) return this.onStatusChanged();
                try {
                    let pending;
                    {
                        const currentPassword = page.refs.currentPassword?.value;
                        const newPassword = page.refs.newPassword?.value;
                        if (!currentPassword) return void (state.error = "Enter the current master password.");
                        if (!meetsPasswordMinimum(newPassword ?? "")) {
                            return void (state.error = `The new master password must contain at least ${MIN_PASSWORD_LENGTH} Unicode code points.`);
                        }
                        if (newPassword !== page.refs.confirmPassword?.value) return void (state.error = "The new passwords do not match.");
                        if (currentPassword === newPassword) return void (state.error = "Choose a password different from the current password.");
                        state.error = "";
                        state.busy = true;
                        this.clearPasswords();
                        pending = vault.changePassword({currentPassword, newPassword});
                    }
                    await pending;
                } catch (error) {
                    // Report local, sanitized messages; a lost acknowledgement does not prove rollback.
                    if (!alive || closing) return;
                    state.busy = false;
                    if (generation?.aborted || vault.resetProgress) this.invalidateGeneration();
                    if (invalidated) return;
                    if (!state.ready || !currentVaultSession(vault, session)) {
                        invalidated = true;
                        state.error = "Vault locked before the change was confirmed. Check which password unlocks it.";
                    } else if (error?.message === "The new master password must be cryptographically different from the current password.") {
                        state.error = error.message;
                    } else {
                        state.error = error?.message === "Invalid master password or damaged Vault."
                            ? "The current password could not be verified." : "Unable to change the master password.";
                    }
                    return;
                }
                // Only a current acknowledgement can close the editor after the worker's own lock.
                if (!alive || closing) return;
                if (generation?.aborted || vault.resetProgress) this.invalidateGeneration();
                if (invalidated) state.busy = false;
                else await this.close();
            },

            async close() {
                // Acknowledge nothing through the stack result and make late RPC completions inert.
                if (!alive || closing) return;
                closing = true;
                invalidated = true;
                this.clearPasswords();
                state.ready = state.busy = false;
                try { await page.close(); }
                catch {
                    if (!alive) return;
                    closing = false;
                    state.error = "Unable to close the editor. Try Cancel again.";
                }
            },

            async cancel() {
                // Wait for the worker result before allowing normal cancellation.
                if (state.busy) return;
                await this.close();
            }
        };
    }
};
