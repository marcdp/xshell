import {identitiesHref, invalidIdentityContext, isPreferenceUuid, observeIdentityGeneration, ownerLabel, uuidQuery} from "./identity-preferences.js";
import {currentVaultSession, observeVaultGeneration, vaultSessionSignal} from "./vault-generation.js";

const unassociated = "unassociated";
export const editorOwnerProperties = {
    identityId:uuidQuery,
    ownerMode:{type:"string", default:"select", state:true, query:true, enum:["select", "fixed", "unassociated"],
        description:"Creation scope: selectable, fixed to an Identity, or fixed to Unassociated."}
};
export const editorOwnerState = {ownerSelection:"", ownerDomain:[], ownerDisplay:"", selectableOwner:false, ownerProblem:"", ownerReady:false};
export function vaultEditorScope({state, page, vault, identities, bus, events, navigation, collection, resourceId, ownerRequired = false}) {
    // Capture route fields once. Only a pending creation can change the selected owner.
    const expected = page.context?.resource;
    const owner = state.identityId ?? null;
    const mode = state.ownerMode ?? "select";
    const editing = resourceId !== null;
    const selectable = !editing && mode === "select";
    let selected = owner;
    let active = true;
    let domainRead = 0;
    let signal;

    return {
        editing,

        start(invalidate) {
            signal = vaultSessionSignal(vault, page.context?.vaultGeneration);
            const invalidateOwner = () => { invalidate(); state.error = invalidIdentityContext; };
            return observeIdentityGeneration(identities, events, invalidateOwner, page.context?.identityGeneration) &&
                observeVaultGeneration(page, vault, bus, events, invalidate, signal);
        },

        valid() { return active && !identities?.generationSignal?.aborted && !page.context?.identityGeneration?.aborted && currentVaultSession(vault, signal); },

        clear() {
            active = false;
            domainRead++;
            Object.assign(state, editorOwnerState);
        },

        async load() {
            if (!["select", "fixed", "unassociated"].includes(mode) ||
                (owner !== null && !isPreferenceUuid(owner)) || (editing && !isPreferenceUuid(resourceId)) ||
                (mode === "fixed" && owner === null) || (mode === "unassociated" && (ownerRequired || owner !== null)) ||
                (editing && ownerRequired && owner === null)) throw new Error("The resource route has an invalid UUID or ownership scope.");
            if (expected && (expected.id !== resourceId || expected.identityId !== owner)) throw new Error("The selected resource no longer matches this route.");
            Object.assign(state, {selectableOwner:selectable, ownerSelection:owner ?? (ownerRequired ? "" : unassociated)});
            await this.refreshOwners();
            if (!this.valid()) return;
            if (!selectable && !state.ownerReady) throw new Error(state.ownerProblem || "The owning Identity no longer exists.");
        },

        async refreshOwners() {
            if (!this.valid()) return;
            const read = ++domainRead;
            try {
                const owners = selectable ? await identities.list() : selected === null ? [] : [await identities.getInfo(selected)].filter(Boolean);
                if (!this.valid() || read !== domainRead) return;
                state.ownerDomain = [...(ownerRequired ? [{value:"", label:"Select an Identity"}] : [{value:unassociated, label:"Unassociated"}]),
                    ...owners.map(info => ({value:info.id, label:ownerLabel(info)}))];
                this.syncOwner();
            } catch (error) {
                if (this.valid() && read === domainRead) {
                    state.ownerDomain = [];
                    state.ownerReady = false;
                    state.ownerProblem = error?.message || "Unable to verify Identity ownership.";
                }
            }
        },

        syncOwner() {
            const item = selected === null ? null : state.ownerDomain.find(item => item.value === selected);
            state.ownerReady = selected === null ? !ownerRequired : !!item;
            state.ownerDisplay = selected === null ? "Unassociated" : item ? `${item.label} (${selected})` : selected;
            state.ownerProblem = selected !== null && !item ? "The selected Identity is missing or unavailable. Choose an existing Identity or reopen this editor."
                : ownerRequired && selected === null ? "Select an existing Identity. If none are available, open Identities to create one." : "";
        },

        select(value) {
            if (!this.valid() || !selectable || state.busy || !state.ownerDomain.some(item => item.value === value)) return false;
            const updated = value === unassociated || value === "" ? null : value;
            if (updated === selected) return false;
            selected = updated;
            this.syncOwner();
            return true;
        },

        async manageOwners() {
            if (!this.valid() || !selectable || !navigation) return;
            await navigation.navigate({href:identitiesHref, page, open:"stack"});
            if (this.valid()) await this.refreshOwners();
        },

        async ownerOptions() {
            // Validate immediately before the operation; the worker independently verifies owner admission.
            if (!this.valid()) return;
            const identityId = selected;
            if (identityId === null && ownerRequired) throw new Error("Select an existing Identity.");
            const exists = identityId === null || await identities.has(identityId);
            if (!this.valid() || selected !== identityId) return;
            if (!exists) throw new Error("The owning Identity no longer exists.");
            return {identityId};
        },

        async readRecord() {
            if (!editing || !this.valid()) return;
            const api = vault[collection];
            // Use the originally selected name when available, otherwise resolve the UUID in exactly one scope.
            const info = expected ? await api.getInfo(expected.name, {identityId:owner})
                : (await api.list({identityId:owner})).find(item => item.id === resourceId);
            if (!this.valid()) return;
            if (info?.id !== resourceId || info.identityId !== owner ||
                (expected && (info.name !== expected.name || info.revision !== expected.revision))) {
                throw new Error("The selected Vault record was removed or changed. Reopen it from the inventory.");
            }
            return info;
        },

        preconditions(snapshot, scope = {identityId:owner}) {
            return {...scope, expectedId:snapshot.id, expectedRevision:snapshot.revision};
        }
    };
}
