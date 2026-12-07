export default {
    meta: {title: "Flows and networks", description: "Explore weighted flows and cyclic, directed relationships."},
    style: `.relationship-chart {block-size: clamp(32rem, 70vw, 40rem);}`,
    state: {layout: "circle", event: null},
    template: `
        <x-card>
            <p>The Queue receives more flow than it sends. In the network, Gateway and Queue have parallel and reciprocal edges,
                and Monitor is isolated. Select a node or edge to inspect its actual source table and row.</p>
            <x-button x-on:click="toggleLayout">Toggle circular / fixed layout</x-button>
            <x-chip x-text="state.layout"></x-chip>
            <x-chart class="relationship-chart" src="dataset:x-demo:chart-relationships" x-on:pointclick="inspect" x-on:selectionchange="inspect">
                <x-chart-plot name="flows" coordinate="none">
                    <x-chart-title>Data flows</x-chart-title>
                    <x-chart-serie-sankey name="flows" table="nodes" edge-table="flows" field-id="id" field-label="name"
                        field-source="source" field-target="target" field-value="amount"></x-chart-serie-sankey>
                </x-chart-plot>
                <x-chart-plot name="dependencies" coordinate="none">
                    <x-chart-title>Service dependencies</x-chart-title>
                    <x-chart-serie-network name="dependencies" table="nodes" edge-table="dependencies" field-id="id" field-label="name"
                        field-source="source" field-target="target" field-x="x" field-y="y" x-prop:layout="state.layout" directed></x-chart-serie-network>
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
            toggleLayout() {
                // Reuse the same source observations in both graphical arrangements.
                state.layout = state.layout === "circle" ? "fixed" : "circle";
            },
            inspect({event}) {
                // Display defensive point and selection event payloads with the existing object viewer.
                state.event = {type: event.type, ...event.detail};
            }
        };
    }
};
