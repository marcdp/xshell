import { getRatingMax, getRatingStep, toRatingNumber } from "../utils/rating.js";
import {hasDomainValue, loadDomainItems, resolveDomainItem} from "../utils/domain.js";
import {isDescendantOfElement} from "../utils/dom.js";
import {formatFileSize} from "../utils/format.js";
import {cloneDefaultValue} from "../utils/object.js";
import {isValidUrl, isValidDate, isValidEmail, isValidTel} from "../utils/validation.js";

// utils
let freeId = 0;
const getFreeId = function() {return "id" + freeId++;};
const supportsCustomizableSelect = globalThis.CSS?.supports("appearance", "base-select") && CSS.supports("selector(::picker(select))") && typeof globalThis.HTMLSelectedContentElement === "function";

// component
export default {
    contract: {
        description: "Renders and validates an editable form field.",
        tags: ["forms", "inputs", "validation"],
        events: {
            change: {
                description: "Raised when the field value changes.",
                detail: {
                    oldValue: {type:"any"},
                    newValue: {type:"any"}
                }
            },
            "datafield:change": {
                description: "Raised when the field value changes for form validation.",
                detail: {
                    oldValue: {type:"any"},
                    newValue: {type:"any"}
                }
            }
        },
        properties: {
            label:          {type:"string", default:"", attribute:true, state:true, description:""},
            labelMode:      {type:"string", default:"auto", attribute:true, state:true, description:""},
            labelSecondary: {type:"string", default:"", attribute:true, state:true, description:""},
            labelSuffix:    {type:"string", default:"", attribute:true, state:true, description:""},
            icon:           {type:"string", default:"", attribute:true, state:true, description:""},
            description:    {type:"string", default:"", attribute:true, state:true, description:""},
            message:        {type:"string", default:"", attribute:true, state:true, description:""},
            type:           {type:"string", default:"", attribute:true, state:true, description:""},
            placeholder:    {type:"string", default:"", attribute:true, state:true, description:""},
            disabled:       {type:"boolean", default:false, attribute:true, state:true, description:""},
            readonly:       {type:"boolean", default:false, attribute:true, state:true, description:""},
            min:            {type:"any", default:null, attribute:true, state:true, description:""},
            max:            {type:"any", default:null, attribute:true, state:true, description:""},
            minlength:      {type:"any", default:null, attribute:true, state:true, description:""},
            maxlength:      {type:"any", default:null, attribute:true, state:true, description:""},
            multiple:       {type:"boolean", default:false, attribute:true, state:true, description:""},
            pattern:        {type:"any", default:null, attribute:true, state:true, description:""},
            required:       {type:"boolean", default:false, attribute:true, state:true, description:""},
            step:           {type:"any", default:null, attribute:true, state:true, description:""},
            autofocus:      {type:"boolean", default:false, attribute:true, state:true, description:""},
            autoselect:     {type:"boolean", default:false, attribute:true, state:true, description:""},
            autocomplete:   {type:"any", default:null, attribute:true, state:true, description:""},
            domain:         {type:"any", default:null, attribute:true, state:true, description:"Selectable items from an array, key/value text, a DataSet, or a searchable Query."},
            value:          {type:"any", attribute:true, state:true, description:""},
            accept:         {type:"any", default:null, attribute:true, state:true, description:""},
            lang:           {type:"any", default:null, attribute:true, state:true, description:""},
            spellcheck:     {type:"string", default:"true", attribute:true, state:true, description:""},
            langs:          {type:"array", default:[], attribute:true, state:true, description:""},
            langIndex:      {type:"number", default:0, attribute:true, state:true, description:""},
            errors:         {type:"array", default:[], attribute:true, state:true, description:""},
            validated:      {type:"boolean", default:false, attribute:true, state:true, description:""},
            add:            {type:"boolean", default:false, attribute:true, state:true, description:""},
            default:        {type:"any", default:null, attribute:true, attributeParser:"json", state:true, description:"Value used to initialize the field when value is undefined."},
            itemDefault:    {type:"any", default:null, attribute:true, attributeParser:"json", state:true, description:"Default value used to initialize newly added list items."},
            template:       {type:"string", default:"", attribute:true, state:true, description:"XTemplate used when type is 'x-template'."},
            collapsed:      {type:"boolean", default:false, attribute:true, state:true, description:""},
            collapsible:    {type:"boolean", default:false, attribute:true, state:true, description:""},
        },
        methods: {
            validate: {
                description: "Validates the field and returns its validation errors.",
                parameters: [
                    {name:"detail", type:"boolean", description:"Whether to include the field path in each error."}
                ],
                returns: {
                    description: "The validation errors found for the field.",
                    type: "array"
                }
            },
            focus: {
                description: "Focuses the datafield."
            }
        },
        slots: {
            "": {
                description: "Default slot for the datafield content."
            }
        },
        examples: [
            {
                name: "basic",
                description: "Bind a text input to an initialized state property.",
                state: {name: "Ada"},
                template: `<x-datafield type="text" label="Name" x-model="state.name"></x-datafield>`
            },
            {
                name: "slug",
                description: "Edit a required slug using lowercase ASCII letters and digits separated by single hyphens.",
                state: {name: "api-key-123"},
                template: `<x-datafield type="slug" label="Name" required x-model="state.name"></x-datafield>`
            },
            {
                name: "daterange",
                description: "Edit a date range with YYYY-MM-DD strings and null for unspecified dates.",
                state: {period: {from: "2026-12-01", to: "2026-12-31"}},
                template: `<x-datafield type="daterange" label="Period" x-model="state.period"></x-datafield>`
            },
            {
                name: "validation",
                description: "Constrain a numeric input to a supported range.",
                state: {quantity: 1},
                template: `<x-datafield type="number" label="Quantity" min="1" max="10" required x-model="state.quantity"></x-datafield>`
            },
            {
                name: "select-domain",
                description: "Supply options as value and label objects.",
                state: {status: "draft",options: [{value: "draft",label: "Draft"}, {value: "ready",label: "Ready"}]},
                template: `<x-datafield type="select" label="Status" x-prop:domain="state.options" x-model="state.status"></x-datafield>`
            },
            {
                name: "color-palette",
                description: "Choose a color from a radio domain rendered as swatches.",
                state: {color: "#9333ea", colors: [{value: "#2563eb", label: "Blue"}, {value: "#9333ea", label: "Purple"}]},
                template: `<x-datafield type="radios" class="palette" label="Color" x-prop:domain="state.colors" x-model="state.color"></x-datafield>`
            },
            {
                name: "searchable-picker",
                description: "Search a status domain and commit an option to the model.",
                state: {status: "A"},
                template: `<x-datafield type="picker" label="Status" domain="A=Active|I=Inactive" x-model="state.status"></x-datafield>`
            },
            {
                name: "query-picker",
                description: "Search available icons using a Query domain.",
                state: {icon: "x-folder"},
                template: `<x-datafield type="picker" label="Icon" domain="query:x.icons" x-model="state.icon"></x-datafield>`
            },
            {
                name: "dataset-picker",
                description: "Search a DataSet using the named value and label columns.",
                template: `<x-datafield type="picker" label="Status" domain="dataset:static:A=Active|I=Inactive?select=value+as+label,key+as+value"></x-datafield>`
            },
            {
                name: "file-dropzone",
                description: "Drop files or browse for multiple attachments.",
                state: {files: []},
                template: `<x-datafield type="file" class="dropzone" label="Attachments" multiple x-model="state.files"></x-datafield>`
            }
        ]
    },
    style: `
        :host {display:block; position:relative; -webkit-appearance: none!important;}
        :host input,select,textarea {display:block; width:100%; resize: none;}
        :host input:disabled, select:disabled, textarea:disabled {border-color:transparent;}
        :host textarea {height:10em;}
        ::placeholder {color:var(--x-datafield-color-placeholder); font-style:italic;}        

        .label-container {display:flex;}
        .label-container > div:first-child {flex:1;}
        .label-container.error {}
        .label-container.error ~ .input-body > .input,
        .label-container.error ~ .input-body > :is(.input-dropdown, .native-input) > .input {border-color:var(--x-datafield-error-color)!important; color:var(--x-datafield-error-color);}
        .label-container.error ~ .input-body > .input::placeholder,
        .label-container.error ~ .input-body > .input-dropdown > .input input::placeholder,
        .label-container.error ~ .input-body > .native-input > .input::placeholder {color:var(--x-datafield-error-color); opacity:.5;}
        .label-container.error ~ .input-body > .container div label {color:var(--x-datafield-error-color)}
        .label-container.error ~ .input-body > select.input {color:var(--x-color-text);}

        :host label {display:var(--x-datafield-label-display, none); padding-bottom:.5em; width:100%; font-weight:bold;}
        :host label span.label {font-weight:600; }
        :host label span.required {}
        :host label .icon-collapsible {display:none; }
        :host label .caption x-icon:first-child {vertical-align:text-bottom;}
        :host label .caption span {} 

        :host .label-suffix {font-weight:normal; color:var(--x-datafield-color-placeholder);}
        :host .label-suffix::before { content: '('; }
        :host .label-suffix::after { content: ')'; }

        :host label span.langs {float:right; display:inline-flex; gap:.15em; position:absolute; right:0; top:-.7em;}
        :host label span.langs div {display:flex; gap:.15em}
        :host label span.langs x-button {}
        :host label[label-mode='hidden'] {display:none;}

        :host P.description {font-size:var(--x-font-size-small); margin-top:-.5em; margin-bottom:.5em; padding:0; }
        :host .message {font-size:var(--x-font-size-small); margin-top:.5em; margin-bottom:0; padding:0; }

        .input {
            width:100%; 
            box-sizing:border-box; 
            min-height:2.05em;
            border:none;
            background:var(--x-datafield-background);
            border-radius: var(--x-datafield-border-radius);
            border: var(--x-datafield-border); 
            padding: var(--x-datafield-padding);
            padding-left: var(--x-datafield-padding-left);
            font-family: var(--x-datafield-font-family);
            font-size: var(--x-datafield-font-size);
            line-height:var(--x-datafield-line-height);
            outline:none;
        }
        .input:focus {border-color:var(--x-datafield-border-focus);}
        .input:focus-within {border-color:var(--x-datafield-border-focus);}
        .input.code {padding:0;}

        .input.daterange {
            display:grid; grid-template-columns:minmax(0, 1fr) auto minmax(0, 1fr); align-items:center;
            gap:var(--x-datafield-padding); padding-inline:var(--x-datafield-padding); color:var(--x-datafield-color-placeholder);
        }
        .daterange input {
            min-width:0; box-sizing:border-box; border:0; padding:0; background:transparent;
            font:inherit; border-radius:var(--x-datafield-border-radius);
        }
        .daterange input:focus-visible {outline:1px solid var(--x-datafield-border-focus);}
        
        /* password visibility */
        .native-input {display:contents;}
        :host(.revealable) .native-input:has(.password-toggle) {display:block; position:relative;}
        :host(.revealable) .native-input:focus-within:has(.password-toggle) > .input {border-color:var(--x-datafield-border-focus);}
        :host(.revealable) .native-input > .input:has(+ .password-toggle) {padding-right:2.5em;}
        :host(.revealable) .native-input > .input:has(+ .password-toggle)::-ms-reveal {display:none;}
        :host(.revealable) .password-toggle {display:grid;}
        .password-toggle {
            position:absolute; inset:0 .15em 0 auto; width:2.25em; display:none; place-items:center;
            border:0; border-radius:var(--x-datafield-border-radius); padding:0; background:none;
            font-size:var(--x-datafield-font-size); color:var(--x-datafield-color-placeholder); cursor:pointer;
        }
        .password-toggle[aria-pressed='true'] {color:var(--x-color-primary);}
        .password-toggle:focus-visible {outline:2px solid var(--x-color-primary); outline-offset:-2px;}
        .password-toggle:disabled {opacity:.5; cursor:default;}

        /* select */
        select.input {
            padding-top:calc(var(--x-datafield-padding) - .1em);
            padding-bottom:calc(var(--x-datafield-padding) + .1em);
            padding-right:var(--x-datafield-padding-left);
        }
        select.input[multiple] {
            padding-left: var(--x-datafield-padding);
        }

        /* customizable select */
        @supports (appearance: base-select) {
            :host(.rich-options) select.input {
                padding-top: var(--x-datafield-padding);
                padding-bottom: var(--x-datafield-padding);
                
            }
            :host(.rich-options) select.input:has(> button), :host(.rich-options) select.input:has(> button)::picker(select) {
                appearance:base-select;
            }
            :host(.rich-options) select.input:has(> button) {
                display:flex; align-items:center;
            }
            :host(.rich-options) select.input:has(> button)::picker(select) {
                background:var(--x-datafield-background); color:var(--x-datafield-color);
                border:var(--x-datafield-border); border-radius:var(--x-datafield-border-radius);
            }
            :host(.rich-options) select.input:has(> button) option, :host(.rich-options) select.input selectedcontent {
                display:flex; 
                align-items:flex-start; 
                gap:var(--x-datafield-padding);                
            }
            :host(.rich-options) select.input .select-option-description {
                display:block; font-size:var(--x-font-size-small);
                color:var(--x-select-option-description-color, var(--x-datafield-color-placeholder));
            }
            :host(.rich-options) select.input selectedcontent x-icon {                
                transform:translateY(-.1em);
            }
            :host(.rich-options) select.input selectedcontent {min-width:0; white-space:nowrap;}
            :host(.rich-options) select.input selectedcontent .select-option-text {
                display:flex; min-width:0; gap:var(--x-datafield-padding);
            }
            :host(.rich-options) select.input selectedcontent .select-option-label {flex-shrink:0;}
            :host(.rich-options) select.input selectedcontent .select-option-description {display:flex; min-width:0; font-size:inherit;}
            :host(.rich-options) select.input selectedcontent .select-option-description > span {overflow:hidden; text-overflow:ellipsis;}
            :host(.rich-options) select.input selectedcontent .select-option-description::before {content:"(";}
            :host(.rich-options) select.input selectedcontent .select-option-description::after {content:")";}
            :host(.rich-options) select.input:has(> button) option {
                padding:var(--x-datafield-padding); background:transparent;
            }
            :host(.rich-options) select.input:has(> button) option::checkmark {
                visibility:hidden;
            }
            :host(.rich-options) select.input:open:has(> button):not([data-keyboard]) option:enabled:hover,
            :host(.rich-options) select.input:open:has(> button):is([data-keyboard], :not(:has(option:enabled:hover))) option:enabled:focus {
                background:SelectedItem; color:SelectedItemText;
                --x-select-option-description-color:SelectedItemText;
                outline:none;
            }
        }

        /* object */
        .input.object {padding-right:var(--x-datafield-padding-left);}
        
        /* file */
        :host > .input-body > input[type='file'], .native-input > input[type='file'] { padding:.35em; }
        :host .input.file {padding:.22em; padding-left:.35em; min-height:2.1em; box-sizing:border-box;}
        :host .input.file input:focus {border:none; outline:none;}
        :host .input.file ul {margin:0; padding:0;}
        :host .input.file ul li {margin:0; padding:0; list-style:none;}
        :host .input.file x-icon {vertical-align:text-bottom; display:inline-block; margin-top:-.1em;}
        :host .input.file .error {color:var(--x-datafield-error-color);}

        .file-picker {display:contents;}
        .file-prompt {display:none;}
        :host(.dropzone) .input.file {border:none; background:none; padding:0;}
        :host(.dropzone) .file-picker {
            display:block; position:relative; text-align:center;
            border:var(--x-datafield-border); border-style:dashed; border-radius:var(--x-datafield-border-radius);
            padding:var(--x-datafield-padding-left); color:var(--x-datafield-color); background:var(--x-datafield-background);
        }
        :host(.dropzone) .file-picker:not(:first-child) {margin-top:var(--x-datafield-padding);}
        :host(.dropzone) .file-prompt {display:grid; justify-items:center; gap:var(--x-datafield-padding); pointer-events:none;}
        :host(.dropzone) .file-prompt strong {color:var(--x-color-primary);}
        :host(.dropzone) .file-picker input {position:absolute; inset:0; height:100%; margin:0; opacity:0; cursor:pointer;}
        :host(.dropzone) .file-picker input[aria-disabled='true'] {cursor:wait;}
        :host(.dropzone) .file-picker:has(input:disabled) {opacity:.6;}
        :host(.dropzone) .file-picker input:disabled {pointer-events:none;}
        :host(.dropzone) .file-picker:has(input:focus-visible) {outline:2px solid var(--x-color-primary); outline-offset:2px;}
        :host(.dropzone) .file-picker.drag-over {
            border-color:var(--x-color-primary);
            background:color-mix(in srgb, var(--x-color-primary) 12%, var(--x-datafield-background));
        }
        .file-rejection {display:none;}
        :host(.dropzone) .file-rejection {display:block; font-size:var(--x-font-size-small);}

        /* radios */
        :host .input.radios div {}
        :host .input.radios x-icon {margin-right:.25em;}
        :host .input.radios label {cursor:pointer;}
        :host .input.radios .description {display:block; font-size:var(--x-font-size-small); color:var(--x-color-text-xx-gray); margin:0; margin-top:-.25em;}

        /* x-rating */
        :host x-rating.input {padding-left:var(--x-datafield-padding); line-height:unset;}

        ::slotted(p) {
            color:var(--x-color-text)!important; 
            margin:0;
            --x-icon-vertical-align:sub;
        }        

        input[type='range'] {
            padding:.35em;            
        }
        input[type='color'] {
            min-height:2.3em;
            padding-left:var(--x-datafield-padding);
        }
        input, textarea, select {
            color:var(--x-datafield-color);
        }
        select .placeholder {
            color:var(--x-datafield-color-placeholder);
        }
        :host > .input-body > input:is([type='checkbox'], [type='radio']),
        .native-input > input:is([type='checkbox'], [type='radio']) {
            width:unset;
            height:1.8em;            
        }

        :host .i18n {padding:0; display:flex;}
        :host .i18n div {display:flex;flex:1; align-items:center; position:relative;}
        :host .i18n div input {flex:1; border:none; padding-right:1.5em;}
        :host .i18n div + div input {border-left:var(--x-datafield-border); border-radius:0 1em 1em 0;}
        :host .i18n textarea {border-radius:1em; padding-right:1.5em; border:none;}
        :host .i18n div + div textarea { border-left: var(--x-datafield-border); border-radius: 0px 1em 1em 0px;}
        :host .i18n textarea + span.lang {top:0.65em;}
        :host .i18n div span.lang {position:absolute; right:.5em; text-transform:uppercase; font-size:var(--x-font-size-x-small); color:var(--x-datafield-color-placeholder);}

        :host(.vertical) .i18n {flex-direction:column;}
        :host(.vertical) .i18n .input {border: none; border-top:var(--x-datafield-border); border-radius:0; background:none;}
        :host(.vertical) .i18n div:first-child .input {border-top:none;}
        
        :host .container {padding:.25em; padding-top:.3em; padding-bottom:.3em; }
        :host .container div {display:flex; align-items:start; }
        :host .container div input {margin-right:.5em; width:1em;}
        :host .container div label {display:block; flex:1; color:var(--x-datafield-color); font-weight:normal; font-size:var(--x-datafield-font-size); padding-bottom:0;}

        /* checkbox switch */
        :host(.switch) .checkbox input {
            appearance:none; position:relative; flex:none; width:2.25em; height:1.25em;
            border:0; border-radius:1em; background:var(--x-color-text-gray);
            transition:background-color var(--x-transition-duration); cursor:pointer;
        }
        :host(.switch) .checkbox input::before {
            content:""; position:absolute; top:.125em; left:.125em; width:1em; height:1em;
            border-radius:50%; background:var(--x-color-text-inverse); transition:transform var(--x-transition-duration);
        }
        :host(.switch) .checkbox input:checked {background:var(--x-color-primary);}
        :host(.switch) .checkbox input:checked::before {transform:translateX(1em);}
        :host(.switch) .checkbox input:enabled:hover {box-shadow:0 0 0 2px color-mix(in srgb, var(--x-color-primary) 30%, transparent);}
        :host(.switch) .checkbox input:focus-visible {outline:2px solid var(--x-color-primary); outline-offset:2px;}
        :host(.switch) .checkbox input:disabled {opacity:.5; cursor:default;}

        :host .object > input {width:unset;}
        :host .object ::slotted(x-datafields:last-child) {margin-bottom:.5em; }

        x-dropdown {width:100%;}
        x-dropdown .picker-icon {transform: translateY(-.05em); margin-top:-.1em;}
        .picker {display:flex; align-items:center; gap:.35em; color:var(--x-datafield-color);}
        .picker input {flex:1; min-width:0; border:0; outline:0; background:transparent; color:inherit; font:inherit; padding:0;}
        .picker input::-webkit-search-cancel-button {display:none;}
        .picker button {display:grid; place-items:center; border:0; background:transparent; color:inherit; cursor:pointer; padding:0;}
        
        :host .list {}
        :host .list[data-list-length="0"] .list-buttons:first-child {display:none;}
        :host .list[data-list-length="0"] .list-body {display:none;}
        :host .list .list-body {display:flex; flex-direction:column; margin-top:.4em;}
        :host .list .list-body ::slotted(x-datafields) {}
        :host .list .list-body[empty] {padding:.05em; }
        :host .list .list-buttons {display:flex; justify-content:flex-end;}
        :host .list .list-buttons:first-child {position:absolute; right:var(--x-datafield-padding); margin-right:.1em;}

        :host .richtext {padding:0;}

        :host .template {padding:0; border:none; background:none;}

        :host .search {position:relative}
        :host .search x-icon {position:absolute; left:.5em; top:.25em; color:var(--x-datafield-color-placeholder); }
        :host .search:focus-within x-icon {color:var(--x-color-text);}
        :host .search input {padding-left:2em; }

        
        
        /* menuitem */
        :host(.menuitem) {display:flex; flex-wrap:wrap; align-items:flex-start; gap:0em; --x-datafield-label-display:block; padding-right:0}
        :host(.menuitem) > .label-container {flex-direction:column;}
        :host(.menuitem) > .label-container:has(label:not([label-mode='hidden'])) {width:6em; flex-shrink:0; margin-left:.6em;}
        :host(.menuitem) > .label-container label {padding:.4em 0 0; margin:0; box-sizing:border-box;}
        :host(.menuitem) > .label-container label span {font-weight:normal;}
        :host(.menuitem) > .label-container label span.label::after {content:":";}
        :host(.menuitem) > .input-body,
        :host(.menuitem) > .input-body > :is(.input, .native-input),
        :host(.menuitem) > .input-body > .native-input > .input {flex:1; min-width:0;}
        :host(.menuitem) > .input-body > .input-dropdown {flex:1; width:auto; min-width:0;}
        :host(.menuitem) .error:is(.error-label, .error-inline) {flex-wrap:wrap; overflow-wrap:anywhere;}
        :host(.menuitem) .error-label {width:100%;}
        :host(.menuitem) > .error-inline {flex-basis:100%;}
        :host(.menuitem) SELECT {padding-left:0.25em;}

        /* segmented */
        :host(.segmented) .container {display:flex; flex-wrap:wrap; gap:.2em; padding:0; border:none; background:none;}
        :host(.segmented) .container > div {position:relative; }
        :host(.segmented) .container input[type="radio"] {position:absolute; opacity:0; width:100%; height:100%; margin:0; cursor:pointer;}
        :host(.segmented) .container input[type="checkbox"] {position:absolute; opacity:0; width:100%; height:100%; margin:0; cursor:pointer;}
        :host(.segmented) .container div label {display:block; text-align:center; padding:.275em .7em; border:var(--x-datafield-border); border-radius:var(--x-datafield-border-radius); cursor:pointer; line-height: var(--x-datafield-line-height); white-space: nowrap;}
        :host(.segmented) .container input + label {background:var(--x-datafield-background); }
        :host(.segmented) .container input:checked + label {background:var(--x-color-primary); color:var(--x-color-on-primary); border-color:var(--x-color-primary);}
        :host(.segmented) .container input:focus-visible + label {outline:2px solid var(--x-color-primary); outline-offset:2px;}
        :host(.segmented) .container input:disabled + label {opacity:.5; cursor:default;}

        /* palette */
        :host(.palette) .input.radios {display:flex; flex-wrap:wrap; gap:.5em; padding:0.75em;}
        :host(.palette.no-padding) .input.radios {padding:0;}
        :host(.palette) .radios > div {position:relative;}
        :host(.palette) .radios input {position:absolute; inset:0; opacity:0; width:100%; height:100%; margin:0; cursor:pointer;}
        :host(.palette) .radios label {
            display:grid; place-items:center; box-sizing:border-box; width:2em; height:2em;
            border:1px solid var(--x-datafield-color-placeholder); border-radius:50%;
            background-color:var(--swatch-color, var(--x-datafield-background));
        }
        :host(.palette) .radios label > span {position:absolute; width:1px; height:1px; overflow:hidden; clip-path:inset(50%);}
        :host(.palette) .radios x-icon {display:none;}
        :host(.palette) .radios input:enabled:hover:not(:focus-visible) ~ label {outline:1px solid var(--x-datafield-border-focus); outline-offset:1px;}
        :host(.palette) .radios input:focus-visible ~ label {outline:2px solid var(--x-color-primary); outline-offset:2px;}
        :host(.palette) .radios input:disabled {pointer-events:none;}
        :host(.palette) .radios input:disabled ~ label {opacity:.5; cursor:default;}
        :host(.palette) .radios input:checked ~ label::before {
            content:""; grid-area:1 / 1; width:1.15em; height:1.15em; border-radius:50%; background:var(--x-color-black);
        }
        :host(.palette) .radios input:checked ~ label::after {
            content:""; grid-area:1 / 1; width:.28em; height:.5em; margin-top:-.1em; transform:rotate(45deg);
            border:solid var(--x-color-white); border-width:0 .13em .13em 0;
        }

        /* other */
        :host(.no-padding) {--x-datafield-padding-left: var(--x-datafield-padding);}
        :host(.no-border) {--x-datafield-padding:0; }
        :host(.no-border) .input {border:none; background:none;}

        /* error */
        :host {
            container-name: datafield;
        }
        div.error.error-inline {display: block; font-size:var(--x-font-size-small); color:var(--x-datafield-error-color); display:flex; padding-top:.25em;}
        div.error.error-inline x-icon {vertical-align:text-bottom;}
        div.error.error-label {display:none;}
        @container datafield style(--x-datafield-error-display: label) {
            div.error.error-label {display: block; font-size:var(--x-font-size-small); color:var(--x-datafield-error-color); display:flex; padding-bottom:.25em; align-self:end;}
            div.error.error-label x-icon {vertical-align:text-bottom}       
            div.error.error-inline {display: none;}
        }
        @container datafield style(--x-datafield-error-display: none) {
            div.error.error-inline, div.error.error-label {display:none;}
        }


        /* Collapse the input row without shrinking the control inside it. */
        .input-body {display:contents;}
        .input-body[collapsed]:not([collapsible]) {display:none;}
        .input-body[collapsible] {
            display:grid;
            align-items:start;
            grid-template-columns:minmax(0, 1fr);
            grid-template-rows:minmax(0, 1fr);
            overflow:hidden;
            transition:grid-template-rows var(--x-transition-duration) ease;
        }
        .input-body[collapsible][collapsed] {grid-template-rows:minmax(0, 0fr);}

        /* Clip the list's absolutely positioned toolbar with the input row. */
        .input-body[collapsible]:has(> .list) {position:relative;}

        /* Let dropdowns and other floating content overflow after expansion. */
        @supports (transition-behavior: allow-discrete) {
            .input-body[collapsible]:not([collapsed]) {
                overflow:visible;
                transition:grid-template-rows var(--x-transition-duration) ease, overflow var(--x-transition-duration) step-end allow-discrete;
            }
        }

        /* collapsible icon */
        label.collapsible span.caption {cursor:pointer;}
        label.collapsible .icon-collapsible {
            display:inline-block;
            transition:transform var(--x-transition-duration) ease;
            margin-bottom:-.25em;
            margin-left:-.35em;
        }
        label.collapsible.collapsed .icon-collapsible {transform:rotate(-90deg); }

        /* reduced motion */
        @media (prefers-reduced-motion: reduce) {
            .input-body[collapsible],
            .input-body[collapsible]:not([collapsed]),
            label.collapsible .icon-collapsible {transition:none;}
            :host(.switch) .checkbox input,
            :host(.switch) .checkbox input::before {transition:none;}
        }                
    `,
    template: `
        <div class="label-container" x-class:error="state.errors.length" >
            <div>
                <label x-if="state.label" x-attr:for="state.inputId" x-attr:label-mode="state.labelMode" x-class:collapsed="state.collapsed" x-class:collapsible="state.collapsible">
                    <span class="caption" x-on:click="toggleCollapse">
                        <x-icon class="icon" x-if="state.icon" x-attr:icon="state.icon"></x-icon>
                        <span class="label" x-if="state.label" x-text="state.label"></span>
                        <span class="required" x-if="state.required">*</span>
                        <span class="label-suffix" x-if="state.labelSuffix" x-text="state.labelSuffix"></span>
                        <x-icon class="icon-collapsible" icon="x-keyboard-arrow-down"></x-icon>
                    </span>
                    
                    <span class="langs" x-if="state.isI18n" >
                        <div x-if="state.type!='text_i18n' && state.type!='textarea_i18n'">
                            <x-button 
                                    slot="toolbar" 
                                    x-for="(lang,index) in state.langs"
                                    x-attr:label="lang"
                                    x-on:click="langChanged"
                                    x-attr:title="state.langLabels[lang]"
                                    x-attr:data-lang="lang"
                                    x-class:plain="true"
                                    x-class:selected="state.langIndex == index"
                                    x-class:empty="state.emptyTranslations[lang]"
                                    >
                            </x-button>
                        </div>
                        <x-button class="add plain" x-on:click="langAdd" icon="x-add" title="Add translation"></x-button>
                    </span>
                </label>
                <p x-if="state.description" class="description" x-text="state.description"></p>
            </div>
            <div x-if="state.errors.length" class="error error-label">
                <span x-for="error in state.errors">
                    <x-icon icon="x-error"></x-icon>
                    <span x-text="error.message"></span>
                </span>
            </div>
        </div>

        <div class="input-body" x-attr:collapsible="state.collapsible" x-attr:collapsed="state.collapsed" x-attr:inert="state.collapsed">

            <div x-if="state.type==''" class="input slot">
                <slot>&nbsp;</slot>
            </div>
            

            <select x-elseif="state.type=='select'" 
                class="input" 
                x-model="state.value" 
                x-attr:id="state.inputId"
                x-attr:multiple="state.multiple"
                x-attr:disabled="state.disabled"
                x-on:keydown="updateSelectInputMode"
                x-on:pointerdown="updateSelectInputMode"
                x-on:pointermove="updateSelectInputMode"
                >
                <button x-if="state.isSelectCustomizable && !state.multiple" type="button"><selectedcontent></selectedcontent></button>
                <option x-if="!state.multiple" x-text="state.placeholder" class="placeholder" value=""></option>
                <option x-for="option in state.domainNormalized" x-attr:value="option.value | stringify" x-attr:disabled="state.disabled || option.disabled" x-attr:selected="state.selectedOptions[option.value]">
                    <x-icon x-if="state.isSelectCustomizable && !state.multiple && option.icon" x-attr:icon="option.icon" aria-hidden="true"></x-icon>
                    <span x-if="state.isSelectCustomizable && !state.multiple && option.description" class="select-option-text">
                        <span class="select-option-label" x-text="option.label"></span>
                        <span class="select-option-description"><span x-text="option.description"></span></span>
                    </span>{{ state.isSelectCustomizable && !state.multiple && option.description ? '' : option.label }}
                </option>
            </select>

            <div x-elseif="state.type=='radios'" class="input container radios">
                <div x-for="(option,index) in state.domainNormalized" x-attr:title="state.isPalette ? option.label : null">
                    <input type="radio" x-attr:value="option.value | stringify" name="radio" x-attr:id="'radio' + index" x-model="state.value"
                        x-attr:disabled="state.disabled || option.disabled || (state.isPalette && state.readonly)"/>
                    <x-icon x-if="option.icon" x-attr:icon="option.icon"></x-icon>
                    <label x-attr:for="'radio' + index" x-style:--swatch-color="state.isPalette ? option.swatchColor : null">
                        <span x-text="option.label" class="label"></span>
                        <span x-if="option.description" x-text="option.description" class="description"></span>
                    </label>                
                </div>
            </div>

            <div x-elseif="state.type=='checkbox'" class="input container checkbox">
                <div>
                    <input type="checkbox" x-attr:value="state.value" name="checkbox" id="checkbox" x-model="state.value"
                        x-attr:disabled="state.readonly || state.disabled" x-attr:role="state.isSwitch ? 'switch' : null"
                        x-attr:aria-label="state.isSwitch && !state.labelSecondary ? (state.label || 'Switch') : null" />
                    <label x-text="state.labelSecondary" for="checkbox"></label>
                </div>
            </div>

            <div x-elseif="state.type=='checkboxes'" class="input container">
                <div x-for="(option,index) in state.domainNormalized">
                    <input type="checkbox" x-attr:value="option.value | stringify" x-attr:id="'radio' + index" name="checkbox" x-attr:checked="state.selectedOptions[option.value]" x-on:change="checkboxChanged" x-attr:disabled="state.disabled || option.disabled"/>
                    <label x-text="option.label" x-attr:for="'radio' + index"></label>
                </div>
            </div>

            <textarea x-elseif="state.type=='textarea'" 
                class="input" 
                x-model="state.value"
                x-attr:id="state.inputId"
                x-attr:lang="state.lang" 
                x-attr:spellcheck="state.spellcheck"
                x-attr:placeholder="state.placeholder" 
                x-attr:minlength="state.minlength"
                x-attr:maxlength="state.maxlength"
                x-attr:disabled="state.disabled" 
                x-attr:readonly="state.readonly" 
            ></textarea>

            <x-dropdown x-elseif="state.type=='picker'" class="input-dropdown" x-prop:expanded="state.pickerKeyword != null" x-on:focusout="closePicker">
                <div class="input picker">
                    <x-icon x-if="state.pickerItem && state.pickerItem.icon" x-attr:icon="state.pickerItem.icon" aria-hidden="true" class="picker-icon"></x-icon>
                    <input type="search" role="combobox" aria-autocomplete="list" aria-haspopup="listbox" autocomplete="off"
                        x-attr:id="state.inputId" x-attr:aria-label="state.label || 'Choose an option'"
                        x-attr:aria-expanded="state.pickerKeyword != null ? 'true' : 'false'"
                        x-attr:aria-controls="state.pickerKeyword != null ? state.pickerListId : null"
                        x-attr:aria-activedescendant="state.pickerActiveId"
                        x-attr:aria-required="state.required ? 'true' : null" x-attr:aria-invalid="state.errors.length ? 'true' : null"
                        x-attr:placeholder="state.placeholder" x-attr:disabled="state.disabled" x-attr:readonly="state.readonly" x-attr:autofocus="state.autofocus"
                        x-prop:value="state.pickerKeyword ?? (state.pickerItem ? state.pickerItem.label : state.value ?? '')"
                        x-on:focus="pickerInput" x-on:input.stop="pickerInput" x-on:keydown="pickerKeydown"
                        x-on:compositionstart="pickerInput" x-on:compositionend="pickerInput" />
                    <button x-if="state.hasSelection && !state.required && !state.disabled && !state.readonly" type="button" tabindex="-1"
                        aria-label="Clear selection" data-clear x-on:mousedown.prevent="pickerButton" x-on:click="pickerButton">
                        <x-icon icon="x-close" aria-hidden="true"></x-icon>
                    </button>
                    <button x-if="!state.disabled && !state.readonly" type="button" tabindex="-1"
                        aria-label="Show options" x-on:mousedown.prevent="pickerButton" x-on:click="pickerButton">
                        <x-icon icon="x-keyboard-arrow-down" aria-hidden="true"></x-icon>
                    </button>
                </div>
                <x-page x-if="state.pickerStarted" slot="dropdown" src="x:/pages/picker.js" layout="embed" x-prop:context="state.pickerContext" x-on:load="searchPicker" x-on:pickerhighlight="pickerHighlight" x-on:close.stop="commitPicker"></x-page>
            </x-dropdown>

            <div x-elseif="state.type=='text_i18n'" class="input i18n">
                <div x-for="(lang,index) in state.langs">
                    <input 
                        type="text" 
                        class="input"
                        x-prop:value="state.localizedValues[lang]"
                        x-on:change="text_i18nChanged"
                        x-attr:id="state.inputId + (index == 0 ? '' : index)"
                        x-attr:lang="lang" 
                        x-attr:placeholder="(index == 0 ? state.placeholder : '')" 
                        x-attr:minlength="state.minlength"
                        x-attr:maxlength="state.maxlength"
                        x-attr:pattern="state.pattern"
                        x-attr:disabled="state.disabled" 
                        x-attr:readonly="state.readonly" 
                        x-attr:spellcheck="state.spellcheck"
                    />
                    <span class="lang" x-text="lang" x-attr:title="state.langLabels[lang]"></span>
                </div>
            </div>

            <div x-elseif="state.type=='textarea_i18n'" class="input i18n">
                <div x-for="(lang,index) in state.langs">
                    <textarea 
                        class="input" 
                        x-prop:value="state.localizedValues[lang]"
                        x-on:change="text_i18nChanged"
                        x-attr:id="state.inputId + (index == 0 ? '' : index)"
                        x-attr:lang="lang" 
                        x-attr:placeholder="(index == 0 ? state.placeholder : '')" 
                        x-attr:minlength="state.minlength"
                        x-attr:maxlength="state.maxlength"
                        x-attr:disabled="state.disabled" 
                        x-attr:readonly="state.readonly" 
                        x-attr:spellcheck="state.spellcheck"
                    ></textarea>
                    <span class="lang" x-text="lang" x-attr:title="state.langLabels[lang]"></span>
                </div>
            </div>
            
            <div x-elseif="state.type=='file'" class="input file">
                <div x-if="state.files.length">
                    <ul x-for="file in state.files" x-key="id">
                        <li>
                            <x-anchor x-if="file.url" class="plain" x-attr:href="file.url" target="_blank"><x-icon icon="x-file"></x-icon>{{ file.name }}</x-anchor>
                            <span x-else><x-icon icon="x-file"></x-icon>{{ file.name }}</span>
                            <span x-if="file.size"> ({{ file.sizeFormatted }})</span>
                            <x-button x-on:click="fileRemove" x-attr:data-file="file.id" x-attr:disabled="state.disabled || state.readonly" icon="x-close" class="anchor"></x-button>
                        </li>                    
                    </ul>
                </div>            
                <div x-if="state.filesTemp.length">
                    <ul x-for="file in state.filesTemp" x-key="id">
                        <li x-if="file.error" class="error">
                            <x-icon icon="x-file"></x-icon> {{ file.name }}
                            ({{ file.error }})
                            <x-button x-on:click="fileRemove" x-attr:data-file="file.id" x-attr:disabled="state.disabled || state.readonly" icon="x-close" class="anchor"></x-button>
                        </li>
                        <li x-else>
                            <x-anchor class="plain" x-attr:href="file.url" target="_blank"><x-spinner></x-spinner><x-icon icon="x-file"></x-icon> {{ file.name }}</x-anchor>
                            <span x-if="file.size">/ {{ file.sizeFormatted }}</span>
                            <span x-if="file.percent">/ {{ file.percent | number(1) }} %</span>                        
                            <x-button x-on:click="fileRemove" x-attr:data-file="file.id" x-attr:disabled="state.disabled || state.readonly" icon="x-close" class="anchor"></x-button>
                        </li>                    
                    </ul>
                </div>            
                <div class="file-picker" x-if="state.multiple || !state.value" x-class:drag-over="state.fileDragOver && !state.disabled && !state.readonly"
                    x-on:dragenter="fileDragOver" x-on:dragover="fileDragOver" x-on:dragleave="fileDragEnd" x-on:dragend="fileDragEnd" x-on:drop="fileDrop">
                    <div class="file-prompt" aria-hidden="true"><x-icon icon="x-arrow-up"></x-icon><span>Drop files here or <strong>browse</strong></span></div>
                    <input type="file" x-on:click="fileBrowse" x-on:change="fileChanged" x-attr:id="state.inputId" x-attr:disabled="state.disabled || state.readonly"
                        x-attr:aria-disabled="state.fileUploading ? 'true' : null"
                        x-attr:multiple="state.multiple" x-attr:required="state.required" x-attr:accept="state.accept" />
                </div>
                <div class="error file-rejection" role="status" x-text="state.fileRejection"></div>
            </div>

            <div x-elseif="state.type=='richtext'" class="input richtext">
                <x-richtext
                    x-model="state.value" 
                    x-attr:id="state.inputId"
                    x-attr:lang="state.langs[state.langIndex]" 
                    x-attr:disabled="state.disabled" 
                    x-attr:readonly="state.readonly"
                    x-attr:spellcheck="state.spellcheck"
                ></x-richtext>
            </div>

            <div x-elseif="state.type=='richtext_i18n'" class="input richtext">
                <x-richtext
                    x-prop:value="state.localizedValues[state.langs[state.langIndex]]"
                    x-on:change="text_i18nChanged"
                    x-attr:id="state.inputId"
                    x-attr:lang="state.langs[state.langIndex]" 
                    x-attr:disabled="state.disabled" 
                    x-attr:readonly="state.readonly"
                    x-attr:spellcheck="state.spellcheck"
                ></x-richtext>            
            </div>

            <div x-elseif="state.type=='javascript'" class="input code">
                <x-code-editor x-model="state.value" mode="javascript"></x-code-editor>
            </div>
            <div x-elseif="state.type=='css'" class="input code">
                <x-code-editor x-model="state.value" mode="css"></x-code-editor>
            </div>
            <div x-elseif="state.type=='html'" class="input code">
                <x-code-editor x-model="state.value" mode="html"></x-code-editor>
            </div>
            <div x-elseif="state.type=='xml'" class="input code">
                <x-code-editor x-model="state.value" mode="xml"></x-code-editor>
            </div>
            <div x-elseif="state.type=='markdown'" class="input code">
                <x-code-editor x-model="state.value" mode="markdown"></x-code-editor>
            </div>
            <div x-elseif="state.type=='markdown_i18n'" class="input code">
                <x-code-editor 
                    mode="markdown"
                    x-prop:value="state.localizedValues[state.langs[state.langIndex]]"
                    x-on:change="text_i18nChanged"
                    x-attr:id="state.inputId"
                    x-attr:lang="state.langs[state.langIndex]" 
                    x-attr:disabled="state.disabled" 
                    x-attr:readonly="state.readonly"
                    x-attr:spellcheck="state.spellcheck"
                ></x-code-editor>
            </div>

            <div x-elseif="state.type=='object'" class="input object">
                <input 
                    type="checkbox" 
                    x-on:change="objectChanged"
                    x-attr:id="state.inputId"
                    x-attr:checked="state.value != null"
                    x-attr:disabled="state.disabled"
                    x-attr:readonly="state.readonly" />
                <div x-if="state.value != null">
                    <slot></slot>
                </div>
            </div>

            <div x-elseif="state.type=='list'" class="input list" x-attr:data-list-length="state.value.length">
                <div class="list-buttons" x-if="state.add">
                    <x-button x-if="state.add" x-on:click="listAdd" icon="x-add" class="plain"></x-button>
                </div>
                <div class="list-body" x-on:edit="listEdit" x-on:remove="listRemove" x-on:move="listMove" x-attr:empty="!state.hasChilds">
                    <slot x-on:slotchange="slotchange"></slot>
                </div>
                <div class="list-buttons" x-if="state.add">
                    <x-button x-if="state.add" x-on:click="listAdd" icon="x-add" class="plain"></x-button>
                </div>
            </div>
            
            <div class="search" x-elseif="state.type=='search'">
                <x-icon icon="x-search"></x-icon>
                <input 
                    class="input"                
                    x-on:input="searchInput"
                    x-attr:autocomplete="state.autocomplete"
                    x-prop:value="state.value ?? ''"
                    x-attr:id="state.inputId"
                    x-attr:type="state.type" 
                    x-attr:placeholder="state.placeholder" 
                    x-attr:disabled="state.disabled"
                    x-attr:readonly="state.readonly"
                />
            </div>

            <div x-elseif="state.type=='x-template'" class="input template">
                <x-template
                    x-prop:template="state.template"
                    x-prop:value="state.value"
                    x-on:change="templateChanged"
                    x-on:command="templateCommand">
                </x-template>
            </div>
            
            <input x-elseif="state.type=='slug'"
                type="text" class="input" spellcheck="false" autocapitalize="none"
                x-prop:value="state.slugDraft ?? state.value ?? ''"
                x-on:input="slugInput"
                x-on:change.stop="commitSlug"
                x-on:blur="commitSlug"
                x-attr:id="state.inputId"
                x-attr:lang="state.lang"
                x-attr:placeholder="state.placeholder"
                x-attr:disabled="state.disabled"
                x-attr:readonly="state.readonly"
                x-attr:minlength="state.minlength"
                x-attr:maxlength="state.maxlength"
                x-attr:pattern="state.pattern"
                x-attr:required="state.required"
                x-attr:autocomplete="state.autocomplete"
            />

            <x-tags x-elseif="state.type=='tags'"
                class="input"
                x-model="state.value"
                x-attr:label="state.label"
                x-attr:placeholder="state.placeholder"
                x-attr:disabled="state.disabled"
                x-attr:readonly="state.readonly">
            </x-tags>

            <x-rating x-elseif="state.type=='rating'" class="input"
                x-model="state.value"
                x-prop:max="state.max"
                x-prop:step="state.step"
                x-prop:label="state.label"
                x-prop:disabled="state.disabled"
                x-prop:readonly="state.readonly">
            </x-rating>

            <div x-elseif="state.type=='daterange'" class="input daterange">
                <input type="date" data-endpoint="from" x-attr:id="state.inputId"
                    x-attr:aria-label="state.label ? state.label + ': Start date' : 'Start date'"
                    x-prop:value="state.dateRangeInputs.from" x-on:change.stop="dateRangeChanged"
                    x-attr:min="state.min" x-attr:max="state.max" x-attr:required="state.required"
                    x-attr:disabled="state.disabled" x-attr:readonly="state.readonly" />
                <span aria-hidden="true">–</span>
                <input type="date" data-endpoint="to"
                    x-attr:aria-label="state.label ? state.label + ': End date' : 'End date'"
                    x-prop:value="state.dateRangeInputs.to" x-on:change.stop="dateRangeChanged"
                    x-attr:min="state.min" x-attr:max="state.max" x-attr:required="state.required"
                    x-attr:disabled="state.disabled" x-attr:readonly="state.readonly" />
            </div>

            <div x-else class="native-input" x-on:focusout="maskPassword">
                <input
                    class="input"
                    x-model="state.value"
                    x-attr:id="state.inputId"
                    x-attr:type="state.type"
                    x-attr:lang="state.lang"
                    x-attr:spellcheck="state.spellcheck"
                    x-attr:placeholder="state.placeholder"
                    x-attr:disabled="state.disabled"
                    x-attr:readonly="state.readonly"
                    x-attr:min="state.min"
                    x-attr:max="state.max"
                    x-attr:minlength="state.minlength"
                    x-attr:maxlength="state.maxlength"
                    x-attr:multiple="state.multiple"
                    x-attr:pattern="state.pattern"
                    x-attr:required="state.required"
                    x-attr:step="state.step"
                    x-attr:accept="state.accept"
                    x-attr:autocomplete="state.autocomplete"
                />
                <button x-if="state.type == 'password'" type="button" class="password-toggle" aria-label="Show password" aria-pressed="false"
                    x-attr:disabled="state.disabled || state.readonly"
                    x-on:mousedown.left="preservePasswordFocus" x-on:click="togglePassword">
                    <x-icon icon="x-preview" aria-hidden="true"></x-icon>
                </button>
            </div>

        </div>

        <p class="message" x-if="state.message" x-text="state.message"></p>

        <div x-if="state.errors.length" class="error error-inline">
            <span x-for="error in state.errors">
                <x-icon icon="x-error"></x-icon>
                <span x-text="error.message"></span>
            </span>
        </div>
    `,
    state: {
        isSwitch: false,
        isPalette: false,
        isSelectCustomizable: false,
        isI18n: false,
        langLabels: {},
        emptyTranslations: {},
        localizedValues: {},
        domainNormalized: [],
        hasSelection: false,
        pickerContext: {deferSearch: true},
        pickerStarted: false,
        pickerKeyword: null,
        pickerItem: null,
        pickerListId: null,
        pickerActiveId: null,
        selectedOptions: {},
        files: [],
        filesTemp: [],
        fileUploading: false,
        fileDragOver: false,
        fileRejection: "",
        valueOriginal: null,
        slugDraft: null,
        dateRangeInputs: {from:"", to:""},
        inputId: null
    },
    controller({ state, events, timer, loader, queries, i18n, host, services, dialog, postRender }) {
        let defaultInitialized = false;
        let applyingDefault = false;
        let implicitNullDefault = false;
        let pendingDateRange;
        let variantClassObserver;
        let revealedPasswordToggle;
        let passwordClassObserver;
        let domainRevision = 0;
        let filesRevision = 0;
        let composingPicker = false;
        const pickerPage = () => host.shadowRoot?.querySelector(".input-dropdown > x-page");
        const initializeDefault = (finalize = false) => {
            if (defaultInitialized) return;
            if (state.value !== undefined && state.value !== pendingDateRange) {
                defaultInitialized = true;
                return;
            }
            if (state.default === undefined) {
                if (finalize) defaultInitialized = true;
                return;
            }
            defaultInitialized = true;
            applyingDefault = true;
            try {
                // Give an uninitialized date range the same empty shape as a cleared one.
                implicitNullDefault = !finalize && !state.type && state.default === null;
                const value = state.type == "daterange" ? state.default ?? {from:null, to:null} : state.default;
                state.value = cloneDefaultValue(value);
            } finally {
                applyingDefault = false;
            }
        };
        const updateTemplateState = () => {
            // Pass only strings to the date inputs, keeping malformed assigned values available for validation.
            if (state.type == "daterange") {
                const {from, to} = state.value ?? {};
                state.dateRangeInputs = {from:typeof from === "string" ? from : "", to:typeof to === "string" ? to : ""};
            }
            const value = state.type == "daterange" ? "" : state.value || "";
            const languages = state.langs || [];
            const selectedOptions = {};
            const values = state.multiple ? ("," + value + ",") : null;

            state.hasSelection = hasDomainValue(state.value);
            state.isI18n = typeof state.type == "string" && state.type.endsWith("_i18n");
            state.langLabels = Object.fromEntries(languages.map(lang => [lang, i18n.getLangLabel(lang)]));
            state.emptyTranslations = Object.fromEntries(languages.map(lang => [lang, value.indexOf("i18n:" + lang + "=") == -1]));
            state.localizedValues = Object.fromEntries(languages.map(lang => [lang, i18n.formatText(value, lang)]));
            for (const option of state.domainNormalized || []) {
                selectedOptions[option.value] = state.multiple ? values.indexOf("," + option.value + ",") != -1
                    : state.hasSelection && String(option.value) === String(state.value);
            }
            state.selectedOptions = selectedOptions;
        };
        return {
            async load() {
                // load
                state.inputId = getFreeId();
                initializeDefault();
                // Clear any reveal when the password field becomes unavailable or changes type.
                events.on(state, ["change:disabled", "change:readonly", "change:collapsed", "change:type"], ({prop, newValue}) => {
                    if (prop == "type" || newValue) this.maskPassword();
                    if (prop != "type" && newValue && state.type === "picker") this.closePicker();
                });
                // Recheck the rating when its precision changes.
                events.on(state, ["change:step", "change:readonly"], () => {
                    if (state.type == "rating") this.validate();
                });
                events.on(state, ["change:domain", "change:type", "change:required", "change:min", "change:max", "change:minlength", "change:maxlength", "change:pattern", "change:value", "change:langs", "change:langIndex", "change:multiple"], (event) => {
                    let prop = event.prop;
                    let newValue = event.newValue;
                    let oldValue = event.oldValue;
                    if (prop == "domain") {
                        // Restart label lookup and invalidate results belonging to the old domain.
                        if (state.type === "picker") {
                            state.pickerItem = null;
                            this.closePicker();
                        }
                        this.refreshDomain();

                    } else if (prop == "type" || prop == "required" || prop == "min" || prop == "max" || prop == "minlength" || prop == "maxlength" || prop == "pattern") {
                        //value changed
                        if (prop == "type") {
                            state.slugDraft = null;
                            if (oldValue === "picker") this.closePicker({dispose: true});
                            // Keep value bindable before mount, but let a declarative range default initialize it there.
                            if (newValue == "daterange" && implicitNullDefault && !host.isConnected) {
                                defaultInitialized = false;
                                pendingDateRange = {from:null, to:null};
                                state.value = pendingDateRange;
                            }
                            if (host.isConnected) this.updateInputVariant();
                            if (newValue === "picker" || oldValue === "picker") this.refreshDomain();
                        }
                        this.validate();

                    } else if (prop == "value") {
                        if (state.type === "picker") {
                            this.closePicker();
                            this.refreshDomain();
                        }
                        if (!applyingDefault) implicitNullDefault = false;
                        // Discard a pending separator when the bound value is replaced.
                        if (state.slugDraft && state.slugDraft.slice(0, -1) !== newValue) state.slugDraft = null;
                        //value changed
                        if (applyingDefault) {
                            state.validated = false;
                        } else if (host.isConnected) {
                            this.validate();
                            if (state.type === "picker" ? !Object.is(oldValue, newValue) : oldValue != newValue) {
                                host.dispatchEvent(new CustomEvent("change", {detail: {oldValue, newValue}, bubbles: true, composed: false}));
                                host.dispatchEvent(new CustomEvent("datafield:change", {detail: {oldValue, newValue}, bubbles: true, composed: false}));
                            }
                        } else {
                            state.validated =false;
                        }
                    }
                    updateTemplateState();
                    if (prop === "value" || prop === "type") this.refreshFiles();
                });
                updateTemplateState();
                this.refreshFiles();
                if (state.domain != null) this.refreshDomain();
            },

            async mount(args) {
                // mount
                initializeDefault(true);
                this.updateInputVariant();
                if (state.autofocus && state.type === "picker") {
                    postRender("focus", {afterSlot: true});
                } else if (state.autofocus) {
                    timer.setTimeout(() => {
                        let element = host.shadowRoot.querySelector(state.type == "daterange" ? ".daterange input" : ".input");
                        if (element && element.focus) {
                            element.focus();
                            if (state.autoselect) {
                                element.select?.();
                            }
                        }
                    }, 25);
                }
                if (!state.validated) {
                    this.validate();
                }
                state.hasChilds = (host.firstElementChild != null);
                if (state.type === "picker") this.refreshDomain();
            },

            unmount() {
                // Release the observer used for input variants.
                variantClassObserver?.disconnect();
                // Never carry visibility over to a new mount.
                this.maskPassword();
                if (state.type === "picker") this.closePicker({dispose: true});
            },

            unload() {
                ++domainRevision;
                ++filesRevision;
                if (state.pickerStarted) this.closePicker({dispose: true});
            },

            async refreshFiles() {
                // Show each reference immediately, then add links only for the current selection.
                const revision = ++filesRevision;
                const value = state.value;
                const type = state.type;
                const files = [];
                if (typeof type === "string" && type.startsWith("file")) {
                    for (const id of Array.isArray(value) ? value : [value]) {
                        if (typeof id !== "string" || !id.startsWith("temp:/")) continue;
                        try {
                            const reference = new URL(id);
                            const name = decodeURIComponent(reference.pathname.split("/").at(-1));
                            const size = parseInt(reference.searchParams.get("size")) || 0;
                            files.push({id, name, size, sizeFormatted: formatFileSize(size)});
                        } catch { }
                    }
                }
                state.files = files;
                if (!files.length || !services.has("temp")) return;
                const resolved = await Promise.all(files.map(async file => {
                    try { return {...file, url: await services.resolve("temp").getAbsoluteUrl(file.id)}; }
                    catch { return file; }
                }));
                if (revision === filesRevision && state.type === type && state.value === value) state.files = resolved;
            },

            stateChange({changes}) {
                // Refresh the native copy when option content or the selection may change during rendering.
                if (state.isSelectCustomizable && !state.multiple && changes.some(({prop}) =>
                    ["isSelectCustomizable", "multiple", "domainNormalized", "placeholder", "value"].includes(prop))) {
                    postRender("refreshSelectedContent");
                }
            },

            refreshSelectedContent() {
                // Reapply selection after the options render so the browser copies their current contents.
                const select = host.shadowRoot.querySelector("select");
                const value = String(state.value ?? "");
                const index = Array.from(select.options).findIndex(option => option.value === value);
                select.selectedIndex = index < 0 ? select.selectedIndex : index;
            },

            updateSelectInputMode({event}) {
                // Give keyboard focus priority when the pointer remains over a different option.
                if (state.isSelectCustomizable && !state.multiple) {
                    event.currentTarget.toggleAttribute("data-keyboard", event.type === "keydown");
                }
            },

            updateInputVariant() {
                // Keep variant attributes in sync with the host class, leaving checked state to the native inputs.
                const isCheckbox = state.type == "checkbox";
                const isRadios = state.type == "radios";
                const isSelect = state.type == "select" && supportsCustomizableSelect;
                if (isCheckbox || isRadios || isSelect) {
                    variantClassObserver ??= new MutationObserver(() => this.updateInputVariant());
                    variantClassObserver.observe(host, {attributeFilter:["class"]});
                } else {
                    variantClassObserver?.disconnect();
                }
                state.isSwitch = isCheckbox && host.classList.contains("switch");
                state.isPalette = isRadios && host.classList.contains("palette");
                state.isSelectCustomizable = !!isSelect && host.classList.contains("rich-options");
            },

            preservePasswordFocus({event}) {
                // Keep the input and its selection focused during pointer activation.
                if (host.shadowRoot.activeElement === event.currentTarget.previousElementSibling) event.preventDefault();
            },

            togglePassword({event}) {
                // Only reveal an editable, opted-in password field.
                if (state.type !== "password" || state.disabled || state.readonly || !host.classList.contains("revealable")) return;
                if (revealedPasswordToggle) {
                    this.maskPassword();
                    return;
                }

                // Change only the native control so a render cannot overwrite an uncommitted password.
                const button = event.currentTarget;
                const input = button.previousElementSibling;
                revealedPasswordToggle = button;
                input.spellcheck = false;
                input.setAttribute("autocapitalize", "none");
                input.setAttribute("autocorrect", "off");
                input.type = "text";
                button.setAttribute("aria-pressed", "true");

                // Watch for removal of the opt-in class only while the password is visible.
                passwordClassObserver ??= new MutationObserver(() => {
                    if (!host.classList.contains("revealable")) this.maskPassword();
                });
                passwordClassObserver.observe(host, {attributeFilter: ["class"]});

                // Keep the field focused in browsers that do not focus buttons on click.
                if (!host.shadowRoot.activeElement) input.focus();
            },

            maskPassword({event} = {}) {
                // Moving between the input and its toggle does not leave the field.
                if (!revealedPasswordToggle || event?.currentTarget.contains(event.relatedTarget)) return;

                // Restore the native password attributes and clear the toggle state.
                const input = revealedPasswordToggle.previousElementSibling;
                input.type = "password";
                if (state.spellcheck == null) input.removeAttribute("spellcheck");
                else input.setAttribute("spellcheck", state.spellcheck);
                input.removeAttribute("autocapitalize");
                input.removeAttribute("autocorrect");
                revealedPasswordToggle.setAttribute("aria-pressed", "false");
                revealedPasswordToggle = null;
                passwordClassObserver?.disconnect();
            },

            toggleCollapse(args) {
                if (state.collapsible) {
                    state.collapsed = !state.collapsed;
                }
            },
            async slotchange(args) {
                // slotchange
                state.hasChilds = (host.firstElementChild != null);
            },

            async langAdd(args) {
                // langAdd
                let lang = await dialog.language({
                    current: state.langs.join(",")
                });
                //let lang = await navigation.showDialog({ src: "/x/pages/lang-picker.html?disabled=" + state.langs.join(",")});
                if (lang) {
                    state.langs.push(lang);
                    state.langIndex = state.langs.length - 1;
                    updateTemplateState();
                    host.invalidate();
                }
            },

            async langChanged(args) {
                // langChanged
                let lang = args.event.target.dataset.lang;
                state.langIndex = state.langs.indexOf(lang);
                updateTemplateState();
            },

            async objectChanged(args) {
                if (state.value != null) {
                    state.valueOriginal = state.value;
                    state.value = undefined;
                } else {
                    // state.value = state.valueOriginal;
                    state.value = state.valueOriginal ?? cloneDefaultValue(state.default ?? {});
                }
            },

            fileBrowse({event}) {
                // Block overlapping picker activation without moving keyboard focus during uploads.
                if (!this.canSelectFiles()) event.preventDefault();
            },

            async fileChanged(args) {
                // Snapshot the native selection before resetting the input for reselection.
                const input = args.event.currentTarget;
                const files = Array.from(input.files);
                input.value = "";
                if (!files.length || !this.canSelectFiles()) return;
                state.fileRejection = "";
                await this.uploadFiles(files);
            },

            canSelectFiles() {
                // Lock selection while a batch uploads or a single file is selected.
                return state.type === "file" && !state.disabled && !state.readonly && !state.fileUploading && (state.multiple || !state.value);
            },

            fileDragOver({event}) {
                // Allow file drops on the variant and show whether the field can accept them.
                if (!host.classList.contains("dropzone") || !event.dataTransfer?.types.includes("Files")) return;
                event.preventDefault();
                state.fileDragOver = this.canSelectFiles();
                event.dataTransfer.dropEffect = state.fileDragOver ? "copy" : "none";
            },

            fileDragEnd({event}) {
                // Keep the highlight when dragging between parts of the same drop zone.
                if (event.type !== "dragleave" || !event.currentTarget.contains(event.relatedTarget)) state.fileDragOver = false;
            },

            async fileDrop({event}) {
                // Suppress native file handling and report files excluded by the field settings.
                if (!host.classList.contains("dropzone") || !event.dataTransfer?.types.includes("Files")) return;
                event.preventDefault();
                state.fileDragOver = false;
                if (!this.canSelectFiles()) return;
                const accept = String(state.accept ?? "").toLowerCase().split(",").map(item => item.trim()).filter(Boolean);
                const files = [];
                const rejected = [];
                for (const file of event.dataTransfer.files) {
                    const name = file.name.toLowerCase();
                    const type = file.type.toLowerCase();
                    if (accept.length && !accept.some(item => item.startsWith(".") ? name.endsWith(item) :
                        item.endsWith("/*") ? type.startsWith(item.slice(0, -1)) : type === item)) {
                        rejected.push(`${file.name}: file type not accepted.`);
                    } else if (!state.multiple && files.length) {
                        rejected.push(`${file.name}: only one file can be selected.`);
                    } else {
                        files.push(file);
                    }
                }
                state.fileRejection = rejected.join(" ");
                await this.uploadFiles(files);
            },

            async uploadFiles(files) {
                // Report unavailable upload support before creating pending rows.
                if (!files.length || !this.canSelectFiles()) return;
                if (!services.has("temp")) {
                    const message = "File uploads are unavailable. Enable the x-temp module to upload files.";
                    state.fileRejection = state.fileRejection ? state.fileRejection + " " + message : message;
                    return;
                }

                // Keep one active batch and give each file its own progress callback, including matching filenames.
                state.fileUploading = true;
                const filesTemp = files.map(file => ({id: getFreeId(), name: file.name, size: file.size, sizeFormatted: formatFileSize(file.size), percent: 0}));
                state.filesTemp = filesTemp;
                try {
                    const results = await Promise.all(files.map(async (file, index) => {
                        try {
                            const [result] = await services.resolve("temp").upload([file], ({percent}) => {
                                filesTemp[index].percent = Math.min(Math.max(percent, 0), 99);
                                host.invalidate();
                            });
                            return result;
                        } catch (error) {
                            return "error: " + error.message;
                        }
                    }));

                    // Commit surviving uploads in selection order without restoring files removed during the batch.
                    const pending = new Set(state.filesTemp.map(file => file.id));
                    const errors = [];
                    const uploaded = [];
                    for (const [index, result] of results.entries()) {
                        const file = filesTemp[index];
                        if (!pending.has(file.id)) continue;
                        if (result.startsWith("error:")) errors.push({...file, error: result});
                        else uploaded.push(result);
                    }
                    state.filesTemp = errors;
                    if (uploaded.length && state.type === "file") {
                        if (state.multiple) state.value = [...(Array.isArray(state.value) ? state.value : state.value ? [state.value] : []), ...uploaded];
                        else if (!state.value) state.value = uploaded[0];
                    }
                } finally {
                    state.fileUploading = false;
                }
            },

            fileRemove({event}) {
                // Remove either a pending upload row or a selected reference.
                if (state.disabled || state.readonly) return;
                const id = event.currentTarget.dataset.file;
                if (state.filesTemp.some(file => file.id === id)) {
                    state.filesTemp = state.filesTemp.filter(file => file.id !== id);
                } else if (state.multiple && Array.isArray(state.value)) {
                    state.value = state.value.filter(item => item !== id);
                } else if (state.value === id) {
                    state.value = null;
                }
            },

            async listAdd(args) {
                // listAdd
                const item = cloneDefaultValue(state.itemDefault ?? {});
                state.value = [...(state.value ?? []), item];
            },

            async listEdit(args) {
                // listEdit
            },

            async listMove(args) {
                // listMove
                let event = args.event;
                let index = Array.from(event.target.parentNode.children).indexOf(event.target);
                let newIndex = (event.detail.direction == "up" ? index - 1 : index + 1);
                let value = [...state.value];
                let aux = value.splice(index, 1)[0]; // Remove the item from the array
                value.splice(newIndex, 0, aux); // Insert it at the new index
                state.value = value;
                event.stopPropagation();
            },

            async listRemove(args) {
                // listRemove
                let event = args.event;
                let index = Array.from(event.target.parentNode.children).indexOf(event.target);
                state.value = state.value.filter((item, i) => i != index);
                event.stopPropagation();
            },

            async checkboxChanged(args) {
                // checkboxChanged
                let value = [];
                host.shadowRoot.querySelectorAll("input:checked").forEach((element)=>{
                    value.push(element.value);
                });
                state.value = value.join(",");
            },

            async text_i18nChanged(args) {
                // text_i18nChanged
                let value = args.event.target.value;
                let lang = args.event.target.lang;
                let parts = [];
                for(let targetLang of state.langs) {
                    if (targetLang == lang) {
                        if (value.length) parts.push("i18n:" + lang + "=" + value.replaceAll("|", "&#124;"));
                    } else {
                        let partValue = "";
                        for(let aux of state.value.split("|")) {
                            if (aux.startsWith("i18n:" + targetLang + "=")) {
                                partValue = aux.substring(aux.indexOf("=")+1);
                                break;
                            }
                        }
                        if (partValue.length) parts.push("i18n:" + targetLang + "=" + partValue.replaceAll("|", "&#124;"));
                    }
                }
                if (parts.length == 0) {
                    parts.push("i18n:" + i18n.getDefaultLang() + "=");
                }
                state.value = parts.join("|");
            },

            templateChanged({event}) {
                this.validate();

                host.dispatchEvent(new CustomEvent("change", {
                    detail: event.detail,
                    bubbles: true,
                    composed: false
                }));

                host.dispatchEvent(new CustomEvent("datafield:change", {
                    detail: event.detail,
                    bubbles: true,
                    composed: false
                }));
            },
            templateCommand({event}) {
                host.dispatchEvent(new CustomEvent("command", {
                    detail: event.detail,
                    bubbles: true,
                    composed: true
                }));
            },

            async searchInput(args) {
                //searchInput
                state.value = args.event.target.value;
            },

            dateRangeChanged({event}) {
                // Replace the entire model without changing the other endpoint.
                if (state.disabled || state.readonly) return;
                const input = event.target;
                state.value = {from:state.value?.from ?? null, to:state.value?.to ?? null, [input.dataset.endpoint]:input.value || null};
            },

            validateDateRange() {
                // Validate the assigned range rather than the native controls' sanitized display values.
                const value = state.value;
                if (value === undefined) return state.required ? "Required" : null;
                if (!value || typeof value !== "object" || Array.isArray(value) || !Object.hasOwn(value, "from") || !Object.hasOwn(value, "to")) {
                    return "Invalid date range";
                }
                const {from, to} = value;
                const dates = [from, to].filter(date => date !== null);
                if (state.required && dates.length < 2) return "Required";
                if (dates.some(date => !isValidDate(date))) return "Invalid date";
                if (isValidDate(state.min) && dates.some(date => date < state.min)) return "Date too early";
                if (isValidDate(state.max) && dates.some(date => date > state.max)) return "Date too late";
                if (from !== null && to !== null && from > to) return "Invalid date range";
                return null;
            },

            slugInput(args) {
                // Filter non-ASCII characters, convert spaces and collapse separator runs.
                const { target: input, inputType } = args.event;
                const value = input.value;
                const normalize = text => text.replace(/[^a-zA-Z0-9 -]/g, "").replace(/[ -]+/g, "-").replace(/^-/, "").toLowerCase();
                const draft = normalize(value);
                const committed = draft.replace(/-$/, "");
                // Keep a typed final separator visible until the next word or until editing ends.
                const pending = inputType === "insertText" && draft !== committed ? draft : null;
                const normalized = pending ?? committed;

                // Restore the selection at the same positions relative to retained characters.
                if (normalized !== value) {
                    const start = Math.min(normalize(value.slice(0, input.selectionStart)).length, normalized.length);
                    const end = Math.min(normalize(value.slice(0, input.selectionEnd)).length, normalized.length);
                    const direction = input.selectionDirection;
                    input.value = normalized;
                    input.setSelectionRange(start, end, direction);
                }
                state.slugDraft = pending;
                state.value = committed;
            },

            commitSlug(args) {
                // Drop the pending separator from the input when editing ends.
                if (state.slugDraft) {
                    args.event.target.value = state.value;
                    state.slugDraft = null;
                }
            },

            async refreshDomain() {
                // Load the domain for selection fields or resolve the picker’s current value.
                const current = ++domainRevision;
                const {domain, value, type} = state;
                const picker = type === "picker";
                if (picker) {
                    if (!Object.is(state.pickerItem?.value, value)) state.pickerItem = null;
                    if (state.pickerItem || !hasDomainValue(value)) return;
                }
                try {
                    if (picker) {
                        const item = await resolveDomainItem(domain, value, {loader, queries});
                        if (current === domainRevision) state.pickerItem ??= item;
                        return;
                    }
                    const items = await loadDomainItems(domain, {loader, queries});
                    if (current !== domainRevision) return;
                    // Validate swatch colors without changing the domain values used for selection.
                    for (const item of items) {
                        if (typeof item.value === "string" && globalThis.CSS?.supports("background-color", item.value)) item.swatchColor = item.value;
                    }
                    state.domainNormalized = items;
                    updateTemplateState();
                } catch (error) {
                    if (current !== domainRevision || picker) return;
                    state.domainNormalized = [];
                    updateTemplateState();
                    console.error("x-datafield: unable to load domain", error);
                }
            },

            searchPicker({event, keyword = "", restart = false} = {}) {
                // Keep the draft and open state together, and search again once the Page loads.
                if (state.disabled || state.readonly || state.collapsed) return;
                const opening = state.pickerKeyword === null;
                const ready = event?.type === "load";
                if (ready) {
                    if (opening || composingPicker) return;
                    keyword = state.pickerKeyword;
                } else {
                    if (!restart && keyword === state.pickerKeyword) return;
                    state.pickerKeyword = keyword;
                    state.pickerStarted = true;
                }
                state.pickerActiveId = null;
                pickerPage()?.page?.search?.({keyword, domain: state.domain, value: state.value, immediate: (opening || ready) && keyword === ""});
            },

            pickerHighlight({event}) {
                // Use the rendered list selection for the input’s accessibility references.
                if (state.pickerKeyword === null) return;
                const {listId, id, selection} = event.detail;
                state.pickerListId = listId;
                state.pickerActiveId = id;
                if (selection && Object.is(selection.value, state.value)) state.pickerItem = selection;
            },

            pickerInput({event}) {
                // Start typing over the displayed label and search only committed IME text.
                const input = event.currentTarget;
                if (event.type === "focus") {
                    if (state.pickerKeyword === null && !state.readonly && hasDomainValue(state.value)) input.select();
                } else if (event.type === "compositionstart") {
                    composingPicker = true;
                    state.pickerActiveId = null;
                    pickerPage()?.page?.cancelSearch?.();
                } else if (event.type === "compositionend") {
                    composingPicker = false;
                    this.searchPicker({keyword: input.value, restart: true});
                } else if (!composingPicker && !event.isComposing) {
                    this.searchPicker({keyword: input.value});
                }
            },

            pickerButton({event}) {
                // Mouse down preserves input focus. The click clears or toggles the picker.
                if (event.type !== "click" || state.disabled || state.readonly || state.collapsed) return;
                this.focus();
                if (event.currentTarget.hasAttribute("data-clear")) this.commitPicker();
                else if (state.pickerKeyword === null) this.searchPicker();
                else this.closePicker();
            },

            pickerKeydown({event}) {
                // Consume selection keys only while the editable combobox handles them.
                if (state.readonly || state.disabled || state.collapsed || composingPicker || event.isComposing || event.keyCode === 229) return;
                const key = event.key;
                const open = state.pickerKeyword !== null;
                if (key === "Tab") {
                    this.closePicker();
                    return;
                }
                if (key === "Escape" && open) this.closePicker();
                else if (key === "Delete" && !open && hasDomainValue(state.value) && !state.required) this.commitPicker();
                else if (key === "ArrowDown" || key === "ArrowUp" || key === "Enter") {
                    if (!open) this.searchPicker();
                    else if (key === "Enter") pickerPage()?.page?.acceptSelection?.();
                    else pickerPage()?.page?.moveSelection?.({direction: key === "ArrowDown" ? 1 : -1});
                } else return;
                event.preventDefault();
                event.stopPropagation();
            },

            closePicker({event, dispose = false} = {}) {
                // Ignore internal focus moves and release the embedded Page when the field unmounts.
                if (event && isDescendantOfElement(event.currentTarget, event.relatedTarget)) return;
                composingPicker = false;
                if (state.pickerKeyword !== null) {
                    state.pickerKeyword = null;
                    state.pickerActiveId = null;
                    pickerPage()?.page?.cancelSearch?.();
                }
                if (dispose) {
                    ++domainRevision;
                    pickerPage()?.removePage?.().catch(error => console.error("x-datafield: picker cleanup failed", error));
                    state.pickerStarted = false;
                    state.pickerListId = null;
                }
            },

            commitPicker({event} = {}) {
                // Commit a Page result or clear an optional field through its normal value binding.
                if (state.disabled || state.readonly || state.collapsed) return;
                const item = event?.currentTarget.result;
                if (event ? state.pickerKeyword === null || !hasDomainValue(item?.value) || item.disabled : state.required) return;
                state.pickerItem = item ?? null;
                state.value = item ? item.value : null;
                this.closePicker();
            },

            validate(detail = false) {
                // validate
                let result = [];
                //langs                    
                if (state.type.endsWith("_i18n")) {
                    let langs = i18n.getMainLangs();
                    if (state.value) {
                        for(let aux of state.value.split("|")) {
                            if (aux.startsWith("i18n:") && aux.length > 7) {
                                let lang = aux.substring(5, 7);
                                if (!langs.includes(lang)) langs.push(lang);
                            }
                        }
                    }
                    state.langs = langs;
                    if (state.langIndex >= langs.length) state.langIndex = 0;
                    updateTemplateState();
                }
                //errors
                if (state.type == "daterange") {
                    const message = this.validateDateRange();
                    if (message) result.push({type:"error", label:host.label, message});
                } else if (state.required && (["picker", "select", "radios", "checkboxes"].includes(state.type)
                    ? !hasDomainValue(state.value) : !state.value)) {
                    result.push({type:"error", label: host.label, message:"Required"});
                } else if (state.type == "slug" && state.value != null && (typeof state.value != "string" || /[^a-z0-9-]|^-|--|-$/.test(state.value))) {
                    result.push({type:"error", label: host.label, message:"Invalid slug"});
                } else if (state.type == "text" || state.type == "textarea" || state.type == "slug") {
                    if (state.value) {
                        if (state.minlength && state.value.length < state.minlength) {
                            result.push({type:"error", label: host.label, message:"Too short"});
                        } else if (state.maxlength && state.value.length > state.maxlength) {
                            result.push({type:"error", label: host.label, message:"Too long"});
                        }
                        if (state.pattern) {
                            let re = new RegExp(state.pattern);
                            if (!re.test(state.value)) {
                                result.push({type:"error", label: host.label, message:"Invalid format"});
                            }
                        }
                    }
                } else if (state.type == "rating" && state.value != null && state.value !== "") {
                    // Validate the assigned value before the child normalizes its display.
                    const value = toRatingNumber(state.value);
                    const min = toRatingNumber(state.min);
                    const step = getRatingStep(state.step, state.readonly);
                    let message;
                    if (!Number.isFinite(value)) message = "Invalid number";
                    else if (state.required && value === 0) message = "Required";
                    else if (value < 0 || value < min) message = "Value too low";
                    else if (value > getRatingMax(state.max)) message = "Value too high";
                    else if (!Number.isInteger(value / step)) message = "Invalid rating increment";
                    if (message) result.push({type:"error", label:host.label, message});
                } else if (state.type == "number") {
                    if (state.value && isNaN(state.value)) {
                        result.push({type:"error", label: host.label, message:"Invalid number"});
                    } else if (state.min && state.value < parseInt(state.min)) {
                        result.push({type:"error", label: host.label, message:"Value too low"});
                    } else if (state.max && state.value > parseInt(state.max)) {
                        result.push({type:"error", label: host.label, message:"Value too high"});
                    }
                } else if (state.type == "url") {
                    if (state.value) {
                        if (!isValidUrl(state.value)) {
                            result.push({type:"error", label: host.label, message:"Invalid url"});
                        }
                    }
                } else if (state.type == "email") {
                    if (state.value) {
                        if (!isValidEmail(state.value)) {
                            result.push({type:"error", label: host.label, message:"Invalid email"});
                        }
                    }
                } else if (state.type == "tel") {
                    if (state.value) {
                        if (!isValidTel(state.value)) {
                            result.push({type:"error", label: host.label, message:"Invalid phone number"});
                        }
                    }
                } else if (state.type.endsWith("_i18n")) {
                    if (state.value) {
                        let hasMainValue = false;
                        for(let lang of state.langs) {
                            let value = i18n.formatText(state.value, lang);
                            if (value && lang == state.langs[0]) hasMainValue = true;

                        }
                        if (state.required && !hasMainValue) {
                            result.push({type:"error", label: host.label, message:"Required"});
                        }
                    }
                } else if (state.type == "list") {
                    if (state.required && (!state.value || state.value.length == 0)) {
                        result.push({type:"error", label: host.label, message:"Required"});
                    } else if (state.value && state.minlength && state.value.length < state.minlength) {
                        result.push({type:"error", label: host.label, message:"Too few items"});
                    } else if (state.value && state.maxlength && state.value.length > state.maxlength) {
                        result.push({type:"error", label: host.label, message:"Too many items"});
                    }
                } else if (state.type == "x-template") {
                    const template = host.shadowRoot.querySelector("x-template");
                    if (template) {
                        const errors = template.validate(detail);
                        if (detail && host.label) {
                            for (const error of errors) {
                                error.path = [host.label, error.path].filter(Boolean).join(" / ");
                            }
                        }
                        result.push(...errors);
                    }
                } else if (state.type == "tags") {
                    const values = state.value ?? [];
                    if (!Array.isArray(values) || values.some(value => typeof value !== "string" || !value.trim())) {
                        result.push({type:"error", label:host.label, message:"Invalid values"});
                    } else if (state.required && values.length == 0) {
                        result.push({type:"error", label:host.label, message:"Required"});
                    } else if (state.minlength && values.length < state.minlength) {
                        result.push({type:"error", label:host.label, message:"Too few items"});
                    } else if (state.maxlength && values.length > state.maxlength) {
                        result.push({type:"error", label:host.label, message:"Too many items"});
                    } else if (state.pattern) {
                        const re = new RegExp("^(?:" + state.pattern + ")$");
                        if (values.some(value => !re.test(value))) {
                            result.push({type:"error", label:host.label, message:"Invalid format"});
                        }
                    }                
                }
                //path
                if (detail) {
                    let path = [];
                    let element = host;
                    while (element.parentNode) {
                        element = element.parentNode;
                        if (element.localName == "x-datafield" || element.localName == "x-datafields" || element.localName == "x-tab") {
                            if (element.label) path.push(element.label);
                        }
                        if (element.localName == "x-form") break;
                    }
                    path = path.reverse().join(" / ");
                    for(let error of result) {
                        error.path = [path, error.path].filter(Boolean).join(" / ");
                    }
                }
                // set errors and validated state
                state.errors = result;
                state.validated = true;
                return result;
            },

            focus(options) {
                // Focus either a native input or a composed input component.
                const input = host.shadowRoot.querySelector("input, textarea, select, x-tags, x-rating");
                if (!options?.afterSlot) return input?.focus();
                // An embedded dropdown renders its trigger slot on the following frame.
                requestAnimationFrame(() => {
                    if (state.type !== "picker" || state.disabled || !input?.isConnected) return;
                    input.focus();
                    if (state.autoselect) input.select();
                });
            }
        };
    }
};

