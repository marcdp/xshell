import {displayDate, identitiesHref, invalidIdentityContext, observeIdentityGeneration} from "../../utils/identity-preferences.js";
import {currentVaultSession, observeVaultGeneration, vaultSessionSignal} from "../../utils/vault-generation.js";

const kinds = {secrets:"Secret", keys:"Key", certificates:"Certificate", connections:"Connection"};

export default {
    contract:{description:"Inspect and remove individual Vault resources with verified missing owners."},
    meta:{title:"Verified Vault orphans", icon:"x-key"},
    template:`
        <x-notice type="info" label="Verified missing owners"
            message="An orphan has authenticated ownership, but its original Identity UUID is absent from the authoritative registry. This does not mean the record is damaged."></x-notice>
        <x-notice x-if="state.error" type="error" label="Orphan administration" x-attr:message="state.error"></x-notice>
        <x-button x-if="state.registryError" label="Open Identities" command="openIdentities"></x-button>
        <x-button x-if="state.available" label="Refresh" command="refresh" x-attr:disabled="state.busy"></x-button>
        <x-notice x-if="state.phase == 'loading'" type="working" label="Checking for verified orphans"></x-notice>
        <x-empty x-elseif="state.phase == 'empty'" label="No verified orphans" icon="x-key"></x-empty>
        <x-listview x-elseif="state.phase == 'loaded'" view="list" aria-label="Verified Vault orphans">
            <x-listview-body>
                <x-listview-item x-for="item in state.items" x-key="rowId" x-attr:path="item.rowId" x-attr:label="item.title" x-attr:description="item.details" icon="x-key">
                    <span slot="bottom" x-text="item.details"></span>
                    <x-button slot="right" icon="x-close" label="Remove" x-on:click="remove" x-attr:data-id="item.rowId" x-attr:disabled="state.busy"></x-button>
                </x-listview-item>
            </x-listview-body>
        </x-listview>
    `,
    state:{phase:"loading", items:[], available:false, busy:false, error:"", registryError:false},

    controller({state, page, vault, identities, dialog, bus, events, navigation}) {
        const lifetime = new AbortController();
        const signal = vaultSessionSignal(vault, lifetime.signal, page.context?.vaultGeneration);
        let invalid = false;
        let sequence = 0;

        return {
            async load() {
                // Orphan administration uses only the worker's verified inventory and requires this unlocked session.
                if (!observeIdentityGeneration(identities, events, () => this.invalidate(), page.context?.identityGeneration)) return;
                if (!observeVaultGeneration(page, vault, bus, events, () => this.invalidate(), signal)) return;
                events.on(bus, "vault:status-changed", () => { if (!this.active()) this.invalidate(); });
                events.on(bus, "vault:changed", "refresh");
                events.on(bus, "identities:changed", "refresh");
                try {
                    await vault.ready();
                    if (!this.active()) return this.invalidate();
                    state.available = true;
                    await this.refresh();
                } catch (error) {
                    if (!invalid && !lifetime.signal.aborted) Object.assign(state, {phase:"failed", error:error?.message || "Vault is unavailable."});
                }
            },

            active() { return !invalid && !identities?.generationSignal?.aborted && !page.context?.identityGeneration?.aborted && currentVaultSession(vault, signal); },

            invalidate() {
                invalid = true;
                Object.assign(state, {available:false, items:[], phase:"unavailable", registryError:false,
                    error:(identities?.generationSignal?.aborted || page.context?.identityGeneration?.aborted) ? invalidIdentityContext :
                        "This Vault session is unavailable or has ended. Unlock Vault and reopen orphan administration."});
            },

            unload() {
                lifetime.abort();
                this.invalidate();
            },

            async refresh() {
                if (!this.active() || !state.available) return;
                const read = ++sequence;
                Object.assign(state, {phase:"loading", items:[], error:"", registryError:false});
                try {
                    const items = await vault.orphans.list();
                    if (read !== sequence || !this.active()) return;
                    state.items = items.map(({collection, id, identityId, revision, name, label, description, createdAt, lastUsedAt}) => ({
                        rowId:`${collection}:${id}`, collection, id, identityId, revision, name, title:`${kinds[collection]} · ${name}`,
                        details:[label && label !== name && label, description, `Original owner: ${identityId}`, `Revision: ${revision}`,
                            `Created: ${displayDate(createdAt)}`, `Last used: ${displayDate(lastUsedAt)}`].filter(Boolean).join(" · ")
                    }));
                    state.phase = items.length ? "loaded" : "empty";
                } catch (error) {
                    if (read !== sequence || !this.active()) return;
                    Object.assign(state, {phase:"failed", registryError:error?.code?.startsWith("identity-") ?? false,
                        error:error?.message || "Unable to verify orphan records."});
                }
            },

            async openIdentities() {
                await navigation.navigate({href:identitiesHref, page, open:"stack"});
            },

            async remove({event}) {
                const item = state.items.find(row => row.rowId === event.currentTarget.dataset.id);
                if (!item || state.busy || !this.active()) return;
                const {collection, id, identityId, revision, name} = item;
                state.busy = true;
                state.error = "";
                try {
                    const result = await dialog.confirm({title:"Permanently remove this orphan?", variant:"yesno",
                        message:`Remove ${kinds[collection]} '${name}' (original owner ${identityId}) from local Vault storage? This cannot be undone.`});
                    if (result !== "yes" || !this.active()) return;
                    await vault.orphans.remove({collection, id, identityId, expectedRevision:revision});
                    if (this.active()) await this.refresh();
                } catch (error) {
                    if (!this.active()) return;
                    if (["vault-orphan-ineligible", "vault-orphan-not-found", "vault-orphan-conflict"].includes(error?.code)) await this.refresh();
                    if (this.active()) state.error = error?.message || "Orphan removal could not be confirmed.";
                } finally {
                    if (!lifetime.signal.aborted) state.busy = false;
                }
            }
        };
    }
};
