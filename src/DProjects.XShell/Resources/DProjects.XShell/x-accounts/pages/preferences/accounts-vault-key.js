import {accountError, confirmResourceRemoval, displayDateTime, recordPreconditions, vaultEditorAccess, watchVaultResource} from "./shared.js";

export default {
    contract: {
        description: "Create a signing key or edit its descriptive metadata.",
        properties: {
            accountId:{type:"string", default:null, state:true, query:true, description:"Account UUID for the resource scope."},
            keyId:{type:"string", default:null, state:true, query:true, description:"Immutable resource UUID."}
        }
    },

    meta: {
        title:"Key",
        icon:"x-key",
        classes:["stack-size-narrow"]
    },

    template: `
        <x-notice x-if="state.error" type="error" label="Key editor" x-attr:message="state.error"></x-notice>
        <x-notice x-if="state.busy || (!state.ready && !state.error)" type="working" x-attr:label="state.busy ? 'Working' : 'Loading key...'"></x-notice>

        <x-form x-if="!state.ready && state.error">
            <x-button slot="footer" label="Close" command="cancel"></x-button>
        </x-form>
        <x-form x-if="state.ready" command="save">
            <x-datafields columns="2">
                <x-datafield type="slug" label="Name" columns="2" required autofocus x-model="state.name" x-attr:disabled="state.busy" x-attr:readonly="state.editing"></x-datafield>
                <x-datafield type="text" label="Account" readonly columns="2" x-prop:value="state.accountDisplay"></x-datafield>
                <x-datafield x-if="!state.editing" type="select" label="Algorithm" x-prop:domain="state.algorithms" x-model="state.algorithm" columns="2" required x-attr:disabled="state.busy"></x-datafield>
                <x-datafield x-if="!state.editing && state.algorithm == 'ECDSA'" type="select" label="Named curve" x-prop:domain="state.curves" x-model="state.namedCurve" required x-attr:disabled="state.busy"></x-datafield>
                <x-datafield x-if="!state.editing && (state.algorithm == 'RSA-PSS' || state.algorithm == 'RSASSA-PKCS1-v1_5')" type="select" label="Key size" x-prop:domain="state.modulusLengths" x-model="state.modulusLength" required x-attr:disabled="state.busy"></x-datafield>
                <x-datafield x-if="!state.editing && (state.algorithm == 'RSA-PSS' || state.algorithm == 'RSASSA-PKCS1-v1_5')" type="select" label="Hash algorithm" x-prop:domain="state.hashes" x-model="state.hash" required x-attr:disabled="state.busy"></x-datafield>
                <x-datafield x-if="state.editing" type="text" label="Algorithm" x-prop:value="state.algorithm" columns="2" readonly></x-datafield>
                <x-datafield x-if="state.editing && state.algorithm == 'ECDSA'" type="text" label="Named curve" x-prop:value="state.namedCurve" readonly></x-datafield>
                <x-datafield x-if="state.editing && (state.algorithm == 'RSA-PSS' || state.algorithm == 'RSASSA-PKCS1-v1_5')" type="number" label="Key size (bits)" x-prop:value="state.modulusLength" readonly></x-datafield>
                <x-datafield x-if="state.editing && (state.algorithm == 'RSA-PSS' || state.algorithm == 'RSASSA-PKCS1-v1_5')" type="text" label="Hash algorithm" x-prop:value="state.hash" readonly></x-datafield>
            </x-datafields>
            <x-details label="Advanced" class="datafield">
                <x-datafields columns="2">
                    <x-datafield type="text" label="Label" columns="2" x-model="state.label" x-attr:disabled="state.busy"></x-datafield>
                    <x-datafield type="textarea" label="Description" columns="2" x-model="state.description" x-attr:disabled="state.busy"></x-datafield>
                    <x-datafield x-if="state.editing" label="Public key (Base64 SPKI)" columns="2" class="no-padding no-border"><x-code x-prop:value="state.publicKey" wrap></x-code></x-datafield>
                    <x-datafield x-if="state.editing" label="Fingerprint (SHA-256)" columns="2" class="no-padding no-border"><x-code x-prop:value="state.fingerprint" wrap></x-code></x-datafield>
                    <x-datafield type="text" x-if="state.editing" label="UUID" readonly x-prop:value="state.uuid" columns="2"></x-datafield>
                    <x-datafield x-if="state.editing" type="text" label="Created" readonly x-prop:value="state.createdDisplay"></x-datafield>
                    <x-datafield x-if="state.editing" type="text" label="Modified" readonly x-prop:value="state.modifiedDisplay"></x-datafield>
                    <x-datafield x-if="state.editing" type="text" label="Last used" readonly x-prop:value="state.lastUsedDisplay"></x-datafield>
                    <x-datafield x-if="state.editing" type="number" label="Revision" readonly x-prop:value="state.revision"></x-datafield>
                </x-datafields>
            </x-details>
            <x-button x-if="state.editing" label="Remove key" command="removeRecord" x-attr:disabled="state.busy"></x-button>
            <x-button slot="footer" class="cancel" label="Cancel" command="cancel"></x-button>
            <x-button slot="footer" class="submit" label="Save" command="submit" x-attr:disabled="state.busy"></x-button>
        </x-form>
    `,

    state: {
        accountDisplay:"", uuid:"",
        ready: false,
        busy: false,
        editing: false,
        error: "",
        name: "",
        label: "",
        description: "",
        algorithm: "ECDSA",
        namedCurve: "P-256",
        modulusLength: "3072",
        hash: "SHA-256",
        algorithms: [
            ...["ECDSA", "Ed25519", "RSA-PSS", "RSASSA-PKCS1-v1_5"].map(value => ({value, label:value})),
            {value:"ML-DSA-44", label:"ML-DSA-44 · Category 2, smaller signatures"},
            {value:"ML-DSA-65", label:"ML-DSA-65 · Category 3, recommended for general-purpose signing"},
            {value:"ML-DSA-87", label:"ML-DSA-87 · Category 5, highest ML-DSA security category"}
        ],
        curves: ["P-256", "P-384", "P-521"].map(value => ({value, label:value})),
        modulusLengths: ["2048", "3072", "4096"].map(value => ({value, label:`${value} bits`})),
        hashes: ["SHA-256", "SHA-384", "SHA-512"].map(value => ({value, label:value})),
        fingerprint: "",
        publicKey: "",
        createdDisplay: "",
        modifiedDisplay: "",
        lastUsedDisplay: "",
        revision: null
    },

    controller({state, page, services, bus, events, dialog}) {
        const accounts = services.resolve("accounts");
        const accountId = state.accountId ?? null;
        let original, keys, write, ownerSignal, editorSignal;
        const resourceOptions = (fields = {}) => ({...fields, interactive:false});
        const lifetime = new AbortController();
        const retirement = new AbortController();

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
                    const id = state.keyId ?? null;
                    state.editing = id !== null;
                    const access = await vaultEditorAccess(accounts, "keys", accountId, lifetime.signal, message => this.invalidate(message));
                    keys = access.resources;
                    ownerSignal = access.signal;
                    editorSignal = AbortSignal.any([ownerSignal, retirement.signal]);
                    write = access.write;
                    state.accountDisplay = access.accountDisplay;
                    if (state.editing) {
                        original = await watchVaultResource(bus, {accountId, kind:"key", resources:keys, id, signal:editorSignal},
                            message => this.invalidate(message));
                        editorSignal.throwIfAborted();
                        const {name, label, description, createdAt, modifiedAt, lastUsedAt, revision} = original;
                        Object.assign(state, {uuid:id, name, label, description, revision,
                            createdDisplay:displayDateTime(createdAt), modifiedDisplay:displayDateTime(modifiedAt), lastUsedDisplay:displayDateTime(lastUsedAt)});
                        const {algorithm, namedCurve, modulusLength, hash, publicKey, fingerprint} = original;
                        Object.assign(state, {algorithm, namedCurve:namedCurve ?? "", modulusLength:modulusLength ?? null, hash:hash ?? "", publicKey, fingerprint});
                    }
                    editorSignal.throwIfAborted();
                    state.ready = true;
                } catch (error) {
                    if (!lifetime.signal.aborted && !editorSignal?.aborted) state.error = accountError(error, "Unable to load the key. Check that the Account is available and editable.");
                }
            },

            creationParameters() {
                // Send only parameters required by the selected algorithm.
                const {algorithm, namedCurve, modulusLength, hash} = state;
                if (!state.algorithms.some(option => option.value === algorithm)) throw new Error("Select a key algorithm.");
                if (algorithm === "ECDSA") {
                    if (!state.curves.some(option => option.value === namedCurve)) throw new Error("Select a named curve.");
                    return {algorithm, namedCurve};
                }
                if (algorithm !== "RSA-PSS" && algorithm !== "RSASSA-PKCS1-v1_5") return {algorithm};
                if (!state.modulusLengths.some(option => option.value === String(modulusLength))) throw new Error("Select a key size.");
                if (!state.hashes.some(option => option.value === hash)) throw new Error("Select a hash algorithm.");
                return {algorithm, modulusLength:Number(modulusLength), hash};
            },

            async save() {
                // Validate the form and let the Service enforce record and ownership preconditions.
                if (!state.ready || state.busy) return;
                const {name, label, description} = state;
                if (!original && !name.trim()) return void (state.error = "Enter a key name.");
                state.error = "";
                state.busy = true;
                try {
                    editorSignal.throwIfAborted();
                    if (!original) {
                        await write("create", name, resourceOptions({label, description, ...this.creationParameters()}));
                    } else {
                        const metadata = {};
                        if (label !== original.label) metadata.label = label;
                        if (description !== original.description) metadata.description = description;
                        if (Object.keys(metadata).length) await write("update", original.name, metadata, resourceOptions(recordPreconditions(original)));
                    }
                    if (!ownerSignal.aborted) await this.cancel();
                } catch (error) {
                    if (!lifetime.signal.aborted && error?.code === "accounts-mutation-indeterminate") this.invalidate(accountError(error));
                    else if (!editorSignal.aborted) state.error = accountError(error, "Unable to save the key.");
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
                    if (!await confirmResourceRemoval(dialog, "key", original, editorSignal)) return;
                    editorSignal.throwIfAborted();
                    await write("remove", original.name, resourceOptions(recordPreconditions(original)));
                    if (!ownerSignal.aborted) await this.cancel();
                } catch (error) {
                    if (!lifetime.signal.aborted && error?.code === "accounts-mutation-indeterminate") this.invalidate(accountError(error));
                    else if (!editorSignal.aborted) state.error = accountError(error, "Unable to remove the key.");
                } finally {
                    if (!lifetime.signal.aborted) state.busy = false;
                }
            },

            invalidate(message) {
                // Remove the protected form and cancel reads and pending confirmations.
                retirement.abort();
                state.publicKey = "";
                Object.assign(state, {ready:false, error:message});
            },

            unload() {
                lifetime.abort();
            },

            cancel() {
                this.unload();
                return page.close();
            }
        };
    }
};
