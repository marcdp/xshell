// component
export default {
    contract: {
        description: "Displays pagination controls and emits requested page changes.",
        tags: ["navigation", "pagination"],
        events: {
            change: {
                description: "Raised when the previous or next page is requested.",
                detail: {
                    index: {type:"number"},
                    size: {type:"number"}
                }
            }
        },
        properties: {
            total: {type:"number", default:0, attribute:true, state:true, description:""},
            index: {type:"number", default:0, attribute:true, state:true, description:""},
            size:  {type:"number", default:20, attribute:true, state:true, description:""},
            label: {type:"string", default:"records", attribute:true, state:true, description:""},
            hasMore: {type:"boolean", default:null, state:true, description:"Set to true or false for an unknown total. Leave unset to paginate by total."}
        },
        methods: {},
        examples: [
            {
                name: "basic",
                description: "Display the first page of a 60-row collection in groups of 20.",
                template: `<x-pager total="60" size="20" index="0" label="results"></x-pager>`
            },
            {
                name: "page-change",
                description: "Apply the requested zero-based index to the pager.",
                language: "javascript",
                template: `<x-pager id="results" total="60" size="20"></x-pager>`,
                code: `
                    const pager = document.querySelector("#results");
                    pager.addEventListener("change", ({ detail }) => { pager.index = detail.index; });
                `
            }
        ]
    },
    style: `
        :host {
            display:flex;
            align-items: center;
            gap:.25em;
        }
        span.flex {flex:1;}
        span.total {font-weight:600;}
        
    `,
    template: `
        <span x-if="state.hasMore == null"><span class="total" x-text="state.total"></span> <span x-text="state.label"></span></span>

        <span class="flex"></span>

        <span x-if="state.hasMore == null">{{ state.from }} - {{ state.to }} of <span class="total" x-text="state.total"></span></span>
        <span x-else>Page {{ state.index + 1 }}</span>

        <x-button class="short plain prev" x-on:click="prev" icon="x-keyboard-arrow-left" tooltip="Previous page" x-attr:disabled="state.index <= 0"></x-button>
        <x-button class="short plain next" x-on:click="next" icon="x-keyboard-arrow-right" tooltip="Next page" x-attr:disabled="state.isLastPage"></x-button>
    `,
    state: {
        from: 0, to: 0, isLastPage: true
    },
    controller({ state, events, host }) {
        return {
            load() {
                // Recalculate boundaries when the consumer applies a new page.
                events.on(state, ["change:index", "change:size", "change:total", "change:hasMore"], "updateRange");
                this.updateRange();
            },
            updateRange() {
                // A supplied availability flag takes precedence over known-total boundaries.
                const pageCount = state.size > 0 ? Math.ceil(state.total / state.size) : 0;
                state.isLastPage = state.hasMore == null ? state.index >= pageCount - 1 : !state.hasMore;
                state.from = pageCount ? state.size * state.index + 1 : 0;
                state.to = pageCount ? Math.min(state.total, state.size * (state.index + 1)) : 0;
            },
            prev() {
                if (state.index > 0) host.dispatchEvent(new CustomEvent("change", {detail: {index: state.index - 1, size: state.size}}));
            },
            next() {
                if (!state.isLastPage) host.dispatchEvent(new CustomEvent("change", {detail: {index: state.index + 1, size: state.size}}));
            }
        };
    }
};

