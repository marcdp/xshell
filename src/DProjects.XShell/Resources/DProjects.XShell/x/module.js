import { profileColorStyle, resolveProfileIcon, selectProfileCommand } from "./utils/profiles.js";

// class
export default class Module {

    // fields
    #dependencies;
    #profileItems = [];
    #source = { resolve: () => this.#profileItems };

    // ctor
    constructor(dependencies) {
        this.#dependencies = dependencies;
        // Resolve Theme during module construction so it starts with the Core UI.
        void dependencies.theme;
    }

    // methods
    async start() {
        // Load the Profile inventory before Menus completes its first dynamic projection.
        const { menus, events, bus } = this.#dependencies;
        menus.registerSource("profiles", this.#source);
        events.on(bus, "profiles:changed", () => { void this.refreshProfiles(); });
        await this.refreshProfiles();
    }
    async refreshProfiles() {
        // Publish the prepared items and restore the previous inventory if Menus rejects them.
        let previous;
        try {
            const items = await this.#readProfileItems();
            previous = this.#profileItems;
            this.#profileItems = items;
            this.#source.refresh();
        } catch (error) {
            if (previous) this.#profileItems = previous;
            this.#dependencies.logger.error("Profiles: could not refresh menu items", error);
        }
    }
    // methods private
    async #readProfileItems() {
        // Prepare the menu presentation before publishing the synchronous source snapshot.
        const { profiles, loader } = this.#dependencies;
        const records = await profiles.list();
        const currentId = profiles.current.id;
        return Promise.all(records.map(async ({ id, label, icon, color }) => {
            const style = profileColorStyle(color);
            const selected = id === currentId;
            return {
                id: "profile-" + id,
                label,
                description: (selected ? `Active profile` : ``),
                icon: await resolveProfileIcon(loader, icon),
                class: "profile-icon",
                command: selectProfileCommand + id,
                selected,
                suffix: selected ? "✓" : "",
                ...(style["--x-profile-background"] === color ? { iconBackground: color } : {})
            };
        }));
    }
}
