import {editorOwnerState, vaultEditorScope} from "../../utils/vault/vault-editor-scope.js";

export default {
    contract: {
        description: "Create a signing key or edit its name and descriptive metadata.",
        properties: {
            identityId:{type:"string", default:null, state:true, query:true, description:"Immutable UUID of the selected record or owner."},
            ownerMode:{type:"string", default:"select", state:true, query:true, enum:["select", "fixed", "unassociated"],
                description:"Creation scope: selectable, fixed to an Identity, or fixed to Unassociated."},
            keyId:{type:"string", default:null, state:true, query:true, description:"Immutable UUID of the selected record or owner."}
        }
    },

    meta: {
        title:"Key",
        icon:"x-key",
        classes:["size-narrow"]
    },

    template: `
        <x-notice x-if="state.error" type="error" label="Key editor" x-attr:message="state.error"></x-notice>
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
                <x-datafield type="slug" label="ID" description="Unique identifier for the key" columns="2" required autofocus x-model="state.name" x-attr:disabled="state.busy"></x-datafield>
                <x-datafield x-if="!state.editing" type="select" label="Algorithm" description="ML-DSA provides post-quantum signatures." x-prop:domain="state.algorithms" x-model="state.algorithm" columns="2" required x-attr:disabled="state.busy || state.editing"></x-datafield>
                <x-datafield x-if="!state.editing && state.algorithm == 'ECDSA'" type="select" label="Named curve" x-prop:domain="state.curves" x-model="state.namedCurve" required x-attr:disabled="state.busy || state.editing"></x-datafield>
                <x-datafield x-if="!state.editing && (state.algorithm == 'RSA-PSS' || state.algorithm == 'RSASSA-PKCS1-v1_5')" type="select" label="Key size" x-prop:domain="state.modulusLengths" x-model="state.modulusLength" required x-attr:disabled="state.busy || state.editing"></x-datafield>
                <x-datafield x-if="!state.editing && (state.algorithm == 'RSA-PSS' || state.algorithm == 'RSASSA-PKCS1-v1_5')" type="select" label="Hash algorithm" x-prop:domain="state.hashes" x-model="state.hash" required x-attr:disabled="state.busy || state.editing"></x-datafield>
                <x-datafield x-if="state.editing" type="text" label="Algorithm" x-prop:value="state.algorithm" columns="2" disabled></x-datafield>
                <x-datafield x-if="state.editing && state.algorithm == 'ECDSA'" type="text" label="Named curve" x-prop:value="state.namedCurve" disabled></x-datafield>
                <x-datafield x-if="state.editing && (state.algorithm == 'RSA-PSS' || state.algorithm == 'RSASSA-PKCS1-v1_5')" type="number" label="Key size (bits)" x-prop:value="state.modulusLength" disabled></x-datafield>
                <x-datafield x-if="state.editing && (state.algorithm == 'RSA-PSS' || state.algorithm == 'RSASSA-PKCS1-v1_5')" type="text" label="Hash algorithm" x-prop:value="state.hash" disabled></x-datafield>
                <x-datafield label="Fingerprint (SHA-256)" columns="2" class="no-padding no-border" x-if="state.editing"><x-code x-prop:value="state.fingerprint" wrap></x-code></x-datafield>
                <x-datafield label="Public key (Base64 SPKI)" columns="2" class="no-padding no-border" x-if="state.editing"><x-code x-prop:value="state.publicKey" wrap></x-code></x-datafield>
            </x-datafields>
            <x-details label="Advanced">
                <x-datafields columns="2" >
                    <x-datafield type="text" label="Label" description="Optional friendly display name" columns="2" x-model="state.label" x-attr:disabled="state.busy"></x-datafield>
                    <x-datafield type="textarea" label="Description" columns="2" x-model="state.description" x-attr:disabled="state.busy"></x-datafield>
                </x-datafields>
                <x-datafields columns="2" x-if="state.editing" >
                    <x-datafield type="text" label="Created" readonly x-prop:value="state.createdDisplay"></x-datafield>
                    <x-datafield type="text" label="Modified" readonly x-prop:value="state.modifiedDisplay"></x-datafield>
                    <x-datafield type="text" label="Last used" readonly x-prop:value="state.lastUsedDisplay"></x-datafield>
                    <x-datafield type="number" label="Revision" readonly x-prop:value="state.revision"></x-datafield>
                </x-datafields>
            </x-details>
            <x-button slot="footer" class="submit" label="Save" command="submit" x-attr:disabled="state.busy || !state.ownerReady"></x-button>
            <x-button slot="cancel" class="cancel" label="Cancel" command="cancel"></x-button>
        </x-form>
        <x-button x-if="!state.ready" class="cancel" label="Cancel" command="cancel"></x-button>
    `,

    state: {
        ...editorOwnerState,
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

    controller({state, page, vault, bus, events, identities, navigation}) {
        let alive = true;
        let closing = false;
        let locked = false;
        let original = null;
        const scope = vaultEditorScope({state, page, vault, identities, bus, events, navigation,
            collection:"keys", resourceId:state.keyId ?? null});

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
                            algorithm:info.algorithm, namedCurve:info.namedCurve ?? "", modulusLength:info.modulusLength ?? null, hash:info.hash ?? "",
                            fingerprint:info.fingerprint, publicKey:info.publicKey,
                            createdDisplay:new Date(info.createdAt).toLocaleString(),
                            modifiedDisplay:new Date(info.modifiedAt).toLocaleString(),
                            lastUsedDisplay:info.lastUsedAt == null ? "Never" : new Date(info.lastUsedAt).toLocaleString(), revision:info.revision
                        });
                    }
                    state.ready = true;
                } catch (error) {
                    if (alive && !closing && !locked) state.error = error?.message || "Unable to load the key.";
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
                return alive && !closing && !locked && scope.valid();
            },

            clear() {
                scope.clear();
                // Discard the query identity, metadata, and comparison snapshot.
                original = null;
                Object.assign(state, {
                    ready:false, busy:false, editing:false, error:"", name:"", label:"", description:"",
                    algorithm:"", namedCurve:"", modulusLength:null, hash:"",
                    fingerprint:"", publicKey:"", createdDisplay:"", modifiedDisplay:"", lastUsedDisplay:"", revision:null
                });
            },

            unload() {
                // Clear state and discard pending results when the stack Page unloads.
                alive = false;
                this.clear();
            },

            onStatusChanged(event, obsolete = false) {
                // Invalidate the editor on lock even if a load or save is pending.
                if (!alive || closing || locked || (!obsolete && (event?.detail?.status ?? vault.status) === "unlocked")) return;
                locked = true;
                this.clear();
                state.error = obsolete ? "The Vault storage session ended. Reopen the editor." : "The vault is locked. Unlock it and reopen the editor.";
            },

            creationParameters() {
                // Snapshot the selected algorithm and only its applicable parameters.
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
                // Validate and snapshot the submitted fields before starting a write.
                if (!this.canAccessVault() || !state.ready || state.busy) return;
                const {name, label, description} = state;
                if (!name.trim()) return void (state.error = "Key name is required.");
                state.error = "";
                state.busy = true;
                const originalName = original?.name;
                let metadataSaved = false;
                try {
                    const parameters = originalName ? null : this.creationParameters();
                    const owner = await scope.ownerOptions();
                    if (!owner || !this.canAccessVault()) return;
                    if (!originalName) {
                        await vault.keys.create(name, {...owner, label, description, ...parameters});
                    } else {
                        // Save changed fields first and keep their new baseline if the rename fails.
                        const metadata = {};
                        if (label !== original.label) metadata.label = label;
                        if (description !== original.description) metadata.description = description;
                        if (Object.keys(metadata).length) {
                            await vault.keys.update(originalName, metadata, scope.preconditions(original, owner));
                            if (!this.canAccessVault()) return;
                            original = {...original, revision:original.revision + 1, label, description};
                            state.revision = original.revision;
                            metadataSaved = true;
                        }
                        if (name !== originalName) await vault.keys.rename(originalName, name, scope.preconditions(original, owner));
                    }
                    if (this.canAccessVault()) await this.close();
                } catch (error) {
                    if (!this.canAccessVault()) return;
                    const message = error?.message || "Unable to save the key.";
                    state.error = metadataSaved && name !== originalName
                        ? `Key changes were saved under '${originalName}', but the rename failed: ${message}`
                        : message;
                } finally {
                    if (alive && !closing && !locked) state.busy = false;
                }
            },

            async close() {
                // Clear the editor and close the stack entry without a result.
                if (!alive || closing) return;
                closing = true;
                this.clear();
                await page.close();
            },

            async cancel() {
                await this.close();
            }
        };
    }
};
