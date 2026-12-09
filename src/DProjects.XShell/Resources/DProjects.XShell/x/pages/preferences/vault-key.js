import {displayDate, ownerLabel} from "../../utils/identity.js";
import {readVaultResource, requireVaultIdentity, vaultIdentityName, vaultIdentityOptions, vaultResourceOptions} from "../../utils/vault.js";

export default {
    contract: {
        description: "Create a signing key or edit its descriptive metadata.",
        properties: {
            identityId:{type:"string", default:null, state:true, query:true, description:"Identity UUID for the resource scope."},
            fixedOwner:{type:"boolean", default:false, state:true, query:true, description:"Require the Identity UUID as the read-only resource owner."},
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
        <x-notice x-if="state.busy" type="working" label="Working"></x-notice>

        <x-form x-if="state.ready" command="save">
            <x-datafields columns="2">
                <x-datafield type="slug" label="Name" columns="2" required autofocus x-model="state.name" x-attr:disabled="state.busy" x-attr:readonly="state.editing"></x-datafield>
                <x-datafield x-if="!state.editing && !state.ownerFixed" type="select" label="Identity" required x-model="state.identitySelection"
                    x-prop:domain="state.identityOptions" columns="2" x-attr:disabled="state.busy"></x-datafield>
                <x-datafield x-else type="text" label="Identity" readonly columns="2" x-prop:value="state.identityDisplay"></x-datafield>
                <x-datafield x-if="!state.editing" type="select" label="Algorithm" x-prop:domain="state.algorithms" x-model="state.algorithm" columns="2" required x-attr:disabled="state.busy"></x-datafield>
                <x-datafield x-if="!state.editing && state.algorithm == 'ECDSA'" type="select" label="Named curve" x-prop:domain="state.curves" x-model="state.namedCurve" required x-attr:disabled="state.busy"></x-datafield>
                <x-datafield x-if="!state.editing && (state.algorithm == 'RSA-PSS' || state.algorithm == 'RSASSA-PKCS1-v1_5')" type="select" label="Key size" x-prop:domain="state.modulusLengths" x-model="state.modulusLength" required x-attr:disabled="state.busy"></x-datafield>
                <x-datafield x-if="!state.editing && (state.algorithm == 'RSA-PSS' || state.algorithm == 'RSASSA-PKCS1-v1_5')" type="select" label="Hash algorithm" x-prop:domain="state.hashes" x-model="state.hash" required x-attr:disabled="state.busy"></x-datafield>
                <x-datafield x-if="state.editing" type="text" label="Algorithm" x-prop:value="state.algorithm" columns="2" readonly></x-datafield>
                <x-datafield x-if="state.editing && state.algorithm == 'ECDSA'" type="text" label="Named curve" x-prop:value="state.namedCurve" readonly></x-datafield>
                <x-datafield x-if="state.editing && (state.algorithm == 'RSA-PSS' || state.algorithm == 'RSASSA-PKCS1-v1_5')" type="number" label="Key size (bits)" x-prop:value="state.modulusLength" readonly></x-datafield>
                <x-datafield x-if="state.editing && (state.algorithm == 'RSA-PSS' || state.algorithm == 'RSASSA-PKCS1-v1_5')" type="text" label="Hash algorithm" x-prop:value="state.hash" readonly></x-datafield>
            </x-datafields>
            <x-details label="Advanced">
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
            <x-button slot="footer" class="submit" label="Save" command="submit" x-attr:disabled="state.busy"></x-button>
            <x-button slot="cancel" class="cancel" label="Cancel" command="cancel"></x-button>
        </x-form>
        <x-button x-if="!state.ready" class="cancel" label="Cancel" command="cancel"></x-button>
    `,

    state: {
        ownerFixed:false, identitySelection:"", identityOptions:[], identityDisplay:"", uuid:"",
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

    controller({state, page, vault, identities}) {
        let original, fixedIdentity, ownerSignal;
        const lifetime = new AbortController();

        return {
            async load() {
                // Load metadata by immutable UUID, or populate the creation selector.
                try {
                    await vault.ready();
                    if (vault.status !== "unlocked") throw new Error("Unlock Vault to open this editor.");
                    const id = state.keyId ?? null;
                    const identityId = state.identityId ?? null;
                    state.editing = id !== null;
                    if (state.fixedOwner === true) {
                        ownerSignal = AbortSignal.any([lifetime.signal, identities.generationSignal, vault.generationSignal, vault.sessionSignal].filter(Boolean));
                        fixedIdentity = await requireVaultIdentity(identities, identityId, ownerSignal);
                        state.ownerFixed = true;
                    }
                    if (state.editing) {
                        original = await readVaultResource(vault.keys, id, identityId);
                        const {name, label, description, createdAt, modifiedAt, lastUsedAt, revision} = original;
                        Object.assign(state, {uuid:id, name, label, description, revision,
                            createdDisplay:displayDate(createdAt), modifiedDisplay:displayDate(modifiedAt), lastUsedDisplay:displayDate(lastUsedAt),
                            identityDisplay:fixedIdentity ? ownerLabel(fixedIdentity) : await vaultIdentityName(identities, identityId), identitySelection:identityId});
                        const {algorithm, namedCurve, modulusLength, hash, publicKey, fingerprint} = original;
                        Object.assign(state, {algorithm, namedCurve:namedCurve ?? "", modulusLength:modulusLength ?? null, hash:hash ?? "", publicKey, fingerprint});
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
                    state.error = error?.message || "Unable to load the key.";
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
                const {name, label, description, identitySelection} = state;
                if (!original && !name.trim()) return void (state.error = "Enter a key name.");
                const identityId = original ? original.identityId : fixedIdentity?.id ?? (identitySelection === "unassociated" ? null : identitySelection);
                state.error = "";
                state.busy = true;
                try {
                    ownerSignal?.throwIfAborted();
                    if (!original) {
                        if (fixedIdentity) await requireVaultIdentity(identities, identityId, ownerSignal);
                        ownerSignal?.throwIfAborted();
                        await vault.keys.create(name, {identityId, label, description, ...this.creationParameters()});
                    } else {
                        const metadata = {};
                        if (label !== original.label) metadata.label = label;
                        if (description !== original.description) metadata.description = description;
                        if (Object.keys(metadata).length) await vault.keys.update(original.name, metadata, vaultResourceOptions(original));
                    }
                    await this.cancel();
                } catch (error) {
                    state.error = error?.message || "Unable to save the key.";
                } finally {
                    state.busy = false;
                }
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
