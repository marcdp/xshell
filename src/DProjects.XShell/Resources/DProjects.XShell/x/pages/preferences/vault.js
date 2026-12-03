export default {
    contract: {
        description: "Manage the vault, secrets, passkeys, keys, and certificates."
    },

    meta: {
        title:"Vault",
        description:"Manage your encrypted vault, secrets, passkeys, keys, and certificates.",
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

            <x-datafield label="Vault" classs="no-padding">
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
                        (remembered access expires in <x-countdown x-attr:value="state.sessionExpiresAt" format="{d}d {hh}h {mm}m {ss}s"></x-countdown>)
                    </span>
                    <span class="description" x-if="!state.sessionExpiresAt">(access ends on reload)</span>
                </p>
            </x-datafield>

            <x-datafield label="Secrets" class="no-padding" x-if="state.status == 'unlocked'">
                <x-listview view="details" x-on:activate="edit">
                    <x-listview-head>
                        <x-listview-column label="Secret"></x-listview-column>
                        <x-listview-column label="Created" width="7em"></x-listview-column>
                        <x-listview-column label="Actions" width="5em" style="text-align:right">
                            <x-button class="anchor" icon="x-add" tooltip="Add secret" command="add" x-attr:disabled="state.busy"></x-button>
                        </x-listview-column>
                    </x-listview-head>
                    <x-listview-body>
                        <x-listview-item x-for="item in state.items" x-key="id" x-prop:value="item.name" x-attr:path="item.id" x-attr:label="item.name" icon="x-password" x-attr:description="(item.id != item.label ? item.label : '')">
                            <span x-text="item.createdDisplay"></span>
                            <div style="text-align:right">
                                <x-button class="anchor" icon="x-edit" tooltip="Edit" x-attr:data-name="item.name" x-on:click="edit" x-attr:disabled="state.busy"></x-button>
                                <x-button class="anchor" icon="x-close" tooltip="Delete" x-attr:data-name="item.name" x-on:click="remove" x-attr:disabled="state.busy"></x-button>
                            </div>
                        </x-listview-item>
                    </x-listview-body>
                </x-listview>
                <x-empty x-if="state.items.length == 0" icon="x-password" label="No secrets" message="Add a secret to your vault."></x-empty>
            </x-datafield>

            <x-datafield label="Passkeys" class="no-padding" x-if="state.status == 'unlocked'">
                <p x-if="!state.passkeySupported">Adding a passkey requires WebAuthn on a secure origin. Password unlocking remains available.</p>
                <x-listview view="details" x-on:activate="editPasskey">
                    <x-listview-head>
                        <x-listview-column label="Passkey"></x-listview-column>
                        <x-listview-column label="Created" width="7em"></x-listview-column>
                        <x-listview-column label="Actions" width="5em" style="text-align:right">
                            <x-button class="anchor" icon="x-add" tooltip="Add passkey" command="addPasskey" x-attr:disabled="state.busy || !state.passkeySupported"></x-button>
                        </x-listview-column>
                    </x-listview-head>
                    <x-listview-body>
                        <x-listview-item x-for="passkey in state.passkeys" x-key="id" x-prop:value="passkey.id" x-attr:path="passkey.id" x-attr:label="passkey.id" x-attr:description="(passkey.label != passkey.id ? passkey.label : '')" icon="x-key">
                            <span x-text="passkey.createdDisplay"></span>
                            <div style="text-align:right">
                                <x-button class="anchor" icon="x-edit" tooltip="Edit" x-attr:data-id="passkey.id" x-on:click="editPasskey" x-attr:disabled="state.busy"></x-button>
                                <x-button class="anchor" icon="x-close" tooltip="Remove" x-attr:data-id="passkey.id" x-on:click="removePasskey" x-attr:disabled="state.busy"></x-button>
                            </div>
                        </x-listview-item>
                    </x-listview-body>
                </x-listview>
                <x-empty x-if="state.passkeys.length == 0" icon="x-key" label="No passkeys" message="Password recovery remains available after passkeys are added."></x-empty>
            </x-datafield>

            <x-datafield label="Keys" class="no-padding" x-if="state.status == 'unlocked'">
                <x-notice x-if="state.keysError" type="error" label="Unable to load keys" x-attr:message="state.keysError"></x-notice>
                <x-listview x-if="!state.keysError" view="details" x-on:activate="editKey">
                    <x-listview-head>
                        <x-listview-column label="Key"></x-listview-column>
                        <x-listview-column label="Algorithm" width="16em"></x-listview-column>
                        <x-listview-column label="Created" width="7em"></x-listview-column>
                        <x-listview-column label="Actions" width="5em" style="text-align:right">
                            <x-button class="anchor" icon="x-add" tooltip="Add key" command="addKey" x-attr:disabled="state.busy"></x-button>
                        </x-listview-column>
                    </x-listview-head>
                    <x-listview-body>
                        <x-listview-item x-for="key in state.keys" x-key="id" x-prop:value="key.name" x-attr:path="key.id" x-attr:label="key.name" x-attr:description="key.label" icon="x-key">
                            <span x-text="key.algorithmDisplay"></span>
                            <span x-text="key.createdDisplay"></span>
                            <div style="text-align:right">
                                <x-button class="anchor" icon="x-edit" tooltip="Edit" x-attr:data-name="key.name" x-on:click="editKey" x-attr:disabled="state.busy"></x-button>
                                <x-button class="anchor" icon="x-close" tooltip="Delete" x-attr:data-name="key.name" x-on:click="removeKey" x-attr:disabled="state.busy"></x-button>
                            </div>
                        </x-listview-item>
                    </x-listview-body>
                </x-listview>
                <x-empty x-if="!state.keysError && state.keys.length == 0" icon="x-key" label="No keys" message="Add a key to your vault."></x-empty>
            </x-datafield>

            <x-datafield label="Certificates" class="no-padding" x-if="state.status == 'unlocked'">
                <x-notice x-if="state.certificatesError" type="error" label="Unable to load certificates" x-attr:message="state.certificatesError"></x-notice>
                <x-listview x-if="!state.certificatesError" view="details" x-on:activate="editCertificate">
                    <x-listview-head>
                        <x-listview-column label="Certificate"></x-listview-column>
                        <x-listview-column label="Type" width="6em"></x-listview-column>
                        <x-listview-column label="Format" width="6em"></x-listview-column>
                        <x-listview-column label="Size" width="8em"></x-listview-column>
                        <x-listview-column label="Created" width="7em"></x-listview-column>
                        <x-listview-column label="Actions" width="7em" style="text-align:right">
                            <x-button class="anchor" icon="x-add" tooltip="Add certificate" command="addCertificate" x-attr:disabled="state.busy"></x-button>
                        </x-listview-column>
                    </x-listview-head>
                    <x-listview-body>
                        <x-listview-item x-for="certificate in state.certificates" x-key="id" x-prop:value="certificate.name" x-attr:path="certificate.id" x-attr:label="certificate.name" x-attr:description="certificate.label" icon="x-file">
                            <span x-text="certificate.typeDisplay"></span>
                            <span x-text="certificate.formatDisplay"></span>
                            <span x-text="certificate.sizeDisplay"></span>
                            <span x-text="certificate.createdDisplay"></span>
                            <div style="text-align:right">
                                <x-button class="anchor" icon="x-edit" tooltip="Edit" x-attr:data-name="certificate.name" x-on:click="editCertificate" x-attr:disabled="state.busy"></x-button>
                                <x-button class="anchor" icon="x-download" tooltip="Export" x-attr:data-id="certificate.id" x-on:click="exportCertificate" x-attr:disabled="state.busy"></x-button>
                                <x-button class="anchor" icon="x-close" tooltip="Remove" x-attr:data-id="certificate.id" x-on:click="removeCertificate" x-attr:disabled="state.busy"></x-button>
                            </div>
                        </x-listview-item>
                    </x-listview-body>
                </x-listview>
                <x-empty x-if="!state.certificatesError && state.certificates.length == 0" icon="x-file" label="No certificates" message="Add a certificate to your vault."></x-empty>
            </x-datafield>
        </x-datafields>
    `,

    state: {
        ready: false,
        busy: false,
        error: "",
        status: "locked",
        sessionExpiresAt: null,
        idlePolicy: "",
        items: [],
        passkeys: [],
        keys: [],
        keysError: "",
        certificates: [],
        certificatesError: "",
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
                const credentials = globalThis.navigator?.credentials;
                state.passkeySupported = globalThis.isSecureContext === true && typeof credentials?.get === "function" && typeof credentials?.create === "function";
                const idle = vault.options.idleLockMinutes;
                state.idlePolicy = idle ? `The vault locks after ${idle} ${idle === 1 ? "minute" : "minutes"} of inactivity.` : "Automatic locking due to inactivity is disabled.";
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
            },

            syncStatus() {
                // Reflect session changes before waiting for any list requests.
                state.status = vault.status;
                state.sessionExpiresAt = vault.sessionExpiresAt;
                if (state.status !== "unlocked") this.clearLists();
            },

            async onStatusChanged(event) {
                // A lock invalidates pending confirmations and clears the old session's lists.
                if (!alive) return;
                if ((event?.detail?.status ?? vault.status) !== "unlocked") {
                    lockRevision++;
                    this.clearLists();
                }
                this.syncStatus();
                await this.refresh();
            },

            async onChanged() {
                // Refresh metadata after successful vault mutations from any caller.
                if (alive && vault.status === "unlocked") await this.refresh();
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

                    // Report Key and Certificate loading errors independently of the other vault lists.
                    const [items, passkeys, [keys, certificates]] = await Promise.all([
                        vault.secrets.list(), vault.passkeys.list(), Promise.allSettled([
                            vault.keys.list(), vault.certificates.list()
                        ])
                    ]);

                    if (!current()) return;
                    this.syncStatus();
                    if (state.status !== "unlocked") return;

                    state.items = items.map(item => ({
                        ...item, createdDisplay:this.formatDate(item.createdAt), modifiedDisplay:this.formatDate(item.modifiedAt)
                    }));
                    state.passkeys = passkeys.map(passkey => ({...passkey, createdDisplay:this.formatDate(passkey.createdAt)}));
                    state.keys = keys.status === "fulfilled" ? keys.value.map(key => ({
                        id:key.id, name:key.name, label:key.label, algorithmDisplay:this.formatKeyAlgorithm(key),
                        createdDisplay:this.formatDate(key.createdAt)
                    })) : [];
                    state.keysError = keys.status === "rejected" ? keys.reason?.message || "Unable to load keys." : "";
                    state.certificates = certificates.status === "fulfilled" ? certificates.value.map(certificate => ({
                        id:certificate.id, name:certificate.name, label:certificate.label, type:certificate.type,
                        typeDisplay:certificate.type === "personal" ? "Personal" : "Public",
                        formatDisplay:certificate.format === "pkcs12" ? "PKCS#12" : certificate.format.toUpperCase(),
                        sizeDisplay:`${certificate.size.toLocaleString()} B`, createdDisplay:this.formatDate(certificate.createdAt)
                    })) : [];
                    state.certificatesError = certificates.status === "rejected" ? certificates.reason?.message || "Unable to load certificates." : "";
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
                // Reflect the explicit lock immediately, before the Bus delivers its event.
                if (!alive || state.busy || vault.status !== "unlocked") return;
                vault.lock();
                state.error = "";
                await this.onStatusChanged();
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

            async exportCertificate({event}) {
                // Resolve the selected identity before asking to export any certificate.
                const item = state.certificates.find(item => item.id === event.currentTarget.dataset.id);
                if (!item || vault.status !== "unlocked") return;
                await this.runAction(async () => {
                    const revision = lockRevision;
                    const current = () => alive && revision === lockRevision && vault.status === "unlocked" &&
                        (!vault.sessionExpiresAt || Date.parse(vault.sessionExpiresAt) > Date.now());
                    const info = await vault.certificates.getInfo(item.name);
                    if (!current() || info?.id !== item.id) return;
                    const personal = info.type === "personal";
                    const result = await dialog.confirm({
                        title:personal ? "Export personal certificate" : "Export certificate",
                        message:personal
                            ? `Export '${info.name}' to a file outside the vault? The original container may contain private-key material. The downloaded copy is outside Vault encryption and retains any original PKCS#12 password protection.`
                            : `Export '${info.name}' to a file outside the vault? Vault does not inspect certificate contents. The exported file may contain sensitive information or private-key material.`
                    });
                    if (result !== "yes" || !current()) return;

                    // Recheck the selection before opening the payload and again before downloading.
                    const selected = await vault.certificates.getInfo(info.name);
                    if (!current() || selected?.id !== info.id) return;
                    const file = await vault.certificates.export(info.name);
                    if (!file) return;
                    try {
                        if (!current() || file.fileName !== info.fileName || file.data.byteLength !== info.size) return;
                        const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", file.data));
                        const fingerprint = Array.from(digest, value => value.toString(16).padStart(2, "0")).join("");
                        const latest = await vault.certificates.getInfo(info.name);
                        if (!current() || latest?.id !== info.id || fingerprint !== info.fingerprint) return;
                        this.downloadCertificate(file);
                    } finally {
                        new Uint8Array(file.data).fill(0);
                    }
                });
            },

            downloadCertificate({fileName, data}) {
                // Download locally and release the object URL after the browser can consume it.
                const link = document.createElement("a");
                const url = URL.createObjectURL(new Blob([data], {type:"application/octet-stream"}));
                try {
                    link.href = url;
                    link.download = fileName;
                    document.body.append(link);
                    link.click();
                } finally {
                    link.remove();
                    setTimeout(() => URL.revokeObjectURL(url), 1000);
                }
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
