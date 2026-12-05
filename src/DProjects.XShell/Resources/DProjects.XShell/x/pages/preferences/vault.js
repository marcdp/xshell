import {formatVaultSessionDuration} from "../../utils/vault-session-duration.js";

const sessionDurations = [15, 30, 60, 120, 240, 480, 1440, 4320, 10080, 43200, 0].map(minutes => ({
    value:String(minutes),
    label:minutes === 0 ? "Never automatically lock" : minutes === 1440 ? "24 hours" : formatVaultSessionDuration(minutes)
}));

export default {
    contract: {
        description: "Manage the vault, secrets, passkeys, keys, certificates, and Identities."
    },

    meta: {
        title:"Vault",
        description:"Manage your encrypted vault, secrets, passkeys, keys, certificates, and Identities.",
        icon:"x-key"
    },

    style: `
        .description {color: var(--x-color-text-xx-gray);}
    `,

    template: `
        <x-notice x-if="state.error" type="error" label="Error" x-attr:message="state.error"></x-notice>

        <x-toolbar slot="header-actions" x-if="state.ready">
            <x-button x-if="state.status == 'locked'" label="Unlock vault" icon="x-key" command="openUnlock" x-attr:disabled="state.busy"></x-button>
            
            <x-button x-if="state.status == 'unlocked'" label="Lock" icon="x-lock" command="lock" x-attr:disabled="state.busy"></x-button>
        </x-toolbar>

        <x-datafields x-if="state.ready">

            <x-datafield label="Session" classs="no-padding">
                <p x-if="state.status == 'uninitialized'">                    
                    <x-empty icon="x-password" label="Vault not initialized" message="Create a vault in your browser to manage secrets, passkeys, keys, and certificates.">
                        <x-button x-if="state.status == 'uninitialized'" label="Create vault" icon="x-key" command="openUnlock"></x-button>
                    </x-empty>                    
                </p>
                <p x-if="state.status == 'locked'">
                    <x-icon icon="x-lock"></x-icon> 
                    Locked 
                    <span class="description">(unlock the vault to manage secrets, passkeys, keys, and certificates.)</span>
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


            <x-datafield x-attr:label="'Certificates' + (state.certificates.length > 0 ? ' (' + state.certificates.length + ')' : ' (0)')" description="Certificates stored in the vault" class="no-padding" x-if="state.status == 'unlocked'" collapsible x-attr:collapsed="state.certificates.length == 0">
                <x-notice x-if="state.certificatesError" type="error" label="Unable to load certificates" x-attr:message="state.certificatesError"></x-notice>
                <x-listview x-elseif="state.certificates.length > 0" view="details" x-on:activate="editCertificate">
                    <x-listview-head>
                        <x-listview-column label="Certificate"></x-listview-column>
                        <x-listview-column label="Type" width="6em"></x-listview-column>
                        <x-listview-column label="Format" width="6em"></x-listview-column>
                        <x-listview-column label="Size" width="8em"></x-listview-column>
                        <x-listview-column label="Created" width="7em"></x-listview-column>
                        <x-listview-column label="Last used" width="10em"></x-listview-column>
                        <x-listview-column label="Actions" width="5em" style="text-align:right">
                            <x-button class="anchor" icon="x-add" tooltip="Add certificate" command="addCertificate" x-attr:disabled="state.busy"></x-button>
                        </x-listview-column>
                    </x-listview-head>
                    <x-listview-body>
                        <x-listview-item x-for="certificate in state.certificates" x-key="id" x-prop:value="certificate.name" x-attr:path="certificate.id" x-attr:label="certificate.name" x-attr:description="certificate.label" icon="x-file">
                            <span x-text="certificate.typeDisplay"></span>
                            <span x-text="certificate.formatDisplay"></span>
                            <span x-text="certificate.sizeDisplay"></span>
                            <span x-text="certificate.createdDisplay"></span>
                            <span x-text="certificate.lastUsedDisplay"></span>
                            <div style="text-align:right">
                                <x-button class="anchor" icon="x-edit" tooltip="Edit" x-attr:data-name="certificate.name" x-on:click="editCertificate" x-attr:disabled="state.busy"></x-button>
                                <x-button class="anchor" icon="x-close" tooltip="Remove" x-attr:data-id="certificate.id" x-on:click="removeCertificate" x-attr:disabled="state.busy"></x-button>
                            </div>
                        </x-listview-item>
                    </x-listview-body>
                </x-listview>
                <x-empty x-else icon="x-file" label="No certificates" message="Add a certificate to your vault.">
                    <x-button icon="x-add" label="Add certificate" command="addCertificate" x-attr:disabled="state.busy"></x-button>
                </x-empty>
            </x-datafield>

            <x-datafield x-attr:label="'Identities' + (state.identities.length > 0 ? ' (' + state.identities.length + ')' : ' (0)')" description="Identities and their owned Connections" class="no-padding" x-if="state.status == 'unlocked'" collapsible x-attr:collapsed="state.identities.length == 0">
                <x-notice x-if="state.identitiesError" type="error" label="Unable to load Identities" x-attr:message="state.identitiesError"></x-notice>
                <x-listview x-elseif="state.identities.length > 0" view="details" x-on:activate="editIdentity">
                    <x-listview-head>
                        <x-listview-column label="Identity"></x-listview-column>
                        <x-listview-column label="Realm"></x-listview-column>
                        <x-listview-column label="Issuer"></x-listview-column>
                        <x-listview-column label="Connections"></x-listview-column>
                        <x-listview-column label="Created" width="7em"></x-listview-column>
                        <x-listview-column label="Last used" width="10em"></x-listview-column>
                        <x-listview-column label="Actions" width="5em" style="text-align:right">
                            <x-button class="anchor" icon="x-add" tooltip="Add Identity" command="addIdentity" x-attr:disabled="state.busy"></x-button>
                        </x-listview-column>
                    </x-listview-head>
                    <x-listview-body>
                        <x-listview-item x-for="identity in state.identities" x-key="id" x-prop:value="identity.id" x-attr:path="identity.id"
                            x-attr:label="identity.label || identity.subject" x-attr:description="identity.subject" icon="x-link">
                            <span x-text="identity.realm"></span>
                            <span x-text="identity.issuer || 'None'"></span>
                            <span x-text="identity.connectionCount"></span>
                            <span x-text="identity.createdDisplay"></span>
                            <span x-text="identity.lastUsedDisplay"></span>
                            <div style="text-align:right">
                                <x-button class="anchor" icon="x-edit" tooltip="Edit" x-attr:data-id="identity.id" x-on:click="editIdentity" x-attr:disabled="state.busy"></x-button>
                                <x-button class="anchor" icon="x-close" tooltip="Remove" x-attr:data-id="identity.id" x-on:click="removeIdentity" x-attr:disabled="state.busy"></x-button>
                            </div>
                        </x-listview-item>
                    </x-listview-body>
                </x-listview>
                <x-empty x-else icon="x-link" label="No Identities" message="Add an Identity to your vault.">
                    <x-button icon="x-add" label="Add Identity" command="addIdentity" x-attr:disabled="state.busy"></x-button>
                </x-empty>
            </x-datafield>

            <x-datafield x-attr:label="'Keys' + (state.keys.length > 0 ? ' (' + state.keys.length + ')' : ' (0)')" description="Keys to sign and validate data" class="no-padding" x-if="state.status == 'unlocked'" collapsible x-attr:collapsed="state.keys.length == 0">
                <x-notice x-if="state.keysError" type="error" label="Unable to load keys" x-attr:message="state.keysError"></x-notice>
                <x-listview x-if="!state.keysError && state.keys.length > 0" view="details" x-on:activate="editKey">
                    <x-listview-head>
                        <x-listview-column label="Key"></x-listview-column>
                        <x-listview-column label="Algorithm" width="16em"></x-listview-column>
                        <x-listview-column label="Created" width="7em"></x-listview-column>
                        <x-listview-column label="Last used" width="10em"></x-listview-column>
                        <x-listview-column label="Actions" width="5em" style="text-align:right">
                            <x-button class="anchor" icon="x-add" tooltip="Add key" command="addKey" x-attr:disabled="state.busy"></x-button>
                        </x-listview-column>
                    </x-listview-head>
                    <x-listview-body>
                        <x-listview-item x-for="key in state.keys" x-key="id" x-prop:value="key.name" x-attr:path="key.id" x-attr:label="key.name" x-attr:description="key.label" icon="x-key">
                            <span x-text="key.algorithmDisplay"></span>
                            <span x-text="key.createdDisplay"></span>
                            <span x-text="key.lastUsedDisplay"></span>
                            <div style="text-align:right">
                                <x-button class="anchor" icon="x-edit" tooltip="Edit" x-attr:data-name="key.name" x-on:click="editKey" x-attr:disabled="state.busy"></x-button>
                                <x-button class="anchor" icon="x-close" tooltip="Delete" x-attr:data-name="key.name" x-on:click="removeKey" x-attr:disabled="state.busy"></x-button>
                            </div>
                        </x-listview-item>
                    </x-listview-body>
                </x-listview>
                <x-empty x-else icon="x-key" label="No keys" message="Add a key to your vault.">
                    <x-button icon="x-add" label="Add key" command="addKey" x-attr:disabled="state.busy"></x-button>
                </x-empty>
            </x-datafield>



            <x-datafield x-attr:label="'Secrets' + (state.items.length > 0 ? ' (' + state.items.length + ')' : ' (0)')" description="Secrets allows you to store and retrieve sensitive information" class="no-padding" x-if="state.status == 'unlocked'" collapsible x-attr:collapsed="state.items.length == 0">
                <x-listview view="details" x-on:activate="edit" x-if="state.items.length > 0">
                    <x-listview-head>
                        <x-listview-column label="Secret"></x-listview-column>
                        <x-listview-column label="Created" width="7em"></x-listview-column>
                        <x-listview-column label="Last used" width="10em"></x-listview-column>
                        <x-listview-column label="Actions" width="5em" style="text-align:right">
                            <x-button class="anchor" icon="x-add" tooltip="Add secret" command="add" x-attr:disabled="state.busy"></x-button>
                        </x-listview-column>
                    </x-listview-head>
                    <x-listview-body>
                        <x-listview-item x-for="item in state.items" x-key="id" x-prop:value="item.name" x-attr:path="item.id" x-attr:label="item.name" icon="x-password" x-attr:description="(item.id != item.label ? item.label : '')">
                            <span x-text="item.createdDisplay"></span>
                            <span x-text="item.lastUsedDisplay"></span>
                            <div style="text-align:right">
                                <x-button class="anchor" icon="x-edit" tooltip="Edit" x-attr:data-name="item.name" x-on:click="edit" x-attr:disabled="state.busy"></x-button>
                                <x-button class="anchor" icon="x-close" tooltip="Delete" x-attr:data-name="item.name" x-on:click="remove" x-attr:disabled="state.busy"></x-button>
                            </div>
                        </x-listview-item>
                    </x-listview-body>
                </x-listview>
                <x-empty x-else icon="x-password" label="No secrets" message="Add a secret to your vault.">
                    <x-button icon="x-add" label="Add secret" command="add" x-attr:disabled="state.busy"></x-button>
                </x-empty>
            </x-datafield>
        </x-datafields>
    `,

    state: {
        ready: false,
        busy: false,
        error: "",
        status: "locked",
        sessionExpiresAt: null,
        sessionDurations: [],
        sessionMinutes: "",
        sessionMinutesDraft: "",
        items: [],
        passkeys: [],
        keys: [],
        keysError: "",
        certificates: [],
        certificatesError: "",
        identities: [],
        identitiesError: "",
        passkeySupported: false
    },

    controller({state, vault, dialog, bus, events, navigation, page}) {
        let alive = true;
        let refreshRevision = 0;
        let lockRevision = 0;

        return {
            async load() {
                // Observe lifecycle changes and detect support for new registrations.
                events.on(bus, "vault:status-changed", event => this.onStatusChanged(event));
                events.on(bus, "vault:changed", "onChanged");
                events.on(bus, "vault:settings-changed", () => this.syncSettings());
                const credentials = globalThis.navigator?.credentials;
                state.passkeySupported = globalThis.isSecureContext === true && typeof credentials?.get === "function" && typeof credentials?.create === "function";
                await this.refresh();
            },

            unload() {
                // Discard restricted list data and ignore pending results.
                alive = false;
                this.clearLists();
            },

            clearLists() {
                state.items = [];
                state.passkeys = [];
                state.keys = [];
                state.keysError = "";
                state.certificates = [];
                state.certificatesError = "";
                state.identities = [];
                state.identitiesError = "";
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

            async onChanged() {
                // Refresh metadata after successful vault mutations from any caller.
                if (alive && vault.status === "unlocked") await this.refresh();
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

            formatKeyAlgorithm({algorithm, namedCurve, modulusLength}) {
                // Display the parameters that help identify the key in the list.
                if (algorithm === "ECDSA") return `${algorithm} ${namedCurve}`;
                if (algorithm === "Ed25519") return algorithm;
                const label = algorithm === "RSASSA-PKCS1-v1_5" ? "RSA PKCS#1 v1.5" : algorithm;
                return `${label} · ${modulusLength} bits`;
            },

            async refresh() {
                // Only the newest refresh may publish metadata from the current session.
                if (!alive) return;
                const revision = ++refreshRevision;
                const current = () => alive && revision === refreshRevision;
                state.error = "";
                try {
                    await vault.ready();
                    if (!current()) return;
                    this.syncStatus();
                    if (state.status !== "unlocked") return;

                    // Report Key, Certificate and Identity loading errors independently of the other lists.
                    const [items, passkeys, [keys, certificates, identities]] = await Promise.all([
                        vault.secrets.list(), vault.passkeys.list(), Promise.allSettled([
                            vault.keys.list(), vault.certificates.list(), (async () => {
                                // Count owned Connections through the protected Identity handle.
                                const items = await vault.identities.list();
                                return Promise.all(items.map(async item => {
                                    const owner = await vault.identities.get(item.id);
                                    return {...item, connectionCount:owner ? (await owner.connections.list()).length : 0};
                                }));
                            })()
                        ])
                    ]);

                    if (!current()) return;
                    this.syncStatus();
                    if (state.status !== "unlocked") return;

                    state.items = items.map(item => ({
                        ...item, createdDisplay:this.formatDate(item.createdAt), modifiedDisplay:this.formatDate(item.modifiedAt),
                        lastUsedDisplay:this.formatLastUsed(item.lastUsedAt)
                    }));
                    state.passkeys = passkeys.map(passkey => ({
                        ...passkey, createdDisplay:this.formatDate(passkey.createdAt), lastUsedDisplay:this.formatLastUsed(passkey.lastUsedAt)
                    }));
                    state.keys = keys.status === "fulfilled" ? keys.value.map(key => ({
                        id:key.id, name:key.name, label:key.label, algorithmDisplay:this.formatKeyAlgorithm(key),
                        createdDisplay:this.formatDate(key.createdAt), lastUsedDisplay:this.formatLastUsed(key.lastUsedAt)
                    })) : [];
                    state.keysError = keys.status === "rejected" ? keys.reason?.message || "Unable to load keys." : "";
                    state.certificates = certificates.status === "fulfilled" ? certificates.value.map(certificate => ({
                        id:certificate.id, name:certificate.name, label:certificate.label, type:certificate.type,
                        typeDisplay:certificate.type === "personal" ? "Personal" : "Public",
                        formatDisplay:certificate.format === "pkcs12" ? "PKCS#12" : certificate.format.toUpperCase(),
                        sizeDisplay:`${certificate.size.toLocaleString()} B`, createdDisplay:this.formatDate(certificate.createdAt),
                        lastUsedDisplay:this.formatLastUsed(certificate.lastUsedAt)
                    })) : [];
                    state.certificatesError = certificates.status === "rejected" ? certificates.reason?.message || "Unable to load certificates." : "";
                    state.identities = identities.status === "fulfilled" ? identities.value.map(identity => ({
                        ...identity, createdDisplay:this.formatDate(identity.createdAt), lastUsedDisplay:this.formatLastUsed(identity.lastUsedAt)
                    })) : [];
                    state.identitiesError = identities.status === "rejected" ? identities.reason?.message || "Unable to load Identities." : "";
                } catch (error) {
                    if (!current()) return;
                    this.syncStatus();
                    this.clearLists();
                    state.error = error?.message || "Unable to load the vault.";
                } finally {
                    if (current()) state.ready = true;
                }
            },

            async runAction(action) {
                // Serialize management dialogs and mutations independently of status refreshes.
                if (!alive || state.busy) return;
                state.busy = true;
                state.error = "";
                try {
                    await action();
                } catch (error) {
                    if (alive) state.error = error?.message || "The operation failed.";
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
                    const result = await dialog.open({href, context:{}});
                    if (alive && result?.unlocked === true && vault.status === "unlocked") await this.refresh();
                });
            },

            async lock() {
                // Wait for the worker acknowledgement; the Bus refreshes the shared status.
                if (!alive || state.busy || vault.status !== "unlocked") return;
                await this.runAction(async () => {
                    await vault.lock();
                    if (alive) this.syncStatus();
                });
            },

            async openEditor(href, params = {}) {
                // Open management editors as stacked Pages without waiting for close results.
                if (!alive || vault.status !== "unlocked") return void (state.error = "Unlock the vault first.");
                state.error = "";
                try {
                    await navigation.navigate({href, page, open:"stack", params});
                } catch (error) {
                    if (alive) state.error = error?.message || "Unable to open the Vault editor.";
                }
            },

            async changePassword() {
                // Open the password editor without passing any context or query values.
                if (!alive || state.busy || vault.status !== "unlocked") return;
                await this.openEditor("page:x:/pages/preferences/vault-password.js");
            },

            async add() {
                // Omit the query identity when creating a Secret.
                await this.openEditor("page:x:/pages/preferences/vault-secret.js");
            },

            async edit({event}) {
                // Accept activation from the list or the edit button.
                const secretName = event.detail?.value ?? event.currentTarget.dataset.name;
                if (secretName) await this.openEditor("page:x:/pages/preferences/vault-secret.js", {"secret-name":secretName});
            },

            async addPasskey() {
                // Enrollment requires both WebAuthn credential operations.
                if (!state.passkeySupported) return;
                await this.openEditor("page:x:/pages/preferences/vault-passkey.js");
            },

            async editPasskey({event}) {
                // Pass the registration id through its canonical query parameter.
                const passkeyId = event.detail?.value ?? event.currentTarget.dataset.id;
                if (passkeyId) await this.openEditor("page:x:/pages/preferences/vault-passkey.js", {"passkey-id":passkeyId});
            },

            async addKey() {
                // Open the Key editor in creation mode.
                if (state.busy || state.keysError) return;
                await this.openEditor("page:x:/pages/preferences/vault-key.js");
            },

            async editKey({event}) {
                // Open the selected Key from the list or edit button.
                if (state.busy || state.keysError) return;
                const name = event.detail?.value ?? event.currentTarget.dataset.name;
                if (name) await this.openEditor("page:x:/pages/preferences/vault-key.js", {"key-name":name});
            },

            async addCertificate() {
                // Open the Certificate editor in creation mode.
                if (state.busy || state.certificatesError) return;
                await this.openEditor("page:x:/pages/preferences/vault-certificate.js");
            },

            async editCertificate({event}) {
                // Open the editor using the selected certificate's current name.
                if (state.busy || state.certificatesError) return;
                const name = event.detail?.value ?? event.currentTarget.dataset.name;
                if (name) await this.openEditor("page:x:/pages/preferences/vault-certificate.js", {"certificate-name":name});
            },

            async addIdentity() {
                if (state.busy || state.identitiesError) return;
                await this.openEditor("page:x:/pages/preferences/vault-identity.js");
            },

            async editIdentity({event}) {
                if (state.busy || state.identitiesError) return;
                const id = event.detail?.value ?? event.currentTarget.dataset.id;
                if (id) await this.openEditor("page:x:/pages/preferences/vault-identity.js", {"identity-id":id});
            },

            async removeIdentity({event}) {
                // Warn about the cascade before removing the exact revision shown in the list.
                const item = state.identities.find(item => item.id === event.currentTarget.dataset.id);
                if (!item) return;
                const {id:expectedId, revision:expectedRevision, label, subject} = item;
                await this.confirmRemoval({title:"Remove Identity", message:`Remove Identity '${label || subject}' and all of its Connections?`},
                    () => vault.identities.remove(expectedId, {expectedId, expectedRevision}));
            },

            async confirmRemoval(options, remove) {
                // Recheck the session after the confirmation dialog closes.
                if (vault.status !== "unlocked") return;
                await this.runAction(async () => {
                    const revision = lockRevision;
                    const result = await dialog.confirm(options);
                    if (result !== "yes" || !alive || revision !== lockRevision || vault.status !== "unlocked") return;
                    await remove();
                });
            },

            async remove({event}) {
                // Delete by the secret's current name after confirmation.
                const name = event.currentTarget.dataset.name;
                if (name) await this.confirmRemoval({title:"Delete secret", message:`Delete secret '${name}'?`}, () => vault.secrets.remove(name));
            },

            async removePasskey({event}) {
                // Remove the selected local registration after confirmation.
                const passkey = state.passkeys.find(item => item.id === event.currentTarget.dataset.id);
                if (passkey) await this.confirmRemoval({
                    title:"Remove passkey", message:`Remove passkey '${passkey.id}' from this local vault?`
                }, () => vault.passkeys.remove(passkey.id));
            },

            async removeKey({event}) {
                // Confirm permanent removal of the local private key.
                const name = event.currentTarget.dataset.name;
                if (name) await this.confirmRemoval({
                    title:"Delete key",
                    message:`Delete key '${name}'? This permanently removes its locally stored private key and may prevent future signing operations.`
                }, () => vault.keys.remove(name));
            },

            async removeCertificate({event}) {
                // Confirm removal of the selected original file.
                const item = state.certificates.find(item => item.id === event.currentTarget.dataset.id);
                if (!item) return;
                const warning = item.type === "personal" ? " This removes the locally stored original container, which may include private-key material." : "";
                await this.confirmRemoval({title:"Remove certificate", message:`Remove certificate '${item.name}'?${warning}`}, async () => {
                    const revision = lockRevision;
                    const info = await vault.certificates.getInfo(item.name);
                    if (alive && revision === lockRevision && vault.status === "unlocked" && info?.id === item.id) {
                        await vault.certificates.remove(item.name);
                    }
                });
            }
        };
    }
};
