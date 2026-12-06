import {confirmProfileSwitch, formatProfileTimestamp, profileColorStyle, resolveProfileIcon} from "../../utils/profiles.js";

export default {
    contract: {description:"Manage application profiles and retry incomplete removals."},
    meta: {title:"Profiles", description:"Manage independent XShell environments.", icon:"x-admin"},
    style: `
        x-listview-item.profile-icon::part(icon) {
            display:inline-grid; place-items:center; flex:none; width:1.5em; height:1.5em; 
            border-radius:50%;
            line-height:1em;
            transform:translateY(.05em);
            background:var(--x-profile-background); 
            color:var(--x-profile-foreground);
        }
    `,
    template: `
        <p>Each profile has its own Preferences, Vault, identities, and persistent logs. Switching profiles reloads this tab.</p>
        <x-notice x-if="state.error" type="error" label="Profiles" x-attr:message="state.error"></x-notice>
        <x-notice x-if="state.busy" type="working" label="Working"></x-notice>

        <x-datafield label="Profiles" class="no-padding">
            <x-listview view="details" x-on:activate="edit">
                <x-listview-head>
                    <x-listview-column label="Profile"></x-listview-column>
                    <x-listview-column label="Activate" width="5em"></x-listview-column>
                    <x-listview-column label="Created" width="7em"></x-listview-column>
                    <x-listview-column label="Last used" width="10em"></x-listview-column>
                    <x-listview-column width="5em" style="text-align:right">
                        <x-button class="anchor" icon="x-add" tooltip="Add Profile" command="add" x-attr:disabled="state.busy"></x-button>
                    </x-listview-column>
                </x-listview-head>
                <x-listview-body>
                    <x-listview-item x-for="profile in state.profiles" x-key="id" x-attr:value="profile.id" x-attr:label="profile.id" x-attr:description="profile.label" x-attr:icon="profile.displayIcon || 'x-profile'" x-class:profile-icon="profile.color" x-style="profile.colorStyle">
                        <span>        
                            <x-button 
                                class="anchor" 
                                x-attr:icon="(profile.id == state.currentId ? 'x-toggle-on' : 'x-toggle-off')" 
                                tooltip="Switch to profile" 
                                x-attr:data-id="profile.id" 
                                x-on:click="switchProfile" 
                                x-attr:disabled="state.busy || profile.id == state.currentId"
                            ></x-button>
                        </span>
                        <span x-text="profile.createdDisplay"></span>
                        <span x-text="profile.lastUsedDisplay"></span>
                        <div style="text-align:right;">
                            <x-button class="anchor" icon="x-edit" tooltip="Edit" x-attr:data-id="profile.id" x-on:click="edit" x-attr:disabled="state.busy"></x-button>
                            <x-button class="anchor" icon="x-close" x-attr:data-id="profile.id" x-on:click="remove" x-attr:disabled="state.busy || profile.id == state.currentId || profile.id == 'default'"></x-button>
                        </div>
                    </x-listview-item>
                </x-listview-body>
            </x-listview>
        </x-datafield>

        <x-details x-if="state.pending.length" label="Incomplete removals">
            <p>These profiles cannot be opened. Close tabs or tools holding their databases open, then retry cleanup.</p>
            <x-toolbar x-for="id in state.pending" x-attr:key="id">
                <code x-text="id"></code>
                <x-button label="Retry removal" x-attr:data-id="id" x-on:click="remove" x-attr:disabled="state.busy"></x-button>
            </x-toolbar>
        </x-details>
    `,
    state: {profiles:[], pending:[], currentId:"", error:"", busy:false},
    controller({state, page, profiles, events, bus, dialog, navigation, loader}) {
        let alive = true, refreshGeneration = 0, pendingNotice;
        return {
            load() {
                // load
                state.currentId = profiles.current.id;
                events.on(bus, "profiles:changed", "refresh");
                return this.refresh();
            },
            unload() { 
                // unload
                alive = false; 
            },
            async refresh() {
                // Registry notifications refresh the list without disturbing an in-progress action or form.
                const generation = ++refreshGeneration;
                try {
                    const [records, pending] = await Promise.all([profiles.list(), profiles.listPendingRemovals()]);
                    if (alive && generation === refreshGeneration) {
                        const rows = records.map(profile => ({...profile, 
                            colorStyle:profileColorStyle(profile.color),
                            createdDisplay:this.formatDate(profile.createdAt),
                            lastUsedDisplay:formatProfileTimestamp(profile.lastUsedAt)
                        }));
                        Object.assign(state, {profiles:rows, pending});
                        if (rows.some(profile => profile.icon)) void this.refreshIcons(rows, generation);
                        if (pendingNotice && !pending.includes(pendingNotice.id)) {
                            if (state.error === pendingNotice.message) state.error = "";
                            pendingNotice = undefined;
                        }
                    }
                } catch (error) {
                    if (alive && generation === refreshGeneration) state.error ||= error.message;
                }
            },
            async refreshIcons(rows, generation) {
                // Publish custom icons only for the latest list, without delaying profile actions on resource loading.
                const resolved = await Promise.all(rows.map(async profile => ({
                    ...profile, displayIcon:await resolveProfileIcon(loader, profile.icon)
                })));
                if (alive && generation === refreshGeneration) state.profiles = resolved;
            },
            async add({event}) {
                // add
                if (!alive || state.busy) return;
                await navigation.navigate({href:"page:x:/pages/preferences/profiles-detail.js", open:"stack", page});
            },
            async edit({event}) {
                // List activation supplies the row value. Button clicks supply the ID on the button.
                if (!alive || state.busy) return;
                const profileId = event.detail?.value ?? event.currentTarget.dataset.id;
                if (!profileId) return;
                try {
                    await navigation.navigate({href:"page:x:/pages/preferences/profiles-detail.js", open:"stack", page, params:{"profile-id":profileId}});
                } catch (error) { if (alive) state.error = error.message; }
            },
            switchProfile({event}) {
                // Read the button ID before awaiting the shared confirmation workflow.
                const profileId = event.currentTarget.dataset.id;
                return this.run(() => confirmProfileSwitch(profiles, dialog, profileId, () => alive));
            },
            remove({event}) {
                // Ordinary removal and retry share the same confirmation and cleanup path.
                const profileId = event.currentTarget.dataset.id;
                return this.run(async () => {
                    const choice = await dialog.confirm({
                        title:"Permanently remove profile?",
                        message:`Remove '${profileId}', including its Preferences, Vault, identity keys, and persistent logs?`,
                        variant:"yesno"
                    });
                    if (choice === "yes" && alive) await profiles.remove(profileId);
                }, profileId);
            },
            async run(action, removalId) {
                // Serialize confirmation and execution, retaining pending cleanup notices until the registry confirms completion.
                if (!alive || state.busy) return;
                state.busy = true;
                state.error = pendingNotice?.message ?? "";
                try { await action(); }
                catch (error) {
                    if (alive) {
                        if (error.code === "profile-removal-pending") pendingNotice = {id:removalId, message:error.message};
                        state.error = error.message;
                    }
                }
                finally {
                    if (alive) {
                        await this.refresh();
                        if (alive) state.busy = false;
                    }
                }
            },
            formatDate(value) {
                // Use the browser's date format for list columns.
                const date = value ? new Date(value) : null;
                return date && !Number.isNaN(date.getTime()) ? date.toLocaleDateString() : "—";
            }
        };
    }
};
