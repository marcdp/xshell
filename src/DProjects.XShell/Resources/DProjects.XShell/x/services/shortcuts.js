// consts
const changeEvents = ["xshell:area:change", "xshell:menus:change"];
const editingKeys = /^[abciuvxyz ]$/i;
const modifiers = { ctrl: "Ctrl", shift: "Shift", alt: "Alt", meta: "Meta" };
const namedKeys = ("Enter Escape Tab Backspace Delete Insert Home End PageUp PageDown ArrowUp ArrowDown ArrowLeft ArrowRight " +
    "Space Plus").split(" ");
const keys = new Map(namedKeys.map(key => [key.toLowerCase(), key]));

function parseShortcut(value) {
    // Accept one logical key after one or more distinct explicit modifiers.
    if (typeof value !== "string") return null;
    const parts = value.toLowerCase().split("+").map(part => part.trim());
    const key = parts.pop();
    if (!parts.length || new Set(parts).size !== parts.length || parts.some(part => !Object.hasOwn(modifiers, part))) return null;
    const logicalKey = keys.get(key) || (/^(?:[!-~]|f(?:[1-9]|1[0-9]|2[0-4]))$/.test(key) ? key.toUpperCase() : null);
    return logicalKey ? [...Object.keys(modifiers).filter(modifier => parts.includes(modifier)).map(modifier => modifiers[modifier]), logicalKey].join("+") : null;
}

function getEventShortcut(event) {
    // Ignore modifier-only presses and AltGraph input, which can look like Ctrl+Alt.
    const parts = Object.keys(modifiers).filter(modifier => event[modifier + "Key"]);
    if (!parts.length || event.getModifierState?.("AltGraph")) return null;
    const key = event.key === " " ? "Space" : event.key === "+" ? "Plus" : event.key;
    return parseShortcut([...parts, key].join("+"));
}

// class
export default class Shortcuts {

