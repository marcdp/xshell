import {domainLimit, loadDomainItems} from "../utils/domain.js";

export default {
    contract: {
        description: "Searches a domain and returns the selected item.",
        properties: {
            domain: {type: "any", context: true, state: true, description: "Source of selectable values."},
            value: {type: "any", context: true, state: true, description: "Current selected value."}
        },
        methods: {
            search: {
                description: "Searches the current domain after typing pauses, optionally replacing the domain or selected value.",
                parameters: [
                    {name:"options", type:"object", description:"Keyword and optional domain and value."}
                ]
            },
            moveSelection: {
                description: "Moves the highlight to an enabled option.",
                parameters: [
                    {name:"options", type:"object", description:"Direction is 1 for next or -1 for previous."}
                ]
            },
            acceptSelection: {
                description: "Closes the Page with the highlighted domain item as its result."
            },
            cancelSearch: {
                description: "Discards pending results and clears the highlight."
            }
        }
    },
    meta: {
        title: "Choose an option",
        description: "Search and select an item from a domain.",
        classes: ["embed-no-title"]
    },
    style: `
        :scope {}
        x-listview-item {cursor:pointer;}
        x-listview-item[aria-disabled="true"] {opacity:.55; cursor:default;}
    `,
    template: `
        <x-datafield x-if="!state.embedded" type="search" label="Search options" placeholder="Search options" x-model="state.keyword" x-on:change="searchStandalone"></x-datafield>
        <x-loading x-if="state.loading" role="status" aria-label="Loading options"></x-loading>
        <x-notice x-if="state.error" type="error" role="alert" label="Options could not be loaded" x-attr:message="state.error"></x-notice>
        <x-empty x-if="state.searched && !state.error && !state.items.length" icon="x-file" label="No matching options" message="No options match your search." role="status"></x-empty>
        <x-listview ref="options" role="listbox" aria-label="Options" activate-on-click x-attr:id="state.listId" x-prop:tab-stop="!state.embedded"
            x-attr:aria-busy="state.loading ? 'true' : null" x-on:mousedown="preserveFocus" x-on:select="reportHighlight" x-on:activate="acceptItem" view="details">
            <x-listview-body role="presentation">
                <x-listview-item 
                    x-for="(item,index) in state.items" 
                    role="option" 
                    aria-selected="false"
                    x-attr:id="state.listId + '-' + index" 
                    x-attr:path="state.listId + '-' + index" 
                    x-prop:value="item"
                    x-attr:aria-disabled="item.disabled ? 'true' : null" 
                    x-attr:aria-label="item.label"
                    x-attr:label="item.label" 
                    x-attr:icon="item.icon" 
                    x-attr:category="item.category" 
                    x-attr:description="item.description">
                </x-listview-item>
            </x-listview-body>
        </x-listview>
    `,
    state: {
        listId: "",
        embedded: false,
        keyword: "",
        items: [],
        loading: false,
        searched: false,
        error: ""
    },
    controller({state, context, page, loader, queries, postRender}) {
        let revision = 0;
        let timer = null;
        const limit = Number.isSafeInteger(context?.limit) && context.limit >= 0 ? context.limit : domainLimit;
        return {
            mount() {
                // Start standalone presentations immediately. An embedding control supplies its own search.
                state.listId = page.id + "-options";
                state.embedded = context?.deferSearch === true;
                if (!state.embedded) {
                    state.keyword = context?.keyword ?? "";
                    this.search({keyword: state.keyword, immediate: true});
                }
            },
            unmount() {
                this.cancelSearch();
            },
            unload() {
                this.cancelSearch();
            },
            search(options = {}) {
                // Invalidate the previous search immediately, including while the new input is debounced.
                this.cancelSearch();
                if (Object.hasOwn(options, "domain")) state.domain = options.domain;
                if (Object.hasOwn(options, "value")) state.value = options.value;
                const keyword = String(options.keyword ?? "").trim();
                const current = revision;
                state.loading = true;
                postRender("restoreSelection", current);
                const execute = () => {
                    timer = null;
                    return this.fetchOptions(keyword, current);
                };
                if (options.immediate) return execute();
                timer = setTimeout(execute, 200);
            },
            searchStandalone() {
                if (!state.embedded) this.search({keyword: state.keyword});
            },
            cancelSearch() {
                // Suppress stale completions and remove the previous selection from keyboard interaction.
                ++revision;
                clearTimeout(timer);
                timer = null;
                state.loading = false;
                state.searched = false;
                state.error = "";
                state.items = [];
            },
            async fetchOptions(keyword, current) {
                try {
                    const items = await loadDomainItems(state.domain, {loader, queries}, {keyword, limit});
                    if (current !== revision) return;
                    state.items = items;
                } catch (error) {
                    if (current !== revision) return;
                    state.error = error.message || String(error);
                } finally {
                    if (current === revision) {
                        state.loading = false;
                        state.searched = true;
                        postRender("restoreSelection", current);
                    }
                }
            },
            restoreSelection(current) {
                // Select the current value or the first enabled option once the results are rendered.
                if (current !== revision || !page.host) return;
                const list = page.refs.options;
                const selected = state.items.findIndex(item => !item.disabled && Object.is(item.value, state.value));
                const index = selected >= 0 ? selected : state.items.findIndex(item => !item.disabled);
                if (index >= 0) list.select(state.listId + "-" + index);
                else list.clear();
                this.reportHighlight();
            },
            reportHighlight() {
                // Publish the list's current selection as a combobox accessibility reference.
                const id = page.refs.options.querySelector('[aria-selected="true"]')?.id ?? null;
                const selection = state.items.find(item => Object.is(item.value, state.value));
                page.host.dispatchEvent(new CustomEvent("pickerhighlight", {detail: {listId: state.listId, id, selection}}));
            },
            preserveFocus({event}) {
                if (state.embedded) event.preventDefault();
            },
            moveSelection({direction} = {}) {
                if (state.items.length) page.refs.options?.moveSelection(direction < 0 ? -1 : 1);
            },
            acceptSelection() {
                if (state.items.length) page.refs.options?.activateSelection();
            },
            acceptItem({event}) {
                // Ignore activation from rows awaiting removal after a new search.
                const item = event.detail.value;
                if (state.items.includes(item)) return page.close({...item});
            }
        };
    }
};
