import {displayDate, ownerLabel} from "../../utils/identity.js";
import {readVaultResource, requireVaultIdentity, vaultIdentityName, vaultIdentityOptions, vaultResourceOptions} from "../../utils/vault.js";

const MAX_FILE_SIZE = 10 * 1024 * 1024;

export default {
    contract: {
        description: "Import an original certificate file or edit its descriptive metadata.",
        properties: {
            identityId:{type:"string", default:null, state:true, query:true, description:"Identity UUID for the resource scope."},
            fixedOwner:{type:"boolean", default:false, state:true, query:true, description:"Require the Identity UUID as the read-only resource owner."},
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
        <x-notice x-if="state.busy" type="working" label="Working"></x-notice>

        <x-form x-if="state.ready" command="save">
            <x-datafields columns="2">
                <x-datafield type="slug" label="Name" columns="2" required autofocus x-model="state.name" x-attr:disabled="state.busy" x-attr:readonly="state.editing"></x-datafield>
                <x-datafield x-if="!state.editing && !state.ownerFixed" type="select" label="Identity" required x-model="state.identitySelection"
                    x-prop:domain="state.identityOptions" columns="2" x-attr:disabled="state.busy"></x-datafield>
                <x-datafield x-else type="text" label="Identity" readonly columns="2" x-prop:value="state.identityDisplay"></x-datafield>
                <x-datafield x-if="!state.editing" type="select" label="Certificate type" x-prop:domain="state.types" x-model="state.type" required x-attr:disabled="state.busy"></x-datafield>
                <x-datafield x-if="!state.editing && state.type == 'public'" type="select" label="File format" x-prop:domain="state.formats" x-model="state.format" required x-attr:disabled="state.busy"></x-datafield>
                <x-datafield x-if="!state.editing && state.type == 'personal'" type="text" label="File format" value="PKCS#12" readonly></x-datafield>
                <x-datafield x-if="!state.editing" columns="2" description="Maximum file size is 10 MiB." label="Certificate file">
                    <input type="file" aria-label="Certificate file" x-attr:accept="state.type == 'personal' ? '.pfx,.p12' : '.cer,.crt,.pem,.der'" x-on:change="selectFile" x-attr:disabled="state.busy">
                </x-datafield>

                <x-datafield x-if="state.editing" type="text" label="Certificate type" x-prop:value="state.typeDisplay" readonly></x-datafield>
                <x-datafield x-if="state.editing" type="text" label="File format" x-prop:value="state.formatDisplay" readonly></x-datafield>
            </x-datafields>
            <x-details label="Advanced">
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
            <x-button slot="footer" class="submit" label="Save" command="submit" x-attr:disabled="state.busy"></x-button>
            <x-button slot="cancel" class="cancel" label="Cancel" command="cancel" x-attr:disabled="state.busy"></x-button>
        </x-form>
        <x-button x-if="!state.ready" class="cancel" label="Cancel" command="cancel"></x-button>
    `,

    state: {
        ownerFixed:false, identitySelection:"", identityOptions:[], identityDisplay:"", uuid:"",
        ready:false,
        busy:false,
        editing:false,
        error:"",
        name:"", label:"", description:"", type:"public", format:"pem", typeDisplay:"", formatDisplay:"",
        fileName:"", size:null, fingerprint:"", createdDisplay:"", modifiedDisplay:"", lastUsedDisplay:"", revision:null,
        types:[{value:"public", label:"Public"}, {value:"personal", label:"Personal"}],
        formats:[{value:"pem", label:"PEM"}, {value:"der", label:"DER"}]
    },

    controller({state, page, vault, identities}) {
        let original, fixedIdentity, ownerSignal;
        const lifetime = new AbortController();
        let selectedFile;

        return {
            async load() {
                // Load metadata by immutable UUID, or populate the creation selector.
                try {
                    await vault.ready();
                    if (vault.status !== "unlocked") throw new Error("Unlock Vault to open this editor.");
                    const id = state.certificateId ?? null;
                    const identityId = state.identityId ?? null;
                    state.editing = id !== null;
                    if (state.fixedOwner === true) {
                        ownerSignal = AbortSignal.any([lifetime.signal, identities.generationSignal, vault.generationSignal, vault.sessionSignal].filter(Boolean));
                        fixedIdentity = await requireVaultIdentity(identities, identityId, ownerSignal);
                        state.ownerFixed = true;
                    }
                    if (state.editing) {
                        original = await readVaultResource(vault.certificates, id, identityId);
                        const {name, label, description, createdAt, modifiedAt, lastUsedAt, revision} = original;
                        Object.assign(state, {uuid:id, name, label, description, revision,
                            createdDisplay:displayDate(createdAt), modifiedDisplay:displayDate(modifiedAt), lastUsedDisplay:displayDate(lastUsedAt),
                            identityDisplay:fixedIdentity ? ownerLabel(fixedIdentity) : await vaultIdentityName(identities, identityId), identitySelection:identityId});
                        const {type, format, fileName, size, fingerprint} = original;
                        Object.assign(state, {typeDisplay:type === "personal" ? "Personal" : "Public",
                            formatDisplay:format === "pkcs12" ? "PKCS#12" : format.toUpperCase(), fileName, size, fingerprint});
                    } else {
                        if (fixedIdentity) {
                            state.identityDisplay = ownerLabel(fixedIdentity);
                            state.identitySelection = fixedIdentity.id;
                        } else {
                            state.identityOptions = await vaultIdentityOptions(identities);
                            state.identitySelection = state.identityOptions.some(option => option.value === identityId) ? identityId : "unassociated";
                        }
                    }
                    ownerSignal?.throwIfAborted();
                    state.ready = true;
                } catch (error) {
                    state.error = error?.message || "Unable to load the certificate.";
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
                    if (fixedIdentity) await requireVaultIdentity(identities, options.identityId, ownerSignal);
                    ownerSignal?.throwIfAborted();
                    await vault.certificates.import(name, bytes, {...options, type, format:type === "personal" ? "pkcs12" : format, fileName:file.name});
                } finally {
                    bytes.fill(0);
                }
            },

            async save() {
                // Validate the form and let the Service enforce record and ownership preconditions.
                if (!state.ready || state.busy) return;
                const {name, label, description, identitySelection} = state;
                if (!original && !name.trim()) return void (state.error = "Enter a certificate name.");
                const identityId = original ? original.identityId : fixedIdentity?.id ?? (identitySelection === "unassociated" ? null : identitySelection);
                state.error = "";
                state.busy = true;
                try {
                    ownerSignal?.throwIfAborted();
                    if (!original) {
                        await this.importFile(name, {identityId, label, description});
                    } else {
                        const metadata = {};
                        if (label !== original.label) metadata.label = label;
                        if (description !== original.description) metadata.description = description;
                        if (Object.keys(metadata).length) await vault.certificates.update(original.name, metadata, vaultResourceOptions(original));
                    }
                    await this.cancel();
                } catch (error) {
                    state.error = error?.message || "Unable to save the certificate.";
                } finally {
                    state.busy = false;
                }
            },

            unload() {
                lifetime.abort();
            },

            cancel() {
                this.unload();
                selectedFile = undefined;
                return page.close();
            }
        };
    }
};
