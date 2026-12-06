export default {
    meta: {title: "Financial dashboard", description: "Stacked sales and profit share a timeline, with grids, references and an annotation."},
    style: `.dashboard {block-size: clamp(29rem, 62vw, 37rem);}`,
    template: `
        <p>The grids follow the axis ticks. Stacked revenue and profit use independent value scales and the same timeline.</p>
        <x-card>
            <x-chart class="dashboard" src="dataset:x-demo:chart-financials" layout="vertical">
                <x-chart-title subtitle="Fiscal year 2026">Financial dashboard</x-chart-title>
                <x-chart-scale name="timeline" type="time"></x-chart-scale>
                <x-chart-plot name="sales" weight="2">
                    <x-chart-title align="start">Revenue</x-chart-title>
                    <x-chart-scale name="amount" zero></x-chart-scale>
                    <x-chart-axis scale="amount" label="EUR"></x-chart-axis>
                    <x-chart-grid scale="amount" dimension="y"></x-chart-grid>
                    <x-chart-reference-area scale="amount" dimension="y" from="100" to="150"></x-chart-reference-area>
                    <x-chart-serie-bars scale-x="timeline" scale-y="amount" field-x="date" field-y="hardware" stack="sales"></x-chart-serie-bars>
                    <x-chart-serie-bars scale-x="timeline" scale-y="amount" field-x="date" field-y="software" stack="sales"></x-chart-serie-bars>
                    <x-chart-reference-line scale="amount" dimension="y" value="180" label="Target"></x-chart-reference-line>
                </x-chart-plot>
                <x-chart-plot name="profit">
                    <x-chart-title align="start">Profit</x-chart-title>
                    <x-chart-scale name="amount" zero></x-chart-scale>
                    <x-chart-axis scale="amount"></x-chart-axis>
                    <x-chart-grid scale="amount" dimension="y"></x-chart-grid>
                    <x-chart-serie-lines scale-x="timeline" scale-y="amount" field-x="date" field-y="profit" markers></x-chart-serie-lines>
                    <x-chart-annotation scale-x="timeline" scale-y="amount" value-x="2026-04-04" value-y="52"
                        offset-x="-20" offset-y="14" align="end">New product</x-chart-annotation>
                </x-chart-plot>
                <x-chart-axis scale="timeline" position="bottom" tick-count="4" format='{"month":"short","day":"numeric"}'></x-chart-axis>
                <x-chart-grid scale="timeline" dimension="x"></x-chart-grid>
                <x-chart-legend></x-chart-legend>
            </x-chart>
        </x-card>
    `
};
