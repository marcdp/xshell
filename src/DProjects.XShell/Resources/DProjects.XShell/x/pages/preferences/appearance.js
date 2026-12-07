
export default {
    contract: {
        description: "Appearance",
        events: {},
        properties: {},
        methods: {}
    },
    meta: { 
        title: "Appearance",
        description: "Customize the appearance of the application."
    },
    style: `
        :scope {display:block;}
    `,
    template: `
        <x-datafields>
            <x-datafield type="radios" label="Theme" x-prop:domain="state.themes" x-model="state.theme" description="Select the application theme."></x-datafield>
            <x-datafield type="radios" class="palette" label="Accent color" description="Primary color used for buttons, links and selected elements."
                x-prop:domain="state.colors" x-model="state.accent"></x-datafield>
            <x-datafield type="radios" label="Animations" description="Control interface animations and transitions."
                domain="default=Default|reduced=Reduced" x-model="state.animations" ref="animations"></x-datafield>
        </x-datafields>
    `,
    state: {
        theme: "system",
        themes: [],
        accent: "",
        colors: [],
        animations: "default",
    },
    controller({state, events, theme, bus, page}) {
        return {
            load() {
                // Use the palette's CSS colors as radio values and keep IDs in the service.
                const accents = theme.getAccents();
                state.themes = theme.getModes().map(mode => ({
                    value: mode,
                    label: mode.charAt(0).toUpperCase() + mode.slice(1)
                }));
                state.colors = accents.map(({color, label}) => ({value: color, label}));
                const sync = () => {
                    state.theme = theme.mode;
                    state.accent = accents.find(option => option.id === theme.accent)?.color ?? "";
                    if (state.animations === theme.animations) return;
                    state.animations = theme.animations;
                    // A service change can reverse a radio click before the next render.
                    const animations = page.host?.querySelector('x-datafield[ref="animations"]');
                    if (animations && animations.value !== state.animations) animations.value = state.animations;
                };
                sync();

                // Service updates also change state, so forward only new selections.
                events.on(state, "change:theme", () => {
                    if (state.theme !== theme.mode) theme.setMode(state.theme);
                });
                events.on(state, "change:accent", () => {
                    const selected = accents.find(option => option.color === state.accent);
                    if (selected && selected.id !== theme.accent) theme.setAccent(selected.id);
                });
                events.on(state, "change:animations", () => {
                    if (state.animations !== theme.animations) theme.setAnimations(state.animations);
                });
                events.on(bus, "x:theme:changed", sync);
            }            
        };
    }
};
