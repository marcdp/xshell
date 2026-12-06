// component
export default {
    contract: {
        description: "Displays and manages a selectable flat collection in list, details, icons, or tiles view.",
        tags: ["data", "collections", "selection", "views"],
        events: {
            select: {
                description: "Raised when an item's selected state changes through list interaction.",
                detail: {
                    value: {type:"any", required:true},
                    values: {type:"array", required:true},
                    path: {type:"string", required:true},
                    paths: {type:"array", required:true},
                }
            },
            activate: {
                description: "Raised when an item is activated by Enter, a link click, or a double click.",
                detail: {
                    value: {type:"any", required:true},
                    values: {type:"array", required:true},
                    path: {type:"string", required:true},
                    paths: {type:"array", required:true},
                }
            },
            contextmenuitem: {
                description: "Raised when a context menu is requested on an item.",
                detail: {
                    item: {type:"object", required:true},
                    path: {type:"string", required:true},
                    index: {type:"number", required:true},
                    x: {type:"number", required:true},
                    y: {type:"number", required:true}
                }
            }
        },
        properties: {
            view:       {type:"string", default:"list", attribute:true, state:true, enum:["list", "details", "icons", "tiles"], description:"Current presentation view."},
            views:      {type:"string", default:"", attribute:true, state:true, description:"Comma-separated list of views available in the built-in selector."},
            multiple:   {type:"boolean", default:false, attribute:true, state:true, description:"Whether more than one item can be selected."},
            autoScroll: {type:"boolean", default:false, attribute:true, state:true, description:"Whether to scroll to the newest item when the collection grows."},
            tabStop:    {type:"boolean", default:true, state:true, description:"Includes the list in sequential keyboard focus."},
            activateOnClick: {type:"boolean", default:false, attribute:true, state:true, description:"Activates an item with a single click."}
        },
        methods: {
            focus: {description: "Focuses the list view."},
            clear: {description: "Clears the selection."},
            select: {description: "Selects an item by path."},
            moveSelection: {
                description: "Moves the selection by a number of enabled items while leaving focus in place.",
                parameters: [{name:"offset", type:"integer", required:true}, {name:"extend", type:"boolean", default:false}]
            },
            activateSelection: {description: "Activates the first selected item."}
        },
        slots: {
            "": {
                description: "A list-view head followed by a list-view body."
            }
        },
        examples: [
            {
                name: "basic",
                description: "Display selectable items inside the list body.",
                template: `
                    <x-listview>
                        <x-listview-body>
                            <x-listview-item label="Notes.txt" path="/notes.txt"></x-listview-item>
                            <x-listview-item label="Tasks.txt" path="/tasks.txt"></x-listview-item>
                        </x-listview-body>
                    </x-listview>
                `
            },
            {
                name: "select-by-path",
                description: "Select an existing item by its path.",
                language: "javascript",
                template: `
                    <x-listview id="files">
                        <x-listview-body>
                            <x-listview-item label="Notes.txt" path="/notes.txt"></x-listview-item>
                            <x-listview-item label="Tasks.txt" path="/tasks.txt"></x-listview-item>
                        </x-listview-body>
                    </x-listview>
                `,
                code: `document.querySelector("#files").select("/tasks.txt");`
            },
            {
                name: "details",
                description: "Line up item content with details columns.",
                template: `
                    <x-listview view="details">
                        <x-listview-head>
                            <x-listview-column label="Name"></x-listview-column>
                            <x-listview-column label="Type" width="8rem"></x-listview-column>
                        </x-listview-head>
                        <x-listview-body>
                            <x-listview-item label="Notes.txt"><span>Text</span></x-listview-item>
                        </x-listview-body>
                    </x-listview>
                `
            }
        ]
    },
    style: `
        :host { 
            display: flex;
            position: relative;
            width: 100%;
            padding:.1em;
            min-width: 0;
            box-sizing:border-box;
            --x-listview-grid-template-columns: minmax(0, 1fr);
            --x-listview-view: 'details';
        }
        :host([hidden]) {display:none!important;}

        /* x-dropdown */
        x-dropdown {}

        /* drag-over */
        :host(.drag-over) {
            outline: .125em dashed var(--x-color-gray);
            outline-offset: .2em;
            border-radius: var(--x-datafield-border-radius);            
        }
        :host(.drag-over) > div {opacity:.25}
        :host(.drag-over)::before {
            content: 'Drop files here';
            flex:1; position:absolute;
            top:50%; left:50%;
            color:var(--x-color-gray);
            transform: translate(-50%, -50%);
        }

        /* items */
        .items {flex:1;}
        .items:focus {
            outline:none;
            --x-listview-item-selected-border: .1em var(--x-color-gray) dotted;
        }
    `,
    template: `
        <div ref="items" x-attr:tabindex="state.tabStop ? 0 : -1" class="items" x-attr:aria-multiselectable="state.multiple ? 'true' : null" x-on:click="click" x-on:dblClick="dblClick" x-on:contextmenu="contextMenu">
            <slot x-on:slotchange="refresh" ></slot>
        </div>

        <x-dropdown class="menu" x-if="state.availableViews.length > 1">
            <x-button x-attr:icon="'x-listview-' + state.view" class="menuitem top right" tooltip="Change view"></x-button>
            <div slot="dropdown">
                <x-menuitem x-for="view in state.availableViews"
                    x-attr:data-view="view"
                    x-class:selected="view == state.view"
                    x-attr:icon="'x-listview-' + view"
                    x-attr:label="view"
                    x-attr:title="view"
                    class="menuitem"
                    x-on:click="changeView"
                ></x-menuitem>
            </div>
        </x-dropdown>
    `,
    state: {
        availableViews: []
    },
    controller({ state, events, host, timer }) {
        const supportedViews = ["list", "details", "icons", "tiles"];
        let selectionAnchor  = null;
        return {
            load() {
                // load
                host.addEventListener("keydown", (event) => {this.keydown({event});});
                host.addEventListener("focusin", (event) => {this.focus();});
                events.on(state, "change:view", "refreshView");
                events.on(state, "change:views", "refreshViews");
                events.on(state, "change:multiple", "multipleChanged");
                // detect changes in light dom
                this.mutationObserver = new MutationObserver((event)=>{
                    this.refresh();
                });
                this.mutationObserver.observe(host, {
                    childList: true,
                    attributes: true,
                    attributeFilter: ["width", "category", "selected"],
                    subtree: true
                });
            },
            async focus() {
                timer.setTimeout(() => {
                    // Give a newly focused list its first enabled item.
                    const items = this.getItems();
                    const first = items.find(item => !this.isDisabled(item));
                    if (first && !items.some(item => item.selected)) {
                        this.setSelected(first, true);
                        first.focus();
                        first.dispatchEvent(new CustomEvent("select", {bubbles: true, detail: this.getEventDetail(first, [first])}));
                    }
                }, 100);
            },
            clear() {
                this.getItems().forEach(item => this.setSelected(item, false));
            },
            select(path) {
                this.getItems().forEach(item => this.setSelected(item, item.path === path && !this.isDisabled(item)));
            },
            getItems() {
                return [...host.querySelectorAll(":scope > x-listview-body > x-listview-item")];
            },
            isDisabled(item) {
                return item.getAttribute("aria-disabled") === "true";
            },
            setSelected(item, selected) {
                // Keep listbox options in sync with the visual selection.
                item.selected = selected;
                if (item.getAttribute("role") === "option") item.setAttribute("aria-selected", String(selected));
            },
            getEventDetail(item, items) {
                // expose generic values alongside the existing path identities
                return {value:item.value, values:items.map(item => item.value), path:item.path, paths:items.map(item => item.path)};
            },
            changeView( { event }) {
                const view = event.currentTarget.dataset.view;
                if (state.availableViews.includes(view)) state.view = view;
            },
            refreshViews() {
                const configuredViews = String(state.views || "").split(",").map(view => view.trim().toLowerCase()).filter(view => supportedViews.includes(view));
                state.availableViews = [...new Set(configuredViews)];
                this.refreshView();
            },

            refreshView() {
                let view = String(state.view || "").trim().toLowerCase();
                if (!supportedViews.includes(view)) view = "list";
                if (state.availableViews.length && !state.availableViews.includes(view)) {
                    view = state.availableViews[0];
                }
                if (state.view !== view) state.view = view;
                this.refresh({scroll:false});
            },
            multipleChanged() {
                if (!state.multiple) {
                    const items = [...host.querySelectorAll(":scope > x-listview-body > x-listview-item")];;
                    const selectedItems = items.filter(item => item.selected);
                    selectedItems.slice(1).forEach(item => this.setSelected(item, false));
                }
            },
            refresh(args = {}) {
                // determine grid template columns for details view
                const columns = host.querySelectorAll(":scope > x-listview-head > x-listview-column");
                const gridTemplateColumns = [...columns]
                    .map(column => column.getAttribute("width")?.trim() || "minmax(0, 1fr)")
                    .join(" ");
                if (gridTemplateColumns) {
                    host.style.setProperty("--x-listview-grid-template-columns", gridTemplateColumns);
                } else {
                    host.style.removeProperty("--x-listview-grid-template-columns");
                }
                // view
                let view = supportedViews.includes(state.view) ? state.view : "list";
                host.style.setProperty("--x-listview-view", "'" + view + "'");

                // category
                const items = [...host.querySelectorAll(":scope > x-listview-body > x-listview-item")];
                let previousCategory = null;
                items.forEach((item, index) => {
                    const category = item.getAttribute("category") ?? item.category ?? "";
                    const categoryVisible = (view === "list" || view === "details") && category !== "" && category !== previousCategory;
                    item.toggleAttribute("data-category-visible", categoryVisible);
                    item.index = index;
                    previousCategory = category;
                });

                // scroll to newest item if needed
                const previousItemCount = this.lastItemCount ?? items.length;
                this.lastItemCount = items.length;
                
                if (!args.scroll && items.length > previousItemCount) {
                    const item = items.at(-1);
                    if (!item || !state.autoScroll || (host.checkVisibility && !host.checkVisibility())) return;
                    if (this.autoScrollTimer) clearTimeout(this.autoScrollTimer);
                    this.autoScrollTimer = setTimeout(() => {
                        item.scrollIntoView({block:"end", behavior:"smooth"});
                        delete this.autoScrollTimer;
                    }, 25);
                }
            },
            async dblClick(args) {
                // Lists that activate on click have already handled this item.
                const item = this.getEventItem(args.event);
                if (item && !state.activateOnClick && !this.isDisabled(item)) {
                    item.dispatchEvent(new CustomEvent("activate", {bubbles: true, detail: this.getEventDetail(item, [item])}));
                }
            },
            async click(args) {
                // click                
                let event = args.event;
                const item = this.getEventItem(event);
                if (item && this.isDisabled(item)) return;
                if (item) {
                    if (state.multiple && event.ctrlKey) {
                        // multiple selection with Ctrl key
                        this.setSelected(item, !item.selected);
                    } else if (state.multiple && event.shiftKey) {
                        // multiple selection with Shift key
                        const items = Array.from(host.querySelectorAll("x-listview-item"));
                        const anchor = items.indexOf(selectionAnchor);
                        const target = items.indexOf(item);
                        if (anchor !== -1) {
                            const start = Math.min(anchor, target);
                            const end = Math.max(anchor, target);
                            items.forEach((item, index) => {
                                this.setSelected(item, !this.isDisabled(item) && (item.selected || index >= start && index <= end));
                            });
                        } else {
                            this.setSelected(item, true);
                        }
                    } else {                        
                        let items = host.querySelectorAll("x-listview-item");
                        items.forEach(target => this.setSelected(target, target === item));
                    }
                    const selectedItems = Array.from(host.querySelectorAll("x-listview-item")).filter(item => item.selected);
                    item.dispatchEvent(new CustomEvent("select", {bubbles: true, detail: this.getEventDetail(item, selectedItems)}));
                    if (state.activateOnClick && item.selected && !item.href) {
                        item.dispatchEvent(new CustomEvent("activate", {bubbles: true, detail: this.getEventDetail(item, selectedItems)}));
                    }
                }
                // set selection anchor
                if (!event.shiftKey || !selectionAnchor) selectionAnchor = item;
                // focus if required
                if (state.tabStop !== false && (!document.activeElement || document.activeElement.localName == "body")) {
                    host.shadowRoot.querySelector('[ref="items"]').focus();
                }
            },
            getEventItem(event) {
                const path = event.composedPath?.() || [];
                const fromPath = path.find(element => element?.localName === "x-listview-item");
                return fromPath || event.target?.closest?.("x-listview-item") || null;
            },
            keydown({event}) {
                // Route list keyboard navigation through the same methods as external controls.
                const offsets = {ArrowUp: -1, ArrowDown: 1, PageUp: -10, PageDown: 10};
                if (Object.hasOwn(offsets, event.key)) this.moveSelection(offsets[event.key], event.shiftKey);
                else if (event.key === "Enter" && !event.altKey) this.activateSelection();
                else return;
                event.preventDefault();
            },
            moveSelection(offset, extend = false) {
                // Move relative to the appropriate end of the current selection.
                if (!Number.isInteger(offset) || offset === 0) return;
                const items = this.getItems().filter(item => !this.isDisabled(item));
                const selected = items.filter(item => item.selected);
                const index = items.indexOf(offset < 0 ? selected[0] : selected.at(-1));
                if (offset < 0 ? index <= 0 : index >= items.length - 1) return;
                const next = items[Math.max(0, Math.min(items.length - 1, index + offset))];
                const selection = extend ? [...selected, next] : [next];
                items.forEach(item => this.setSelected(item, selection.includes(item)));
                const scroll = {block: "nearest", inline: "nearest", behavior: "instant"};
                if (state.tabStop === false) scroll.container = "nearest";
                next.scrollIntoView(scroll);
                next.dispatchEvent(new CustomEvent("select", {bubbles: true, detail: this.getEventDetail(next, selection)}));
            },
            activateSelection() {
                // Match Enter semantics for both native and externally managed keyboard focus.
                const selected = this.getItems().filter(item => item.selected && !this.isDisabled(item));
                const first = selected[0];
                if (!first) return;
                if (first.href) first.activate();
                else first.dispatchEvent(new CustomEvent("activate", {bubbles: true, detail: this.getEventDetail(first, selected)}));
            },
            contextMenu({event}) {
                const item = this.getEventItem(event);
                if (item && !item.selected && !this.isDisabled(item)) {
                    const items = host.querySelectorAll(":scope > x-listview-body > x-listview-item");
                    for(let target of items) {
                        this.setSelected(target, target === item);
                    }
                    const selectedItems = Array.from(host.querySelectorAll("x-listview-item")).filter(item => item.selected);
                    item.dispatchEvent(new CustomEvent("select", {bubbles: true, detail: this.getEventDetail(item, selectedItems)}));
                    host.invalidate();
                }
                const customEvent = new CustomEvent("contextmenuitem", {
                    bubbles: true,
                    composed: true,
                    cancelable: true,
                    detail: {
                        item,
                        path: item?.path,
                        index: item?.index,
                        x: event.clientX,
                        y: event.clientY
                    }
                });
                host.dispatchEvent(customEvent);
                if (customEvent.defaultPrevented) event.preventDefault();
            }
        };
    }
};
