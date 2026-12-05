import {confirmProfileSwitch} from "../utils/profiles.js";

export default {
    contract: {
        description:"Displays the active profile and provides access to profile switching and management.",
        examples:[{name:"basic", description:"Show the application's active profile and available switches.", template:"<x-profile-selector></x-profile-selector>"}]
    },
    style: `
        :host {display:inline-flex; min-width:0;}
        .trigger {max-width: min(12em, 30vw); overflow:hidden; min-width:0;}
        .choices {display:flex; flex-direction:column; align-items:start; gap:.25em;}
    `,
    template: `
        <x-dropdown x-if="state.current" class="menu bottom left">
            <x-button class="trigger" icon="x-admin" x-attr:label="state.current.label" x-attr:tooltip="'Active profile: ' + state.current.label"></x-button>
            <div slot="dropdown" class="choices">
                <x-button x-for="profile in state.profiles" x-key="id" class="light"
                    x-attr:label="profile.label + ' (' + profile.id + ')' + (profile.id == state.current.id ? ' — Active' : '')"
                    x-attr:disabled="state.busy || profile.id == state.current.id" x-attr:data-id="profile.id" x-on:click="switchProfile"></x-button>
                <x-notice x-if="state.error" type="error" label="Profiles" x-attr:message="state.error"></x-notice>
                <x-button class="light" icon="x-settings" label="Manage profiles" x-on:click="manage"></x-button>
            </div>
        </x-dropdown>
    `,
    state: {current:null, profiles:[], error:"", busy:false},
    controller({state, bus, events, services, dialog, navigation, getPage}) {
        let profiles, alive = true, refreshGeneration = 0;
        return {
            load() {
                // Older standalone Core UI fixtures may not supply the framework registration.
                if (!services.has("profiles")) return;
                profiles = services.resolve("profiles");
                events.on(bus, "profiles:changed", "refresh");
                return this.refresh();
            },
            unload() { alive = false; },
            async refresh() {
                const generation = ++refreshGeneration;
                state.current = profiles.current;
                try {
                    const snapshot = await profiles.list();
                    if (alive && generation === refreshGeneration) state.profiles = snapshot;
                } catch (error) {
                    if (alive && generation === refreshGeneration) state.error = error.message;
                }
            },
            async switchProfile({event}) {
                if (state.busy) return;
                state.busy = true;
                state.error = "";
                try { await confirmProfileSwitch(profiles, dialog, event.currentTarget.dataset.id, () => alive); }
                catch (error) { if (alive) state.error = error.message; }
                finally { if (alive) state.busy = false; }
            },
            async manage() {
                // Open the existing Preferences workspace at the Profiles contribution.
                try {
                    await navigation.navigate({href:"page:x:/pages/workspace.js", open:"stack", page:getPage(),
                        params:{"menu-name":"preferences", item:"profiles"}});
                } catch (error) { if (alive) state.error = error.message; }
            }
        };
    }
};
