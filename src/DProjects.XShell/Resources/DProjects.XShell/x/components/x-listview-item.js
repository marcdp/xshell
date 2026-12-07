// component
export default {
    contract: {
        description: "Displays one selectable item in an x-listview collection.",
        tags: ["data", "collections", "selection"],
        events: {},
        properties: {
            value:       {type:"any", default:null, attribute:true, state:true, description:"Application-defined value identifying this list item."},
            icon:        {type:"string", default:"x-file", attribute:true, state:true, description:"Item icon."},
            label:       {type:"string", default:"", attribute:true, state:true, description:"Primary item label."},
            description: {type:"string", default:"", attribute:true, state:true, description:"Secondary item description."},
            path:        {type:"string", default:"", attribute:true, state:true, description:"Item path within the list."},
            href:        {type:"string", default:"", attribute:true, state:true, description:"Optional navigation target."},
            target:      {type:"string", default:"", attribute:true, state:true, description:"Optional browser target for navigation."},
            open:        {type:"string", default:"auto", attribute:true, state:true, enum:["auto", "top", "dialog", "stack", "dock", "embed"], description:"XShell navigation presentation."},
            breadcrumb:  {type:"boolean", default:false, attribute:true, state:true, description:"Whether navigation contributes the current breadcrumb."},
            tooltip:     {type:"string", default:"", attribute:true, state:true, description:"Optional tooltip for the item."},
            category:    {type:"string", default:"", attribute:true, state:true, description:"Grouping label used in list and details views."},
            selected:    {type:"boolean", default:false, attribute:true, state:true, description:"Whether the item is selected."},
            index:       {type:"number", default:0, attribute:false, state:true, description:"Zero-based position assigned by the containing list."}
        },
        methods: {
            activate: {
                description: "Activates the item's navigation link when one is configured.",
                returns: {type:"void"}
            }
        },
        slots: {
            "": {description:"Additional details cells, in header-column order after the primary cell."},
            "bottom": {description:"Content to be displayed in the bottom slot of the item."},
            "right": {description:"Content to be displayed in the right slot of the item."}
        },
        examples: [
            {
                name: "with-badge",
                description: "Place a badge in the item's right slot.",
                template: `
                    <x-listview>
                        <x-listview-body>
                            <x-listview-item label="Notes" path="/notes"><x-badge slot="right" value="New"></x-badge></x-listview-item>
                        </x-listview-body>
                    </x-listview>
                `
            }
        ]
    },
    style: `
        :host {
            display: block;
            position: relative;
            min-width: 0;
            box-sizing: border-box;
        }
        :host([hidden]) {display:none!important;}
        
        /* category */
        .category {display: none; box-sizing: border-box; padding-left:.6em; font-weight: 300; color: var(--x-color-text-gray); }

        /* row */
        .row {min-width: 0;box-sizing: border-box;border-radius: var(--x-menuitem-border-radius); user-select: none;}
        .row.selected {outline:var(--x-listview-item-selected-border);}
        .item-anchor {display: block; min-width: 0;box-sizing: border-box;border-radius: inherit;}
        .item-anchor::part(a) {display: flex; min-width: 0; box-sizing: border-box;align-items: center;}
        x-anchor.item-anchor {_display:inline-block; }

        /* primary */
        .primary {display: flex; align-items:center; gap:.3em; min-width:0; width:100%; box-sizing: border-box;  cursor:pointer;}
        .primary x-icon {display: inline-block; transform: translateY(-.15em);}
        .primary .text {display: flex; align-items: baseline; min-width: 0;flex: 1;}
        .primary .label {cursor:pointer; white-space: nowrap;}
        .primary .description {min-width: 0;overflow: hidden;text-overflow: ellipsis;white-space: nowrap; color: var(--x-color-text-x-gray);}
        .primary .description:empty {display:none;}
        :host(.profile-icon) .primary x-icon {
            display:flex;
            width:1.6em;
            font-size:.9em;
            height:1.6em;
            border-radius: 50%;
            transform: translateY(0em);
            justify-content: center;
            padding-bottom:.15em;
            box-sizing: border-box;
            align-items: center;
        }

        /* list */
        @container style(--x-listview-view: 'list') {
            :host {line-height: 1.8em; }
            .row {padding:0 .5em; padding-right:0;}
            x-anchor.item-anchor::part(a) {padding:0em .45em;}
            
            :host([data-category-visible]) .category {display: block;}
            .category:empty {display:none;}
            
            .primary .text {flex-wrap: wrap; padding-right:.5em;}
            .primary .text .description {display:none;}            
            slot[name="bottom"] { display:block; width:100%;}
            slot[name="right"]  { display:block; }
            slot {display:none;}
        }

        /* details */
        @container style(--x-listview-view: 'details') {
            :host {line-height: 1.4em; }
            .row {
                display: grid; grid-template-columns: var(--x-listview-grid-template-columns); border-radius: 0; width:100%; 
                padding-top: .2em;
                padding-bottom: .2em;
                padding-left: .35em;
                padding-right: .35em;
                align-items: start;
            }
            .primary x-icon {transform: translateY(-.05em);}
            x-anchor.item-anchor::part(a), ::slotted(*) {padding: 0em .15em; min-width: 0; box-sizing: border-box;}
            .description::before {content:"("; padding-left:.25em; }
            .description::after {content:")"}
            slot {display:contents;color:var(--x-color-text-gray); _line-height:1.5;}
            :host([data-category-visible]) .category {display: block;}
            .category:empty {display:none;}
        }

        /* icons */
        @container style(--x-listview-view: 'icons') {
            .row {height:6.5em;}
            x-anchor.item-anchor, x-anchor.item-anchor::part(a) {height:100%;}
            .primary {flex-direction:column; justify-content:center; padding:.5em;}
            .primary > x-icon {font-size:2.2em;}
            .primary .text {display:block; flex:0 1 auto; width:100%; text-align:center;}
            .primary .label {display:block; width:110%; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; margin-left:-5%;}
            .primary .description {display:none;}
            slot[name="bottom"] { display:block; width:100%;}
            slot {display:none;}
        }

        /* tiles */
        @container style(--x-listview-view: 'tiles') {
            :host {padding:.12em;}
            .row {height:100%;}
            x-anchor.item-anchor, x-anchor.item-anchor::part(a) {height:100%;}
            .primary {padding:.7em .7em; }
            .primary > x-icon { margin-right:.5em; margin-left:.1em; align-self:start;}
            .primary .text {display:flex; flex-direction:column; align-items:stretch; gap:.05em; }
            .primary .text .label { font-weight:500; }
            .primary .text .description { width:100%; display:block; font-size:var(--x-font-size-small); color: var(--x-color-gray);}
            slot[name="bottom"] { display:block; padding-right:1em;}
            slot[name="right"] { display:block; }
            slot { display:none; }
        }

        /* selection */
        .row.selected {border-radius:.25em!important; background:var(--x-color-background-x-gray);}
        x-anchor.item-anchor::part(a):focus-visible {outline: .1em solid var(--x-color-text); outline-offset: -.2em; border-radius: inherit; border-radius:.25em; }
    `,
    template: `
        <div class="category" x-text="state.category"></div>
        <div class="row" x-class:selected="state.selected" >
            <x-anchor x-if="state.href" data-item-anchor class="item-anchor plain" x-attr:href="state.href" x-attr:target="state.target" x-attr:open="state.open" x-prop:breadcrumb="state.breadcrumb" x-attr:tooltip="state.description || state.tooltip">
                <div class="primary">
                    <x-icon part="icon" x-attr:icon="state.icon || 'x-file'"></x-icon>
                    <span class="text">
                        <span class="label" x-text="state.label"></span>
                        <span class="description" x-text="state.description"></span>
                        <slot name="bottom"></slot>
                    </span>
                    <slot name="right"></slot>
                </div>
            </x-anchor>
            <label x-else data-item-anchor class="item-anchor" x-attr:title="state.tooltip">
                <div class="primary">
                    <x-icon part="icon" x-attr:icon="state.icon || 'x-file'"></x-icon>
                    <span class="text">
                        <span class="label" x-text="state.label"></span>
                        <span class="description" x-text="state.description"></span>
                        <slot name="bottom"></slot>
                    </span>
                    <slot name="right"></slot>
                </div>
            </label>
            <slot></slot>
        </div>
    `,
    state:{
        selected: false,
    },
    controller({ state, host }) {
        return {
            load() {
                // load

            },
            activate() {
                // activate
                if (!state.href) return;
                const anchor = host.shadowRoot?.querySelector("x-anchor");
                anchor?.shadowRoot?.querySelector("a")?.click();
            }            
        };
    }
};
