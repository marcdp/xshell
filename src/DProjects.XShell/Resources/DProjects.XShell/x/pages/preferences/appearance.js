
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
            <x-datafield type="radios" label="Theme" x-prop:domain="state.themes" x-model="state.theme"></x-datafield>
            <x-datafield type="radios" class="palette" label="Accent color" description="Primary color used for buttons, links and selected elements."
                x-prop:domain="state.colors" x-model="state.accent"></x-datafield>
        </x-datafields>
        <x-button class="anchor" label="Restore default accent" command="restoreAccent"></x-button>
    `,
    state: {
        theme: "system",
        themes: [],
        accent: "",
        colors: [],
    },
    controller({state, events, theme, bus}) {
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
                events.on(bus, "x:theme:changed", sync);
            },
            restoreAccent() {
                // Restore Blue through the same persistence path as a swatch selection.
                theme.setAccent("blue");
            },
        };
    }
};
