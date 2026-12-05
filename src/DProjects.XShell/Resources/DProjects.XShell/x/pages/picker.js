import {domainLimit, loadDomainItems} from "../utils/domain.js";

export default {
    contract: {
        description: "Searches a domain and returns the selected item.",
        properties: {
            domain: {type: "any", context: true, state: true, description: "Source of selectable values."},
            value: {type: "any", context: true, state: true, description: "Current selected value."}
        },
        methods: {
            search: {description: "Searches the current domain, optionally replacing the domain or selected value.",
                parameters: [{name:"options", type:"object", description:"Keyword and optional domain and value."}]},
            moveSelection: {description: "Moves the highlight to an enabled option.",
                parameters: [{name:"options", type:"object", description:"Direction is 1 for next or -1 for previous."}]},
            acceptSelection: {description: "Closes the Page with the highlighted domain item as its result."},
            cancelSearch: {description: "Discards pending results and clears the highlight."}
        }
    },
    meta: {
        title: "Choose an option",
        description: "Search and select an item from a domain.",
        classes: ["embed-hide-header"]
    },
    style: `
        x-listview-item {cursor:pointer;}
        x-listview-item[aria-disabled="true"] {opacity:.55; cursor:default;}
    `,
    template: `
        <x-datafield x-if="!state.embedded" type="search" label="Search options" placeholder="Search options"
            x-model="state.keyword" x-on:change="searchStandalone"></x-datafield>
        <x-loading x-if="state.loading" role="status" aria-label="Loading options"></x-loading>
        <x-notice x-if="state.error" type="error" role="alert" label="Options could not be loaded" x-attr:message="state.error"></x-notice>
        <x-empty x-if="state.searched && !state.error && !state.items.length" label="No matching options" role="status"></x-empty>
        <x-listview role="listbox" aria-label="Options" x-attr:id="state.listId" x-prop:tab-stop="!state.embedded"
            x-attr:aria-busy="state.loading ? 'true' : null" x-on:mousedown="preserveFocus" x-on:activate="chooseActivated">
            <x-listview-body role="presentation">
                <x-listview-item x-for="(item,index) in state.items" role="option" x-attr:id="state.listId + '-' + index"
                    x-attr:data-index="index" x-attr:aria-selected="state.highlight == index ? 'true' : 'false'"
                    x-attr:aria-disabled="item.disabled ? 'true' : null" x-attr:aria-label="item.label"
                    x-attr:label="item.label" x-attr:icon="item.icon" x-attr:category="item.category" x-attr:description="item.description"
                    x-prop:selected="state.highlight == index" x-on:click.stop="choose"></x-listview-item>
            </x-listview-body>
        </x-listview>
    `,
    state: {listId: "", embedded: false, keyword: "", items: [], highlight: -1, loading: false, searched: false, error: ""},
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
                postRender("reportHighlight", current, false);
                const execute = () => {
                    timer = null;
                    return this.fetchOptions(keyword, current);
                };
                if (options.immediate) return execute();
                timer = setTimeout(execute, 140);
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
                state.highlight = -1;
            },
            async fetchOptions(keyword, current) {
                try {
                    const items = await loadDomainItems(state.domain, {loader, queries}, {keyword, limit});
                    if (current !== revision) return;
                    state.items = items;
                    const selected = items.findIndex(item => !item.disabled && Object.is(item.value, state.value));
                    state.highlight = selected >= 0 ? selected : items.findIndex(item => !item.disabled);
                } catch (error) {
                    if (current !== revision) return;
                    state.error = error.message || String(error);
                } finally {
                    if (current === revision) {
                        state.loading = false;
                        state.searched = true;
                        postRender("reportHighlight", current, false);
                    }
                }
            },
            moveSelection({direction} = {}) {
                // Keep the focus in the embedding control and skip disabled options.
                const step = direction < 0 ? -1 : 1;
                const start = state.highlight < 0 && step < 0 ? state.items.length : state.highlight;
                for (let index = start + step; index >= 0 && index < state.items.length; index += step) {
                    if (state.items[index].disabled) continue;
                    state.highlight = index;
                    postRender("reportHighlight", revision, true);
                    return;
                }
            },
            preserveFocus({event}) {
                if (state.embedded) event.preventDefault();
            },
            reportHighlight(current, scroll) {
                // Publish rendered IDs so a combobox can reference real listbox and option elements.
                if (current !== revision || !page.host) return;
                const id = state.highlight < 0 ? null : state.listId + "-" + state.highlight;
                if (scroll && id) page.host.getRootNode().getElementById(id)?.scrollIntoView({block: "nearest", container: "nearest"});
                const selection = state.items.find(item => Object.is(item.value, state.value));
                page.host.dispatchEvent(new CustomEvent("pickerhighlight", {detail: {listId: state.listId, id, selection}}));
            },
            choose({event}) {
                return this.chooseIndex(Number(event.currentTarget.dataset.index));
            },
            chooseActivated({event}) {
                if (!state.embedded) return this.chooseIndex(Number(event.target.dataset.index));
            },
            chooseIndex(index) {
                if (!state.items[index] || state.items[index].disabled) return;
                state.highlight = index;
                return this.acceptSelection();
            },
            acceptSelection() {
                const item = state.items[state.highlight];
                if (item && !item.disabled) return page.close({...item});
            }
        };
    }
};
