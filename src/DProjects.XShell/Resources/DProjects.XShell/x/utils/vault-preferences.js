import {displayDate, invalidIdentityContext, isPreferenceUuid, observeIdentityGeneration, ownerLabel} from "./identity-preferences.js";
import {currentVaultSession, vaultGenerationSignal, vaultSessionSignal} from "./vault-generation.js";

const preferences = "page:x:/pages/preferences/";
export const orphansHref = preferences + "vault-orphans.js";
const all = "all";
const unassociated = "unassociated";
const collections = [
    {key:"secrets", kind:"secret", label:"Secrets", icon:"x-password"},
    {key:"keys", kind:"key", label:"Keys", icon:"x-key"},
    {key:"certificates", kind:"certificate", label:"Certificates", icon:"x-file"},
    {key:"connections", kind:"connection", label:"Connections", icon:"x-link"}
];

export const vaultInventoryState = {
    resourcesVisited:false, resourceStatus:"locked", resourceError:"", resourceBusy:false,
    ownerFilter:all, ownerFilters:[], ownerError:"", resourceGroups:[]
};

export function vaultInventory({state, getVault, identities, bus, events, navigation, dialog, page, fixedOwner}) {
    const lifetime = new AbortController();
    const fixed = typeof fixedOwner === "function";
    let refreshId = 0;
    let vault;
    let session;
    let admission = new AbortController();
    let ownerMap = new Map();
    let ownersLoaded = false;

    return {
        initResources() {
            // Identity Pages opt in to Service resolution only when the user requests protected resources.
            if (state.resourcesVisited) return;
            state.resourcesVisited = true;
            if (!observeIdentityGeneration(identities, events, () => {
                this.unloadResources();
                state.resourceError = invalidIdentityContext;
            })) return;
            events.on(bus, "vault:status-changed", "syncResources");
            events.on(bus, "vault:generation-invalidated", () => {
                if (!lifetime.signal.aborted) { this.clearResources("unavailable"); void this.syncResources(); }
            });
            events.on(bus, "vault:reset-changed", ({detail}) => {
                if (lifetime.signal.aborted) return;
                if (["preparing", "deleting", "blocked"].includes(detail.phase)) this.clearResources("reset");
                else void this.syncResources();
            });
            events.on(bus, "vault:changed", ({detail} = {}) => this.refreshResources(detail?.kind));
            if (!fixed) events.on(bus, "identities:changed", () => this.refreshResources());
        },

        unloadResources() {
            lifetime.abort();
            this.clearResources("unavailable");
        },

        clearResources(status) {
            // Drop every protected snapshot synchronously before any fresh admission.
            refreshId++;
            session = undefined;
            admission.abort();
            admission = new AbortController();
            ownerMap.clear();
            ownersLoaded = false;
            state.resourceStatus = status;
            state.resourceGroups = [];
            state.resourceError = "";
            state.ownerError = "";
            state.ownerFilters = [];
        },

        async showResources() {
            this.initResources();
            await this.syncResources();
        },

        async syncResources() {
            if (!state.resourcesVisited || lifetime.signal.aborted || (fixed && !fixedOwner())) return;
            let check;
            let signal;
            try {
                vault ??= getVault();
                if (vault.resetProgress) return this.clearResources("reset");
                if (currentVaultSession(vault, session)) {
                    if (state.resourceStatus !== "unlocked" || state.resourceGroups.length === 0) await this.refreshResources();
                    return;
                }
                this.clearResources("loading");
                check = refreshId;
                signal = vaultGenerationSignal(vault, lifetime.signal);
                await vault.ready();
                if (check !== refreshId || signal?.aborted) return;
                if (currentVaultSession(vault)) await this.refreshResources();
                else this.clearResources(vault.status);
            } catch (error) {
                if (lifetime.signal.aborted || (fixed && !fixedOwner()) || signal?.aborted || (check !== undefined && check !== refreshId)) return;
                this.clearResources("unavailable");
                state.resourceError = error?.message || "Unable to access Vault.";
            }
        },

        resourceScope() {
            // UI-only sentinel values never enter named operations as Identity UUIDs.
            const filter = fixed ? fixedOwner() : state.ownerFilter;
            if (filter === all && !fixed) return {all:true};
            if (filter === unassociated && !fixed) return {identityId:null};
            return isPreferenceUuid(filter) ? {identityId:filter} : null;
        },

        async changeOwnerFilter({event} = {}) {
            const value = event?.detail?.newValue ?? state.ownerFilter;
            if (!state.ownerFilters.some(option => option.value === value)) return;
            state.ownerFilter = value;
            state.resourceError = "";
            await this.refreshResources();
        },

        async refreshResources(kind) {
            // Scope changes replace every group; a notified mutation can refresh just the affected collection.
            if (!vault || lifetime.signal.aborted || (fixed && !fixedOwner()) || (kind && !collections.some(group => group.kind === kind))) return;
            if (!currentVaultSession(vault)) return this.clearResources(vault.resetProgress ? "reset" : vault.status);
            const signal = vaultSessionSignal(vault, lifetime.signal, admission.signal);
            if (!session || session.aborted) {
                session = signal;
                signal.addEventListener("abort", () => {
                    if (signal === session) this.clearResources(vault.resetProgress ? "reset" : "locked");
                }, {once:true});
            }

            // Invalidate all in-flight reads when the owner domain or filter changes.
            const scope = this.resourceScope();
            if (!scope) return;
            const request = ++refreshId;
            const current = () => request === refreshId && (!fixed || fixedOwner() === scope.identityId) && currentVaultSession(vault, signal);
            if (!fixed && !ownersLoaded) kind = undefined;
            const previous = state.resourceGroups;
            state.resourceStatus = "unlocked";
            const selected = collections.filter(group => !kind || group.kind === kind || previous.some(item => item.key === group.key && item.phase === "loading"));
            if (kind && selected.length === 0) return;
            state.resourceGroups = collections.map(group => selected.includes(group) || !previous.some(item => item.key === group.key)
                ? {...group, items:[], phase:"loading"} : previous.find(item => item.key === group.key));
            const load = async group => {
                let items = [], phase, error = "";
                try {
                    if (group.key === "connections" && scope.identityId === null) phase = "unavailable";
                    else {
                        const inventory = await vault[group.key].list(scope);
                        if (!current()) return;
                        items = inventory.map(({id, name, identityId, revision, label, type, algorithm, namedCurve, modulusLength, size, format, authType, realm, createdAt, lastUsedAt}) => {
                            const owner = identityId === null ? "Unassociated" : ownerMap.get(identityId) ?? identityId;
                            const summary = [scope.all && owner, label && label !== name && label, algorithm && [algorithm, namedCurve, modulusLength && modulusLength + " bits"].filter(Boolean).join(" "),
                                type === "personal" && "Personal", format === "pkcs12" ? "PKCS#12" : format?.toUpperCase(), size && size.toLocaleString() + " B", authType, realm,
                                `Created: ${displayDate(createdAt)}`, `Last used: ${displayDate(lastUsedAt)}`].filter(Boolean).join(" · ");
                            return {id, name, identityId, revision, type, owner, summary};
                        });
                        phase = items.length ? "loaded" : "empty";
                    }
                } catch (failure) {
                    phase = "failed";
                    error = failure?.code === "vault-orphaned-resource"
                        ? "This all-owner inventory contains verified orphans and cannot be shown in full. Manage verified orphans or select an ordinary owner or Unassociated scope."
                        : failure?.message || "Unable to load the collection.";
                }
                if (current()) state.resourceGroups = state.resourceGroups.map(item => item.key === group.key ? {...group, items, phase, error} : item);
            };

            // Resolve labels independently; a missing label cannot classify a record as orphaned.
            if (!fixed && !kind) {
                ownersLoaded = false;
                try {
                    const owners = await identities.list();
                    if (!current()) return;
                    ownerMap = new Map(owners.map(item => [item.id, ownerLabel(item)]));
                    state.ownerFilters = [{value:all, label:"All owners"}, {value:unassociated, label:"Unassociated"},
                        ...owners.map(item => ({value:item.id, label:ownerMap.get(item.id)}))];
                    ownersLoaded = true;
                    state.ownerError = "";
                    if (scope.identityId && !ownerMap.has(scope.identityId)) {
                        state.ownerError = "The selected Identity no longer exists. Choose another owner or All owners.";
                    }
                } catch (error) {
                    if (!current()) return;
                    ownersLoaded = true;
                    state.ownerError = error?.message || "The Identity registry is unavailable.";
                    if (!state.ownerFilters.length) state.ownerFilters = [{value:all, label:"All owners"}, {value:unassociated, label:"Unassociated"}];
                }
            }
            if (current()) await Promise.all(selected.map(load));
        },

        async unlockResources() {
            // Never trigger authentication as part of a status or inventory refresh.
            if (lifetime.signal.aborted || !vault || currentVaultSession(vault) || vault.resetProgress || state.resourceBusy || !fixedOwner?.()) return;
            const signal = vaultGenerationSignal(vault, lifetime.signal);
            state.resourceBusy = true;
            state.resourceError = "";
            try {
                const href = vault.options.pageUnlock;
                if (!href) throw new Error("Vault unlock Page is not configured.");
                const result = await dialog.open({href, context:{vaultGeneration:signal}});
                if (!signal.aborted && fixedOwner() && result?.unlocked === true && currentVaultSession(vault)) await this.syncResources();
            } catch (error) {
                if (!signal.aborted && fixedOwner()) state.resourceError = error?.message || "Unable to unlock Vault.";
            } finally { if (!lifetime.signal.aborted) state.resourceBusy = false; }
        },

        resourceSelection(event) {
            const {key, id} = event.detail?.key ? event.detail : event.currentTarget?.dataset ?? {};
            const group = state.resourceGroups.find(item => item.key === key);
            return {group, item:group?.items.find(item => item.id === (event.detail?.value ?? id))};
        },

        async resourceNavigation(href, params, snapshot) {
            // Pass only identifiers, scope and an admission signal to a stacked editor.
            if (!currentVaultSession(vault, session) || !session || state.resourceBusy || state.busy) return;
            const signal = session;
            try { await navigation.navigate({href, page, open:"stack", params,
                context:{vaultGeneration:signal, identityGeneration:identities.generationSignal, resource:snapshot}}); }
            catch (error) { if (currentVaultSession(vault, signal)) state.resourceError = error?.message || "Unable to open the Vault Page."; }
        },

        addResource({event}) {
            const {group} = this.resourceSelection(event);
            const scope = this.resourceScope();
            if (!group || !scope || group.phase === "unavailable") return;
            const ownerMode = fixed ? "fixed" : scope.identityId === null ? "unassociated" : "select";
            return this.resourceNavigation(preferences + "vault-" + group.kind + ".js",
                {"owner-mode":ownerMode, ...(scope.identityId && {"identity-id":scope.identityId})});
        },

        editResource({event}) {
            const {group, item} = this.resourceSelection(event);
            if (!item) return;
            const {id, name, identityId, revision} = item;
            return this.resourceNavigation(preferences + "vault-" + group.kind + ".js",
                {[group.kind + "-id"]:id, ...(identityId !== null && {"identity-id":identityId})}, {id, name, identityId, revision});
        },

        openOrphans() { return this.resourceNavigation(orphansHref, {}); },

        async removeResource({event}) {
            // The worker checks the same immutable identity and revision at commit, not just at the initial read.
            const {group, item} = this.resourceSelection(event);
            if (!item || state.resourceBusy || state.busy || !currentVaultSession(vault, session) || !session) return;
            const {id, identityId, name, revision, owner, type} = item;
            const kind = group.kind;
            const signal = session;
            const warning = kind === "key" ? " This permanently removes its locally stored private key."
                : kind === "certificate" && type === "personal" ? " The original container may include private-key material." : "";
            state.resourceBusy = true;
            state.resourceError = "";
            try {
                const confirmed = await dialog.confirm({title:`Remove ${kind}?`, variant:"yesno",
                    message:`Permanently remove ${kind} '${name}' (owner: ${fixed ? identityId : owner})?${warning}`});
                if (confirmed !== "yes" || !currentVaultSession(vault, signal) || (fixed && fixedOwner() !== identityId)) return;
                if (identityId !== null && !await identities.has(identityId)) throw new Error("The owning Identity no longer exists.");
                if (!currentVaultSession(vault, signal) || (fixed && fixedOwner() !== identityId)) return;
                await vault[group.key].remove(name, {identityId, expectedId:id, expectedRevision:revision});
                if (currentVaultSession(vault, signal)) await this.refreshResources(kind);
            } catch (error) {
                if (currentVaultSession(vault, signal)) state.resourceError = error?.message || "Unable to remove the resource.";
            } finally { if (!lifetime.signal.aborted) state.resourceBusy = false; }
        }
    };
}
