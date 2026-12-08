import {currentVaultSession, vaultGenerationSignal, vaultSessionSignal} from "../../utils/vault/vault.js";
import {vaultInventory, vaultInventoryState} from "../../utils/vault/vault-preferences.js";
import {formatVaultSessionDuration} from "../../utils/format.js";

const sessionDurations = [15, 30, 60, 120, 240, 480, 1440, 4320, 10080, 43200, 0].map(minutes => ({
    value:String(minutes),
    label:minutes === 0 ? "Never automatically lock" : minutes === 1440 ? "24 hours" : formatVaultSessionDuration(minutes)
}));

export default {
    contract: {
        description: "Manage Vault authentication, confidential resources across ownership scopes, and recovery."
    },

    meta: {
        title:"Vault",
        description:"Manage authentication and encrypted Secrets, Keys, Certificates, and Connections.",
        icon:"x-key"
    },

    style: `
        .description {color: var(--x-color-text-xx-gray);}
    `,

    template: `
        <x-notice x-if="state.error" type="error" label="Error" x-attr:message="state.error"></x-notice>

        <x-toolbar slot="header-actions" x-if="state.ready && state.available && !state.resetPhase">
            <x-button x-if="state.status == 'locked'" label="Unlock vault" icon="x-key" command="openUnlock" x-attr:disabled="state.busy"></x-button>
                        <x-button x-if="state.status == 'unlocked'" label="Lock" icon="x-lock" command="lock" x-attr:disabled="state.busy"></x-button>
        </x-toolbar>

        <x-datafields x-if="state.ready && state.available && !state.resetPhase">

            <x-datafield label="Session" classs="no-padding">
                <p x-if="state.status == 'uninitialized'">                    
                    <x-empty icon="x-password" label="Vault not initialized" message="Create a vault in your browser to manage authentication and confidential resources.">
                        <x-button x-if="state.status == 'uninitialized'" label="Create vault" icon="x-key" command="openUnlock" x-attr:disabled="state.busy"></x-button>
                    </x-empty>                    
                </p>
                <p x-if="state.status == 'locked'">
                    <x-icon icon="x-lock"></x-icon> 
                    Locked 
                    <span class="description">(unlock the vault to manage authentication and confidential resources.)</span>
                </p>
                <p x-if="state.status == 'unlocked'">
                    <x-icon icon="x-unlock"></x-icon> 
                    Unlocked
                    <span class="description" x-if="state.sessionExpiresAt">
                        (session expires in <x-countdown x-attr:value="state.sessionExpiresAt" format="{d}d {hh}h {mm}m {ss}s"></x-countdown>)
                    </span>
                    <span class="description" x-if="!state.sessionExpiresAt">(automatic locking disabled)</span>
                </p>
            </x-datafield>

            <x-details label="Authentication" description="Manage authentication methods and session settings." x-if="state.status == 'unlocked' && state.ready" class="datafield">

                <x-datafields>
                    <x-datafield type="select" label="Session duration" description="Changes apply the next time you unlock the vault." x-prop:domain="state.sessionDurations" x-model="state.sessionMinutesDraft" x-on:change="saveSessionMinutes" x-attr:disabled="state.busy" required ></x-datafield>

                    <x-datafield label="Master password" description="Change your Vault password without affecting stored items." x-attr:disabled="state.busy" class="no-padding no-border">
                        <x-button label="Change master password" icon="x-password" command="changePassword" x-attr:disabled="state.busy"></x-button>
                    </x-datafield>

                    <x-datafield x-attr:label="'Passkeys' + (state.passkeys.length > 0 ? ' (' + state.passkeys.length + ')' : ' (0)')" description="Passkeys to unlock the vault" class="no-padding no-border" collapsible x-attr:collapsed="state.passkeys.length == 0">
                        <p x-if="!state.passkeySupported">Adding a passkey requires WebAuthn on a secure origin. Password unlocking remains available.</p>
                        <x-listview view="details" x-on:activate="editPasskey" x-if="state.passkeys.length > 0">
                            <x-listview-head>
                                <x-listview-column label="Passkey"></x-listview-column>
                                <x-listview-column label="Created" width="7em"></x-listview-column>
                                <x-listview-column label="Last used" width="10em"></x-listview-column>
                                <x-listview-column label="Actions" width="5em" style="text-align:right">
                                    <x-button class="anchor" icon="x-add" tooltip="Add passkey" command="addPasskey" x-attr:disabled="state.busy || !state.passkeySupported"></x-button>
                                </x-listview-column>
                            </x-listview-head>
                            <x-listview-body>
                                <x-listview-item x-for="passkey in state.passkeys" x-key="id" x-prop:value="passkey.id" x-attr:path="passkey.id" x-attr:label="passkey.id" x-attr:description="(passkey.label != passkey.id ? passkey.label : '')" icon="x-key">
                                    <span x-text="passkey.createdDisplay"></span>
                                    <span x-text="passkey.lastUsedDisplay"></span>
                                    <div style="text-align:right">
                                        <x-button class="anchor" icon="x-edit" tooltip="Edit" x-attr:data-id="passkey.id" x-on:click="editPasskey" x-attr:disabled="state.busy"></x-button>
                                        <x-button class="anchor" icon="x-close" tooltip="Remove" x-attr:data-id="passkey.id" x-on:click="removePasskey" x-attr:disabled="state.busy"></x-button>
                                    </div>
                                </x-listview-item>
                            </x-listview-body>
                        </x-listview>
                        <x-empty x-else icon="x-key" label="No passkeys" message="Password recovery remains available after passkeys are added.">
                            <x-button icon="x-add" label="Add passkey" command="addPasskey" x-attr:disabled="state.busy || !state.passkeySupported"></x-button>
                        </x-empty>
                    </x-datafield>
                </x-datafields>
            </x-details>


        </x-datafields>

        <x-notice x-if="state.resourceError" type="error" label="Vault resources" x-attr:message="state.resourceError"></x-notice>
        <x-preferences-vault-inventory x-if="state.resourceStatus == 'unlocked'" x-prop:groups="state.resourceGroups" x-prop:busy="state.resourceBusy || state.busy"
            x-on:resource-add="addResource" x-on:resource-edit="editResource" x-on:resource-remove="removeResource"
            x-prop:owner-filter="state.ownerFilter" x-prop:owner-filters="state.ownerFilters" x-prop:owner-error="state.ownerError"
            x-on:change-owner="changeOwnerFilter" x-on:orphans-open="openOrphans">
        </x-preferences-vault-inventory>

        <x-details label="Vault recovery" description="Permanently remove confidential Vault data and local authentication registrations for this Profile. Independent Identities and other Profile data are preserved.">
            <x-notice x-if="state.resetPhase == 'blocked'" type="warning" label="Vault reset is still pending"
                message="Close tabs or tools holding the Vault database open. The original reset can finish once they close."></x-notice>
            <x-notice x-if="state.resetPhase && state.resetPhase != 'blocked'" type="working" label="Resetting vault"></x-notice>
            <x-button label="Reset vault" command="resetVault" x-attr:disabled="state.busy || state.resetPhase != null"></x-button>
        </x-details>
    `,

    state: {
        ready: false,
        available: false,
        busy: false,
        error: "",
        resetPhase: null,
        status: "locked",
        sessionExpiresAt: null,
        sessionDurations: [],
        sessionMinutes: "",
        sessionMinutesDraft: "",
        ...vaultInventoryState,
        passkeys: [],
        passkeySupported: false
    },

    controller({state, vault, identities, dialog, bus, events, navigation, page, profiles}) {
        let alive = true;
        let refreshRevision = 0;
        let lockRevision = 0;
        let generation = new AbortController();
        let passkeySession;

        const inventory = vaultInventory({state, getVault:() => vault, identities, bus, events, navigation, dialog, page});

        return {
            ...inventory,

            async load() {
                // Observe lifecycle changes and detect support for new registrations.
                events.on(bus, "vault:status-changed", event => this.onStatusChanged(event));
                events.on(bus, "vault:changed", event => this.onChanged(event));
                events.on(bus, "vault:settings-changed", () => this.syncSettings());
                events.on(bus, "vault:generation-invalidated", () => this.invalidateGeneration());
                events.on(bus, "vault:reset-changed", event => this.onResetChanged(event));
                state.resetPhase = vault.resetProgress ?? null;
                const credentials = globalThis.navigator?.credentials;
                state.passkeySupported = globalThis.isSecureContext === true && typeof credentials?.get === "function" && typeof credentials?.create === "function";
                this.initResources();
                await Promise.all([this.refresh(), this.syncResources()]);
            },

            unload() {
                // Discard restricted list data and ignore pending results.
                alive = false;
                generation.abort();
                this.clearLists();
                this.unloadResources();
            },

            clearLists() {
                passkeySession = undefined;
                state.passkeys = [];
            },

            invalidateGeneration() {
                // Invalidate delayed confirmations, navigations and refresh results from this generation.
                generation.abort();
                generation = new AbortController();
                refreshRevision++;
                lockRevision++;
                state.available = false;
                this.clearLists();
            },

            async onResetChanged({detail:{phase}}) {
                // Never display an authentication state or resource list while maintenance is active.
                if (!alive) return;
                if (["preparing", "deleting", "blocked"].includes(phase)) {
                    if (!state.resetPhase) this.invalidateGeneration();
                    state.error = "";
                    state.resetPhase = phase;
                } else {
                    this.invalidateGeneration();
                    state.resetPhase = null;
                    if (phase !== "failed" || !state.busy) await this.refresh();
                }
            },

            async resetVault() {
                // Obtain informed confirmation outside maintenance admission, then verify the Page and its generation.
                await this.runAction(async () => {
                    const signal = vaultGenerationSignal(vault, generation.signal);
                    const profile = profiles?.current;
                    const profileName = profile?.id ?? "default";
                    const result = await dialog.confirm({title:"Reset vault?", variant:"yesno",
                        message:`Permanently remove all Secrets, Keys, Certificates, Connections, and local Vault authentication registrations for Profile '${profileName}'? Independent Identities and other Profile data are preserved. This cannot be undone.`});
                    if (result !== "yes" || !alive || signal.aborted || state.resetPhase || profile?.id !== profiles?.current?.id) return;
                    try { await vault.reset({confirm:true}); }
                    catch (error) {
                        await this.refresh();
                        if (alive) state.error = error?.message || "Unable to reset the vault.";
                        return;
                    }
                    if (alive && !state.available) await this.refresh();
                });
            },

            syncStatus() {
                // Reflect session changes before waiting for any list requests.
                state.status = vault.status;
                state.sessionExpiresAt = vault.sessionExpiresAt;
                if (state.sessionMinutes !== String(vault.sessionMinutes) || state.status !== "unlocked") this.syncSettings();
                if (state.status !== "unlocked") this.clearLists();
            },

            syncSettings() {
                // Include custom persisted values in the selection domain.
                if (!alive) return;
                const current = String(vault.sessionMinutes);
                const preset = sessionDurations.find(option => option.value === current);
                state.sessionDurations = preset ? sessionDurations
                    : [...sessionDurations, {value:current, label:formatVaultSessionDuration(vault.sessionMinutes)}];
                state.sessionMinutes = current;
                state.sessionMinutesDraft = current;
            },

            async saveSessionMinutes({event}) {
                // Skip changes emitted when the field reflects the synchronized setting.
                if (!alive || state.busy || vault.status !== "unlocked") return;
                const value = event.detail?.newValue;
                if (value === state.sessionMinutes || !state.sessionDurations.some(option => option.value === value)) return;
                await this.runAction(async () => {
                    try {
                        await vault.setSessionMinutes(Number(value));
                    } finally {
                        this.syncSettings();
                    }
                });
            },

            async onStatusChanged(event) {
                // A lock invalidates pending confirmations and clears the old session's lists.
                if (!alive) return;
                lockRevision++;
                if ((event?.detail?.status ?? vault.status) !== "unlocked") this.clearLists();
                this.syncStatus();
                await this.refresh();
            },

            async onChanged({detail} = {}) {
                // Protected resource collections are refreshed independently of authentication settings.
                if ((!detail?.kind || detail.kind === "passkey") && alive && vault.status === "unlocked") await this.refresh();
            },

            formatLastUsed(timestamp) {
                // Show the time so usage in a later minute is visible on the same day.
                if (timestamp == null) return "Never";
                const date = new Date(timestamp);
                return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString(undefined, {dateStyle:"short", timeStyle:"short"});
            },

            formatDate(value) {
                // Use the browser's date format for list columns.
                const date = value ? new Date(value) : null;
                return date && !Number.isNaN(date.getTime()) ? date.toLocaleDateString() : "—";
            },

            async refresh() {
                // Only the newest refresh may publish metadata from the current session.
                if (!alive || state.resetPhase) return;
                const revision = ++refreshRevision;
                const generationSignal = vaultGenerationSignal(vault, generation.signal);
                const current = () => alive && !generationSignal.aborted && revision === refreshRevision;
                state.error = "";
                try {
                    await vault.ready();
                    if (!current()) return;
                    state.available = true;
                    this.syncStatus();
                    if (state.status !== "unlocked") return;

                    // Keep authentication metadata isolated from the resource inventories.
                    const session = passkeySession = vaultSessionSignal(vault, generationSignal);
                    session.addEventListener("abort", () => { if (passkeySession === session) this.clearLists(); }, {once:true});
                    const passkeys = await vault.passkeys.list();
                    if (!current() || !currentVaultSession(vault, session)) return;
                    this.syncStatus();
                    state.passkeys = passkeys.map(passkey => ({
                        ...passkey, createdDisplay:this.formatDate(passkey.createdAt), lastUsedDisplay:this.formatLastUsed(passkey.lastUsedAt)
                    }));
                } catch (error) {
                    if (!current()) return;
                    state.available = false;
                    this.syncStatus();
                    this.clearLists();
                    state.error = error?.message || "Unable to load the vault.";
                } finally {
                    if (current()) state.ready = true;
                }
            },

            async runAction(action) {
                // Serialize management dialogs and mutations independently of status refreshes.
                if (!alive || state.busy || state.resetPhase) return;
                const signal = vaultGenerationSignal(vault, generation.signal);
                state.busy = true;
                state.error = "";
                try {
                    await action();
                } catch (error) {
                    if (alive && !signal.aborted) state.error = error?.message || "The operation failed.";
                } finally {
                    if (alive) state.busy = false;
                }
            },

            async openUnlock() {
                // Delegate creation and authentication to the configured Page.
                if (vault.status === "unlocked") return;
                await this.runAction(async () => {
                    const href = vault.options.pageUnlock;
                    if (!href) throw new Error("Vault unlock Page is not configured.");
                    const signal = vaultGenerationSignal(vault, generation.signal);
                    const result = await dialog.open({href, context:{vaultGeneration:signal}});
                    if (alive && !signal.aborted && result?.unlocked === true && vault.status === "unlocked") await Promise.all([this.refresh(), this.syncResources()]);
                });
            },

            async lock() {
                // Wait for the worker acknowledgement; the Bus refreshes the shared status.
                if (!alive || state.busy || vault.status !== "unlocked") return;
                await this.runAction(async () => {
                    await vault.lock();
                    if (alive) { this.syncStatus(); await this.syncResources(); }
                });
            },

            async openEditor(href, params = {}, generationOnly = false, passkey) {
                // Open management editors as stacked Pages without waiting for close results.
                if (!alive || state.busy || state.resetPhase) return;
                const session = passkey ? passkeySession : vaultSessionSignal(vault, generation.signal);
                if (!currentVaultSession(vault, session)) return void (state.error = "Unlock the vault first.");
                state.error = "";
                try {
                    const context = generationOnly ? {vaultGeneration:vaultGenerationSignal(vault, generation.signal), vaultSession:session} :
                        {vaultGeneration:session, ...(passkey && {passkey})};
                    await navigation.navigate({href, page, open:"stack", params, context});
                } catch (error) {
                    if (alive && currentVaultSession(vault, session)) state.error = error?.message || "Unable to open the Vault editor.";
                }
            },

            async changePassword() {
                // Open the password editor without passing any context or query values.
                if (!alive || state.busy || vault.status !== "unlocked") return;
                await this.openEditor("page:x:/pages/preferences/vault-password.js", {}, true);
            },

            async addPasskey() {
                // Enrollment requires both WebAuthn credential operations.
                if (!state.passkeySupported) return;
                await this.openEditor("page:x:/pages/preferences/vault-passkey.js");
            },

            async editPasskey({event}) {
                // Bind delayed stack navigation to the registration and revision shown in this inventory.
                const passkeyId = event.detail?.value ?? event.currentTarget?.dataset.id;
                const passkey = state.passkeys.find(item => item.id === passkeyId);
                if (!passkey) return;
                const {id, registration, revision} = passkey;
                await this.openEditor("page:x:/pages/preferences/vault-passkey.js", {"passkey-id":id}, false, Object.freeze({id, registration, revision}));
            },

            async confirmRemoval(options, remove, signal) {
                // Recheck the session after the confirmation dialog closes.
                if (!currentVaultSession(vault, signal)) return;
                await this.runAction(async () => {
                    const revision = lockRevision;
                    const result = await dialog.confirm(options);
                    if (result !== "yes" || !alive || revision !== lockRevision || !currentVaultSession(vault, signal)) return;
                    await remove();
                });
            },

            async removePasskey({event}) {
                // Remove the selected local registration after confirmation.
                const passkey = state.passkeys.find(item => item.id === event.currentTarget.dataset.id);
                if (!passkey) return;
                const {id, registration:expectedRegistration, revision:expectedRevision} = passkey;
                await this.confirmRemoval({
                    title:"Remove passkey", message:`Remove passkey '${id}' from this local vault?`
                }, () => vault.passkeys.remove(id, {expectedRegistration, expectedRevision}), passkeySession);
            }
        };
    }
};