    // static
    static #composedParent(node) {
        // Follow rendered ancestry, including slots and shadow hosts.
        return node.assignedSlot || node.parentNode || node.host;
    }

    // options schema
    static optionsSchema = {
        type: "object",
        properties: {},
        additionalProperties: false
    };

    // fields
    #menus;
    #bus;
    #document;
    #navigation;
    #logger;
    #listening = false;
    #menuBindings = new Map();
    #controls = new Map();
    #presenters = new WeakMap();
    #diagnostics = new Set();

    // ctor
    constructor({ bus, document, menus, navigation, logger }) {
        // Use the application's document and effective navigation context.
        this.#menus = menus;
        this.#bus = bus;
        this.#document = document;
        this.#navigation = navigation;
        this.#logger = logger;
    }

    // methods
    init() {
        // Subscribe once after Areas and Navigation have initialized.
        if (this.#listening) return;
        this.#refresh();
        this.#document.addEventListener("keydown", this.#keydown);
        for (const event of changeEvents) this.#bus.addEventListener(event, this.#refresh);
        this.#listening = true;
    }

    dispose() {
        // Release application listeners and all binding and presenter references.
        this.#document.removeEventListener("keydown", this.#keydown);
        for (const event of changeEvents) this.#bus.removeEventListener(event, this.#refresh);
        this.#menuBindings.clear();
        this.#controls.clear();
        this.#presenters = new WeakMap();
        this.#diagnostics.clear();
        this.#listening = false;
    }

    register({shortcut, host, getPage, activate}) {
        // Keep one registration per host and resolve Page ownership when the shortcut is pressed.
        const keys = new Set();
        for (const value of Array.isArray(shortcut) ? shortcut : [shortcut]) {
            const key = parseShortcut(value);
            if (key) keys.add(key);
            else this.#logger.warn("Invalid Page shortcut.", {shortcut: value, component: host.localName});
        }
        const binding = {keys, getPage, activate};
        if (keys.size) this.#controls.set(host, binding);
        else this.#controls.delete(host);
        return {
            keys: [...keys],
            dispose: () => { if (this.#controls.get(host) === binding) this.#controls.delete(host); }
        };
    }

    registerPresenter(item, host, activate) {
        // Match the effective object so identically labeled items remain independent.
        let presenters = this.#presenters.get(item);
        if (!presenters) this.#presenters.set(item, presenters = new Map());
        presenters.set(host, activate);
        return () => {
            const current = this.#presenters.get(item);
            if (current?.get(host) === activate) current.delete(host);
        };
    }

    list() {
        // Describe effective menus without updating the activation index or logging diagnostics.
        const active = this.#navigation.getActiveXPage();
        const snapshot = [];
        for (const [key, entries] of this.#getMenuCandidates()) {
            for (const {item, scope, context} of entries) {
                const hasPresenter = () => Array.from(this.#presenters.get(item)?.keys() ?? []).some(host => this.#isConnectedToDocument(host));
                snapshot.push({key, scope, context, label: item.label || item.id || item.command || item.path || item.href || "",
                    description: item.description || item.tooltip || "", icon: item.icon || "",
                    available: Boolean(active && (item.command || item.path || item.href || hasPresenter())), conflict: entries.length > 1});
            }
        }

        // Count eligible controls per Page instance, even when that Page is not foregrounded.
        const byPage = new Map();
        const text = (...values) => values.find(value => typeof value === "string" && value.trim()) ?? "";
        for (const [host, binding] of this.#controls) {
            const owner = this.#getOwner(host, binding);
            const page = owner?.page;
            if (!page) continue;
            const eligible = this.#isEligible(host);
            let inActiveTree = false;
            for (let node = owner; node; node = Shortcuts.#composedParent(node)) {
                if (node === active) {
                    inActiveTree = true;
                    break;
                }
            }
            const context = text(page.label, page.meta?.title, page.src, page.id);
            const label = text(host.label, host.getAttribute?.("aria-label"), host.textContent, host.command, host.localName);
            const description = text(host.description, host.tooltip, host.message, host.title);
            const icon = text(host.icon);
            if (!byPage.has(page)) byPage.set(page, new Map());
            const keys = byPage.get(page);
            for (const key of binding.keys) {
                const entry = {key, scope: "page", context, label, description, icon, available: eligible && inActiveTree, conflict: false};
                snapshot.push(entry);
                if (eligible) {
                    if (!keys.has(key)) keys.set(key, []);
                    keys.get(key).push(entry);
                }
            }
        }
        for (const keys of byPage.values()) {
            for (const entries of keys.values()) {
                if (entries.length > 1) for (const entry of entries) entry.conflict = true;
            }
        }

        // Sort by descriptor fields without depending on the browser locale.
        const fields = ["key", "scope", "context", "label"];
        return snapshot.sort((a, b) => {
            for (const field of fields) {
                if (a[field] !== b[field]) return a[field] < b[field] ? -1 : 1;
            }
            return 0;
        });
    }

    // methods private
    #isConnectedToDocument(host) {
        return host.isConnected && host.ownerDocument === this.#document;
    }

    #isEligible(host) {
        // Test the live control and its rendered ancestors, including slots and shadow hosts.
        if (!this.#isConnectedToDocument(host) || host.disabled || host.matches?.(":disabled")) return false;
        if (host.checkVisibility?.({visibilityProperty: true, opacityProperty: true, contentVisibilityAuto: true}) === false) return false;
        for (let node = host; node; node = Shortcuts.#composedParent(node)) {
            if (node.hidden || node.inert) return false;
        }
        return true;
    }

    #getMenuCandidates(diagnostics) {
        // Discover the same actionable menu items for activation and for the read-only snapshot.
        const candidates = new Map();
        const collect = (items, location, scope, context) => {
            for (const [index, item] of items.entries()) {
                const name = `${location} / ${item.id || item.label || "item"} [${index + 1}]`;
                if (item.disabled || item.label === "-") continue;
                if (item.shortcut !== undefined && (item.command || item.href || item.path || item.children.length) &&
                    !(item.open === "embed" && item.outlet === "self")) {
                    // Normalize each alternative once so repeated declarations on one item don't conflict.
                    const declared = Array.isArray(item.shortcut) ? item.shortcut : [item.shortcut];
                    const keys = new Set();
                    for (const shortcut of declared) {
                        const key = parseShortcut(shortcut);
                        if (key) keys.add(key);
                        else diagnostics?.add(`Invalid menu shortcut ${JSON.stringify(shortcut)} on ${name}.`);
                    }
                    for (const key of keys) {
                        if (!candidates.has(key)) candidates.set(key, []);
                        candidates.get(key).push({ item, name, scope, context });
                    }
                }
                collect(item.children, name, scope, `${context} / ${item.label || item.id || "item"}`);
            }
        };
        for (const menu of this.#menus.getMenus()) {
            const scope = menu.scope === "global" ? "global" : "area";
            const prefix = scope === "global" ? "Global" : `Area '${menu.items[0]?.area}'`;
            collect(menu.items, `${prefix} menu '${menu.name}'`, scope, `${prefix} / ${menu.label || menu.name}`);
        }
        return candidates;
    }

    #getOwner(host, binding) {
        // Prefer explicit ownership, including controls rendered through layout slots.
        return binding.getPage ? binding.getPage()?.host : this.#navigation.getXPageFromElement(host);
    }

    #refresh = () => {
        // Suppress every claimant of an ambiguous combination and report the participants.
        const diagnostics = new Set();
        const candidates = this.#getMenuCandidates(diagnostics);
        this.#menuBindings.clear();
        for (const [key, entries] of candidates) {
            if (entries.length === 1) this.#menuBindings.set(key, entries[0].item);
            else diagnostics.add(`Conflicting menu shortcut '${key}': ${entries.map(entry => entry.name).join("; ")}.`);
        }
        for (const message of diagnostics) {
            if (!this.#diagnostics.has(message)) this.#logger.warn(message);
        }
        this.#diagnostics = diagnostics;
    };

    #keydown = event => {
        // Let focused controls handle the event first and preserve text entry and editing chords.
        if (event.repeat || event.isComposing || event.defaultPrevented) return;
        const key = getEventShortcut(event);
        if (!key) return;
        const path = event.composedPath();
        const editable = path.find(node => typeof node.isContentEditable === "boolean");
        const inEditor = editable?.isContentEditable || path.some(node => node.localName === "input" || node.localName === "textarea");
        if (inEditor && (!(event.ctrlKey || event.metaKey) || event.altKey || event.key.length !== 1 || editingKeys.test(event.key))) return;

        // Follow the composed focus path inside the active navigation root, from the deepest Page outward.
        const active = this.#navigation.getActiveXPage();
        if (!active) return;
        const rootIndex = path.indexOf(active);
        const pages = (rootIndex < 0 ? [active] : path.slice(0, rootIndex + 1)).filter(node => node.localName === "x-page" && node.page);
        for (const pageHost of pages) {
            const matches = [];
            for (const [host, binding] of this.#controls) {
                if (!binding.keys.has(key)) continue;
                const owner = this.#getOwner(host, binding);
                if (owner === pageHost && this.#isEligible(host)) matches.push(binding);
            }
            if (matches.length > 1) {
                this.#logger.warn("Conflicting Page shortcut.", {shortcut: key, page: pageHost.page?.src, count: matches.length});
                return;
            }
            if (matches[0]?.activate()) {
                event.preventDefault();
                return;
            }
        }

        // Preserve menu handling inside the application and at the document's default focus.
        const item = this.#menuBindings.get(key);
        if (!item || (rootIndex < 0 && ![this.#document, this.#document.body, this.#document.documentElement].includes(path[0]))) return;
        if (this.#activateMenu(item, pages[0] ?? active)) event.preventDefault();
    };

    #activateMenu(item, pageHost) {
        // Prefer visible presenters and use the focused Page to break ties between copies.
        const presenters = [];
        for (const [host, activate] of this.#presenters.get(item) ?? []) {
            if (!this.#isConnectedToDocument(host)) continue;
            const visible = host.checkVisibility?.({visibilityProperty: true}) ?? true;
            const samePage = this.#navigation.getXPageFromElement(host) === pageHost;
            presenters.push({activate, priority: Number(visible) * 2 + Number(samePage)});
        }
        presenters.sort((a, b) => b.priority - a.priority);
        if (presenters.some(({activate}) => activate())) return true;

        // Preserve UI command events for menus that have no mounted control.
        if (item.command) {
            pageHost.dispatchEvent(new CustomEvent("command", {detail: {command: item.command, data: {}}, bubbles: true, composed: true}));
            return true;
        }

        // Use Navigation for logical XShell links and native anchor activation for browser targets.
        const href = item.path || item.href;
        if (!href) return false;
        const link = {href, open: item.open || "auto", outlet: item.outlet, page: pageHost.page};
        if (item.target || (!href.startsWith("page:") && (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(href) || href.startsWith("//")))) {
            const anchor = this.#document.createElement("a");
            anchor.href = this.#navigation.buildUrlAbsolute(link);
            if (item.target) anchor.target = item.target;
            anchor.hidden = true;
            pageHost.appendChild(anchor);
            try { anchor.click(); }
            finally { anchor.remove(); }
        } else {
            this.#navigation.navigate(link).catch(error => this.#logger.error("Menu shortcut navigation failed.", error));
        }
        return true;
    }
}
