export default {
    meta: {title: "Chart interactions", description: "Inspect marks, bind selection and compare exact and nearest matches."},
    state: {selection: [], event: null, match: "exact",
        samples: {tables: [
            {name: "planned", rows: [{date: "2026-03-06", amount: 8}, {date: "2026-03-11", amount: 12}, {date: "2026-03-21", amount: 7}]},
            {name: "actual", rows: [{date: "2026-03-06", amount: 6}, {date: "2026-03-12", amount: 10}, {date: "2026-03-21", amount: 5}]}
        ]}},
    template: `
        <h2>Point tooltips and selection</h2>
        <p>Inspect a bar or a line point. Tab to the chart, move with the arrow keys, press Enter to select and Escape to clear.
            Toggle a series with its legend entry, then return to the chart to navigate the remaining observations.</p>
        <x-card>
            <x-button x-on:click="selectFebruary">Select February hardware</x-button>
            <x-chart src="dataset:x-demo:chart-financials" x-on:pointclick="inspect" x-on:selectionchange="inspect" x-on:legendchange="inspect">
                <x-chart-scale name="month" type="band"></x-chart-scale>
                <x-chart-scale name="amount" zero></x-chart-scale>
                <x-chart-axis scale="month" position="bottom"></x-chart-axis>
                <x-chart-axis scale="amount"></x-chart-axis>
                <x-chart-serie-bars name="hardware" scale-x="month" scale-y="amount" field-x="month" field-y="hardware"></x-chart-serie-bars>
                <x-chart-serie-lines name="profit" scale-x="month" scale-y="amount" field-x="month" field-y="profit"></x-chart-serie-lines>
                <x-chart-crosshair scale="amount" dimension="y" snap="none"></x-chart-crosshair>
                <x-chart-tooltip position="top"></x-chart-tooltip>
                <x-chart-selection x-prop:value="state.selection"></x-chart-selection>
                <x-chart-legend interactive></x-chart-legend>
            </x-chart>
            <x-object name="Last chart event" expanded x-prop:value="state.event"></x-object>
        </x-card>
        <h2>Matching across tables</h2>
        <p>Move vertically near March 11 anywhere in the planned plot. Exact matching shows the March 11 plan.
            Switch to nearest matching to include the March 12 result, labeled with its own date.</p>
        <x-card>
            <x-button x-on:click="toggleMatch">Toggle exact and nearest</x-button>
            <x-chip x-text="state.match"></x-chip>
            <x-chart layout="horizontal" x-prop:value="state.samples">
                <x-chart-scale name="timeline" type="time" reverse></x-chart-scale>
                <x-chart-plot name="planned" table="planned">
                    <x-chart-scale name="amount" zero></x-chart-scale>
                    <x-chart-serie-bars label="Planned" orientation="horizontal" scale-x="amount" scale-y="timeline"
                        field-x="amount" field-y="date"></x-chart-serie-bars>
                </x-chart-plot>
                <x-chart-plot name="actual" table="actual">
                    <x-chart-scale name="amount" zero></x-chart-scale>
                    <x-chart-serie-bars label="Actual" orientation="horizontal" scale-x="amount" scale-y="timeline"
                        field-x="amount" field-y="date"></x-chart-serie-bars>
                </x-chart-plot>
                <x-chart-axis scale="timeline" position="left"></x-chart-axis>
                <x-chart-crosshair scale="timeline" dimension="y"></x-chart-crosshair>
                <x-chart-tooltip mode="scale" scale="timeline" dimension="y" x-prop:match="state.match" tolerance="172800000"></x-chart-tooltip>
            </x-chart>
        </x-card>
    `,
    controller({state}) {
        return {
            selectFebruary() {
                // Replace the bound descriptor array to select a specific source row.
                state.selection = [{plot: "@plot-0", series: "hardware", table: "financials", rowIndex: 1}];
            },
            inspect({event}) {
                // Keep the event inspector independent of the chart's selection value.
                state.event = {type: event.type, ...event.detail};
            },
            toggleMatch() {
                state.match = state.match === "exact" ? "nearest" : "exact";
            }
        };
    }
};
