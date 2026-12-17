import {accountError, accountPage, confirmResourceRemoval, connectionTestDisplay, displayDate, displayDateTime,
    editManualAccount, getAccount, manualProvider, openUnlock, recordPreconditions} from "./shared.js";

const resources = {connections:"connection", secrets:"secret", keys:"key", certificates:"certificate"};

export default {
    contract:{
        description:"Manage an independent Account, its claims, and its associated Vault resources.",
        properties:{
            accountId:{type:"string", default:null, state:true, query:true, reflect:true, description:"Immutable UUID of the selected Account."},
            initialName:{type:"string", default:"", state:true, query:true, description:"Suggested name for a new Account."}
        }
    },
    meta:{
        title:"Account",
        classes: ["stack-size-medium"]
    },
    template:`
        <x-notice x-if="state.loading" type="working" label="Loading Account"></x-notice>
        <x-notice x-if="state.error" type="error" label="Account editor" x-attr:message="state.error"></x-notice>

        <x-form x-if="state.ready" command="save">
            <x-notice x-if="state.readOnly" type="info" label="Read-only Account" x-attr:message="state.providerNotice"></x-notice>

            <x-datafields columns="2">
                <x-datafield label="Name" type="slug" x-model="state.name" required x-attr:disabled="!!state.persistedId || state.busy" columns="2"></x-datafield>
                <x-datafield label="Issuer" type="text" x-model="state.issuer" x-attr:readonly="state.readOnly" x-attr:disabled="state.busy"></x-datafield>
                <x-datafield label="Subject" type="text" x-model="state.subject" x-attr:readonly="state.readOnly" x-attr:disabled="state.busy"></x-datafield>
            </x-datafields>

            <x-datafields>
                <x-datafield type="list" label="Claims" description="Ordered informational attributes. Types may repeat, and values may be empty." 
                    collapsible x-attr:collapsed="state.claims.length == 0"
                    x-model="state.claims" item-default='{"type":"","value":""}' 
                    x-attr:add="!state.busy && !state.readOnly"
                    x-attr:label-suffix="(state.claims.length > 0 ? state.claims.length : '')"
                    >
                    <x-datafields x-for="claim in state.claims" class="grid" columns="2" x-attr:move="!state.busy && !state.readOnly" x-attr:remove="!state.busy && !state.readOnly">
                        <x-datafield type="text" label="Type" required x-model="claim.type" x-attr:readonly="state.readOnly" x-attr:disabled="state.busy"></x-datafield>
                        <x-datafield type="text" label="Value" x-model="claim.value" x-attr:readonly="state.readOnly" x-attr:disabled="state.busy" style="flex:1"></x-datafield>
                    </x-datafields>
                </x-datafield>
            </x-datafields>

            <x-notice x-if="state.resourceError" type="error" label="Vault resources" x-attr:message="state.resourceError"></x-notice>

            <x-datafields x-if="state.persistedId && state.vaultStatus != 'unlocked'">
                <x-datafield label="Vault resources" description="Vault resources associated with this account">
                    <x-notice x-if="state.vaultStatus == 'loading'" type="working" label="Checking Vault"></x-notice>
                    <x-empty x-elseif="state.vaultStatus == 'locked'" icon="x-lock" label="Vault locked" message="Unlock it to access associated resources.">
                        <x-button label="Unlock vault" icon="x-key" command="openUnlock" x-attr:disabled="state.resourceBusy"></x-button>
                    </x-empty>
                    <x-empty x-elseif="state.vaultStatus == 'uninitialized'" icon="x-password" label="Vault not initialized" message="The vault has not been initialized. Create it to manage resources.">
                        <x-button label="Create vault" icon="x-key" command="openUnlock" x-attr:disabled="state.resourceBusy"></x-button>
                    </x-empty>
                    <x-empty x-elseif="state.vaultStatus == 'unavailable'" icon="x-lock" label="Accounts Vault unavailable" x-attr:message="state.vaultError">
                        <x-button label="Reconnect vault" command="openUnlock" x-attr:disabled="state.resourceBusy"></x-button>
                    </x-empty>
                </x-datafield>
            </x-datafields>

            <x-datafields x-if="state.vaultStatus == 'unlocked'">
                <x-datafield label="Connections" icon="x-lock" x-attr:label-suffix="(state.connections.length > 0 ? state.connections.length : '')" class="no-padding" x-attr:collapsed="state.connections.length == 0" collapsible description="List of authenticated connections associated with this account">
                    <x-notice x-if="state.inventoryLoading.connections" type="working" label="Loading connections"></x-notice>
                    <x-notice x-if="state.inventoryErrors.connections" type="error" x-attr:message="state.inventoryErrors.connections"></x-notice>
                    <x-listview view="details" aria-label="Connections" data-collection="connections" x-on:activate="editResource">
                        <x-listview-head>
                            <x-listview-column label="Connection" width="minmax(9em, 1.2fr)"></x-listview-column>
                            <x-listview-column label="Provider" width="7em"></x-listview-column>
                            <x-listview-column label="Realm" width="minmax(8em, 1fr)"></x-listview-column>
                            <x-listview-column label="Created" width="6em"></x-listview-column>
                            <x-listview-column label="Last used" width="8em"></x-listview-column>
                            <x-listview-column width="5em" style="text-align:right">
                                <x-button x-if="!state.readOnly" class="anchor" icon="x-add" tooltip="Add connection" data-collection="connections" x-on:click="addResource" x-attr:disabled="state.resourceBusy || state.inventoryLoading.connections || !!state.inventoryErrors.connections"></x-button>
                            </x-listview-column>
                        </x-listview-head>
                        <x-listview-body>
                            <x-listview-item x-for="item in state.connections" x-key="id" x-attr:value="item.id" x-attr:path="item.id" x-attr:label="item.name"
                                x-attr:description="item.label" icon="x-link">
                                <span x-text="item.provider"></span>
                                <span x-text="item.realm"></span>
                                <span x-text="item.created"></span>
                                <span x-text="item.lastUsed"></span>
                                <div style="text-align:right">
                                    <x-button x-if="!state.readOnly" class="anchor" icon="x-edit" tooltip="Edit" data-collection="connections" x-attr:data-id="item.id" x-on:click="editResource" x-attr:disabled="state.resourceBusy || state.inventoryLoading.connections || !!state.inventoryErrors.connections"></x-button>
                                    <x-button x-if="!state.readOnly" class="anchor" icon="x-close" tooltip="Remove" data-collection="connections" x-attr:data-id="item.id" x-on:click="removeResource" x-attr:disabled="state.resourceBusy || state.inventoryLoading.connections || !!state.inventoryErrors.connections"></x-button>
                                </div>
                            </x-listview-item>
                        </x-listview-body>
                    </x-listview>
                    <x-empty class="plain" x-if="!state.connections.length && !state.inventoryErrors.connections && !state.inventoryLoading.connections" icon="x-link" label="No connections"></x-empty>
                </x-datafield>

                <x-datafield label="Secrets" icon="x-lock" class="no-padding" collapsible x-attr:label-suffix="(state.secrets.length > 0 ? state.secrets.length : '')" x-attr:collapsed="state.secrets.length == 0" description="List of vault secrets associated with this account">
                    <x-notice x-if="state.inventoryLoading.secrets" type="working" label="Loading secrets"></x-notice>
                    <x-notice x-if="state.inventoryErrors.secrets" type="error" x-attr:message="state.inventoryErrors.secrets"></x-notice>
                    <x-listview view="details" aria-label="Secrets" data-collection="secrets" x-on:activate="editResource">
                        <x-listview-head>
                            <x-listview-column label="Secret"></x-listview-column>
                            <x-listview-column label="Created" width="6em"></x-listview-column>
                            <x-listview-column label="Last used" width="8em"></x-listview-column>
                            <x-listview-column width="5em" style="text-align:right">
                                <x-button x-if="!state.readOnly" class="anchor" icon="x-add" tooltip="Add secret" data-collection="secrets" x-on:click="addResource" x-attr:disabled="state.resourceBusy || state.inventoryLoading.secrets || !!state.inventoryErrors.secrets"></x-button>
                            </x-listview-column>
                        </x-listview-head>
                        <x-listview-body>
                            <x-listview-item x-for="item in state.secrets" x-key="id" x-attr:value="item.id" x-attr:path="item.id" x-attr:label="item.name"
                                x-attr:description="item.label" icon="x-password">
                                <span x-text="item.created"></span>
                                <span x-text="item.lastUsed"></span>
                                <div style="text-align:right">
                                    <x-button x-if="!state.readOnly" class="anchor" icon="x-edit" tooltip="Edit" data-collection="secrets" x-attr:data-id="item.id" x-on:click="editResource" x-attr:disabled="state.resourceBusy || state.inventoryLoading.secrets || !!state.inventoryErrors.secrets"></x-button>
                                    <x-button x-if="!state.readOnly" class="anchor" icon="x-close" tooltip="Remove" data-collection="secrets" x-attr:data-id="item.id" x-on:click="removeResource" x-attr:disabled="state.resourceBusy || state.inventoryLoading.secrets || !!state.inventoryErrors.secrets"></x-button>
                                </div>
                            </x-listview-item>
                        </x-listview-body>
                    </x-listview>
                    <x-empty class="plain" x-if="!state.secrets.length && !state.inventoryErrors.secrets && !state.inventoryLoading.secrets" icon="x-password" label="No secrets"></x-empty>
                </x-datafield>

                <x-datafield label="Keys" icon="x-lock" class="no-padding" collapsible x-attr:label-suffix="(state.keys.length > 0 ? state.keys.length : '')" x-attr:collapsed="state.keys.length == 0" description="List of secured/unexportable keys associated with this account">
                    <x-notice x-if="state.inventoryLoading.keys" type="working" label="Loading keys"></x-notice>
                    <x-notice x-if="state.inventoryErrors.keys" type="error" x-attr:message="state.inventoryErrors.keys"></x-notice>
                    <x-listview view="details" aria-label="Keys" data-collection="keys" x-on:activate="editResource">
                        <x-listview-head>
                            <x-listview-column label="Key"></x-listview-column>
                            <x-listview-column label="Algorithm" width="10em"></x-listview-column>
                            <x-listview-column label="Created" width="6em"></x-listview-column>
                            <x-listview-column label="Last used" width="8em"></x-listview-column>
                            <x-listview-column width="5em" style="text-align:right">
                                <x-button x-if="!state.readOnly" class="anchor" icon="x-add" tooltip="Add key" data-collection="keys" x-on:click="addResource" x-attr:disabled="state.resourceBusy || state.inventoryLoading.keys || !!state.inventoryErrors.keys"></x-button>
                            </x-listview-column>
                        </x-listview-head>
                        <x-listview-body>
                            <x-listview-item x-for="item in state.keys" x-key="id" x-attr:value="item.id" x-attr:path="item.id" x-attr:label="item.name"
                                x-attr:description="item.label" icon="x-key">
                                <span x-text="item.algorithm"></span>
                                <span x-text="item.created"></span>
                                <span x-text="item.lastUsed"></span>
                                <div style="text-align:right">
                                    <x-button x-if="!state.readOnly" class="anchor" icon="x-edit" tooltip="Edit" data-collection="keys" x-attr:data-id="item.id" x-on:click="editResource" x-attr:disabled="state.resourceBusy || state.inventoryLoading.keys || !!state.inventoryErrors.keys"></x-button>
                                    <x-button x-if="!state.readOnly" class="anchor" icon="x-close" tooltip="Remove" data-collection="keys" x-attr:data-id="item.id" x-on:click="removeResource" x-attr:disabled="state.resourceBusy || state.inventoryLoading.keys || !!state.inventoryErrors.keys"></x-button>
                                </div>
                            </x-listview-item>
                        </x-listview-body>
                    </x-listview>
                    <x-empty class="plain" x-if="!state.keys.length && !state.inventoryErrors.keys && !state.inventoryLoading.keys" icon="x-key" label="No keys"></x-empty>
                </x-datafield>

                <x-datafield label="Certificates" icon="x-lock" class="no-padding" collapsible x-attr:label-suffix="(state.certificates.length > 0 ? state.certificates.length : '')" x-attr:collapsed="state.certificates.length == 0" description="List of secured/unexportable certificates associated with this account">
                    <x-notice x-if="state.inventoryLoading.certificates" type="working" label="Loading certificates"></x-notice>
                    <x-notice x-if="state.inventoryErrors.certificates" type="error" x-attr:message="state.inventoryErrors.certificates"></x-notice>
                    <x-listview view="details" aria-label="Certificates" data-collection="certificates" x-on:activate="editResource">
                        <x-listview-head>
                            <x-listview-column label="Certificate"></x-listview-column>
                            <x-listview-column label="Type" width="5em"></x-listview-column>
                            <x-listview-column label="Format" width="5em"></x-listview-column>
                            <x-listview-column label="Size" width="5em"></x-listview-column>
                            <x-listview-column label="Created" width="6em"></x-listview-column>
                            <x-listview-column label="Last used" width="8em"></x-listview-column>
                            <x-listview-column width="5em" style="text-align:right">
                                <x-button x-if="!state.readOnly" class="anchor" icon="x-add" tooltip="Add certificate" data-collection="certificates" x-on:click="addResource" x-attr:disabled="state.resourceBusy || state.inventoryLoading.certificates || !!state.inventoryErrors.certificates"></x-button>
                            </x-listview-column>
                        </x-listview-head>
                        <x-listview-body>
                            <x-listview-item x-for="item in state.certificates" x-key="id" x-attr:value="item.id" x-attr:path="item.id" x-attr:label="item.name"
                                x-attr:description="item.label" icon="x-file">
                                <span x-text="item.type"></span>
                                <span x-text="item.format"></span>
                                <span x-text="item.size"></span>
                                <span x-text="item.created"></span>
                                <span x-text="item.lastUsed"></span>
                                <div style="text-align:right">
                                    <x-button x-if="!state.readOnly" class="anchor" icon="x-edit" tooltip="Edit" data-collection="certificates" x-attr:data-id="item.id" x-on:click="editResource" x-attr:disabled="state.resourceBusy || state.inventoryLoading.certificates || !!state.inventoryErrors.certificates"></x-button>
                                    <x-button x-if="!state.readOnly" class="anchor" icon="x-close" tooltip="Remove" data-collection="certificates" x-attr:data-id="item.id" x-on:click="removeResource" x-attr:disabled="state.resourceBusy || state.inventoryLoading.certificates || !!state.inventoryErrors.certificates"></x-button>
                                </div>
                            </x-listview-item>
                        </x-listview-body>
                    </x-listview>
                    <x-empty class="plain" x-if="!state.certificates.length && !state.inventoryErrors.certificates && !state.inventoryLoading.certificates" icon="x-file" label="No certificates"></x-empty>
                </x-datafield>
            </x-datafields>

            <x-details label="Advanced" description="Additional Account details" class="datafield">
                <x-datafields columns="2" >
                    <x-datafield label="Label" type="text" x-model="state.label" x-attr:readonly="state.readOnly" x-attr:disabled="state.busy" columns="2"></x-datafield>
                    <x-datafield label="Description" type="textarea" x-model="state.description" x-attr:readonly="state.readOnly" x-attr:disabled="state.busy" columns="2"></x-datafield>
                </x-datafields>
                <x-datafields x-if="state.persistedId" columns="2">
                    <x-datafield type="text" label="Account Provider" readonly x-prop:value="state.provider" columns="2"></x-datafield>
                    <x-datafield type="text" label="UUID" readonly x-prop:value="state.persistedId" columns="2"></x-datafield>
                    <x-datafield type="text" label="Created" readonly x-prop:value="state.createdDisplay"></x-datafield>
                    <x-datafield type="text" label="Modified" readonly x-prop:value="state.modifiedDisplay"></x-datafield>
                    <x-datafield type="number" label="Revision" readonly x-prop:value="state.revision"></x-datafield>
                </x-datafields>
            </x-details>

            <x-button slot="footer" class="cancel" x-if="!state.readOnly" label="Cancel" command="cancel"></x-button>
            <x-button x-if="state.readOnly" slot="footer" class="cancel" label="Close" command="cancel"></x-button>
            <x-button x-if="state.providerManage" slot="footer" label="Manage Account" x-on:click="manageProvider" x-attr:disabled="state.busy"></x-button>
            <x-button x-if="!state.readOnly" slot="footer" class="submit" label="Save" command="submit" x-attr:disabled="state.busy"></x-button>
        </x-form>


    `,
    state:{
        ready:false,
        loading:true,
        busy:false,
        error:"",
        persistedId:null,
        name:"",
        label:"",
        description:"",
        issuer:"",
        subject:"",
        claims:[],
        createdDisplay:"",
        modifiedDisplay:"",
        revision:null,
        readOnly:true, provider:"", providerNotice:"", providerManage:false, vaultStatus:"", vaultError:"", resourceBusy:false, resourceError:"",
        connections:[], secrets:[], keys:[], certificates:[], inventoryErrors:{}, inventoryLoading:{}
    },

    controller({state, page, accounts, bus, events, navigation, dialog, context = {}}) {
        const vault = accounts.vault;
        const lifetime = new AbortController();
        const owner = new AbortController();
        const signal = AbortSignal.any([lifetime.signal, owner.signal, accounts.generationSignal]);
        let id, original, session, refreshVersion = 0;

        return {
            async load() {
                // Capture the route once and admit creation only through the Accounts inventory dialog.
                id = state.accountId ?? null;
                events.on(bus, "accounts:changed", event => this.accountChanged(event.detail));
                events.on(bus, "accounts:resources-changed", event => {
                    if (event.detail.accountId === id) return this.refreshResources();
                });
                events.on(bus, "accounts:vault-status-changed", "syncVault");
                events.on(bus, "accounts:vault-generation-invalidated", "syncVault");
                const invalidate = () => this.invalidate(accountError(accounts.generationSignal.reason, "The Accounts Profile is no longer active."));
                if (accounts.generationSignal.aborted) return invalidate();
                events.on(accounts.generationSignal, "abort", invalidate);
                try {
                    signal.throwIfAborted();
                    if (id === null && context.create === true) {
                        Object.assign(state, {name:state.initialName || "", readOnly:false, ready:true});
                    } else {
                        const {info} = await getAccount(accounts, id, signal);
                        this.apply(info);
                        void this.refreshResources();
                    }
                } catch (error) {
                    if (!signal.aborted) state.error = accountError(error, id === null ? "Open this editor from Accounts Preferences." : "Unable to load this Account.");
                } finally {
                    if (!lifetime.signal.aborted) state.loading = false;
                }
            },

            apply(info) {
                // Keep a detached revision snapshot for the metadata draft.
                original = info;
                const available = accounts.listProviders().find(provider => provider.id === info.provider);
                Object.assign(state, {ready:true, readOnly:info.provider !== manualProvider, error:"", persistedId:info.id,
                    provider:info.provider === manualProvider ? "Manual (built-in)" : available?.label ?? info.provider + " (unavailable)",
                    providerNotice:available ? "This Provider’s Accounts can be inspected here." : "The Account Provider is unavailable.",
                    providerManage:Boolean(available && info.provider !== manualProvider),
                    name:info.name, label:info.label, description:info.description, issuer:info.issuer ?? "", subject:info.subject ?? "",
                    claims:info.claims.map(claim => ({...claim})), createdDisplay:displayDateTime(info.createdAt),
                    modifiedDisplay:displayDateTime(info.modifiedAt), revision:info.revision});
            },

            changes() {
                // Convert optional text to the contract’s nullable values and preserve claim order.
                const {label, description, issuer, subject} = state;
                const claims = state.claims.map(({type, value}) => ({type, value}));
                const fields = {label, description, issuer:issuer || null, subject:subject || null, claims};
                return original ? Object.fromEntries(Object.entries(fields).filter(([key, value]) => key === "claims"
                    ? JSON.stringify(value) !== JSON.stringify(original.claims) : value !== original[key])) : fields;
            },

            async save() {
                // Submit only changed fields against the draft’s revision.
                if (signal.aborted || state.busy || !state.ready || state.readOnly) return;
                if (state.claims.some(claim => !claim.type.trim())) return void (state.error = "Enter a nonblank type for every claim.");
                if (id === null && !state.name) return void (state.error = "Enter an Account name.");
                state.busy = true;
                state.error = "";
                try {
                    const changes = this.changes();
                    if (id === null) {
                        if (await accounts.getByName(state.name)) {
                            throw Object.assign(new Error(), {code:"account-name-conflict"});
                        }
                        signal.throwIfAborted();
                        await page.close({name:state.name, ...changes});
                        return;
                    }
                    if (Object.keys(changes).length) await editManualAccount(accounts, id, {
                        method:"update", args:[changes, {expectedRevision:original.revision}]
                    }, signal);
                    if (!signal.aborted) await page.close();
                } catch (error) {
                    if (signal.aborted) return;
                    if (error?.code === "accounts-mutation-indeterminate") {
                        // Reread the record before enabling further edits. Never replay the submitted change.
                        try {
                            const {info} = await getAccount(accounts, id, signal);
                            this.apply(info);
                        } catch {
                            if (!signal.aborted) this.invalidate(accountError(error));
                        }
                    }
                    if (!signal.aborted) state.error = accountError(error, "Unable to save Account metadata.");
                } finally {
                    if (!lifetime.signal.aborted) state.busy = false;
                }
            },

            cancel() {
                return page.close();
            },

            async manageProvider() {
                // Open the owning Provider's Page with only Account selectors and the caller lifetime.
                if (signal.aborted || state.busy || !state.providerManage) return;
                state.busy = true;
                state.error = "";
                try {
                    const {info} = await getAccount(accounts, id, signal);
                    const provider = accounts.listProviders().find(item => item.id === info.provider);
                    if (!provider || provider.id === manualProvider) return;
                    if (provider.page) {
                        await dialog.open({href:provider.page, params:{provider:provider.id}, context:{providerId:provider.id, accountId:id, signal}});
                    } else {
                        await accounts.manage(id, undefined, {provider:provider.id, signal});
                    }
                    const {info:current} = await getAccount(accounts, id, signal);
                    this.apply(current);
                } catch (error) {
                    if (!signal.aborted) state.error = accountError(error, "The Account workflow failed.");
                } finally {
                    if (!lifetime.signal.aborted) state.busy = false;
                }
            },

            unload() {
                lifetime.abort();
            },

            async accountChanged(detail) {
                // Update a clean view and preserve unsaved edits against their original precondition.
                if (signal.aborted || detail.id !== id) return;
                if (detail.action === "removed") return this.invalidate("This Account no longer exists.");
                if (!original || state.busy || detail.action !== "updated") return;
                try {
                    const {info} = await getAccount(accounts, id, signal);
                    if (info.revision <= original.revision || state.busy) return;
                    if (Object.keys(this.changes()).length) state.error = "This Account changed. Reopen it before making further changes.";
                    else this.apply(info);
                } catch (error) {
                    if (!signal.aborted) state.error = accountError(error, "Unable to refresh Account metadata.");
                }
            },

            invalidate(message) {
                // Retire this UUID and its actions when its storage context or record disappears.
                owner.abort();
                original = undefined;
                this.clearInventories();
                Object.assign(state, {ready:false, loading:false, persistedId:null, name:"", label:"", description:"",
                    issuer:"", subject:"", claims:[], provider:"", providerManage:false, revision:null, createdDisplay:"", modifiedDisplay:"", error:message});
            },

            clearInventories() {
                refreshVersion++;
                for (const collection of Object.keys(resources)) state[collection] = [];
                state.inventoryErrors = {};
                state.inventoryLoading = {};
            },

            syncVault() {
                // A disconnection leaves the metadata usable and requires an explicit reconnect.
                if (signal.aborted || !state.persistedId) return;
                if (vault.status !== "unlocked") {
                    this.clearInventories();
                    state.vaultStatus = vault.status === "unknown" ? "unavailable" : vault.status;
                    state.vaultError = "Reconnect to Accounts Vault to view Account resources.";
                    return;
                }
                return this.refreshResources();
            },

            async refreshResources() {
                // Check authentication independently of the metadata draft.
                if (signal.aborted || !state.persistedId) return;
                const version = ++refreshVersion;
                const generation = vault.generationSignal;
                const current = () => !signal.aborted && !generation.aborted && version === refreshVersion;
                if (state.vaultStatus !== "unlocked") state.vaultStatus = "loading";
                try {
                    await vault.ready();
                    if (!current()) return;
                    if (vault.status !== "unlocked") return this.syncVault();
                    const observed = vault.sessionSignal;
                    if (session?.observed !== observed) {
                        const resourceSignal = AbortSignal.any([signal, generation, observed]);
                        resourceSignal.addEventListener("abort", () => {
                            if (signal.aborted) return;
                            this.clearInventories();
                            Object.assign(state, {vaultStatus:"unavailable", vaultError:"The Accounts Vault session ended or changed."});
                        }, {once:true, signal});
                        session = {observed, signal:resourceSignal};
                    }
                    const resourceSignal = session.signal;
                    const {account} = await getAccount(accounts, id, resourceSignal);
                    if (!current()) return;
                    state.vaultStatus = "unlocked";
                    state.inventoryLoading = Object.fromEntries(Object.keys(resources).map(collection => [collection, true]));
                    await Promise.all(Object.keys(resources).map(collection => this.loadCollection(collection, account, resourceSignal, current)));
                } catch (error) {
                    if (!current()) return;
                    this.clearInventories();
                    Object.assign(state, {vaultStatus:"unavailable", vaultError:accountError(error, "Unable to load Accounts Vault.")});
                }
            },

            async loadCollection(collection, account, signal, current) {
                // Isolate failures and publish only metadata from the admitted owner and session.
                try {
                    const records = await account[collection].list({interactive:false, signal});
                    if (current() && !signal.aborted) {
                        state[collection] = records.filter(record => record.accountId === id).map(record => this.present(record, collection));
                        state.inventoryErrors[collection] = "";
                    }
                } catch (error) {
                    if (current() && !signal.aborted) {
                        state[collection] = [];
                        state.inventoryErrors[collection] = accountError(error, "Unable to load this collection.");
                    }
                } finally {
                    if (current() && !signal.aborted) state.inventoryLoading[collection] = false;
                }
            },

            present(record, collection) {
                // Show the same resource metadata as the legacy tables for this Account.
                const {id, name, label, revision, createdAt, lastUsedAt} = record;
                const row = {id, name, label:label === name ? "" : label, revision, created:displayDate(createdAt),
                    lastUsed:displayDateTime(lastUsedAt, {dateStyle:"short", timeStyle:"short"})};
                if (collection === "connections") Object.assign(row, connectionTestDisplay(record), {provider:record.authType, realm:record.realm});
                if (collection === "keys") row.algorithm = [record.algorithm, record.namedCurve ?? (record.modulusLength && record.modulusLength + " bits")].filter(Boolean).join(" · ");
                if (collection === "certificates") Object.assign(row, {type:record.type === "personal" ? "Personal" : "Public",
                    format:record.format === "pkcs12" ? "PKCS#12" : record.format.toUpperCase(), size:record.size.toLocaleString() + " B"});
                return row;
            },

            async runResourceAction(action) {
                if (signal.aborted || !state.persistedId || state.resourceBusy) return;
                Object.assign(state, {resourceBusy:true, resourceError:""});
                try { await action(); }
                catch (error) {
                    if (!signal.aborted) {
                        state.resourceError = accountError(error, "The Accounts Vault operation failed.");
                        if (vault.status === "unlocked") await this.refreshResources();
                    }
                } finally {
                    if (!lifetime.signal.aborted) state.resourceBusy = false;
                }
            },

            openUnlock() {
                return this.runResourceAction(async () => {
                    await getAccount(accounts, id, signal);
                    await openUnlock(accounts, dialog, signal);
                    await this.refreshResources();
                });
            },

            openResource(collection, item) {
                if (state.readOnly || state.vaultStatus !== "unlocked" || !Object.hasOwn(resources, collection) ||
                    state.inventoryErrors[collection] || state.inventoryLoading[collection]) return;
                const {signal} = session;
                const kind = resources[collection];
                return this.runResourceAction(async () => {
                    await getAccount(accounts, id, signal);
                    const params = {"account-id":id, ...(item && {[kind + "-id"]:item.id})};
                    await navigation.navigate({href:accountPage("accounts-vault-" + kind), page, open:"stack", params});
                });
            },

            addResource({event}) {
                return this.openResource(event.currentTarget.dataset.collection);
            },

            editResource({event}) {
                const {collection, id} = event.currentTarget.dataset;
                const item = Object.hasOwn(resources, collection) && state[collection].find(row => row.id === (event.detail?.value ?? id));
                if (item) return this.openResource(collection, item);
            },

            removeResource({event}) {
                const {collection, id:resourceId} = event.currentTarget.dataset;
                if (state.readOnly || state.vaultStatus !== "unlocked" || !Object.hasOwn(resources, collection) ||
                    state.inventoryErrors[collection] || state.inventoryLoading[collection]) return;
                const item = state[collection].find(row => row.id === resourceId);
                if (!item) return;
                const {signal} = session;
                const kind = resources[collection];
                return this.runResourceAction(async () => {
                    if (!await confirmResourceRemoval(dialog, kind, item, signal)) return;
                    await editManualAccount(accounts, id, {collection, method:"remove", args:[
                        item.name, {...recordPreconditions(item), interactive:false}
                    ]}, signal);
                    await this.refreshResources();
                });
            }
        };
    }
};
