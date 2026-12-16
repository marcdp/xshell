import { bindMenuPresenter, getMenuShortcutHints } from "../utils/menu.js";
import { profileColorStyle, resolveProfileIcon, switchProfile } from "../utils/profiles.js";
// component
export default {
    contract: {
        description: "Displays the global menu.",
        tags: ["navigation", "menus", "pages"],
        events: {},
        properties: {
            expanded: {type: "boolean", default:false, attribute: true, state: true, description: "Indicates whether the global menu is expanded."}
        },
        methods: {},
        examples: [
            {
                name: "basic",
                description: "Place the effective global menu in a window sidebar.",
                template: `<x-app-menu></x-app-menu>`
            }
        ]
    },
    meta: {
        awaitLoad: true
    },
    style: `
        :host {
            display:flex;
            background:var(--x-layout-main-drawer-background);            
            flex-direction: column;
            height:100%;
            min-width:3.6em;
            box-sizing: border-box;
            
        }
        div {
            display:flex; flex-direction: column; flex:1;
            padding:.5em;
            box-sizing: border-box;
            width:var(--x-layout-main-drawer-width);
            transition: all var(--x-transition-duration);
        }
        div.collapsed {
            width:3.6em;
        }
        div.collapsed > x-menuitem {--x-menuitem-shortcut-display:none;}
        div.collapsed x-menuitem:not(.collapsible) {--x-menuitem-shortcut-display:inline;}
        x-menuitem.flex {flex:1; visibility:hidden;}
        x-menuitem[label='-'] {padding-left:.75em; padding-right:.75em;}
        

    `,
    template: `
        <div x-if="state.menu" x-attr:class="state.expanded ? '' : 'collapsed'" x-on:command="command">
            <x-menuitem x-recursive="(menuitem,index,indexAbsolute,indent) in state.menu"
                x-key="id,href,path,order,command"
                x-attr:data-menu-index="menuitem.shortcut ? indexAbsolute : null"
                x-attr:label="indent == 0 && menuitem.id == 'profile' && state.profileLabel ? state.profileLabel : menuitem.label"
                x-attr:description="menuitem.description"
                x-attr:href="menuitem.open == 'embed' && menuitem.outlet == 'self' ? menuitem.href : menuitem.path || menuitem.href"
                x-attr:target="menuitem.target"
                x-attr:command="menuitem.command"
                x-attr:suffix="menuitem.suffix"
                x-style:--x-menuitem-icon-background="menuitem.iconBackground"
                x-attr:shortcut="state.shortcutHints[indexAbsolute]"
                x-attr:disabled="menuitem.disabled"
                x-attr:icon="indent == 0 && menuitem.id == 'profile' && state.profileLabel ? state.profileIcon : menuitem.icon"
                x-attr:expand-on="indent == 0 ? 'click' : 'hover'"
                x-attr:selected="menuitem.selected ?? (indent==0 && menuitem.href == state.selected)"
                x-attr:class="(indent==0 ? 'collapsible ' : '') + menuitem.class + (indent == 0 && menuitem.id == 'profile' && state.profileLabel ? ' profile-icon' : '')"
                x-style="indent == 0 && menuitem.id == 'profile' ? state.profileStyle : state.emptyStyle"
                x-attr:tooltip="indent == 0 && menuitem.id == 'profile' && state.profileLabel ? 'Active profile: ' + state.profileLabel : menuitem.tooltip"
                x-attr:open="menuitem.open"
                x-attr:outlet="menuitem.outlet"
                x-attr:loading="menuitem.loading || 'lazy'"
                x-attr:badge="(menuitem.icon == 'x-tasks' ? ((state.tasksRunning + state.tasksFinished) || '') : menuitem.badge)"
                x-attr:badge-class="(menuitem.icon == 'x-tasks' ? (state.tasksRunning ? 'animate ' : '') + ( state.tasksFinished ? '' : 'plain ' ) : '')"
                x-show="(menuitem.class=='expand' && !state.expanded) || (menuitem.class=='collapse' && state.expanded) || (menuitem.class!='expand' && menuitem.class!='collapse')"
                >
            </x-menuitem>
        </div>
    `,
    state: {
        expanded: false,
        selected: "",
        menu: null,
        profileLabel: "",
        profileIcon: "x-profile",
        profileStyle: {},
        emptyStyle: {},
        shortcutHints: [],
        tasksRunning:    0,
        tasksFinished:   0,
        tasksButtonVisible: false
    },
    controller({ events, bus, state, tasks, areas, menus, host, preferences, services, loader, postRender }) {
        let profileRefresh = 0;
        return {
            async load() {
                // load
                events.on(bus, "xshell:menus:change", "refresh");
                events.on(bus, "xshell:navigation:end", "refreshSelected");
                events.on(bus, ["xshell:tasks:added", "xshell:tasks:updated", "xshell:tasks:removed"], "refreshTasks");
                if (services.has?.("profiles")) {
                    events.on(bus, "profiles:changed", "refreshProfile");
                    void this.refreshProfile();
                }
                state.expanded = await preferences.get("x-app-menu:expanded", false);
                this.refresh();
                this.refreshSelected();
                this.refreshTasks();
            },

            mount() {
                postRender("bindMenu");
            },
            stateChange({changes}) {
                if (this._releaseMenu && changes.some(change => change.prop === "menu")) postRender("bindMenu");
            },
            unmount() {
                this._releaseMenu?.();
                this._releaseMenu = null;
            },
            unload() { profileRefresh++; },
            bindMenu() {
                // Associate controls with the rendered menu after the DOM has caught up.
                this._releaseMenu?.();
                this._releaseMenu = bindMenuPresenter(host.shadowRoot, state.menu, services);
            },

            refresh() {
                // Refresh the effective menu and its visible shortcut hints together.
                state.menu = menus.getMenu("global")?.items || [];
                state.shortcutHints = getMenuShortcutHints(state.menu);
            },
            async refreshProfile() {
                // Decorate only the profile trigger with runtime metadata; leave the effective menu unchanged.
                const generation = ++profileRefresh;
                const profile = services.resolve("profiles").current;
                state.profileLabel = profile.label;
                state.profileStyle = profileColorStyle(profile.color);
                const icon = await resolveProfileIcon(loader, profile.icon);
                if (generation === profileRefresh) state.profileIcon = icon;
            },
            refreshSelected() {
                // Resolve the Area home to its canonical href.
                const area = areas.getCurrentArea();
                let href = area?.home ? menus.resolvePath(area.home)?.href || area.home : "";
                // Remove the Area prefix to match global menu hrefs.
                if (area?.prefix && href.startsWith(area.prefix + "/")) {
                    href = href.substring(area.prefix.length);
                }
                state.selected = href;
            },
            refreshTasks() {
                // refresh the count of pending and running background tasks
                const tasksRunningBefore = state.tasksRunning;
                const allTasks = tasks.list();
                state.tasksButtonVisible = allTasks.filter(task => task.background).length > 0;
                state.tasksRunning = allTasks.filter(task => task.background && (task.status === "pending" || task.status === "running")).length;
                state.tasksFinished = allTasks.filter(task => task.background && task.status === "finished").length;
                if (tasksRunningBefore == 0 && state.tasksRunning > 0) {
                    const menuitem = host.shadowRoot.querySelector(".tasks");
                    menuitem.expand();
                }
            },
            async command({ event }) {
                // command handler for menu item actions
                const command = event.detail.command;
                if (command == "expand") {
                    state.expanded = true;
                    await preferences.set("x-app-menu:expanded", state.expanded)
                } else if (command == "collapse") {
                    state.expanded = false;
                    await preferences.set("x-app-menu:expanded", state.expanded)
                } else {
                    await switchProfile(command, services);
                }
            }
            
        }
    }
};
