const MODES = Object.freeze(["system", "light", "dark"]);
const ACCENT_KEY = "xshell.theme.accent";
const DEFAULT_ACCENT = "blue";
const ACCENTS = [
    {id: "blue", label: "Blue", color: "#2563eb"}, {id: "slate", label: "Slate", color: "#64748b"},
    {id: "cyan", label: "Cyan", color: "#0891b2"}, {id: "green", label: "Green", color: "#16a34a"},
    {id: "purple", label: "Purple", color: "#9333ea"}, {id: "orange", label: "Orange", color: "#ea580c"},
    {id: "red", label: "Red", color: "#dc2626"}, {id: "yellow", label: "Yellow", color: "#eab308"}
];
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
    #accent = DEFAULT_ACCENT;
    #restoringAccent = true;
    #pendingAccentWrite = Promise.resolve();
    #animations = DEFAULT_ANIMATIONS;
    #restoringAnimations = true;
    #pendingAnimationsWrite = Promise.resolve();

    // ctor
    constructor({ bus, preferences }, options) {
        // Apply defaults while the independent preferences load.
        this.#bus = bus;
        this.#preferences = preferences;
        this.#applyMode();
        this.#applyAccent();
        this.#applyAnimations();
        this.#restoreMode();
        this.#restoreAccent();
        this.#restoreAnimations();
    }

    // props
    get mode() { return this.#mode; }
    get accent() { return this.#accent; }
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

    getAccents() {
        // Expose the palette without letting callers modify supported options.
        return ACCENTS.map(accent => ({ ...accent }));
    }

    setAccent(accent) {
        // An explicit choice of Blue also wins over an unfinished restore.
        if (!ACCENTS.some(option => option.id === accent)) return;
        const changed = accent !== this.#accent;
        if (!changed && !this.#restoringAccent) return;
        this.#restoringAccent = false;

        // Queue accent writes independently so the latest selection is persisted.
        this.#pendingAccentWrite = this.#pendingAccentWrite.then(() => this.#preferences.set(ACCENT_KEY, accent)).catch(() => {});
        if (changed) {
            this.#accent = accent;
            this.#applyAccent();
            this.#emitChange();
        }
    }

    setAnimations(animations) {
        // An explicit choice of Default also wins over an unfinished restore.
        if (!ANIMATIONS.includes(animations)) return;
        const changed = animations !== this.#animations;
        if (!changed && !this.#restoringAnimations) return;
        this.#restoringAnimations = false;

        // Serialize animation writes independently of mode and accent.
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

    async #restoreAccent() {
        // Ignore invalid storage and any read superseded by an explicit choice.
        try {
            const saved = await this.#preferences.get(ACCENT_KEY, DEFAULT_ACCENT);
            if (!this.#restoringAccent || saved === this.#accent || !ACCENTS.some(option => option.id === saved)) return;
            this.#accent = saved;
            this.#applyAccent();
            this.#emitChange();
        } catch { }
        finally { this.#restoringAccent = false; }
    }

    #applyAccent() {
        // Let the existing root declarations supply the default Blue.
        if (this.#accent === DEFAULT_ACCENT) document.documentElement.removeAttribute("data-accent");
        else document.documentElement.setAttribute("data-accent", this.#accent);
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
        this.#bus.emit("x:theme:changed", { mode: this.#mode, accent: this.#accent, animations: this.#animations });
    }
}
