import {profileColorStyle, resolveProfileIcon} from "../../utils/profiles.js";

// page
export default {
    contract: {
        description: "Displays the active profile and allows switching between available profiles.",
        properties: {
            readonly: { type: "boolean", default:false, query: true, state:true }
        }
    },

    meta: {
        title: "Profiles",
        icon: "x-profile",
        classes: ["no-title"]
    },

    template: `
        <x-notice x-if="state.error" type="error" x-attr:message="state.error"></x-notice>

        <x-menuitem
            x-for="profile in state.profiles"
            x-key="id"
            x-attr:label="profile.label"
            x-attr:description="profile.id == state.currentId ? 'Active profile' : ''"
            x-attr:icon="profile.displayIcon"
            class="profile-icon"
            x-style="profile.colorStyle"
            x-attr:selected="profile.id == state.currentId"
            x-attr:suffix="profile.id == state.currentId ? '✓' : ''"
            x-attr:data-id="profile.id"
            x-on:click="switchProfile">
        </x-menuitem>

    `,

    state: {
        currentId: "",
        profiles: [],
        error: "",
        readonly:false
    },

    controller({state, profiles, events, bus, dialog, loader}) {
        return {
            async load() {
                // Load profiles and subscribe to changes.
                events.on(bus, "profiles:changed", "refresh");
                await this.refresh();
            },

            async refresh() {
                try {
                    // Load profiles and resolve their presentation.
                    const items = await profiles.list();
                    state.profiles = await Promise.all(items.map(async profile => ({
                        ...profile,
                        colorStyle: profileColorStyle(profile.color),
                        displayIcon: await resolveProfileIcon(loader, profile.icon)
                    })));
                    state.currentId = profiles.current.id;
                    state.error = "";
                } catch (error) {
                    state.error = error.message;
                }
            },

            async switchProfile({event}) {
                // Ignore the active profile and repeated requests.
                const id = event.currentTarget.dataset.id;
                if (!id || id === state.currentId) return;

                state.error = "";

                try {
                    // Confirm and switch to the selected profile.
                    const choice = await dialog.confirm({
                        title:"Switch profile?",
                        message:`Switch to profile '${id}'? XShell will reload this tab. Save any pending changes before switching.`,
                        variant:"yesno"
                    });

                    if (choice === "yes" && await profiles.select(id)) return;
                } catch (error) {
                    state.error = error.message;
                }
            }
        };
    }
};
