import {accountError, accountPage, displayDateTime, formatSessionDuration, openUnlock, passkeyEnrollmentSupported} from "./shared.js";

const sessionDurations = [15, 30, 60, 120, 240, 480, 1440, 4320, 10080, 43200, 0].map(minutes => ({
    value:String(minutes),
    label:minutes === 0 ? "Never automatically lock" : minutes === 1440 ? "24 hours" : formatSessionDuration(minutes)
}));

export default {
    contract: {
        description: "Manage Vault authentication, storage, and recovery."
    },

    meta: {
        title:"Accounts Vault",
        description:"Manage Vault authentication, storage, and recovery.",
        icon:"x-key"
    },

    template: `
        <x-notice x-if="state.error" type="error" label="Accounts Vault" x-attr:message="state.error"></x-notice>

        <x-notice x-if="state.resetProgress" type="working" label="Accounts maintenance" x-attr:message="state.resetProgress"></x-notice>

        <x-toolbar slot="header-actions" x-if="state.ready">
            <x-button x-if="state.status == 'locked'" label="Unlock vault" icon="x-key" command="openUnlock" x-attr:disabled="state.busy"></x-button>
            <x-button x-if="state.status == 'unlocked'" label="Lock" icon="x-lock" command="lock" x-attr:disabled="state.busy"></x-button>
        </x-toolbar>

        <x-datafields>

            <x-datafield x-if="state.ready" label="Status" description="Current status of the Vault">
                <x-empty x-if="state.status == 'uninitialized'" icon="x-password" label="Vault not initialized" message="The vault has not been initialized yet.">
                    <x-button label="Create vault" icon="x-key" command="openUnlock" x-attr:disabled="state.busy"></x-button>
                </x-empty>
                <x-empty x-elseif="state.status == 'unknown'" icon="x-lock" label="Vault unavailable">
                    <x-button label="Reconnect vault" command="reconnect" x-attr:disabled="state.busy"></x-button>
                </x-empty>
                <p x-elseif="state.status == 'locked'"><x-icon icon="x-lock"></x-icon> Locked</p>
                <p x-elseif="state.status == 'unlocked'">
                    <x-icon icon="x-unlock"></x-icon> Unlocked
                    <span x-if="state.sessionExpiresAt">
                        (session expires in <x-countdown x-attr:value="state.sessionExpiresAt" format="{d}d {hh}h {mm}m {ss}s"></x-countdown>)
                    </span>
                    <span x-else>(automatic locking disabled)</span>
                </p>
            </x-datafield>

        </x-datafields>


        <x-datafields>

            <x-datafield label="Master password" class="no-padding" x-if="state.status == 'unlocked'" description="Change your master password to unlock the vault.">
                <x-button class="light" label="Change master password" icon="x-password" command="changePassword" x-attr:disabled="state.busy"></x-button>
            </x-datafield>

            <x-datafield label="Passkeys" class="no-padding" collapsible x-if="state.status == 'unlocked'" description="Manage your passkeys to unlock the vault.">
                <x-notice x-if="state.loading" type="working" label="Loading passkeys"></x-notice>
                <x-notice x-if="state.inventoryErrors.passkeys" type="error" x-attr:message="state.inventoryErrors.passkeys"></x-notice>
                <x-listview view="details" aria-label="Passkeys" x-on:activate="editPasskey">
                    <x-listview-head>
                        <x-listview-column label="Passkey"></x-listview-column>
                        <x-listview-column label="Created" width="7em"></x-listview-column>
                        <x-listview-column label="Last used" width="10em"></x-listview-column>
                        <x-listview-column width="5em" style="text-align:right">
                            <x-button class="anchor" icon="x-add" tooltip="Add passkey" x-on:click="addPasskey" x-attr:disabled="state.busy || !state.passkeySupported"></x-button>
                        </x-listview-column>
                    </x-listview-head>
                    <x-listview-body>
                        <x-listview-item x-for="item in state.passkeys" x-key="id" x-attr:value="item.id" x-attr:path="item.id" x-attr:label="item.id"
                            x-attr:description="item.label" icon="x-key">
                            <span x-text="item.created"></span>
                            <span x-text="item.lastUsed"></span>
                            <div style="text-align:right">
                                <x-button class="anchor" icon="x-edit" tooltip="Edit" x-attr:data-id="item.id" x-on:click="editPasskey" x-attr:disabled="state.busy"></x-button>
                                <x-button class="anchor" icon="x-close" tooltip="Remove" x-attr:data-id="item.id" x-on:click="removePasskey" x-attr:disabled="state.busy"></x-button>
                            </div>
                        </x-listview-item>
                    </x-listview-body>
                </x-listview>
                <x-empty class="plain" x-if="!state.passkeys.length && !state.inventoryErrors.passkeys && !state.loading" icon="x-key" label="No passkeys"></x-empty>
            </x-datafield>

            <x-datafield type="select" label="Session duration" description="Changes apply the next time you unlock the vault." x-prop:domain="state.sessionDurations" x-model="state.sessionMinutes" x-on:change="saveSessionMinutes" x-attr:disabled="state.busy" x-if="state.status == 'unlocked'"></x-datafield>

            <x-datafield label="Reset Accounts Vault" class="no-padding" description="Delete confidential resources and authentication registrations in this Profile. Published Account metadata is preserved.">
                <x-button class="light" label="Reset vault" icon="x-reset" command="resetVault" x-attr:disabled="state.busy || state.resetProgress || state.invalid"></x-button>
            </x-datafield>
            <x-datafield label="Reset all Accounts" class="no-padding" description="Delete the entire Accounts database in this Profile, including Account metadata, resources and authentication registrations.">
                <x-button class="light" label="Reset all Accounts" icon="x-reset" command="resetAccounts" x-attr:disabled="state.busy || state.resetProgress || state.invalid"></x-button>
            </x-datafield>
        </x-datafields>
    `,

    state: {
        ready:false, busy:false, loading:false, error:"", status:"unknown", sessionExpiresAt:null, sessionMinutes:"", sessionDurations:[],
        inventoryErrors:{}, passkeySupported:false, passkeys:[], resetProgress:"", invalid:false
    },

    controller({state, accounts, dialog, bus, events, navigation, page}) {
        const vault = accounts.vault;
        const lifetime = new AbortController();
        const signal = AbortSignal.any([lifetime.signal, accounts.generationSignal]);
        let version = 0;

        return {
            async load() {
                // Observe the authoritative worker state without reconnecting on disconnect events.
                events.on(bus, "accounts:vault-status-changed", "sync");
                events.on(bus, "accounts:vault-generation-invalidated", "sync");
                events.on(bus, "accounts:vault-settings-changed", "syncSettings");
                events.on(bus, "accounts:resources-changed", event => {
                    if (event.detail.kind === "passkey") return this.sync();
                });
                events.on(bus, "accounts:reset-changed", event => this.showReset(event.detail));
                const invalidate = () => {
                    Object.assign(state, {invalid:true, ready:false, status:"unknown", passkeys:[], loading:false,
                        error:accountError(accounts.generationSignal.reason, "This Accounts Profile is no longer active.")});
                };
                if (accounts.generationSignal.aborted) return invalidate();
                events.on(accounts.generationSignal, "abort", invalidate);
                state.passkeySupported = passkeyEnrollmentSupported();
                await this.reconnect();
            },

            showReset({phase, scope}) {
                // Keep both forms disabled while maintenance is active across tabs.
                if (lifetime.signal.aborted) return;
                state.resetProgress = phase === "blocked" ? "Reset is waiting for other Accounts connections to close."
                    : ["preparing", "deleting"].includes(phase) ? "Resetting " + (scope === "vault" ? "Accounts Vault." : "all Accounts.") : "";
                if (phase === "failed") state.error = "The reset could not be confirmed. Check the current Accounts state before trying again.";
            },

            syncSettings() {
                // Include a persisted duration even when it is outside the presets.
                if (signal.aborted) return;
                const value = String(vault.sessionMinutes);
                state.sessionDurations = sessionDurations.some(option => option.value === value) ? sessionDurations
                    : [...sessionDurations, {value, label:formatSessionDuration(vault.sessionMinutes)}];
                state.sessionMinutes = value;
                state.sessionExpiresAt = vault.sessionExpiresAt;
            },

            async sync() {
                // Apply the synchronized snapshot and discard passkey reads from superseded sessions.
                if (signal.aborted) return;
                const observed = ++version;
                const access = AbortSignal.any([signal, vault.generationSignal, vault.sessionSignal]);
                state.ready = true;
                state.status = vault.status;
                this.syncSettings();
                if (vault.status !== "unlocked") {
                    Object.assign(state, {passkeys:[], inventoryErrors:{}, loading:false});
                    return;
                }
                const current = () => observed === version && !access.aborted;
                state.loading = true;
                try {
                    const records = await vault.passkeys.list();
                    if (!current()) return;
                    state.passkeys = records.map(({id, label, revision, createdAt, lastUsedAt, registration}) => ({
                        id, label:label === id ? "" : label, revision, registration,
                        created:displayDateTime(createdAt, {dateStyle:"short"}),
                        lastUsed:displayDateTime(lastUsedAt, {dateStyle:"short", timeStyle:"short"})
                    }));
                    state.inventoryErrors.passkeys = "";
                } catch (error) {
                    if (current()) {
                        state.passkeys = [];
                        state.inventoryErrors.passkeys = accountError(error, "Unable to load Vault passkeys.");
                    }
                } finally {
                    if (current()) state.loading = false;
                }
            },

            async reconnect() {
                // Show the worker's current status even when reconnection fails.
                if (signal.aborted || state.busy || state.resetProgress) return;
                state.busy = true;
                state.error = "";
                try {
                    try { await vault.ready(); }
                    finally { await this.sync(); }
                } catch (error) {
                    if (!signal.aborted) state.error = accountError(error, "The Accounts Vault operation failed.");
                } finally {
                    if (!lifetime.signal.aborted) state.busy = false;
                }
            },

            async saveSessionMinutes({event}) {
                // Restore the persisted selection if the change fails.
                if (signal.aborted || state.busy || state.resetProgress) return;
                const value = event.detail.newValue;
                if (state.status !== "unlocked" || Number(value) === vault.sessionMinutes ||
                    !state.sessionDurations.some(option => option.value === value)) return;
                state.busy = true;
                state.error = "";
                try {
                    try { await vault.setSessionMinutes(Number(value)); }
                    finally { this.syncSettings(); }
                } catch (error) {
                    if (!signal.aborted) state.error = accountError(error, "The Accounts Vault operation failed.");
                } finally {
                    if (!lifetime.signal.aborted) state.busy = false;
                }
            },

            async openUnlock() {
                // Keep one authentication dialog open and read the resulting Vault state.
                if (signal.aborted || state.busy || state.resetProgress) return;
                state.busy = true;
                state.error = "";
                try {
                    await openUnlock(accounts, dialog, signal);
                    await this.sync();
                } catch (error) {
                    if (!signal.aborted) state.error = accountError(error, "The Accounts Vault operation failed.");
                } finally {
                    if (!lifetime.signal.aborted) state.busy = false;
                }
            },

            async lock() {
                // Refresh the displayed status and inventory after the session is revoked.
                if (signal.aborted || state.busy || state.resetProgress) return;
                state.busy = true;
                state.error = "";
                try {
                    await vault.lock();
                    await this.sync();
                } catch (error) {
                    if (!signal.aborted) state.error = accountError(error, "The Accounts Vault operation failed.");
                } finally {
                    if (!lifetime.signal.aborted) state.busy = false;
                }
            },

            async open(editor, params = {}) {
                // Only open authentication editors for a usable Vault session.
                if (signal.aborted || state.busy || state.resetProgress || vault.status !== "unlocked") return;
                state.error = "";
                try {
                    await navigation.navigate({href:accountPage("accounts-vault-" + editor), page, open:"stack", params});
                } catch (error) {
                    if (!signal.aborted) state.error = accountError(error, "The Accounts Vault operation failed.");
                }
            },

            changePassword() { return this.open("password"); },

            addPasskey() { return this.open("passkey"); },

            editPasskey({event}) {
                const id = event.detail?.value ?? event.currentTarget.dataset.id;
                if (state.passkeys.some(item => item.id === id)) return this.open("passkey", {"passkey-id":id});
            },

            async removePasskey({event}) {
                // Bind confirmation to the registration and session from the visible row.
                if (signal.aborted || state.busy || state.resetProgress || vault.status !== "unlocked") return;
                const item = state.passkeys.find(row => row.id === event.currentTarget.dataset.id);
                if (!item) return;
                const access = AbortSignal.any([signal, vault.generationSignal, vault.sessionSignal]);
                state.busy = true;
                state.error = "";
                try {
                    const result = await dialog.confirm({title:"Remove passkey?", variant:"yesno",
                        message:"Permanently remove passkey '" + item.id + "'?"});
                    if (result !== "yes") return;
                    access.throwIfAborted();
                    await vault.passkeys.remove(item.id, {expectedRegistration:item.registration, expectedRevision:item.revision});
                    await this.sync();
                } catch (error) {
                    if (!signal.aborted) state.error = accountError(error, "The Accounts Vault operation failed.");
                } finally {
                    if (!lifetime.signal.aborted) state.busy = false;
                }
            },

            async resetVault() {
                // Reopen the Vault after clearing its resources and authentication registrations.
                if (signal.aborted || state.busy || state.resetProgress) return;
                state.busy = true;
                state.error = "";
                try {
                    const result = await dialog.confirm({title:"Reset Accounts Vault?", variant:"yesno",
                        message:"Permanently remove all Account resources and Vault authentication registrations in this Profile? Published Account metadata will be preserved."});
                    if (result !== "yes") return;
                    signal.throwIfAborted();
                    await vault.reset({confirm:true});
                    if (!signal.aborted) await vault.ready();
                    await this.sync();
                } catch (error) {
                    if (!signal.aborted) state.error = accountError(error, "The Accounts Vault operation failed.");
                } finally {
                    if (!lifetime.signal.aborted) state.busy = false;
                }
            },

            async resetAccounts() {
                // A full reset retires the Accounts generation and requires an application reload.
                if (signal.aborted || state.busy || state.resetProgress) return;
                state.busy = true;
                state.error = "";
                try {
                    const result = await dialog.confirm({title:"Reset all Accounts?", variant:"yesno",
                        message:"Permanently delete the entire Accounts database in this Profile? All Accounts, resources and Vault registrations will be deleted."});
                    if (result !== "yes") return;
                    signal.throwIfAborted();
                    await accounts.reset({confirm:true});
                    if (!lifetime.signal.aborted) state.error = "Accounts reset completed. Reload the application to use the new Accounts database.";
                } catch (error) {
                    if (!signal.aborted) state.error = accountError(error, "The Accounts Vault operation failed.");
                } finally {
                    if (!lifetime.signal.aborted) state.busy = false;
                }
            },

            unload() {
                lifetime.abort();
            }
        };
    }
};
