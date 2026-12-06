export default {
    meta: {title: "Plots and shared scales", description: "Independent plots with one shared timeline."},
    style: `
        .timeline {block-size: clamp(24rem, 55vw, 34rem); --x-chart-axis-label-font-size: 11px;}
    `,
    template: `
        <h2>Revenue and profit on one timeline</h2>
        <p>The upper plot groups revenue bars and leaves room for the first and last group automatically. Both plots use the same timeline, with ticks on UTC month boundaries.</p>
        <x-card>
            <x-chart class="timeline" src="dataset:x-demo:chart-financials" layout="vertical" gap="12">
                <x-chart-scale name="timeline" type="time"></x-chart-scale>
                <x-chart-plot name="sales" table="financials" weight="2">
                    <x-chart-scale name="amount" zero></x-chart-scale>
                    <x-chart-axis scale="amount" label="Revenue"></x-chart-axis>
                    <x-chart-serie-bars scale-x="timeline" scale-y="amount" field-x="date" field-y="hardware"></x-chart-serie-bars>
                    <x-chart-serie-bars scale-x="timeline" scale-y="amount" field-x="date" field-y="software"></x-chart-serie-bars>
                </x-chart-plot>
                <x-chart-plot name="profit" table="financials">
                    <x-chart-scale name="amount"></x-chart-scale>
                    <x-chart-axis scale="amount" label="Profit"></x-chart-axis>
                    <x-chart-serie-lines markers scale-x="timeline" scale-y="amount" field-x="date" field-y="profit"></x-chart-serie-lines>
                </x-chart-plot>
                <x-chart-axis scale="timeline" position="bottom" tick-count="4" format='{"month":"short","day":"numeric"}'></x-chart-axis>
            </x-chart>
        </x-card>
        <h2>Side-by-side plots</h2>
        <x-card>
            <x-chart src="dataset:x-demo:chart-financials" layout="horizontal">
                <x-chart-scale name="sales" zero></x-chart-scale>
                <x-chart-plot name="hardware">
                    <x-chart-scale name="month" type="band"></x-chart-scale>
                    <x-chart-axis scale="month" position="bottom"></x-chart-axis>
                    <x-chart-serie-bars scale-x="month" scale-y="sales" field-x="month" field-y="hardware"></x-chart-serie-bars>
                </x-chart-plot>
                <x-chart-plot name="software">
                    <x-chart-scale name="month" type="band"></x-chart-scale>
                    <x-chart-axis scale="month" position="bottom"></x-chart-axis>
                    <x-chart-serie-bars scale-x="month" scale-y="sales" field-x="month" field-y="software"></x-chart-serie-bars>
                </x-chart-plot>
                <x-chart-axis scale="sales" label="Sales"></x-chart-axis>
            </x-chart>
        </x-card>
    `
};
