import {displayDate, identityError, invalidIdentityContext, isPreferenceUuid, observeIdentityGeneration, uuidQuery} from "../../utils/identity-preferences.js";
import {vaultInventory, vaultInventoryState} from "../../utils/vault-preferences.js";

export default {
    contract:{
        description:"Create or edit an independent Identity and access its associated Vault resources.",
        properties:{identityId:{...uuidQuery, reflect:true}, resources:{type:"boolean", default:false, state:true, query:true}}
    },
    meta:{
        title:"Identity",
        classes: ["stack-size-narrow"]
    },
    template:`
        <x-notice x-if="state.loading" type="working" label="Loading Identity"></x-notice>
        <x-notice x-if="state.error" type="error" label="Identity editor" x-attr:message="state.error"></x-notice>
        <x-button x-if="state.contextInvalid" label="Reload XShell" command="reloadRuntime"></x-button>
        <x-notice x-if="state.conflict" type="warning" label="This Identity changed"
            message="Your draft has been kept. Reload to discard it and edit the latest version."></x-notice>
        <x-button x-if="state.conflict || (state.reloadable && !state.ready && state.error && !state.removed)" label="Reload Identity" command="reload" x-attr:disabled="state.busy"></x-button>

        <x-form x-if="state.ready" command="save">
            <x-notice type="info" label="Not encrypted" message="Identity metadata and claims are stored without Vault encryption. Do not enter credentials or other confidential values."></x-notice>
            <x-datafields>
                <x-datafield label="Label" type="text" x-model="state.label" required x-attr:disabled="state.busy || state.removed"></x-datafield>
                <x-datafield label="Description" type="textarea" x-model="state.description" x-attr:disabled="state.busy || state.removed"></x-datafield>
                <x-datafield label="Issuer" type="text" x-model="state.issuer" x-attr:disabled="state.busy || state.removed"></x-datafield>
                <x-datafield label="Subject" type="text" x-model="state.subject" x-attr:disabled="state.busy || state.removed"></x-datafield>
            </x-datafields>
            <x-details label="Claims" description="Ordered informational attributes. Types may repeat, and values may be empty.">
                <x-datafields x-for="(claim,index) in state.claims" x-key="id">
                    <x-datafield type="text" x-attr:label="'Claim ' + (index + 1) + ' type'" required x-model="claim.type" x-attr:disabled="state.busy || state.removed"></x-datafield>
                    <x-datafield type="textarea" x-attr:label="'Claim ' + (index + 1) + ' value'" x-model="claim.value" x-attr:disabled="state.busy || state.removed"></x-datafield>
                    <x-toolbar>
                        <x-button label="Move up" x-attr:data-id="claim.id" data-offset="-1" x-on:click="moveClaim" x-attr:disabled="state.busy || state.removed || index == 0"></x-button>
                        <x-button label="Move down" x-attr:data-id="claim.id" data-offset="1" x-on:click="moveClaim" x-attr:disabled="state.busy || state.removed || index == state.claims.length - 1"></x-button>
                        <x-button label="Remove claim" icon="x-close" x-attr:data-id="claim.id" x-on:click="removeClaim" x-attr:disabled="state.busy || state.removed"></x-button>
                    </x-toolbar>
                </x-datafields>
                <x-button label="Add claim" icon="x-add" command="addClaim" x-attr:disabled="state.busy || state.removed"></x-button>
            </x-details>
            <x-details x-if="state.persistedId && !state.removed" label="Record information">
                <x-datafields columns="2">
                    <x-datafield type="text" label="UUID" readonly x-prop:value="state.persistedId" columns="2"></x-datafield>
                    <x-datafield type="text" label="Created" readonly x-prop:value="state.createdDisplay"></x-datafield>
                    <x-datafield type="text" label="Modified" readonly x-prop:value="state.modifiedDisplay"></x-datafield>
                    <x-datafield type="text" label="Last used" readonly x-prop:value="state.lastUsedDisplay"
                        description="Approximate operational usage, not proof of successful external authentication."></x-datafield>
                    <x-datafield type="number" label="Revision" readonly x-prop:value="state.revision"></x-datafield>
                </x-datafields>
            </x-details>
            <x-button slot="footer" class="submit" label="Save Identity" command="submit" x-attr:disabled="state.busy || state.conflict || state.removed"></x-button>
        </x-form>
        <x-details x-if="state.persistedId && !state.removed" label="Vault resources" description="Manage Secrets, Keys, Certificates, and Connections owned by this Identity.">
            <x-notice x-if="state.resourceError" type="error" label="Vault resources" x-attr:message="state.resourceError"></x-notice>
            <x-button x-if="state.resourceStatus == 'unavailable' && state.resourceError" label="Check Vault again" command="showResources"></x-button>
            <x-notice x-if="state.resourceStatus == 'reset'" type="info" label="Vault reset in progress"></x-notice>
            <x-button x-if="!state.resourcesVisited" label="Show Vault resources" command="showResources"></x-button>
            <x-notice x-if="state.resourcesVisited && state.resourceStatus == 'loading'" type="working" label="Checking Vault"></x-notice>
            <x-notice x-if="state.resourcesVisited && state.resourceStatus == 'locked'" type="info" label="Vault locked"
                message="Unlock Vault to manage this Identity’s confidential resources. Metadata and claims remain available."></x-notice>
            <x-notice x-if="state.resourcesVisited && state.resourceStatus == 'uninitialized'" type="info" label="Vault not initialized"
                message="Initialize Vault only if you want to store confidential resources."></x-notice>
            <x-button x-if="state.resourcesVisited && state.resourceStatus == 'locked'" label="Unlock Vault" command="unlockResources"
                x-attr:disabled="state.resourceBusy"></x-button>
            <x-button x-if="state.resourcesVisited && state.resourceStatus == 'uninitialized'" label="Create Vault" command="unlockResources"
                x-attr:disabled="state.resourceBusy"></x-button>
            <x-preferences-vault-inventory x-if="state.resourceStatus == 'unlocked'" x-prop:groups="state.resourceGroups" x-prop:busy="state.resourceBusy || state.busy"
                x-on:resource-add="addResource" x-on:resource-edit="editResource" x-on:resource-remove="removeResource" x-prop:fixed="true">
            </x-preferences-vault-inventory>
        </x-details>
    `,
    state:{...vaultInventoryState, ready:false, loading:true, busy:false, error:"", conflict:false, removed:false, reloadable:false, contextInvalid:false,
        persistedId:null, label:"", description:"", issuer:"", subject:"", claims:[],
        createdDisplay:"", modifiedDisplay:"", lastUsedDisplay:"", revision:null},

    controller({state, identities, services, bus, events, navigation, dialog, page}) {
        let alive = true;
        let id, original;
        let nextClaim = 0;
        let readId = 0;
        let operation = false;
        let deferredRefresh = false;
        const inventory = vaultInventory({state, getVault:() => services.resolve("vault"), identities, bus, events, navigation, dialog, page,
            fixedOwner:() => !state.removed && original?.id});

        return {
            ...inventory,

            async load() {
                // Capture the route once; an explicitly empty or invalid UUID must not become a create operation.
                if (!observeIdentityGeneration(identities, events, () => this.invalidateContext(), page?.context?.identityGeneration)) return;
                id = state.identityId ?? null;
                state.reloadable = isPreferenceUuid(id);
                events.on(bus, "identities:changed", event => this.onIdentityChanged(event));
                if (id !== null) await this.reload();
                else {
                    // A standalone create draft also belongs to the generation active when its editor opens.
                    try {
                        await identities.ready?.();
                        if (alive) Object.assign(state, {loading:false, ready:true});
                    } catch (error) {
                        if (alive) Object.assign(state, {loading:false, error:identityError(error, "Unable to admit the Identity editor.")});
                    }
                }
                if (state.resources && original && !state.removed) await this.showResources();
            },

            unload() {
                alive = false;
                this.unloadResources();
            },

            invalidateContext() {
                this.unload();
                original = undefined;
                Object.assign(state, {contextInvalid:true, ready:false, loading:false, busy:false, removed:true, conflict:false, reloadable:false,
                    persistedId:null, error:invalidIdentityContext});
            },

            reloadRuntime() { if (state.contextInvalid) location.reload(); },

            apply(info) {
                // Only an explicit reload or a successful local write may replace an existing draft.
                original = info;
                Object.assign(state, {ready:true, conflict:false, removed:false, error:"", persistedId:info.id,
                    label:info.label, description:info.description, issuer:info.issuer ?? "", subject:info.subject ?? "",
                    claims:info.claims.map(claim => ({...claim, id:++nextClaim})),
                    createdDisplay:displayDate(info.createdAt), modifiedDisplay:displayDate(info.modifiedAt),
                    lastUsedDisplay:displayDate(info.lastUsedAt), revision:info.revision});
            },

            markRemoved() {
                state.removed = true;
                state.conflict = false;
                state.error = "This Identity no longer exists. Its metadata and resources cannot be edited here.";
                this.clearResources("unavailable");
            },

            async reload() {
                if (!alive || operation || state.removed) return;
                if (!isPreferenceUuid(id)) {
                    Object.assign(state, {loading:false, error:"The Identity route must include a valid Identity UUID."});
                    return;
                }

                // Reload is explicit and may replace the draft; an external notification cannot supersede it.
                state.loading = true;
                state.busy = operation = true;
                const read = ++readId;
                try {
                    const info = await identities.getInfo(id);
                    if (!alive || read !== readId) return;
                    if (!info) this.markRemoved();
                    else this.apply(info);
                } catch (error) {
                    if (alive && read === readId) state.error = identityError(error, "Unable to load Identity metadata.");
                } finally {
                    operation = false;
                    if (alive) {
                        state.loading = state.busy = false;
                        if (deferredRefresh) { deferredRefresh = false; void this.onIdentityChanged(); }
                    }
                }
            },

            async onIdentityChanged({detail} = {}) {
                // Re-read the registry, not the notification's asserted action or metadata.
                if (!alive || !id || state.removed || (detail?.id && detail.id !== id)) return;
                if (operation) { deferredRefresh = true; return; }
                const read = ++readId;
                try {
                    const info = await identities.getInfo(id);
                    if (!alive) return;
                    if (operation) { deferredRefresh = true; return; }
                    if (read !== readId) return;
                    if (!info) this.markRemoved();
                    else if (original && info.revision !== original.revision) state.conflict = true;
                    else state.lastUsedDisplay = displayDate(info.lastUsedAt);
                } catch (error) {
                    if (alive && read === readId && !operation) state.error = identityError(error, "Unable to verify this Identity.");
                }
            },

            addClaim() {
                if (!state.busy && !state.removed) state.claims = [...state.claims, {id:++nextClaim, type:"", value:""}];
            },

            removeClaim({event}) {
                const id = Number(event.currentTarget.dataset.id);
                if (!state.busy && !state.removed) state.claims = state.claims.filter(claim => claim.id !== id);
            },

            moveClaim({event}) {
                // Move an entry by its local row key, not its possibly repeated type.
                if (state.busy || state.removed) return;
                const {id, offset} = event.currentTarget.dataset;
                const items = [...state.claims];
                const index = items.findIndex(claim => claim.id === Number(id));
                const target = index + Number(offset);
                if (index < 0 || target < 0 || target >= items.length) return;
                items.splice(target, 0, items.splice(index, 1)[0]);
                state.claims = items;
            },

            async save() {
                if (!alive || operation || !state.ready || state.removed || state.conflict) return;
                const {label, description, issuer, subject} = state;
                const claims = state.claims.map(({type, value}) => ({type, value}));
                if (!label.trim() || claims.some(claim => !claim.type.trim())) {
                    state.error = "Enter an Identity label and a nonblank type for every claim.";
                    return;
                }
                const fields = {label:label.trim(), description, issuer:issuer === "" ? null : issuer, subject:subject === "" ? null : subject, claims};
                state.busy = operation = true;
                state.error = "";
                deferredRefresh = !!original;
                ++readId;
                try {
                    if (!original) {
                        // The registry assigns the UUID; keep this stack entry and transition to its persisted record.
                        const identity = await identities.create(fields);
                        if (!alive) return;
                        id = identity.id;
                        state.identityId = id;
                        state.reloadable = true;
                        state.ready = false;
                        const info = await identities.getInfo(id);
                        if (alive && info) this.apply(info);
                        else if (alive) this.markRemoved();
                    } else {
                        const changes = Object.fromEntries(Object.entries(fields).filter(([key, value]) => key === "claims"
                            ? JSON.stringify(value) !== JSON.stringify(original.claims) : value !== original[key]));
                        if (!Object.keys(changes).length) return;
                        const saved = await identities.update(id, changes, {expectedRevision:original.revision});
                        if (alive) this.apply(saved);
                    }
                } catch (error) {
                    if (alive) {
                        state.error = identityError(error, "Unable to save Identity metadata.");
                        if (error?.code === "identity-conflict") state.conflict = true;
                        if (error?.code === "identity-not-found") this.markRemoved();
                    }
                } finally {
                    operation = false;
                    if (alive) {
                        state.busy = false;
                        if (deferredRefresh) { deferredRefresh = false; void this.onIdentityChanged(); }
                    }
                }
            }
        };
    }
};
