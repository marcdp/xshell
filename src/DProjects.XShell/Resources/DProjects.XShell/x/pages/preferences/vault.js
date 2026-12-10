import {displayDate, displayDateTime, ownerLabel} from "../../utils/identity.js";
import {connectionTestDisplay, passkeyEnrollmentSupported} from "../../utils/vault.js";
import {formatSessionDuration} from "../../utils/format.js";

const sessionDurations = [15, 30, 60, 120, 240, 480, 1440, 4320, 10080, 43200, 0].map(minutes => ({
    value:String(minutes),
    label:minutes === 0 ? "Never automatically lock" : minutes === 1440 ? "24 hours" : formatSessionDuration(minutes)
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


        <x-datafields x-if="state.status == 'unlocked'">
            <x-datafield type="select" label="Identity" x-prop:domain="state.identityOptions" x-prop:value="state.identity" x-on:change="changeIdentity" x-attr:disabled="state.busy || state.loading" description="Select the identity to manage its associated resources"></x-datafield>

            <x-datafield label="Connections" x-attr:label-suffix="(state.connections.length > 0 ? state.connections.length : '')" class="no-padding" collapsible x-attr:collapsed="state.connections.length == 0" description="List of all connections associated with the selected identity">
                <x-notice x-if="state.inventoryErrors.connections" type="error" x-attr:message="state.inventoryErrors.connections"></x-notice>
                <x-listview view="details" aria-label="Connections" data-collection="connections" x-on:activate="editResource">
                    <x-listview-head>
                        <x-listview-column label="Connection" width="minmax(9em, 1.2fr)"></x-listview-column>
                        <x-listview-column label="Provider" width="7em"></x-listview-column>
                        <x-listview-column label="Realm" width="minmax(8em, 1fr)"></x-listview-column>
                        <x-listview-column label="Identity" width="7em"></x-listview-column>
                        <x-listview-column label="Created" width="6em"></x-listview-column>
                        <x-listview-column label="Last used" width="8em"></x-listview-column>
                        <x-listview-column width="5em" style="text-align:right">
                            <x-button class="anchor" icon="x-add" tooltip="Add connection" data-collection="connections" x-on:click="addResource" x-attr:disabled="state.busy"></x-button>
                        </x-listview-column>
                    </x-listview-head>
                    <x-listview-body>
                        <x-listview-item x-for="item in state.connections" x-key="id" x-attr:value="item.id" x-attr:path="item.id" x-attr:label="item.name"
                            x-attr:description="item.label" icon="x-link">
                            <span x-text="item.provider"></span>
                            <span x-text="item.realm"></span>
                            <span x-text="item.identity"></span>
                            <span x-text="item.created"></span>
                            <span x-text="item.lastUsed"></span>
                            <div style="text-align:right">
                                <x-button class="anchor" icon="x-edit" x-attr:tooltip="item.identityId ? 'Manage Identity' : 'Edit'" data-collection="connections" x-attr:data-id="item.id" x-on:click="editResource" x-attr:disabled="state.busy"></x-button>
                                <x-button x-if="!item.identityId" class="anchor" icon="x-close" tooltip="Remove" data-collection="connections" x-attr:data-id="item.id" x-on:click="removeResource" x-attr:disabled="state.busy"></x-button>
                            </div>
                        </x-listview-item>
                    </x-listview-body>
                </x-listview>
                <x-empty class="plain" x-if="!state.connections.length && !state.inventoryErrors.connections && !state.loading" icon="x-link" label="No connections"></x-empty>
            </x-datafield>

            <x-datafield label="Certificates" class="no-padding" collapsible x-attr:label-suffix="(state.certificates.length > 0 ? state.certificates.length : '')" x-attr:collapsed="state.certificates.length == 0" description="List of all certificates associated with the selected identity">
                <x-notice x-if="state.inventoryErrors.certificates" type="error" x-attr:message="state.inventoryErrors.certificates"></x-notice>
                <x-listview view="details" aria-label="Certificates" data-collection="certificates" x-on:activate="editResource">
                    <x-listview-head>
                        <x-listview-column label="Certificate"></x-listview-column>
                        <x-listview-column label="Type" width="5em"></x-listview-column>
                        <x-listview-column label="Format" width="5em"></x-listview-column>
                        <x-listview-column label="Size" width="5em"></x-listview-column>
                        <x-listview-column label="Identity" width="7em"></x-listview-column>
                        <x-listview-column label="Created" width="6em"></x-listview-column>
                        <x-listview-column label="Last used" width="8em"></x-listview-column>
                        <x-listview-column width="5em" style="text-align:right">
                            <x-button class="anchor" icon="x-add" tooltip="Add certificate" data-collection="certificates" x-on:click="addResource" x-attr:disabled="state.busy"></x-button>
                        </x-listview-column>
                    </x-listview-head>
                    <x-listview-body>
                        <x-listview-item x-for="item in state.certificates" x-key="id" x-attr:value="item.id" x-attr:path="item.id" x-attr:label="item.name"
                            x-attr:description="item.label" icon="x-file">
                            <span x-text="item.type"></span>
                            <span x-text="item.format"></span>
                            <span x-text="item.size"></span>
                            <span x-text="item.identity"></span>
                            <span x-text="item.created"></span>
                            <span x-text="item.lastUsed"></span>
                            <div style="text-align:right">
                                <x-button class="anchor" icon="x-edit" x-attr:tooltip="item.identityId ? 'Manage Identity' : 'Edit'" data-collection="certificates" x-attr:data-id="item.id" x-on:click="editResource" x-attr:disabled="state.busy"></x-button>
                                <x-button x-if="!item.identityId" class="anchor" icon="x-close" tooltip="Remove" data-collection="certificates" x-attr:data-id="item.id" x-on:click="removeResource" x-attr:disabled="state.busy"></x-button>
                            </div>
                        </x-listview-item>
                    </x-listview-body>
                </x-listview>
                <x-empty class="plain" x-if="!state.certificates.length && !state.inventoryErrors.certificates && !state.loading" icon="x-file" label="No certificates"></x-empty>
            </x-datafield>

            <x-datafield label="Keys" class="no-padding" collapsible x-attr:label-suffix="(state.keys.length > 0 ? state.keys.length : '')" x-attr:collapsed="state.keys.length == 0" description="List of all keys associated with the selected identity">
                <x-notice x-if="state.inventoryErrors.keys" type="error" x-attr:message="state.inventoryErrors.keys"></x-notice>
                <x-listview view="details" aria-label="Keys" data-collection="keys" x-on:activate="editResource">
                    <x-listview-head>
                        <x-listview-column label="Key"></x-listview-column>
                        <x-listview-column label="Algorithm" width="10em"></x-listview-column>
                        <x-listview-column label="Identity" width="7em"></x-listview-column>
                        <x-listview-column label="Created" width="6em"></x-listview-column>
                        <x-listview-column label="Last used" width="8em"></x-listview-column>
                        <x-listview-column width="5em" style="text-align:right">
                            <x-button class="anchor" icon="x-add" tooltip="Add key" data-collection="keys" x-on:click="addResource" x-attr:disabled="state.busy"></x-button>
                        </x-listview-column>
                    </x-listview-head>
                    <x-listview-body>
                        <x-listview-item x-for="item in state.keys" x-key="id" x-attr:value="item.id" x-attr:path="item.id" x-attr:label="item.name"
                            x-attr:description="item.label" icon="x-key">
                            <span x-text="item.algorithm"></span>
                            <span x-text="item.identity"></span>
                            <span x-text="item.created"></span>
                            <span x-text="item.lastUsed"></span>
                            <div style="text-align:right">
                                <x-button class="anchor" icon="x-edit" x-attr:tooltip="item.identityId ? 'Manage Identity' : 'Edit'" data-collection="keys" x-attr:data-id="item.id" x-on:click="editResource" x-attr:disabled="state.busy"></x-button>
                                <x-button x-if="!item.identityId" class="anchor" icon="x-close" tooltip="Remove" data-collection="keys" x-attr:data-id="item.id" x-on:click="removeResource" x-attr:disabled="state.busy"></x-button>
                            </div>
                        </x-listview-item>
                    </x-listview-body>
                </x-listview>
                <x-empty class="plain" x-if="!state.keys.length && !state.inventoryErrors.keys && !state.loading" icon="x-key" label="No keys"></x-empty>
            </x-datafield>

            <x-datafield label="Secrets" class="no-padding" collapsible x-attr:label-suffix="(state.secrets.length > 0 ? state.secrets.length : '')" x-attr:collapsed="state.secrets.length == 0" description="List of all secrets associated with the selected identity">
                <x-notice x-if="state.inventoryErrors.secrets" type="error" x-attr:message="state.inventoryErrors.secrets"></x-notice>
                <x-listview view="details" aria-label="Secrets" data-collection="secrets" x-on:activate="editResource">
                    <x-listview-head>
                        <x-listview-column label="Secret"></x-listview-column>
                        <x-listview-column label="Identity" width="7em"></x-listview-column>
                        <x-listview-column label="Created" width="6em"></x-listview-column>
                        <x-listview-column label="Last used" width="8em"></x-listview-column>
                        <x-listview-column width="5em" style="text-align:right">
                            <x-button class="anchor" icon="x-add" tooltip="Add secret" data-collection="secrets" x-on:click="addResource" x-attr:disabled="state.busy"></x-button>
                        </x-listview-column>
                    </x-listview-head>
                    <x-listview-body>
                        <x-listview-item x-for="item in state.secrets" x-key="id" x-attr:value="item.id" x-attr:path="item.id" x-attr:label="item.name"
                            x-attr:description="item.label" icon="x-password">
                            <span x-text="item.identity"></span>
                            <span x-text="item.created"></span>
                            <span x-text="item.lastUsed"></span>
                            <div style="text-align:right">
                                <x-button class="anchor" icon="x-edit" x-attr:tooltip="item.identityId ? 'Manage Identity' : 'Edit'" data-collection="secrets" x-attr:data-id="item.id" x-on:click="editResource" x-attr:disabled="state.busy"></x-button>
                                <x-button x-if="!item.identityId" class="anchor" icon="x-close" tooltip="Remove" data-collection="secrets" x-attr:data-id="item.id" x-on:click="removeResource" x-attr:disabled="state.busy"></x-button>
                            </div>
                        </x-listview-item>
                    </x-listview-body>
                </x-listview>
                <x-empty class="plain" x-if="!state.secrets.length && !state.inventoryErrors.secrets && !state.loading" icon="x-password" label="No secrets"></x-empty>
            </x-datafield>
        </x-datafields> 

        <x-details label="Advanced" class="datafield" x-if="state.status != 'uninitialized'" description="Advanced settings for the vault.">
            <x-datafields>

                <x-datafield type="select" label="Session duration" description="Changes apply the next time you unlock the vault." x-prop:domain="state.sessionDurations" x-model="state.sessionMinutes" x-on:change="saveSessionMinutes" x-attr:disabled="state.busy" x-if="state.status == 'unlocked'"></x-datafield>
                
                <x-datafield label="Master password" class="no-padding no-border" x-if="state.status == 'unlocked'" description="Change your master password to secure your vault.">
                    <x-button label="Change master password" icon="x-password" command="changePassword" x-attr:disabled="state.busy"></x-button>
                </x-datafield>

                <x-datafield label="Passkeys" class="no-padding" collapsible x-if="state.status == 'unlocked'" description="Manage your passkeys to unlock the vault.">
                    <x-notice x-if="state.inventoryErrors.passkeys" type="error" x-attr:message="state.inventoryErrors.passkeys"></x-notice>
                    <x-listview view="details" aria-label="Passkeys" data-collection="passkeys" x-on:activate="editResource">
                        <x-listview-head>
                            <x-listview-column label="Passkey"></x-listview-column>
                            <x-listview-column label="Created" width="7em"></x-listview-column>
                            <x-listview-column label="Last used" width="10em"></x-listview-column>
                            <x-listview-column width="5em" style="text-align:right">
                                <x-button class="anchor" icon="x-add" tooltip="Add passkey" data-collection="passkeys" x-on:click="addResource" x-attr:disabled="state.busy || !state.passkeySupported"></x-button>
                            </x-listview-column>
                        </x-listview-head>
                        <x-listview-body>
                            <x-listview-item x-for="item in state.passkeys" x-key="id" x-attr:value="item.id" x-attr:path="item.id" x-attr:label="item.id"
                                x-attr:description="item.label" icon="x-key">
                                <span x-text="item.created"></span>
                                <span x-text="item.lastUsed"></span>
                                <div style="text-align:right">
                                    <x-button class="anchor" icon="x-edit" tooltip="Edit" data-collection="passkeys" x-attr:data-id="item.id" x-on:click="editResource" x-attr:disabled="state.busy"></x-button>
                                    <x-button class="anchor" icon="x-close" tooltip="Remove" data-collection="passkeys" x-attr:data-id="item.id" x-on:click="removeResource" x-attr:disabled="state.busy"></x-button>
                                </div>
                            </x-listview-item>
                        </x-listview-body>
                    </x-listview>
                    <x-empty class="plain" x-if="!state.passkeys.length && !state.inventoryErrors.passkeys && !state.loading" icon="x-key" label="No passkeys"></x-empty>
                </x-datafield>

                <x-datafield x-if="state.status == 'unlocked'" label="Verified orphans" class="no-padding" collapsible description="Resources that are verified but orphaned, and can be safely removed.">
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

                <x-datafield label="Vault reset" class="no-padding no-border"                    
                    description="Resetting Vault permanently removes confidential resources and local authentication registrations for this Profile. Independent Identities are preserved.">
                    <x-button label="Reset vault" command="resetVault" x-attr:disabled="state.busy"></x-button>
                </x-datafield>
            </x-datafields>
        </x-details>

    `,

    state: {
        ready:false, busy:false, loading:false, error:"", status:"", sessionExpiresAt:null, sessionMinutes:"", sessionDurations:[],
        identity:"all", identityOptions:[], inventoryErrors:{}, passkeySupported:false,
        passkeys:[], connections:[], certificates:[], keys:[], secrets:[], orphans:[], orphansLoading:false
    },

    controller({state, vault, identities, dialog, bus, events, navigation, page, profiles}) {
        const collections = {passkeys:"passkey", connections:"connection", certificates:"certificate", keys:"key", secrets:"secret"};
        const orphanIcons = {connections:"x-link", certificates:"x-file", keys:"x-key", secrets:"x-password"};
        let owners = [];
        let providerNames = new Map(), identityProviders = new Map();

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
                    state.status = vault.status;
                    this.syncSettings();
                    if (state.status !== "unlocked") {
                        Object.assign(state, {passkeys:[], connections:[], certificates:[], keys:[], secrets:[], orphans:[], inventoryErrors:{}});
                        return;
                    }
                    await Promise.all([this.refreshInventories(), this.loadOrphans()]);
                } catch (error) {
                    state.error = error?.message || "Unable to load Vault.";
                }
            },

            async refreshInventories() {
                // Read each collection independently so a failure has its own notice.
                state.loading = true;
                try {
                    const [records, providers] = await Promise.all([identities.list(), identities.listProviders()]);
                    owners = records;
                    identityProviders = new Map(providers.map(({id, label}) => [id, label]));
                    state.identityOptions = [{value:"all", label:"All"}, {value:"unassociated", label:"Unassociated"},
                        ...owners.map(owner => ({value:owner.id, label:ownerLabel(owner)}))];
                    if (!state.identityOptions.some(option => option.value === state.identity)) state.identity = "all";
                    const scope = state.identity === "all" ? {all:true} : {identityId:state.identity === "unassociated" ? null : state.identity};
                    await Promise.all(Object.keys(collections).map(collection => this.loadCollection(collection, scope)));
                } catch (error) {
                    state.error = error?.message || "Unable to load Identities.";
                } finally {
                    state.loading = false;
                }
            },

            async loadCollection(collection, scope) {
                // Map only table fields and the identifiers needed by management actions.
                try {
                    if (collection === "connections" && scope.identityId === null) {
                        state.connections = [];
                        return;
                    }
                    if (collection === "connections") {
                        const providers = await vault.connections.listProviders();
                        providerNames = new Map(providers.map(({id, label}) => [id, label]));
                    }
                    const records = collection === "passkeys" ? await vault.passkeys.list() : await vault[collection].list(scope);
                    state[collection] = records.map(record => this.present(record, collection));
                    state.inventoryErrors[collection] = "";
                } catch (error) {
                    state[collection] = [];
                    state.inventoryErrors[collection] = error?.code === "vault-orphaned-resource"
                        ? "This collection contains verified orphans. Select an Identity or open Verified orphans in Advanced."
                        : error?.message || "Unable to load this collection.";
                }
            },

            async loadOrphans() {
                // Read verified orphans independently of the Identity filter.
                state.orphansLoading = true;
                try {
                    const records = await vault.orphans.list();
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

            present(record, collection) {
                // Format resource-specific metadata without including confidential values.
                const formatDate = value => displayDateTime(value, {dateStyle:"short", timeStyle:"short"});
                const {id, name, label, identityId, revision, createdAt, lastUsedAt, registration} = record;
                const owner = owners.find(item => item.id === identityId);
                const provider = owner && (identityProviders.get(owner.provider) ?? owner.provider + " (unavailable)");
                const row = {id, name, label:label === (name ?? id) ? "" : label, identityId, revision, registration,
                    identity:owner ? ownerLabel(owner) + " · " + provider : identityId ?? "Unassociated",
                    created:new Date(createdAt).toLocaleDateString(),
                    lastUsed:formatDate(lastUsedAt)};
                if (collection === "connections") Object.assign(row, connectionTestDisplay(record, formatDate),
                    {provider:providerNames.get(record.authType) ?? record.authType, realm:record.realm});
                if (collection === "certificates") Object.assign(row, {type:record.type === "personal" ? "Personal" : "Public",
                    format:record.format === "pkcs12" ? "PKCS#12" : record.format.toUpperCase(), size:record.size.toLocaleString() + " B"});
                if (collection === "keys") row.algorithm = [record.algorithm, record.namedCurve ?? (record.modulusLength && record.modulusLength + " bits")].filter(Boolean).join(" · ");
                return row;
            },

            changeIdentity({event}) {
                // Avoid reloading when the control reports its initial value.
                const value = event.detail.newValue;
                if (value === state.identity || state.loading || !state.identityOptions.some(option => option.value === value)) return;
                state.identity = value;
                return this.refreshInventories();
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
                // Stack editors using resource and Identity identifiers only.
                if (state.status !== "unlocked") return;
                return this.runAction(() => navigation.navigate({href:"page:x:/pages/preferences/vault-" + editor + ".js", page, open:"stack", params}));
            },

            changePassword() { return this.open("password"); },

            addResource({event}) {
                const collection = event.currentTarget.dataset.collection;
                if (collection === "passkeys") return this.open("passkey");
                const owner = owners.find(item => item.id === state.identity);
                if (owner) return this.manageOwner(owner.id);
                if (collection !== "connections") return this.open(collections[collection]);
                return this.runAction(async () => {
                    // Connections always belong to an Identity. The selected owner determines the management workflow.
                    const domain = owners.filter(item => identityProviders.has(item.provider))
                        .map(item => ({value:item.id, label:ownerLabel(item), description:identityProviders.get(item.provider)}));
                    if (!domain.length) throw new Error("Add an Identity with an available provider before creating a Connection.");
                    const id = await dialog.picker({title:"Manage Connections", message:"Identity", inputType:"radios", domain, required:true});
                    if (id) await identities.manage(id);
                    await this.refresh();
                });
            },

            editResource({event}) {
                const {collection, id} = event.currentTarget.dataset;
                const item = state[collection].find(row => row.id === (event.detail?.value ?? id));
                if (!item) return;
                if (item.identityId) return this.manageOwner(item.identityId);
                const kind = collections[collection];
                return this.open(kind, {[kind + "-id"]:item.id});
            },

            manageOwner(id) {
                return this.runAction(async () => {
                    await identities.manage(id);
                    await this.refresh();
                });
            },

            removeResource({event}) {
                // Keep the worker's immutable identity and revision preconditions on the deletion.
                const {collection, id} = event.currentTarget.dataset;
                const item = state[collection].find(row => row.id === id);
                if (!item || item.identityId) return;
                const kind = collections[collection];
                return this.runAction(async () => {
                    const result = await dialog.confirm({title:"Remove " + kind + "?", variant:"yesno",
                        message:"Permanently remove " + kind + " '" + (item.name ?? id) + "'?"});
                    if (result !== "yes") return;
                    if (collection === "passkeys") {
                        await vault.passkeys.remove(id, {expectedRegistration:item.registration, expectedRevision:item.revision});
                    } else {
                        await vault[collection].remove(item.name, {identityId:null, expectedId:id, expectedRevision:item.revision});
                    }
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
                    const profile = profiles?.current?.id ?? "default";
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
