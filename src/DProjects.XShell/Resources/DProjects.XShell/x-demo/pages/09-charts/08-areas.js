export default {
    meta: {title: "Areas", description: "Fill baselines and signed stacks, including gaps across tables."},
    template: `
        <h2>Area, bars and line</h2>
        <p>Balance crosses a baseline of 5 and has a gap in March. Hover over the chart to compare the original observations.</p>
        <x-card>
            <x-chart src="dataset:x-demo:chart-series">
                <x-chart-scale name="date" type="time"></x-chart-scale>
                <x-chart-scale name="amount"></x-chart-scale>
                <x-chart-axis scale="date" position="bottom"></x-chart-axis>
                <x-chart-axis scale="amount"></x-chart-axis>
                <x-chart-serie-area name="balance" scale-x="date" scale-y="amount" field-x="date" field-y="balance" baseline="5"></x-chart-serie-area>
                <x-chart-serie-area name="software" scale-x="date" scale-y="amount" field-x="date" field-y="software" line="false"></x-chart-serie-area>
                <x-chart-serie-bars name="hardware" scale-x="date" scale-y="amount" field-x="date" field-y="hardware"></x-chart-serie-bars>
                <x-chart-serie-lines name="forecast" scale-x="date" scale-y="amount" field-x="date" field-y="forecast" markers></x-chart-serie-lines>
                <x-chart-tooltip mode="scale" scale="date"></x-chart-tooltip>
                <x-chart-legend interactive></x-chart-legend>
            </x-chart>
        </x-card>
        <h2>Signed stack across tables</h2>
        <p>March is absent from the adjustments table, so neither area bridges March. Positive and negative amounts stack independently.</p>
        <x-card>
            <x-chart src="dataset:x-demo:chart-series">
                <x-chart-scale name="date" type="time"></x-chart-scale>
                <x-chart-scale name="amount"></x-chart-scale>
                <x-chart-axis scale="date" position="bottom"></x-chart-axis>
                <x-chart-axis scale="amount"></x-chart-axis>
                <x-chart-serie-area name="software" scale-x="date" scale-y="amount" field-x="date" field-y="software" stack="changes" markers></x-chart-serie-area>
                <x-chart-serie-area name="adjustments" table="adjustments" scale-x="date" scale-y="amount" field-x="date" field-y="amount"
                    stack="changes"></x-chart-serie-area>
                <x-chart-tooltip mode="scale" scale="date"></x-chart-tooltip>
                <x-chart-legend interactive></x-chart-legend>
            </x-chart>
        </x-card>
    `
};
