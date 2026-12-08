import {editorOwnerState, vaultEditorScope} from "../../utils/vault/vault-editor-scope.js";

const MAX_FILE_SIZE = 10 * 1024 * 1024;
const INITIAL_FIELDS = {
    name:"", label:"", description:"", type:"public", format:"pem",
    typeDisplay:"", formatDisplay:"", fileName:"", size:null, fingerprint:"", createdDisplay:"", modifiedDisplay:"", lastUsedDisplay:"", revision:null
};

export default {
    contract: {
        description: "Import an original certificate file or edit its name and descriptive metadata.",
        properties: {
            identityId:{type:"string", default:null, state:true, query:true, description:"Immutable UUID of the selected record or owner."},
            ownerMode:{type:"string", default:"select", state:true, query:true, enum:["select", "fixed", "unassociated"],
                description:"Creation scope: selectable, fixed to an Identity, or fixed to Unassociated."},
            certificateId:{type:"string", default:null, state:true, query:true, description:"Immutable UUID of the selected record or owner."}
        }
    },

    meta: {
        title:"Certificate",
        icon:"x-file",
        classes:["size-narrow"]
    },

    template: `
        <x-notice x-if="state.error" type="error" label="Certificate editor" x-attr:message="state.error"></x-notice>
        <x-notice x-if="state.busy" type="working" label="Working"></x-notice>

        <x-form x-if="state.ready" command="save">
            <x-datafields>
                <x-datafield x-if="state.selectableOwner" type="select" label="Owner" required x-model="state.ownerSelection"
                    x-prop:domain="state.ownerDomain" x-on:change="ownerChanged" x-attr:disabled="state.busy"></x-datafield>
                <x-datafield x-else type="text" label="Owner" readonly x-prop:value="state.ownerDisplay"></x-datafield>
                <x-notice x-if="state.ownerProblem" type="warning" label="Identity ownership" x-attr:message="state.ownerProblem"></x-notice>
                <x-button x-if="state.selectableOwner" label="Manage Identities" command="manageOwners" x-attr:disabled="state.busy"></x-button>
            </x-datafields>
            <x-datafields columns="2">
                <x-datafield type="slug" label="ID" description="Unique identifier for the certificate" columns="2" required autofocus x-model="state.name" x-attr:disabled="state.busy"></x-datafield>
                <x-datafield x-if="!state.editing" type="select" label="Certificate type" x-prop:domain="state.types" x-model="state.type" required x-attr:disabled="state.busy"></x-datafield>
                <x-datafield x-if="!state.editing && state.type == 'public'" type="select" label="File format" x-prop:domain="state.formats" x-model="state.format" required x-attr:disabled="state.busy"></x-datafield>
                <x-datafield x-if="!state.editing && state.type == 'personal'" type="text" label="File format" value="PKCS#12" readonly></x-datafield>
                <x-datafield x-if="!state.editing" columns="2" description="Maximum file size is 10 MiB." label="Certificate file">
                    <label>Certificate file
                        <input type="file" x-attr:accept="state.type == 'personal' ? '.pfx,.p12' : '.cer,.crt,.pem,.der'" x-on:change="selectFile" x-attr:disabled="state.busy">
                    </label>
                </x-datafield>


                <x-datafield x-if="state.editing" type="text" label="Certificate type" x-prop:value="state.typeDisplay" readonly></x-datafield>
                <x-datafield x-if="state.editing" type="text" label="File format" x-prop:value="state.formatDisplay" readonly></x-datafield>
                <x-datafield x-if="state.editing" type="text" label="Original filename" x-prop:value="state.fileName" readonly></x-datafield>
                <x-datafield x-if="state.editing" type="number" label="File size (bytes)" x-prop:value="state.size" readonly></x-datafield>
                <x-datafield x-if="state.editing" label="SHA-256 file fingerprint" columns="2" class="no-padding no-border"><x-code x-prop:value="state.fingerprint" wrap></x-code></x-datafield>
            </x-datafields>
            <x-notice x-if="!state.editing" type="info" label="Encrypted local storage" message="Vault stores the original file encrypted without inspecting or validating the certificate."></x-notice>
            <x-details label="Advanced">
                <x-datafields columns="2">
                    <x-datafield type="text" label="Label" description="Optional friendly display name" columns="2" x-model="state.label" x-attr:disabled="state.busy"></x-datafield>
                    <x-datafield type="textarea" label="Description" columns="2" x-model="state.description" x-attr:disabled="state.busy"></x-datafield>
                </x-datafields>
                <x-datafields x-if="state.editing" columns="2">
                    <x-datafield type="text" label="Created" readonly x-prop:value="state.createdDisplay"></x-datafield>
                    <x-datafield type="text" label="Modified" readonly x-prop:value="state.modifiedDisplay"></x-datafield>
                    <x-datafield type="text" label="Last used" readonly x-prop:value="state.lastUsedDisplay"></x-datafield>
                    <x-datafield type="number" label="Revision" readonly x-prop:value="state.revision"></x-datafield>
                </x-datafields>
            </x-details>
            <x-button slot="footer" class="submit" label="Save" command="submit" x-attr:disabled="state.busy || !state.ownerReady"></x-button>
            <x-button slot="cancel" class="cancel" label="Cancel" command="cancel" x-attr:disabled="state.busy"></x-button>
        </x-form>
        <x-button x-if="!state.ready" class="cancel" label="Cancel" command="cancel"></x-button>
    `,

    state: {
        ...editorOwnerState,
        ready:false,
        busy:false,
        editing:false,
        error:"",
        ...INITIAL_FIELDS,
        types:[{value:"public", label:"Public"}, {value:"personal", label:"Personal"}],
        formats:[{value:"pem", label:"PEM"}, {value:"der", label:"DER"}]
    },

    controller({state, page, vault, bus, events, identities, navigation}) {
        let alive = true;
        let closing = false;
        let locked = false;
        let original = null;
        const scope = vaultEditorScope({state, page, vault, identities, bus, events, navigation,
            collection:"certificates", resourceId:state.certificateId ?? null});
        let fileInput = null;
        let selectedFile = null;
        let fileBytes = null;

        return {
            async load() {
                // Capture the session before awaiting resource metadata and resolve the immutable owner.
                state.editing = scope.editing;
                if (!scope.start(() => this.onStatusChanged(undefined, true))) return;
                events.on(bus, "vault:status-changed", event => this.onStatusChanged(event));
                events.on(bus, "identities:changed", "refreshOwners");
                try {
                    await vault.ready();
                    if (!alive || closing || locked) return;
                    if (vault.status !== "unlocked") return this.onStatusChanged();
                    await scope.load();
                    if (!this.canAccessVault()) return;
                    if (state.editing) {
                        const info = await scope.readRecord();
                        if (!this.canAccessVault()) return;
                        original = {id:info.id, revision:info.revision, name:info.name, label:info.label, description:info.description};
                        Object.assign(state, {name:info.name, label:info.label, description:info.description,
                            typeDisplay:info.type === "personal" ? "Personal" : "Public",
                            formatDisplay:info.format === "pkcs12" ? "PKCS#12" : info.format.toUpperCase(),
                            fileName:info.fileName, size:info.size, fingerprint:info.fingerprint, revision:info.revision,
                            createdDisplay:new Date(info.createdAt).toLocaleString(), modifiedDisplay:new Date(info.modifiedAt).toLocaleString(),
                            lastUsedDisplay:info.lastUsedAt == null ? "Never" : new Date(info.lastUsedAt).toLocaleString()
                        });
                    }
                    state.ready = true;
                } catch (error) {
                    if (alive && !closing && !locked) state.error = error?.message || "Unable to load the certificate.";
                }
            },

            ownerChanged({event}) { scope.select(event.detail?.newValue ?? state.ownerSelection); },

            async manageOwners() {
                try { await scope.manageOwners(); }
                catch (error) { if (this.canAccessVault()) state.error = error?.message || "Unable to open Identities."; }
            },

            async refreshOwners() {
                await scope.refreshOwners();
                if (this.canAccessVault() && !state.ownerReady && !state.selectableOwner) this.onStatusChanged(undefined, true);
            },

            canAccessVault() {
                // Recheck the Page and absolute session deadline after asynchronous work.
                return alive && !closing && !locked && scope.valid();
            },

            selectFile({event}) {
                // Keep the browser File in private controller state until Save.
                if (!this.canAccessVault() || !state.ready || state.editing || state.busy) return;
                fileInput = event.currentTarget;
                selectedFile = fileInput.files?.[0] ?? null;
                state.error = "";
            },

            clear() {
                scope.clear();
                // Release local file material, displayed metadata, and the comparison snapshot.
                if (fileInput) fileInput.value = "";
                fileInput = selectedFile = null;
                fileBytes?.fill(0);
                fileBytes = original = null;
                Object.assign(state, INITIAL_FIELDS, {ready:false, busy:false, editing:false, error:"", type:"", format:""});
            },

            unload() {
                // Stop pending reads and writes from updating a closed Page.
                alive = false;
                this.clear();
            },

            onStatusChanged(event, obsolete = false) {
                // Invalidate this editor when its vault session locks.
                if (!alive || closing || locked || (!obsolete && (event?.detail?.status ?? vault.status) === "unlocked")) return;
                locked = true;
                this.clear();
                state.error = obsolete ? "The Vault storage session ended. Reopen the editor." : "The vault is locked. Unlock it and reopen the editor.";
            },

            async importFile(name, {type, format, label, description}, owner) {
                // Check the file size before reading from the local picker.
                if (!selectedFile) throw new Error("Select a certificate file.");
                if (!selectedFile.size || selectedFile.size > MAX_FILE_SIZE) throw new Error("Select a file between 1 byte and 10 MiB.");
                const fileName = selectedFile.name;
                const data = new Uint8Array(await selectedFile.arrayBuffer());
                try {
                    if (!this.canAccessVault()) return;
                    fileBytes = data;
                    await vault.certificates.import(name, data, {...owner, type, format:type === "personal" ? "pkcs12" : format, fileName, label, description});
                } finally {
                    data.fill(0);
                    fileBytes = null;
                }
            },

            async save() {
                // Snapshot the submitted fields and prevent duplicate submissions.
                if (!this.canAccessVault() || !state.ready || state.busy) return;
                const {name, type, format, label, description} = state;
                if (!name.trim()) return void (state.error = "Certificate name is required.");
                state.error = "";
                state.busy = true;
                const originalName = original?.name;
                let metadataSaved = false;
                try {
                    const owner = await scope.ownerOptions();
                    if (!owner || !this.canAccessVault()) return;
                    if (!originalName) {
                        await this.importFile(name, {type, format, label, description}, owner);
                    } else {
                        // Keep the committed metadata baseline if the rename fails.
                        const metadata = {};
                        if (label !== original.label) metadata.label = label;
                        if (description !== original.description) metadata.description = description;
                        if (Object.keys(metadata).length) {
                            await vault.certificates.update(originalName, metadata, scope.preconditions(original, owner));
                            if (!this.canAccessVault()) return;
                            original = {...original, revision:original.revision + 1, label, description};
                            state.revision = original.revision;
                            metadataSaved = true;
                        }
                        if (name !== originalName) await vault.certificates.rename(originalName, name, scope.preconditions(original, owner));
                    }
                    if (this.canAccessVault()) await this.close();
                } catch (error) {
                    if (!this.canAccessVault()) return;
                    const message = error?.message || "Unable to save the certificate.";
                    state.error = metadataSaved && name !== originalName
                        ? `Certificate changes were saved under '${originalName}', but the rename failed: ${message}`
                        : message;
                } finally {
                    if (alive && !closing && !locked) state.busy = false;
                }
            },

            async close() {
                // Clear the editor before closing the stack entry.
                if (!alive || closing) return;
                closing = true;
                this.clear();
                await page.close();
            },

            async cancel() {
                // Prevent explicit cancellation while a submitted operation is pending.
                if (!state.busy) await this.close();
            }
        };
    }
};
