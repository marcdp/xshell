import { isProfileColor } from "../utils/profiles.js";

const MODES = Object.freeze(["system", "light", "dark"]);
const ANIMATIONS = ["default", "reduced"];
const ANIMATIONS_KEY = "xshell.theme.animations";
const DEFAULT_ANIMATIONS = "default";

// class
export default class Theme {

    // options schema
    static optionsSchema = {
        type: "object",
        properties: {
        },
        additionalProperties: false
    };

    // fields
    #bus = null;
    #preferences = null;
    #mode = "system";
    #revision = 0;
    #pendingWrite = Promise.resolve();
    #animations = DEFAULT_ANIMATIONS;
    #restoringAnimations = true;
    #pendingAnimationsWrite = Promise.resolve();

    // ctor
    constructor({ bus, events, preferences, profiles }, options) {
        // Apply defaults while the independent preferences load.
        this.#bus = bus;
        this.#preferences = preferences;
        this.#applyMode();
        this.#applyAnimations();
        this.#restoreMode();
        this.#restoreAnimations();

        // Profiles is initialized before module controllers resolve Theme.
        this.#syncProfileColor(profiles.current?.color);
        events.on(bus, "profiles:changed", () => {
            if (this.#syncProfileColor(profiles.current?.color)) this.#emitChange();
        });
    }

    // props
    get mode() { return this.#mode; }
    get animations() { return this.#animations; }

    // methods
    getModes() {
        return [...MODES];
    }
    setMode(mode) {
        if (!MODES.includes(mode) || mode === this.#mode) return;

        this.#mode = mode;
        this.#revision++;
        this.#applyMode();
        // Serialize writes so rapid selections leave the latest mode in storage.
        this.#pendingWrite = this.#pendingWrite.then(() => this.#preferences.set("xshell.theme", mode)).catch(() => {});
        this.#emitChange();
    }
    toggleMode() {
        const index = MODES.indexOf(this.#mode);
        this.setMode(MODES[(index + 1) % MODES.length]);
    }

    setAnimations(animations) {
        // An explicit choice of Default also wins over an unfinished restore.
        if (!ANIMATIONS.includes(animations)) return;
        const changed = animations !== this.#animations;
        if (!changed && !this.#restoringAnimations) return;
        this.#restoringAnimations = false;

        // Serialize animation writes independently of mode.
        this.#pendingAnimationsWrite = this.#pendingAnimationsWrite.then(() => this.#preferences.set(ANIMATIONS_KEY, animations)).catch(() => {});
        if (changed) {
            this.#animations = animations;
            this.#applyAnimations();
            this.#emitChange();
        }
    }

    // methods private
    async #restoreMode() {
        // Ignore a delayed read if a user has already selected a newer mode.
        try {
            const saved = await this.#preferences.get("xshell.theme", "system");
            if (this.#revision || !MODES.includes(saved) || saved === this.#mode) return;
            this.#mode = saved;
            this.#applyMode();
            this.#emitChange();
        } catch { }
    }
    #applyMode() {
        if (this.#mode === "system") {
            document.documentElement.removeAttribute("data-theme");
        } else {
            document.documentElement.setAttribute("data-theme", this.#mode);
        }
    }

    #syncProfileColor(value) {
        // Update the inline property only when the effective color changes.
        const color = isProfileColor(value) ? value.toLowerCase() : "";
        const style = document.documentElement.style;
        if (style.getPropertyValue("--x-profile-color") === color) return false;
        if (color) style.setProperty("--x-profile-color", color);
        else style.removeProperty("--x-profile-color");
        return true;
    }

    async #restoreAnimations() {
        // Ignore invalid storage and any read superseded by an explicit choice.
        try {
            const saved = await this.#preferences.get(ANIMATIONS_KEY, DEFAULT_ANIMATIONS);
            if (!this.#restoringAnimations || saved === this.#animations || !ANIMATIONS.includes(saved)) return;
            this.#animations = saved;
            this.#applyAnimations();
            this.#emitChange();
        } catch { }
        finally { this.#restoringAnimations = false; }
    }

    #applyAnimations() {
        // Use the existing root duration when animations are set to Default.
        if (this.#animations === DEFAULT_ANIMATIONS) document.documentElement.removeAttribute("data-animations");
        else document.documentElement.setAttribute("data-animations", this.#animations);
    }

    #emitChange() {
        this.#bus.emit("x:theme:changed", { mode: this.#mode, animations: this.#animations });
    }
}
