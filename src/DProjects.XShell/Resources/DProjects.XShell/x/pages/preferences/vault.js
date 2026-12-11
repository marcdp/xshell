import {displayDate, displayDateTime} from "../../utils/identity.js";
import {connectionTestDisplay, passkeyEnrollmentSupported} from "../../utils/vault.js";
import {formatSessionDuration} from "../../utils/format.js";

const sessionDurations = [15, 30, 60, 120, 240, 480, 1440, 4320, 10080, 43200, 0].map(minutes => ({
    value:String(minutes),
    label:minutes === 0 ? "Never automatically lock" : minutes === 1440 ? "24 hours" : formatSessionDuration(minutes)
}));

export default {
    contract: {
        description: "Manage Vault authentication, storage, and recovery."
    },

    meta: {
        title:"Vault",
        description:"Manage Vault authentication, storage, and recovery.",
        icon:"x-key"
    },

    style: `
    `,

    template: `
        <x-notice x-if="state.error" type="error" label="Vault" x-attr:message="state.error"></x-notice>

        <x-toolbar slot="header-actions" x-if="state.ready">
            <x-button x-if="state.status == 'locked'" label="Unlock vault" icon="x-key" command="openUnlock" x-attr:disabled="state.busy"></x-button>
            <x-button x-if="state.status == 'unlocked'" label="Lock" icon="x-lock" command="lock" x-attr:disabled="state.busy"></x-button>
        </x-toolbar>

        <x-datafields>

            <x-datafield x-if="state.ready" label="Status" description="Current status of the Vault">
                <x-empty x-if="state.status == 'uninitialized'" icon="x-password" label="Vault not initialized" message="The vault has not been initialized yet.">
                    <x-button label="Create vault" icon="x-key" command="openUnlock" x-attr:disabled="state.busy"></x-button>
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


        <x-datafields x-if="state.status != 'uninitialized'">

            <x-datafield label="Master password" class="no-padding" x-if="state.status == 'unlocked'" description="Change your master password to secure your vault.">
                <x-button class="light" label="Change master password" icon="x-password" command="changePassword" x-attr:disabled="state.busy"></x-button>
            </x-datafield>

            <x-datafield label="Passkeys" class="no-padding" collapsible x-if="state.status == 'unlocked'" description="Manage your passkeys to unlock the vault.">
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

            <x-datafield x-if="state.status == 'unlocked' && (state.orphans.length > 0 || state.inventoryErrors.orphans)" label="Verified orphans" class="no-padding" collapsible description="Resources that are verified but orphaned, and can be safely removed.">
                <x-notice x-if="state.inventoryErrors.orphans" type="error" x-attr:message="state.inventoryErrors.orphans"></x-notice>
                <x-listview view="details" aria-label="Verified orphans" class="orphans">
                    <x-listview-head>
                        <x-listview-column label="Resource"></x-listview-column>
                        <x-listview-column label="Collection" width="8em"></x-listview-column>
                        <x-listview-column label="Original Identity UUID" width="20em"></x-listview-column>
                        <x-listview-column label="Last used" width="10em"></x-listview-column>
                        <x-listview-column label="Last tested" width="8em"></x-listview-column>
                        <x-listview-column label="Test result" width="8em"></x-listview-column>
                        <x-listview-column width="5em"></x-listview-column>
                    </x-listview-head>
                    <x-listview-body>
                        <x-listview-item x-for="item in state.orphans" x-key="rowId" x-attr:path="item.rowId" x-attr:label="item.name"
                            x-attr:description="item.label" x-attr:icon="item.icon">
                            <span x-text="item.kind"></span>
                            <span x-text="item.identityId"></span>
                            <span x-text="item.lastUsed"></span>
                            <span x-text="item.lastTested"></span>
                            <span>
                                <x-icon x-if="item.lastTestSucceeded == true" icon="x-success" style="color:var(--x-notice-color-success)"></x-icon>
                                <x-icon x-if="item.lastTestSucceeded == false" icon="x-error" style="color:var(--x-notice-color-error)"></x-icon>
                                <span x-text="item.lastTestResult"></span>
                            </span>
                            <div style="text-align:right">
                                <x-button class="anchor" icon="x-close" tooltip="Remove" x-on:click="removeOrphan" x-attr:data-id="item.rowId"
                                    x-attr:disabled="state.busy"></x-button>
                            </div>
                        </x-listview-item>
                    </x-listview-body>
                </x-listview>
                <x-empty class="plain" x-if="!state.orphansLoading && !state.inventoryErrors.orphans && !state.orphans.length"
                    label="No verified orphans" icon="x-key"></x-empty>
            </x-datafield>

            <x-datafield label="Reset" class="no-padding"                    
                description="Resetting Vault permanently removes confidential resources and local authentication registrations for this Profile. Independent Identities are preserved.">
                <x-button class="light" label="Reset vault" icon="x-reset" command="resetVault" x-attr:disabled="state.busy"></x-button>
            </x-datafield>

            <x-datafield type="select" label="Session duration" description="Changes apply the next time you unlock the vault." x-prop:domain="state.sessionDurations" x-model="state.sessionMinutes" x-on:change="saveSessionMinutes" x-attr:disabled="state.busy" x-if="state.status == 'unlocked'"></x-datafield>

        </x-datafields>
        
    `,

    state: {
        ready:false, busy:false, loading:false, error:"", status:"", sessionExpiresAt:null, sessionMinutes:"", sessionDurations:[],
        inventoryErrors:{}, passkeySupported:false, passkeys:[], orphans:[], orphansLoading:false
    },

    controller({state, vault, dialog, bus, events, navigation, page}) {
        const collections = {connections:"connection", certificates:"certificate", keys:"key", secrets:"secret"};
        const orphanIcons = {connections:"x-link", certificates:"x-file", keys:"x-key", secrets:"x-password"};

        return {
            async load() {
                // Refresh on ordinary Service notifications.
                events.on(bus, "vault:status-changed", "refresh");
                events.on(bus, "vault:changed", "refresh");
                events.on(bus, "vault:settings-changed", "syncSettings");
                events.on(bus, "identities:changed", "refresh");
                state.passkeySupported = passkeyEnrollmentSupported();
                await this.refresh();
            },

            syncSettings() {
                // Include a persisted duration even when it is outside the presets.
                const value = String(vault.sessionMinutes);
                state.sessionDurations = sessionDurations.some(option => option.value === value) ? sessionDurations
                    : [...sessionDurations, {value, label:formatSessionDuration(vault.sessionMinutes)}];
                state.sessionMinutes = value;
                state.sessionExpiresAt = vault.sessionExpiresAt;
            },

            async refresh() {
                // Show the session before reading its inventories.
                try {
                    await vault.ready();
                    state.ready = true;
                    state.error = "";
                    state.status = vault.status;
                    this.syncSettings();
                    if (state.status !== "unlocked") {
                        Object.assign(state, {passkeys:[], orphans:[], inventoryErrors:{}});
                        return;
                    }
                    await Promise.all([this.loadPasskeys(), this.loadOrphans()]);
                } catch (error) {
                    state.error = error?.message || "Unable to load Vault.";
                }
            },

            async loadPasskeys() {
                // Format registration metadata for the table and exact removal action.
                state.loading = true;
                try {
                    const records = await vault.passkeys.list();
                    if (vault.status !== "unlocked") return;
                    state.passkeys = records.map(({id, label, revision, createdAt, lastUsedAt, registration}) => ({
                        id, label:label === id ? "" : label, revision, registration,
                        created:new Date(createdAt).toLocaleDateString(),
                        lastUsed:displayDateTime(lastUsedAt, {dateStyle:"short", timeStyle:"short"})
                    }));
                    state.inventoryErrors.passkeys = "";
                } catch (error) {
                    state.passkeys = [];
                    state.inventoryErrors.passkeys = error?.message || "Unable to load Vault passkeys.";
                } finally {
                    state.loading = false;
                }
            },

            async loadOrphans() {
                // Inspect verified orphans without exposing confidential material.
                state.orphansLoading = true;
                try {
                    const records = await vault.orphans.list();
                    if (vault.status !== "unlocked") return;
                    state.orphans = records.map(record => {
                        const {collection, id, identityId, revision, name, label, lastUsedAt} = record;
                        return {rowId:collection + ":" + id, collection, id, identityId, revision, name, label:label === name ? "" : label,
                            kind:collections[collection], icon:orphanIcons[collection], lastUsed:displayDate(lastUsedAt),
                            ...(collection === "connections" && connectionTestDisplay(record))};
                    });
                    state.inventoryErrors.orphans = "";
                } catch (error) {
                    state.orphans = [];
                    state.inventoryErrors.orphans = error?.message || "Unable to load verified orphans.";
                } finally {
                    state.orphansLoading = false;
                }
            },

            async runAction(action) {
                // Report ordinary failures and keep each action independently retryable.
                if (state.busy) return;
                state.busy = true;
                state.error = "";
                try { await action(); }
                catch (error) { state.error = error?.message || "The Vault operation failed."; }
                finally { state.busy = false; }
            },

            saveSessionMinutes({event}) {
                const value = event.detail.newValue;
                if (state.status !== "unlocked" || Number(value) === vault.sessionMinutes ||
                    !state.sessionDurations.some(option => option.value === value)) return;
                return this.runAction(async () => {
                    try { await vault.setSessionMinutes(Number(value)); }
                    finally { this.syncSettings(); }
                });
            },

            openUnlock() {
                return this.runAction(async () => {
                    const href = vault.options.pageUnlock;
                    if (!href) throw new Error("Vault unlock Page is not configured.");
                    await dialog.open({href});
                    await this.refresh();
                });
            },

            lock() {
                return this.runAction(async () => {
                    await vault.lock();
                    await this.refresh();
                });
            },

            open(editor, params = {}) {
                // Stack the selected Vault authentication editor.
                if (state.status !== "unlocked") return;
                return this.runAction(() => navigation.navigate({href:"page:x:/pages/preferences/vault-" + editor + ".js", page, open:"stack", params}));
            },

            changePassword() { return this.open("password"); },

            addPasskey() { return this.open("passkey"); },

            editPasskey({event}) {
                // Resolve list and button events to the same immutable Passkey identifier.
                const id = event.detail?.value ?? event.currentTarget.dataset.id;
                if (state.passkeys.some(item => item.id === id)) return this.open("passkey", {"passkey-id":id});
            },

            removePasskey({event}) {
                // Keep the worker's exact registration and revision checks on deletion.
                const item = state.passkeys.find(row => row.id === event.currentTarget.dataset.id);
                if (!item) return;
                return this.runAction(async () => {
                    const result = await dialog.confirm({title:"Remove passkey?", variant:"yesno",
                        message:"Permanently remove passkey '" + item.id + "'?"});
                    if (result !== "yes") return;
                    await vault.passkeys.remove(item.id, {expectedRegistration:item.registration, expectedRevision:item.revision});
                    await this.refresh();
                });
            },

            removeOrphan({event}) {
                // Confirm individual removal and supply the Service's required revision.
                const item = state.orphans.find(row => row.rowId === event.currentTarget.dataset.id);
                if (!item) return;
                const {collection, id, identityId, revision, name, kind} = item;
                return this.runAction(async () => {
                    const result = await dialog.confirm({title:"Remove verified orphan?", variant:"yesno",
                        message:"Permanently remove " + kind + " '" + name + "' from local Vault storage?"});
                    if (result !== "yes") return;
                    await vault.orphans.remove({collection, id, identityId, expectedRevision:revision});
                    await this.refresh();
                });
            },

            resetVault() {
                // Confirm permanent removal without requiring an unlocked session.
                return this.runAction(async () => {
                    const result = await dialog.confirm({title:"Reset vault?", variant:"yesno",
                        message:"Permanently remove Vault resources and local authentication registrations?\n\nIndependent Identities and other Profile data are preserved. This cannot be undone."});
                    if (result !== "yes") return;
                    await vault.reset({confirm:true});
                    await this.refresh();
                });
            }
        };
    }
};
