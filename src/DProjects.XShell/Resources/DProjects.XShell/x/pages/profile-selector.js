import {profileColorStyle, resolveProfileIcon} from "../utils/profiles.js";

// page
export default {
    contract: {
        description: "Displays the active profile and allows switching between available profiles."
    },

    meta: {
        title: "Profiles",
        icon: "x-profile",
        classes: ["no-title"]
    },

    style: `
        :scope {}
    `,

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
        error: ""
    },

    controller({state, profiles, events, bus, dialog, loader}) {
        let alive = true, refreshGeneration = 0;

        return {
            async load() {
                // Refresh the menu when profile metadata or availability changes.
                events.on(bus, "profiles:changed", "refresh");
                await this.refresh();
            },

            unload() {
                // Prevent late operations from updating the unloaded Page.
                alive = false;
            },

            async refresh() {
                // Load the available profiles
                const generation = ++refreshGeneration;
                try {
                    const currentId = profiles.current.id;
                    const items = await profiles.list();

                    if (!alive || generation !== refreshGeneration) return;
                    
                    state.currentId = currentId;
                    const rows = items.map(profile => ({
                        ...profile,
                        colorStyle: profileColorStyle(profile.color),
                        displayIcon: "x-profile"
                    }));
                    state.profiles = rows;

                    // Resolve custom icons without delaying the initial menu presentation.
                    const resolved = await Promise.all(rows.map(async profile => ({
                        ...profile,
                        displayIcon: await resolveProfileIcon(loader, profile.icon)
                    })));

                    if (alive && generation === refreshGeneration) {
                        state.profiles = resolved;
                    }
                } catch (error) {
                    if (alive && generation === refreshGeneration) {
                        state.error = error.message;
                    }
                }
            },

            async switchProfile({event}) {
                // Confirm the profile switch and delegate the reload to the Service.
                const id = event.currentTarget.dataset.id;
                if (!alive || !id || id === state.currentId) return;
                state.error = "";
                try {
                    const choice = await dialog.confirm({
                        title:"Switch profile?",
                        message:`Switch to profile '${id}'? XShell will reload this tab. Save any pending changes before switching.`,
                        variant:"yesno"
                    });
                    if (choice === "yes" && alive) await profiles.select(id);
                } catch (error) {
                    if (alive) state.error = error.message;
                }
            }
        };
    }
};
