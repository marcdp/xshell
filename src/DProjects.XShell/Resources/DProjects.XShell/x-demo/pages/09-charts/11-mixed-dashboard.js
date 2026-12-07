export default {
    meta: {title: "Mixed dashboard", description: "Compare revenue history and its current distribution in one chart."},
    state: {selection: []},
    template: `
        <p>Inspect a month in the history plot or a category in the distribution. Selection is shared across the two plots.</p>
        <x-card>
            <x-chart src="dataset:x-demo:chart-series" layout="horizontal">
                <x-chart-title>Revenue overview</x-chart-title>
                <x-chart-plot name="history" weight="2">
                    <x-chart-title align="start">Revenue history</x-chart-title>
                    <x-chart-scale name="date" type="time"></x-chart-scale>
                    <x-chart-scale name="amount" zero></x-chart-scale>
                    <x-chart-axis scale="date" position="bottom"></x-chart-axis>
                    <x-chart-axis scale="amount"></x-chart-axis>
                    <x-chart-grid scale="amount" dimension="y"></x-chart-grid>
                    <x-chart-serie-area name="hardware" scale-x="date" scale-y="amount" field-x="date" field-y="hardware" stack="revenue"></x-chart-serie-area>
                    <x-chart-serie-area name="software" scale-x="date" scale-y="amount" field-x="date" field-y="software" stack="revenue"></x-chart-serie-area>
                    <x-chart-crosshair scale="date" dimension="x"></x-chart-crosshair>
                    <x-chart-tooltip mode="scale" scale="date"></x-chart-tooltip>
                    <x-chart-legend interactive></x-chart-legend>
                </x-chart-plot>
                <x-chart-plot name="distribution" coordinate="none" table="distribution">
                    <x-chart-title align="start">Distribution</x-chart-title>
                    <x-chart-serie-doughnut name="revenue" field-category="category" field-value="amount" inner-radius="0.65"></x-chart-serie-doughnut>
                    <x-chart-tooltip></x-chart-tooltip>
                    <x-chart-legend interactive></x-chart-legend>
                </x-chart-plot>
                <x-chart-selection mode="multiple" x-prop:value="state.selection"></x-chart-selection>
            </x-chart>
            <x-object name="Selected observations" expanded x-prop:value="state.selection"></x-object>
        </x-card>
    `
};
