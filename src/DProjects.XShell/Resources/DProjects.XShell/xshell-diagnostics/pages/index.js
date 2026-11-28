
// page
export default {
    contract: {
        description: "Diagnostics console page",
        properties: {},
        methods: {},
        events: {
            toggleDock: {
                description: "Toggle the dock panel"
            }
        }
    },
    meta: {
        title: "Diagnostics console",
        description: "Provides an overview and access to various diagnostics tools and information."
    },
    template: `
        <x-toolbar slot="header-actions" role="group" aria-label="Diagnostic groups" x-on:click.capture="selectItem">
            <x-menuitem x-recursive="(menuitem,index,indexAbsolute,indent) in state.menu"
                x-key="id,href,path,order,command"
                x-attr:data-item="indent == 1 ? menuitem.id : null"
                x-attr:label="menuitem.label"
                x-attr:href="menuitem.open == 'embed' && menuitem.outlet == 'self' ? menuitem.href : menuitem.path || menuitem.href"
                x-attr:target="menuitem.target"
                x-attr:command="menuitem.command"
                x-attr:disabled="menuitem.disabled"
                x-attr:icon="menuitem.icon"
                x-attr:expand-on="indent == 0 ? 'click' : 'hover'"
                x-attr:selected="!!menuitem.id && (indent == 0 ? menuitem.id == state.selectedGroupId : menuitem.id == state.selectedItemId)"
                x-attr:class="(indent==0 ? 'no-padded under no-has-childs ' : '') + menuitem.class"
                x-attr:tooltip="menuitem.tooltip"
                open="embed"
                outlet="diagnostics-detail"
                >
            </x-menuitem>
        </x-toolbar>

        <x-page outlet="diagnostics-detail"></x-page>

    `,
    state: {
        menu: [],
        selectedItemId: null,
        selectedGroupId: null
    },
    controller({ state, menus, page, preferences, navigation, postRender }) {
        const preferenceKey = "xshell-diagnostics.selectedItem";
        return {
            async load() {
                // Find the saved Page in the effective console menu, falling back in menu order.
                const menu = menus.getMenu("navigation", "xshell-diagnostics");
                state.menu = menu?.items.find(item => item.id === "console")?.children ?? [];
                this._items = state.menu.filter(group => group.id && !group.disabled).flatMap(group =>
                    (group.children ?? []).filter(item => item.id && !item.disabled && !item.command && !item.target && item.label !== "-" &&
                        /^(page:|\/(?!\/))/.test(item.href)).map(item => ({ item, groupId: group.id })));
                if (!this._items.length) return;

                const id = await preferences.get(preferenceKey);
                const { item, groupId } = this._items.find(({ item }) => item.id === id) ?? this._items[0];
                state.selectedItemId = item.id;
                state.selectedGroupId = groupId;
            },
            mount() {
                // Wait until the outlet renders before opening the saved Page.
                postRender("openItem", this._items.find(({ item }) => item.id === state.selectedItemId));
            },
            selectItem({ event }) {
                // Capture ordinary link activation while leaving menus and modified clicks alone.
                if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                const path = event.composedPath();
                const anchor = path.findIndex(element => element.localName === "a");
                const menuitem = path.find(element => element.localName === "x-menuitem");
                if (anchor < 0 || !menuitem?.dataset.item || path.slice(0, anchor).some(element => element.classList?.contains("has-childs"))) return;
                const selected = this._items.find(({ item }) => item.id === menuitem.dataset.item);
                if (!selected) return;
                event.preventDefault();
                return this.openItem(selected);
            },
            async openItem(selected) {
                // Reuse the outlet and save the stable menu ID.
                const outlet = page.host?.querySelector("x-page[outlet='diagnostics-detail']");
                if (!selected || !outlet || (outlet.src && state.selectedItemId === selected.item.id)) return;
                const { item, groupId } = selected;
                state.selectedItemId = item.id;
                state.selectedGroupId = groupId;
                await navigation.navigate({ href: item.path || item.href, page, open: "embed", outlet: "diagnostics-detail" });
                if (state.selectedItemId === item.id) await preferences.set(preferenceKey, item.id);
            },
            unmount() {
                // Finalize the embedded Page before the console renderer discards it.
                return page.host?.querySelector("x-page[outlet='diagnostics-detail']")?.removePage();
            }
        };
    }
};
