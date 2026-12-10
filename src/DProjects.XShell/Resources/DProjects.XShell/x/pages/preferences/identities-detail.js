import {displayDate, displayDateTime, editManualIdentity, identityError, isPreferenceUuid, manualIdentityProvider} from "../../utils/identity.js";
import {connectionTestDisplay} from "../../utils/vault.js";

const resources = {connections:"connection", secrets:"secret", keys:"key", certificates:"certificate"};

export default {
    contract:{
        description:"Manage an independent Identity, its claims, and its associated Vault resources.",
        properties:{
            identityId:{type:"string", default:null, state:true, query:true, reflect:true, description:"Immutable UUID of the selected Identity."},
            initialName:{type:"string", default:"", state:true, query:true, description:"Suggested name for a new Identity."}
        }
    },
    meta:{
        title:"Identity",
        classes: ["stack-size-medium"]
    },
    template:`
        <x-notice x-if="state.loading" type="working" label="Loading Identity"></x-notice>
        <x-notice x-if="state.error" type="error" label="Identity editor" x-attr:message="state.error"></x-notice>

        <x-form x-if="state.ready" command="save">

            <x-datafields>
                <x-datafield label="Name" type="slug" x-model="state.name" required x-attr:disabled="!!state.persistedId || state.busy"></x-datafield>
                <x-datafield label="Issuer" type="text" x-model="state.issuer" x-attr:readonly="state.readOnly" x-attr:disabled="state.busy"></x-datafield>
                <x-datafield label="Subject" type="text" x-model="state.subject" x-attr:readonly="state.readOnly" x-attr:disabled="state.busy"></x-datafield>
            </x-datafields>

            <x-datafields>
                <x-datafield type="list" label="Claims" description="Ordered informational attributes. Types may repeat, and values may be empty." collapsible
                    x-model="state.claims" item-default='{"type":"","value":""}' x-attr:add="!state.busy && !state.readOnly"
                    x-attr:label-suffix="(state.claims.length > 0 ? state.claims.length : '')"
                    >
                    <x-datafields x-for="claim in state.claims" class="grid" columns="2" x-attr:move="!state.busy && !state.readOnly" x-attr:remove="!state.busy && !state.readOnly">
                        <x-datafield type="text" label="Type" required x-model="claim.type" x-attr:readonly="state.readOnly" x-attr:disabled="state.busy"></x-datafield>
                        <x-datafield type="text" label="Value" x-model="claim.value" x-attr:readonly="state.readOnly" x-attr:disabled="state.busy" style="flex:1"></x-datafield>
                    </x-datafields>
                </x-datafield>
            </x-datafields>

            <x-notice x-if="state.resourceError" type="error" label="Vault resources" x-attr:message="state.resourceError"></x-notice>

            <x-datafields x-if="state.persistedId && !state.identityRemoved && state.vaultStatus != 'unlocked'">
                <x-datafield label="Vault resources" description="Vault resources associated with this identity">
                    <x-notice x-if="state.vaultStatus == 'loading'" type="working" label="Checking Vault"></x-notice>
                    <x-empty x-elseif="state.vaultStatus == 'locked'" icon="x-lock" label="Vault locked" message="Unlock it to access associated resources.">
                        <x-button label="Unlock vault" icon="x-key" command="openUnlock" x-attr:disabled="state.resourceBusy"></x-button>
                    </x-empty>
                    <x-empty x-elseif="state.vaultStatus == 'uninitialized'" icon="x-password" label="Vault not initialized" message="The vault has not been initialized. Create it to manage resources.">
                        <x-button label="Create vault" icon="x-key" command="openUnlock" x-attr:disabled="state.resourceBusy"></x-button>
                    </x-empty>
                    <x-notice x-elseif="state.vaultStatus == 'unavailable'" type="error" label="Vault unavailable" x-attr:message="state.vaultError"></x-notice>
                </x-datafield>
            </x-datafields>

            <x-datafields x-if="state.vaultStatus == 'unlocked'">
                <x-datafield label="Connections" icon="x-lock" x-attr:label-suffix="(state.connections.length > 0 ? state.connections.length : '')" class="no-padding" x-attr:collapsed="state.connections.length == 0" collapsible description="List of authenticated connections associated with this identity">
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
                                <x-button x-if="!state.readOnly" class="anchor" icon="x-add" tooltip="Add connection" data-collection="connections" x-on:click="addResource" x-attr:disabled="state.resourceBusy || !!state.inventoryErrors.connections"></x-button>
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
                                    <x-button x-if="!state.readOnly" class="anchor" icon="x-edit" tooltip="Edit" data-collection="connections" x-attr:data-id="item.id" x-on:click="editResource" x-attr:disabled="state.resourceBusy || !!state.inventoryErrors.connections"></x-button>
                                    <x-button x-if="!state.readOnly" class="anchor" icon="x-close" tooltip="Remove" data-collection="connections" x-attr:data-id="item.id" x-on:click="removeResource" x-attr:disabled="state.resourceBusy || !!state.inventoryErrors.connections"></x-button>
                                </div>
                            </x-listview-item>
                        </x-listview-body>
                    </x-listview>
                    <x-empty class="plain" x-if="!state.connections.length && !state.inventoryErrors.connections && !state.inventoryLoading.connections" icon="x-link" label="No connections"></x-empty>
                </x-datafield>

                <x-datafield label="Secrets" icon="x-lock" class="no-padding" collapsible x-attr:label-suffix="(state.secrets.length > 0 ? state.secrets.length : '')" x-attr:collapsed="state.secrets.length == 0" description="List of vault secrets associated with this identity">
                    <x-notice x-if="state.inventoryLoading.secrets" type="working" label="Loading secrets"></x-notice>
                    <x-notice x-if="state.inventoryErrors.secrets" type="error" x-attr:message="state.inventoryErrors.secrets"></x-notice>
                    <x-listview view="details" aria-label="Secrets" data-collection="secrets" x-on:activate="editResource">
                        <x-listview-head>
                            <x-listview-column label="Secret"></x-listview-column>
                            <x-listview-column label="Created" width="6em"></x-listview-column>
                            <x-listview-column label="Last used" width="8em"></x-listview-column>
                            <x-listview-column width="5em" style="text-align:right">
                                <x-button x-if="!state.readOnly" class="anchor" icon="x-add" tooltip="Add secret" data-collection="secrets" x-on:click="addResource" x-attr:disabled="state.resourceBusy || !!state.inventoryErrors.secrets"></x-button>
                            </x-listview-column>
                        </x-listview-head>
                        <x-listview-body>
                            <x-listview-item x-for="item in state.secrets" x-key="id" x-attr:value="item.id" x-attr:path="item.id" x-attr:label="item.name"
                                x-attr:description="item.label" icon="x-password">
                                <span x-text="item.created"></span>
                                <span x-text="item.lastUsed"></span>
                                <div style="text-align:right">
                                    <x-button x-if="!state.readOnly" class="anchor" icon="x-edit" tooltip="Edit" data-collection="secrets" x-attr:data-id="item.id" x-on:click="editResource" x-attr:disabled="state.resourceBusy || !!state.inventoryErrors.secrets"></x-button>
                                    <x-button x-if="!state.readOnly" class="anchor" icon="x-close" tooltip="Remove" data-collection="secrets" x-attr:data-id="item.id" x-on:click="removeResource" x-attr:disabled="state.resourceBusy || !!state.inventoryErrors.secrets"></x-button>
                                </div>
                            </x-listview-item>
                        </x-listview-body>
                    </x-listview>
                    <x-empty class="plain" x-if="!state.secrets.length && !state.inventoryErrors.secrets && !state.inventoryLoading.secrets" icon="x-password" label="No secrets"></x-empty>
                </x-datafield>

                <x-datafield label="Keys" icon="x-lock" class="no-padding" collapsible x-attr:label-suffix="(state.keys.length > 0 ? state.keys.length : '')" x-attr:collapsed="state.keys.length == 0" description="List of secured/unexportable keys associated with this identity">
                    <x-notice x-if="state.inventoryLoading.keys" type="working" label="Loading keys"></x-notice>
                    <x-notice x-if="state.inventoryErrors.keys" type="error" x-attr:message="state.inventoryErrors.keys"></x-notice>
                    <x-listview view="details" aria-label="Keys" data-collection="keys" x-on:activate="editResource">
                        <x-listview-head>
                            <x-listview-column label="Key"></x-listview-column>
                            <x-listview-column label="Algorithm" width="10em"></x-listview-column>
                            <x-listview-column label="Created" width="6em"></x-listview-column>
                            <x-listview-column label="Last used" width="8em"></x-listview-column>
                            <x-listview-column width="5em" style="text-align:right">
                                <x-button x-if="!state.readOnly" class="anchor" icon="x-add" tooltip="Add key" data-collection="keys" x-on:click="addResource" x-attr:disabled="state.resourceBusy || !!state.inventoryErrors.keys"></x-button>
                            </x-listview-column>
                        </x-listview-head>
                        <x-listview-body>
                            <x-listview-item x-for="item in state.keys" x-key="id" x-attr:value="item.id" x-attr:path="item.id" x-attr:label="item.name"
                                x-attr:description="item.label" icon="x-key">
                                <span x-text="item.algorithm"></span>
                                <span x-text="item.created"></span>
                                <span x-text="item.lastUsed"></span>
                                <div style="text-align:right">
                                    <x-button x-if="!state.readOnly" class="anchor" icon="x-edit" tooltip="Edit" data-collection="keys" x-attr:data-id="item.id" x-on:click="editResource" x-attr:disabled="state.resourceBusy || !!state.inventoryErrors.keys"></x-button>
                                    <x-button x-if="!state.readOnly" class="anchor" icon="x-close" tooltip="Remove" data-collection="keys" x-attr:data-id="item.id" x-on:click="removeResource" x-attr:disabled="state.resourceBusy || !!state.inventoryErrors.keys"></x-button>
                                </div>
                            </x-listview-item>
                        </x-listview-body>
                    </x-listview>
                    <x-empty class="plain" x-if="!state.keys.length && !state.inventoryErrors.keys && !state.inventoryLoading.keys" icon="x-key" label="No keys"></x-empty>
                </x-datafield>

                <x-datafield label="Certificates" icon="x-lock" class="no-padding" collapsible x-attr:label-suffix="(state.certificates.length > 0 ? state.certificates.length : '')" x-attr:collapsed="state.certificates.length == 0" description="List of secured/unexportable certificates associated with this identity">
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
                                <x-button x-if="!state.readOnly" class="anchor" icon="x-add" tooltip="Add certificate" data-collection="certificates" x-on:click="addResource" x-attr:disabled="state.resourceBusy || !!state.inventoryErrors.certificates"></x-button>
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
                                    <x-button x-if="!state.readOnly" class="anchor" icon="x-edit" tooltip="Edit" data-collection="certificates" x-attr:data-id="item.id" x-on:click="editResource" x-attr:disabled="state.resourceBusy || !!state.inventoryErrors.certificates"></x-button>
                                    <x-button x-if="!state.readOnly" class="anchor" icon="x-close" tooltip="Remove" data-collection="certificates" x-attr:data-id="item.id" x-on:click="removeResource" x-attr:disabled="state.resourceBusy || !!state.inventoryErrors.certificates"></x-button>
                                </div>
                            </x-listview-item>
                        </x-listview-body>
                    </x-listview>
                    <x-empty class="plain" x-if="!state.certificates.length && !state.inventoryErrors.certificates && !state.inventoryLoading.certificates" icon="x-file" label="No certificates"></x-empty>
                </x-datafield>
            </x-datafields>

            <x-details label="Advanced" description="Additional Identity details" class="datafield">
                <x-datafields columns="2" >
                    <x-datafield label="Label" type="text" x-model="state.label" x-attr:readonly="state.readOnly" x-attr:disabled="state.busy" columns="2"></x-datafield>
                    <x-datafield label="Description" type="textarea" x-model="state.description" x-attr:readonly="state.readOnly" x-attr:disabled="state.busy" columns="2"></x-datafield>
                </x-datafields>
                <x-datafields x-if="state.persistedId" columns="2">
                    <x-datafield type="text" label="Identity Provider" readonly x-prop:value="state.provider" columns="2"></x-datafield>
                    <x-datafield type="text" label="UUID" readonly x-prop:value="state.persistedId" columns="2"></x-datafield>
                    <x-datafield type="text" label="Created" readonly x-prop:value="state.createdDisplay"></x-datafield>
                    <x-datafield type="text" label="Modified" readonly x-prop:value="state.modifiedDisplay"></x-datafield>
                    <x-datafield type="number" label="Revision" readonly x-prop:value="state.revision"></x-datafield>
                </x-datafields>
            </x-details>

            <x-button slot="cancel" class="cancel" x-attr:label="state.readOnly ? 'Close' : 'Cancel'" command="cancel"></x-button>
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
        identityRemoved:false, readOnly:true, provider:"", vaultStatus:"", vaultError:"", resourceBusy:false, resourceError:"",
        connections:[], secrets:[], keys:[], certificates:[], inventoryErrors:{}, inventoryLoading:{}
    },

    controller({state, identities, page, services, bus, events, navigation, dialog, context = {}}) {
        let id = null, original, vault, session, refreshVersion = 0;
        const lifetime = new AbortController();
        const generation = identities.generationSignal;
        const {creationSignal} = context;
        return {
            async load() {
                // Capture the route once; an explicitly empty or invalid UUID must not become a create operation.
                id = state.identityId ?? null;
                state.readOnly = id !== null || !(creationSignal instanceof AbortSignal);
                events.on(bus, "identities:changed", event => this.identityChanged(event.detail));
                events.on(bus, "vault:changed", event => {
                    // Change events identify a resource kind; they do not carry the owning UUID.
                    if (Object.values(resources).includes(event.detail.kind)) return this.refreshResources();
                });
                events.on(bus, "vault:status-changed", "refreshResources");
                if (generation) events.on(generation, "abort", () => this.resourcesUnavailable(generation.reason));
                if (id !== null) {
                    await this.loadIdentity();
                    void this.refreshResources();
                }
                else {
                    // A standalone create draft also belongs to the generation active when its editor opens.
                    try {
                        await identities.ready?.();
                        if (state.readOnly) throw new Error("Select an Identity Provider to create an Identity.");
                        creationSignal.throwIfAborted();
                        if (lifetime.signal.aborted) return;
                        Object.assign(state, {name:state.initialName || "", loading:false, ready:true});
                    } catch (error) {
                        Object.assign(state, {loading:false, error:identityError(error, "Unable to admit the Identity editor.")});
                    }
                }
            },

            apply(info, editable) {
                // Establish the draft and revision from the stored Identity.
                original = info;
                Object.assign(state, {ready:true, readOnly:!editable, error:"", persistedId:info.id, provider:info.provider,
                    name:info.name, label:info.label, description:info.description, issuer:info.issuer ?? "", subject:info.subject ?? "",
                    claims:info.claims.map(claim => ({...claim})),
                    createdDisplay:displayDate(info.createdAt), modifiedDisplay:displayDate(info.modifiedAt),
                    revision:info.revision});
            },

            async loadIdentity() {
                if (!isPreferenceUuid(id)) {
                    Object.assign(state, {loading:false, error:"The Identity route must include a valid Identity UUID."});
                    return;
                }

                state.busy = true;
                try {
                    const info = await identities.getInfo(id);
                    if (!info) throw Object.assign(new Error(), {code:"identity-not-found"});
                    const editable = info.provider === manualIdentityProvider &&
                        (await identities.listProviders()).some(provider => provider.id === info.provider);
                    if (!lifetime.signal.aborted && !state.identityRemoved) this.apply(info, editable);
                } catch (error) {
                    if (!lifetime.signal.aborted) state.error = identityError(error, "Unable to load Identity metadata.");
                } finally {
                    if (!lifetime.signal.aborted) state.loading = state.busy = false;
                }
            },

            async save() {
                // Return the local draft for creation, or submit revision-bound changes to the provider.
                if (lifetime.signal.aborted || state.busy || !state.ready || state.readOnly) return;
                if (state.identityRemoved) return void (state.error = "This Identity no longer exists.");
                const {name, description, issuer, subject} = state;
                const label = state.label.trim();
                const claims = state.claims.map(({type, value}) => ({type, value}));
                if (id === null && !name.trim()) return void (state.error = "Enter an Identity name.");
                if (claims.some(claim => !claim.type.trim())) return void (state.error = "Enter a nonblank type for every claim.");
                const fields = {label, description, issuer:issuer === "" ? null : issuer, subject:subject === "" ? null : subject, claims};
                state.busy = true;
                state.error = "";
                try {
                    if (id === null) {
                        creationSignal.throwIfAborted();
                        if (await identities.getByName(name)) throw new Error("Identity name is already in use. Choose a different name.");
                        creationSignal.throwIfAborted();
                        if (!lifetime.signal.aborted) return await page.close({name, ...fields});
                    } else {
                        const changes = Object.fromEntries(Object.entries(fields).filter(([key, value]) => key === "claims"
                            ? JSON.stringify(value) !== JSON.stringify(original.claims) : value !== original[key]));
                        if (Object.keys(changes).length) await editManualIdentity(identities, id, {
                            method:"update", args:[changes, {expectedRevision:original.revision}]
                        }, lifetime.signal);
                    }
                    if (!lifetime.signal.aborted) await page.close();
                } catch (error) {
                    if (!lifetime.signal.aborted) state.error = identityError(error, "Unable to save Identity metadata.");
                } finally {
                    if (!lifetime.signal.aborted) state.busy = false;
                }
            },
            cancel() {
                return page.close();
            },

            unload() {
                // Invalidate pending work before the Page scope releases its event subscriptions.
                lifetime.abort();
                refreshVersion++;
            },

            identityChanged(detail) {
                if (lifetime.signal.aborted || detail.id !== id || detail.action !== "removed") return;
                // Keep the draft visible, but stop all operations against the removed UUID.
                state.identityRemoved = true;
                state.error = "This Identity no longer exists.";
                this.clearInventories();
                state.vaultStatus = "";
                refreshVersion++;
            },

            clearInventories() {
                for (const collection of Object.keys(resources)) state[collection] = [];
                state.inventoryErrors = {};
                state.inventoryLoading = {};
            },

            resourcesUnavailable(error) {
                if (lifetime.signal.aborted || !state.persistedId || state.identityRemoved) return;
                refreshVersion++;
                this.clearInventories();
                Object.assign(state, {vaultStatus:"unavailable", vaultError:identityError(error, "Unable to load Vault.")});
            },

            async refreshResources() {
                // Refresh resource state independently of the metadata draft and its observed revision.
                if (lifetime.signal.aborted || !state.persistedId || state.identityRemoved) return;
                const version = ++refreshVersion;
                const isCurrent = () => version === refreshVersion && !lifetime.signal.aborted;
                if (vault?.status !== "unlocked" || session?.signal.aborted) this.clearInventories();
                if (state.vaultStatus !== "unlocked" || session?.signal.aborted) state.vaultStatus = "loading";
                try {
                    generation?.throwIfAborted();
                    vault ??= services.resolve("vault");
                    await vault.ready();
                    if (!isCurrent()) return;
                    state.vaultStatus = vault.status;
                    state.vaultError = "";
                    if (vault.status !== "unlocked") {
                        this.clearInventories();
                        if (!["locked", "uninitialized"].includes(vault.status)) this.resourcesUnavailable(new Error("Vault status: " + vault.status + "."));
                        return;
                    }

                    // Bind rows and pending actions to the exact Vault session and storage generations.
                    const observed = vault.sessionSignal;
                    if (!session || observed !== session.vaultSession || session.signal.aborted) {
                        session?.watch.abort();
                        const watch = new AbortController();
                        const signal = AbortSignal.any([lifetime.signal, generation, vault.generationSignal, observed].filter(Boolean));
                        session = {vaultSession:observed, signal, watch};
                        signal.addEventListener("abort", () => {
                            if (lifetime.signal.aborted) return;
                            this.resourcesUnavailable(signal.reason);
                        }, {once:true, signal:watch.signal});
                    }
                    const signal = session.signal;
                    signal.throwIfAborted();
                    const identity = await identities.get(id);
                    if (!isCurrent() || signal.aborted) return;
                    if (!identity) return this.identityChanged({id, action:"removed"});

                    state.inventoryLoading = Object.fromEntries(Object.keys(resources).map(collection => [collection, true]));
                    await Promise.all(Object.keys(resources).map(collection => this.loadCollection(collection, identity,
                        () => isCurrent() && !signal.aborted && vault.status === "unlocked")));
                } catch (error) {
                    if (isCurrent()) this.resourcesUnavailable(error);
                }
            },

            async loadCollection(collection, identity, isCurrent) {
                // List metadata only, and isolate failures to the affected collection.
                try {
                    const records = await identity[collection].list({interactive:false});
                    if (!isCurrent()) return;
                    const providers = collection === "connections" ? await vault.connections.listProviders() : [];
                    if (!isCurrent()) return;
                    const names = new Map(providers.map(({id, label}) => [id, label]));
                    state[collection] = records.filter(record => record.identityId === id).map(record => this.present(record, collection, names));
                    state.inventoryErrors[collection] = "";
                } catch (error) {
                    if (!isCurrent()) return;
                    state[collection] = [];
                    state.inventoryErrors[collection] = identityError(error, "Unable to load this collection.");
                } finally {
                    if (isCurrent()) state.inventoryLoading[collection] = false;
                }
            },

            present(record, collection, providerNames) {
                // Keep the same table fields as Vault, omitting the owner column.
                const {id, name, label, revision, createdAt, lastUsedAt} = record;
                const formatDate = value => displayDateTime(value, {dateStyle:"short", timeStyle:"short"});
                const row = {id, name, label:label === name ? "" : label, revision,
                    created:new Date(createdAt).toLocaleDateString(),
                    lastUsed:formatDate(lastUsedAt)};
                if (collection === "connections") Object.assign(row, connectionTestDisplay(record, formatDate),
                    {provider:providerNames.get(record.authType) ?? record.authType, realm:record.realm});
                if (collection === "keys") row.algorithm = [record.algorithm, record.namedCurve ?? (record.modulusLength && record.modulusLength + " bits")].filter(Boolean).join(" · ");
                if (collection === "certificates") Object.assign(row, {type:record.type === "personal" ? "Personal" : "Public",
                    format:record.format === "pkcs12" ? "PKCS#12" : record.format.toUpperCase(), size:record.size.toLocaleString() + " B"});
                return row;
            },

            async runResourceAction(action) {
                if (lifetime.signal.aborted || !state.persistedId || state.identityRemoved || state.resourceBusy) return;
                Object.assign(state, {resourceBusy:true, resourceError:""});
                try {
                    generation?.throwIfAborted();
                    await action();
                } catch (error) {
                    if (!lifetime.signal.aborted) state.resourceError = identityError(error, "The Vault operation failed.");
                } finally {
                    if (!lifetime.signal.aborted) state.resourceBusy = false;
                }
            },

            async requireOwner(signal) {
                // Recheck the live owner before an action, including after a confirmation dialog.
                signal.throwIfAborted();
                const info = await identities.getInfo(id);
                signal.throwIfAborted();
                if (!info || state.identityRemoved) {
                    this.identityChanged({id, action:"removed"});
                    throw Object.assign(new Error(), {code:"identity-not-found"});
                }
            },

            openUnlock() {
                if (!["locked", "uninitialized"].includes(state.vaultStatus)) return;
                return this.runResourceAction(async () => {
                    const signal = AbortSignal.any([lifetime.signal, generation].filter(Boolean));
                    await this.requireOwner(signal);
                    signal.throwIfAborted();
                    const href = vault.options.pageUnlock;
                    if (!href) throw new Error("Vault unlock Page is not configured.");
                    await dialog.open({href});
                    await this.refreshResources();
                });
            },

            openResource(collection, item) {
                if (state.readOnly || state.vaultStatus !== "unlocked" || !Object.hasOwn(resources, collection) || state.inventoryErrors[collection]) return;
                const {signal} = session;
                const kind = resources[collection];
                return this.runResourceAction(async () => {
                    await this.requireOwner(signal);
                    signal.throwIfAborted();
                    const params = {"identity-id":id, ...(item && {[kind + "-id"]:item.id})};
                    await navigation.navigate({href:"page:x:/pages/preferences/vault-" + kind + ".js", page, open:"stack", params});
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
                if (state.readOnly || state.vaultStatus !== "unlocked" || !Object.hasOwn(resources, collection)) return;
                const item = state[collection].find(row => row.id === resourceId);
                if (!item) return;
                const {signal} = session;
                const kind = resources[collection];
                return this.runResourceAction(async () => {
                    signal.throwIfAborted();
                    const result = await dialog.confirm({title:"Remove " + kind + "?", variant:"yesno",
                        message:"Permanently remove " + kind + " '" + item.name + "'?"});
                    if (result !== "yes") return;
                    await editManualIdentity(identities, id, {collection, method:"remove", args:[
                        item.name, {interactive:false, signal, expectedId:item.id, expectedRevision:item.revision}
                    ]}, signal);
                });
            }
        };
    }
};
