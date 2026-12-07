export default {
    meta: {title: "Hierarchies", description: "Compare allocation, proportions and explicit parent-child links from the same table."},
    style: `.hierarchy-chart {block-size: clamp(42rem, 85vw, 52rem);}`,
    state: {depth: null, event: null},
    template: `
        <x-card>
            <p>All three plots show the same forest. Area and angle encode leaf magnitudes; the tree shows links without weights.</p>
            <x-button x-on:click="toggleDepth">Toggle depth limit</x-button>
            <x-chart class="hierarchy-chart" src="dataset:x-demo:chart-hierarchy" x-on:pointclick="inspect" x-on:selectionchange="inspect">
                <x-chart-plot name="allocation" coordinate="none">
                    <x-chart-title>Resource allocation</x-chart-title>
                    <x-chart-serie-treemap name="allocation" field-id="id" field-parent="parent" field-label="name"
                        field-value="amount" x-prop:max-depth="state.depth"></x-chart-serie-treemap>
                </x-chart-plot>
                <x-chart-plot name="distribution" coordinate="none">
                    <x-chart-title>Hierarchical proportions</x-chart-title>
                    <x-chart-serie-sunburst name="distribution" field-id="id" field-parent="parent" field-label="name"
                        field-value="amount" x-prop:max-depth="state.depth"></x-chart-serie-sunburst>
                </x-chart-plot>
                <x-chart-plot name="structure" coordinate="none">
                    <x-chart-title>Organization</x-chart-title>
                    <x-chart-serie-tree name="structure" field-id="id" field-parent="parent" field-label="name"
                        x-prop:max-depth="state.depth"></x-chart-serie-tree>
                </x-chart-plot>
                <x-chart-tooltip></x-chart-tooltip>
                <x-chart-selection mode="multiple"></x-chart-selection>
                <x-chart-legend interactive></x-chart-legend>
            </x-chart>
            <x-object name="Last chart event" expanded x-prop:value="state.event"></x-object>
        </x-card>
    `,
    controller({state}) {
        return {
            toggleDepth() {
                // Change only the visible depth, leaving source values and proportions unchanged.
                state.depth = state.depth == null ? 1 : null;
            },
            inspect({event}) {
                // Keep the emitted snapshot separate from the chart's selection.
                state.event = {type: event.type, ...event.detail};
            }
        };
    }
};
