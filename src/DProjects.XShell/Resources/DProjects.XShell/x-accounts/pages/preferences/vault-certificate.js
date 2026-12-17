import {accountError, confirmResourceRemoval, displayDateTime, recordPreconditions, vaultEditorAccess, watchVaultResource} from "./shared.js";

const MAX_FILE_SIZE = 10 * 1024 * 1024;

export default {
    contract: {
        description: "Import an original certificate file or edit its descriptive metadata.",
        properties: {
            accountId:{type:"string", default:null, state:true, query:true, description:"Account UUID for the resource scope."},
            certificateId:{type:"string", default:null, state:true, query:true, description:"Immutable resource UUID."}
        }
    },

    meta: {
        title:"Certificate",
        icon:"x-file",
        classes:["stack-size-narrow"]
    },

    template: `
        <x-notice x-if="state.error" type="error" label="Certificate editor" x-attr:message="state.error"></x-notice>
        <x-notice x-if="state.busy || (!state.ready && !state.error)" type="working" x-attr:label="state.busy ? 'Working' : 'Loading certificate...'"></x-notice>

        <x-form x-if="!state.ready && state.error">
            <x-button slot="footer" label="Close" command="cancel"></x-button>
        </x-form>
        <x-form x-if="state.ready" command="save">
            <x-datafields columns="2">
                <x-datafield type="slug" label="Name" columns="2" required autofocus x-model="state.name" x-attr:disabled="state.busy" x-attr:readonly="state.editing"></x-datafield>
                <x-datafield type="text" label="Account" readonly columns="2" x-prop:value="state.accountDisplay"></x-datafield>
                <x-datafield x-if="!state.editing" type="select" label="Certificate type" x-prop:domain="state.types" x-model="state.type" required x-attr:disabled="state.busy"></x-datafield>
                <x-datafield x-if="!state.editing && state.type == 'public'" type="select" label="File format" x-prop:domain="state.formats" x-model="state.format" required x-attr:disabled="state.busy"></x-datafield>
                <x-datafield x-if="!state.editing && state.type == 'personal'" type="text" label="File format" value="PKCS#12" readonly></x-datafield>
                <x-datafield x-if="!state.editing" columns="2" description="Maximum file size is 10 MiB." label="Certificate file">
                    <input type="file" aria-label="Certificate file" x-attr:accept="state.type == 'personal' ? '.pfx,.p12' : '.cer,.crt,.pem,.der'" x-on:change="selectFile" x-attr:disabled="state.busy">
                </x-datafield>

                <x-datafield x-if="state.editing" type="text" label="Certificate type" x-prop:value="state.typeDisplay" readonly></x-datafield>
                <x-datafield x-if="state.editing" type="text" label="File format" x-prop:value="state.formatDisplay" readonly></x-datafield>
            </x-datafields>
            <x-details label="Advanced" class="datafield">
                <x-datafields columns="2">
                    <x-datafield type="text" label="Label" columns="2" x-model="state.label" x-attr:disabled="state.busy"></x-datafield>
                    <x-datafield type="textarea" label="Description" columns="2" x-model="state.description" x-attr:disabled="state.busy"></x-datafield>
                    <x-datafield x-if="state.editing" type="text" label="Original filename" x-prop:value="state.fileName" readonly></x-datafield>
                    <x-datafield x-if="state.editing" type="number" label="File size (bytes)" x-prop:value="state.size" readonly></x-datafield>
                    <x-datafield x-if="state.editing" label="SHA-256 file fingerprint" columns="2" class="no-padding no-border"><x-code x-prop:value="state.fingerprint" wrap></x-code></x-datafield>
                    <x-datafield type="text" x-if="state.editing" label="UUID" readonly x-prop:value="state.uuid" columns="2"></x-datafield>
                    <x-datafield x-if="state.editing" type="text" label="Created" readonly x-prop:value="state.createdDisplay"></x-datafield>
                    <x-datafield x-if="state.editing" type="text" label="Modified" readonly x-prop:value="state.modifiedDisplay"></x-datafield>
                    <x-datafield x-if="state.editing" type="text" label="Last used" readonly x-prop:value="state.lastUsedDisplay"></x-datafield>
                    <x-datafield x-if="state.editing" type="number" label="Revision" readonly x-prop:value="state.revision"></x-datafield>
                </x-datafields>
            </x-details>
            <x-button x-if="state.editing" label="Remove certificate" command="removeRecord" x-attr:disabled="state.busy"></x-button>
            <x-button slot="footer" class="cancel" label="Cancel" command="cancel" x-attr:disabled="state.busy"></x-button>
            <x-button slot="footer" class="submit" label="Save" command="submit" x-attr:disabled="state.busy"></x-button>
        </x-form>

    `,

    state: {
        accountDisplay:"", uuid:"",
        ready:false,
        busy:false,
        editing:false,
        error:"",
        name:"", label:"", description:"", type:"public", format:"pem", typeDisplay:"", formatDisplay:"",
        fileName:"", size:null, fingerprint:"", createdDisplay:"", modifiedDisplay:"", lastUsedDisplay:"", revision:null,
        types:[{value:"public", label:"Public"}, {value:"personal", label:"Personal"}],
        formats:[{value:"pem", label:"PEM"}, {value:"der", label:"DER"}]
    },

    controller({state, page, services, bus, events, dialog}) {
        const accounts = services.resolve("accounts");
        const accountId = state.accountId ?? null;
        let original, certificates, write, ownerSignal, editorSignal;
        const resourceOptions = (fields = {}) => ({...fields, interactive:false});
        const lifetime = new AbortController();
        const retirement = new AbortController();
        let selectedFile;

        return {
            async load() {
                // Bind this editor to its admitted resource scope before reading any values.
                try {
                    events.on(bus, "accounts:changed", event => {
                        if (!lifetime.signal.aborted && event.detail.id === accountId && event.detail.action === "removed") {
                            this.invalidate("This Account no longer exists.");
                            lifetime.abort();
                        }
                    });
                    const id = state.certificateId ?? null;
                    state.editing = id !== null;
                    const access = await vaultEditorAccess(accounts, "certificates", accountId, lifetime.signal, message => this.invalidate(message));
                    certificates = access.resources;
                    ownerSignal = access.signal;
                    editorSignal = AbortSignal.any([ownerSignal, retirement.signal]);
                    write = access.write;
                    state.accountDisplay = access.accountDisplay;
                    if (state.editing) {
                        original = await watchVaultResource(bus, {accountId, kind:"certificate", resources:certificates, id, signal:editorSignal},
                            message => this.invalidate(message));
                        editorSignal.throwIfAborted();
                        const {name, label, description, createdAt, modifiedAt, lastUsedAt, revision} = original;
                        Object.assign(state, {uuid:id, name, label, description, revision,
                            createdDisplay:displayDateTime(createdAt), modifiedDisplay:displayDateTime(modifiedAt), lastUsedDisplay:displayDateTime(lastUsedAt)});
                        const {type, format, fileName, size, fingerprint} = original;
                        Object.assign(state, {typeDisplay:type === "personal" ? "Personal" : "Public",
                            formatDisplay:format === "pkcs12" ? "PKCS#12" : format.toUpperCase(), fileName, size, fingerprint});
                    }
                    editorSignal.throwIfAborted();
                    state.ready = true;
                } catch (error) {
                    if (!lifetime.signal.aborted && !editorSignal?.aborted) state.error = accountError(error, "Unable to load the certificate. Check that the Account is available and editable.");
                }
            },

            selectFile({event}) {
                selectedFile = event.currentTarget.files?.[0];
            },

            async importFile(name, options) {
                // Enforce the import size limit before reading the selected file.
                const file = selectedFile;
                if (!file) throw new Error("Select a certificate file.");
                if (!file.size || file.size > MAX_FILE_SIZE) throw new Error("Select a file between 1 byte and 10 MiB.");
                const {type, format} = state;
                const bytes = new Uint8Array(await file.arrayBuffer());
                try {
                    editorSignal.throwIfAborted();
                    await write("import", name, bytes, resourceOptions({...options, type, format:type === "personal" ? "pkcs12" : format, fileName:file.name}));
                } finally {
                    bytes.fill(0);
                }
            },

            async save() {
                // Validate the form and let the Service enforce record and ownership preconditions.
                if (!state.ready || state.busy) return;
                const {name, label, description} = state;
                if (!original && !name.trim()) return void (state.error = "Enter a certificate name.");
                state.error = "";
                state.busy = true;
                try {
                    editorSignal.throwIfAborted();
                    if (!original) {
                        await this.importFile(name, {label, description});
                    } else {
                        const metadata = {};
                        if (label !== original.label) metadata.label = label;
                        if (description !== original.description) metadata.description = description;
                        if (Object.keys(metadata).length) await write("update", original.name, metadata, resourceOptions(recordPreconditions(original)));
                    }
                    if (!ownerSignal.aborted) await this.cancel();
                } catch (error) {
                    if (!lifetime.signal.aborted && error?.code === "accounts-mutation-indeterminate") this.invalidate(accountError(error));
                    else if (!editorSignal.aborted) state.error = accountError(error, "Unable to save the certificate.");
                } finally {
                    state.busy = false;
                }
            },

            async removeRecord() {
                // Confirm deletion of this exact record in the original Account and session.
                if (!state.ready || state.busy || !original || editorSignal.aborted) return;
                state.busy = true;
                state.error = "";
                try {
                    if (!await confirmResourceRemoval(dialog, "certificate", original, editorSignal)) return;
                    editorSignal.throwIfAborted();
                    await write("remove", original.name, resourceOptions(recordPreconditions(original)));
                    if (!ownerSignal.aborted) await this.cancel();
                } catch (error) {
                    if (!lifetime.signal.aborted && error?.code === "accounts-mutation-indeterminate") this.invalidate(accountError(error));
                    else if (!editorSignal.aborted) state.error = accountError(error, "Unable to remove the certificate.");
                } finally {
                    if (!lifetime.signal.aborted) state.busy = false;
                }
            },

            invalidate(message) {
                // Remove the protected form and cancel reads and pending confirmations.
                retirement.abort();
                selectedFile = undefined;
                Object.assign(state, {ready:false, error:message});
            },

            unload() {
                lifetime.abort();
                selectedFile = undefined;
            },

            cancel() {
                this.unload();
                return page.close();
            }
        };
    }
};
