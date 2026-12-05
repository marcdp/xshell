import { getRatingMax, getRatingStep, toRatingNumber } from "../utils/rating.js";

// component
export default {
    contract: {
        description: "Displays or edits a numeric rating using stars.",
        tags: ["forms", "inputs", "display"],
        properties: {
            value:    {type:"number", default:0, attribute:true, state:true, description:"The current rating, normalized to the supported range and increment."},
            max:      {type:"number", default:5, attribute:true, state:true, description:"Maximum rating and number of stars, expressed as a positive whole number."},
            step:     {type:"number", default:1, attribute:true, state:true, description:"Editing increment: 1 for whole stars or 0.5 for half stars."},
            readonly: {type:"boolean", default:false, attribute:true, state:true, description:"Displays the rating, including half stars, without allowing editing."},
            disabled: {type:"boolean", default:false, attribute:true, state:true, description:"Disables user interaction."},
            label:    {type:"string", default:"", attribute:true, state:true, description:"Accessible label for the rating."}
        },
        methods: {
            focus: {description:"Focuses the rating control when enabled."}
        },
        events: {
            change: {
                description: "Raised when the user changes the rating.",
                detail: {oldValue: {type:"number"}, newValue: {type:"number"}}
            }
        },
        examples: [
            {
                name: "editable",
                description: "Edit a whole-star rating.",
                state: {rating:3},
                template: `<x-rating label="Rating" x-model="state.rating"></x-rating>`
            },
            {
                name: "half-stars",
                description: "Pick a rating in half-star increments out of ten.",
                state: {rating:6.5},
                template: `<x-rating label="Quality" max="10" step="0.5" x-model="state.rating"></x-rating>`
            },
            {
                name: "readonly",
                description: "Display a rating without allowing edits.",
                template: `<x-rating label="Average rating" value="4.5" readonly></x-rating>`
            },
            {
                name: "disabled",
                description: "Disable an editable rating.",
                template: `<x-rating label="Rating" value="3" disabled></x-rating>`
            }
        ]
    },

    style: `
        :host {display:inline-block;}
        .stars {display:inline-flex; direction:ltr; border-radius:.2em; vertical-align:middle; line-height:1; user-select:none;}
        .stars[tabindex="0"] {cursor:pointer;}
        .stars:focus-visible {outline:2px solid var(--x-color-primary); outline-offset:2px;}
        .stars[aria-disabled='true'] {opacity:.6;}
        .star {position:relative; color:var(--x-color-text-gray);}
        .star x-icon {display:block; padding:.1em; pointer-events:none;}
        .star .fill {position:absolute; inset:0; color:var(--x-color-primary); visibility:hidden;}
        .star .fill.full, .star .fill.half {visibility:visible;}
        .star .fill.half {clip-path:inset(0 50% 0 0);}
    `,

    template: `
        <div class="stars" x-attr:role="state.readonly ? 'img' : 'slider'"
            x-attr:tabindex="state.disabled || state.readonly ? -1 : 0"
            x-attr:aria-label="state.readonly ? (state.label || 'Rating') + ': ' + state.value + ' out of ' + state.starCount : (state.label || 'Rating')"
            x-attr:aria-valuemin="state.readonly ? null : 0" x-attr:aria-valuemax="state.readonly ? null : state.starCount"
            x-attr:aria-valuenow="state.readonly ? null : state.value" x-attr:aria-disabled="state.disabled ? 'true' : null"
            x-on:pointermove="preview" x-on:pointerleave="clearPreview" x-on:click="select" x-on:keydown="keydown">
            <span class="star" x-for="star in state.starCount" x-attr:data-star="star" aria-hidden="true">
                <x-icon icon="x-star"></x-icon>
                <x-icon icon="x-star-filled" class="fill"
                    x-class:full="(state.preview ?? state.value) >= star"
                    x-class:half="(state.preview ?? state.value) == star - 0.5"></x-icon>
            </span>
        </div>
    `,

    state: {
        starCount: 5,
        preview: null
    },

    controller({state, events, host, postRender}) {
        let refreshPending = false;
        return {
            load() {
                // Observe both attribute and property updates through state.
                events.on(state, ["change:value", "change:max", "change:step", "change:readonly", "change:disabled"], "refresh");
                this.refresh();
            },

            refresh() {
                // Normalize once all properties in the current update have been applied.
                if (refreshPending) return;
                refreshPending = true;
                queueMicrotask(() => {
                    state.starCount = getRatingMax(state.max);
                    state.value = this.normalize(state.value);
                    this.clearPreview();
                    refreshPending = false;
                });
            },

            normalize(value) {
                // Clamp and round to the nearest supported increment.
                const number = toRatingNumber(value);
                const step = getRatingStep(state.step, state.readonly);
                const clamped = Number.isFinite(number) ? Math.min(getRatingMax(state.max), Math.max(0, number)) : 0;
                return Math.round(clamped / step) * step;
            },

            focus() {
                // Focus the single accessible control.
                if (state.disabled || !host.isConnected) return;
                const control = host.shadowRoot.querySelector(".stars");
                if (control) control.focus();
                else postRender("focus");
            },

            pointerRating(event) {
                // The first half of each star selects its half-step value.
                const star = event.target.closest(".star");
                if (!star) return null;
                const bounds = star.getBoundingClientRect();
                const half = getRatingStep(state.step) === 0.5 && event.clientX < bounds.left + bounds.width / 2;
                return Number(star.dataset.star) - (half ? 0.5 : 0);
            },

            preview({event}) {
                // Touch uses click only so it never leaves a hover preview behind.
                if (!state.disabled && !state.readonly && event.pointerType !== "touch") state.preview = this.pointerRating(event);
            },

            clearPreview() {
                // Restore the committed rating.
                state.preview = null;
            },

            select({event}) {
                // Clicking the current rating clears it.
                if (state.disabled || state.readonly) return;
                const rating = this.pointerRating(event);
                if (rating == null) return;
                this.focus();
                this.updateValue(rating === this.normalize(state.value) ? 0 : rating);
            },

            keydown({event}) {
                // Support the slider keys without scrolling the surrounding Page.
                if (state.disabled || state.readonly) return;
                const value = this.normalize(state.value);
                const step = getRatingStep(state.step);
                const {key} = event;
                let rating;
                if (key === "ArrowRight" || key === "ArrowUp") rating = value + step;
                else if (key === "ArrowLeft" || key === "ArrowDown") rating = value - step;
                else if (key === "Home") rating = 0;
                else if (key === "End") rating = getRatingMax(state.max);
                else return;
                event.preventDefault();
                this.updateValue(rating);
            },

            updateValue(value) {
                // Publish only committed user changes through the standard binding event.
                this.clearPreview();
                const oldValue = this.normalize(state.value);
                const newValue = this.normalize(value);
                if (oldValue === newValue) return;
                state.value = newValue;
                host.dispatchEvent(new CustomEvent("change", {detail:{oldValue, newValue}, bubbles:true, composed:false}));
            }
        };
    }
};
