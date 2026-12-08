import {displayDate, identityError, identityHref, invalidIdentityContext, observeIdentityGeneration} from "../../utils/identity-preferences.js";
import {currentVaultSession, vaultGenerationSignal} from "../../utils/vault-generation.js";

export default {
    contract:{description:"Manage independent Identity metadata and informational claims."},
    meta:{title:"Identities", description:"Manage local principals independently of Vault authentication.", icon:"x-profile"},
    template:`
        <x-toolbar slot="header-actions">
            <x-button x-if="state.items.length" label="Add Identity" icon="x-add" command="add" x-attr:disabled="state.busy"></x-button>
            <x-button x-if="!state.contextInvalid" label="Refresh" command="refresh" x-attr:disabled="state.busy"></x-button>
        </x-toolbar>

        <x-notice x-if="state.error" type="error" label="Identity management" x-attr:message="state.error"></x-notice>
        <x-button x-if="state.resourceOwner" label="Open Identity resources" command="openResources"></x-button>
        <x-notice x-if="state.loading" type="working" label="Loading Identities"></x-notice>
        <x-notice x-elseif="state.loadError" type="error" label="Unable to load Identities" x-attr:message="state.loadError"></x-notice>
        <x-button x-if="state.contextInvalid" label="Reload XShell" command="reloadRuntime"></x-button>
        <x-datafield x-if="!state.loading && !state.loadError" label="Identities" description="Manage local principals independently of Vault authentication.">
            <x-empty x-if="!state.items.length" icon="x-profile" label="No Identities" message="Add an Identity to represent a person, account, or other principal.">
                <x-button slot="actions" label="Add Identity" icon="x-add" command="add" x-attr:disabled="state.busy"></x-button>
            </x-empty>
            <x-listview x-else view="details" aria-label="Identities" x-on:activate="edit">
                <x-listview-body>
                    <x-listview-item x-for="item in state.items" x-key="id" x-prop:value="item.id" x-attr:path="item.id" x-attr:label="item.label"
                        x-attr:description="item.summary" icon="x-profile">
                        <span slot="bottom" x-text="item.summary"></span>
                        <x-toolbar slot="right">
                            <x-button icon="x-edit" label="Edit" x-attr:data-id="item.id" x-on:click="edit" x-attr:disabled="state.busy"></x-button>
                            <x-button icon="x-close" label="Remove" x-attr:data-id="item.id" x-on:click="remove" x-attr:disabled="state.busy"></x-button>
                        </x-toolbar>
                    </x-listview-item>
                </x-listview-body>
            </x-listview>
        </x-datafield>
    `,
    state:{items:[], loading:true, loadError:"", busy:false, error:"", resourceOwner:null, contextInvalid:false},

    controller({state, identities, bus, events, dialog, services, navigation, page}) {
        const lifetime = new AbortController();
        let refreshId = 0;

        return {
            async load() {
                // Registry access must never resolve or authenticate Vault.
                if (!observeIdentityGeneration(identities, events, () => this.invalidateContext())) return;
                events.on(bus, "identities:changed", "refresh");
                await this.refresh();
            },

            unload() { lifetime.abort(); },

            invalidateContext() {
                lifetime.abort();
                Object.assign(state, {contextInvalid:true, items:[], resourceOwner:null, error:"", loading:false, busy:false, loadError:invalidIdentityContext});
            },

            reloadRuntime() { if (state.contextInvalid) location.reload(); },

            async refresh() {
                // Notifications are hints; publish only the newest authoritative snapshot.
                if (lifetime.signal.aborted) return;
                const request = ++refreshId;
                const current = () => !lifetime.signal.aborted && request === refreshId;
                state.loading = true;
                try {
                    const items = await identities.list();
                    if (current()) {
                        state.loadError = "";
                        state.items = items.map(item => ({...item, summary:[
                            item.description, item.issuer && `Issuer: ${item.issuer}`, item.subject && `Subject: ${item.subject}`,
                            `Created: ${displayDate(item.createdAt)}`, `Last used: ${displayDate(item.lastUsedAt)}`
                        ].filter(Boolean).join(" · ")}));
                    }
                } catch (error) {
                    if (current()) {
                        state.items = [];
                        state.loadError = identityError(error, "Unable to read the Identity registry.");
                    }
                } finally {
                    if (current()) state.loading = false;
                }
            },

            async open(params = {}) {
                if (lifetime.signal.aborted) return;
                try { await navigation.navigate({href:identityHref, page, open:"stack", params, context:{identityGeneration:identities.generationSignal}}); }
                catch (error) { if (!lifetime.signal.aborted) state.error = identityError(error, "Unable to open the Identity editor."); }
            },

            add() { return this.open(); },

            edit({event}) {
                const id = event.detail?.value ?? event.currentTarget.dataset.id;
                if (!state.busy && state.items.some(item => item.id === id)) return this.open({"identity-id":id});
            },

            openResources() {
                if (state.resourceOwner) return this.open({"identity-id":state.resourceOwner, resources:true});
            },

            async remove({event}) {
                // Capture the exact UUID and revision before confirmation; repeated labels do not identify records.
                const item = state.items.find(row => row.id === event.currentTarget.dataset.id);
                if (!item || state.busy || lifetime.signal.aborted) return;
                const {id, revision, label} = item;
                const preconditions = {expectedRevision:revision};
                state.busy = true;
                state.error = "";
                state.resourceOwner = null;
                try {
                    const vault = services.resolve("vault");
                    const signal = vaultGenerationSignal(vault, lifetime.signal);
                    const confirmed = await dialog.confirm({title:"Remove Identity?", variant:"yesno",
                        message:`Remove '${label}' (${id})? An Identity that owns Vault resources cannot be removed. Its resources are never deleted automatically.`});
                    if (confirmed !== "yes" || signal.aborted || vault.resetProgress) return;
                    try { await identities.remove(id, preconditions); }
                    catch (error) {
                        if (error?.code !== "identity-removal-locked") throw error;
                        if (signal.aborted || vault.resetProgress) return;

                        // Retry only the explicit pre-execution rejection, never an interrupted or uncertain removal.
                        const href = vault.options.pageUnlock;
                        if (!href) throw new Error("Vault must be unlocked to verify resource ownership, but no unlock Page is configured.");
                        const unlocked = await dialog.open({href, title:"Unlock Vault to verify ownership", context:{vaultGeneration:signal}});
                        if (unlocked?.unlocked !== true || !currentVaultSession(vault, signal)) return;
                        const session = vault.sessionSignal;
                        const current = await identities.getInfo(id);
                        if (!current) throw Object.assign(new Error(), {code:"identity-not-found"});
                        if (current.revision !== revision) throw Object.assign(new Error(), {code:"identity-conflict"});
                        if (signal.aborted || !currentVaultSession(vault, session)) return;
                        await identities.remove(id, preconditions);
                    }
                    if (!lifetime.signal.aborted) await this.refresh();
                } catch (error) {
                    if (!lifetime.signal.aborted) {
                        state.error = identityError(error, "Identity removal could not be confirmed. Refresh before trying again.");
                        if (error?.code === "identity-owned-resources") state.resourceOwner = id;
                        if (["identity-conflict", "identity-not-found"].includes(error?.code)) await this.refresh();
                    }
                } finally {
                    if (!lifetime.signal.aborted) state.busy = false;
                }
            }
        };
    }
};
