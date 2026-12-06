export default {
    meta: {title: "Chart presentation", description: "Compose legends, scale guides, reactive labels and tightly spaced numerical ticks."},
    style: `.compact {max-inline-size: 25rem;} .calendar {block-size: 25rem;}`,
    state: {
        target: 140, showSoftware: true, title: "Revenue by month",
        precision: {tables: [{name: "measurements", rows: [{sample: "A", reading: 1000000000}, {sample: "B", reading: 1000000001}]}]}
    },
    template: `
        <h2>Categorical intervals and reactive guides</h2>
        <x-card>
            <x-button x-on:click="changeTarget">Change target and title</x-button>
            <x-button x-on:click="toggleSoftware">Toggle Software</x-button>
            <x-chart class="compact" src="dataset:x-demo:chart-financials">
                <x-chart-title x-text="state.title"></x-chart-title>
                <x-chart-scale name="month" type="band"></x-chart-scale>
                <x-chart-scale name="revenue" zero></x-chart-scale>
                <x-chart-axis scale="month" position="bottom"></x-chart-axis>
                <x-chart-axis scale="revenue"></x-chart-axis>
                <x-chart-grid scale="revenue" dimension="y"></x-chart-grid>
                <x-chart-reference-area scale="month" dimension="x" from="Feb" to="Apr" label="Campaign"></x-chart-reference-area>
                <x-chart-serie-bars label="Hardware subscriptions" scale-x="month" scale-y="revenue" field-x="month" field-y="hardware"></x-chart-serie-bars>
                <x-chart-serie-bars label="Software subscriptions" scale-x="month" scale-y="revenue" field-x="month" field-y="software"
                    x-prop:visible="state.showSoftware"></x-chart-serie-bars>
                <x-chart-serie-lines label="Reported profit" scale-x="month" scale-y="revenue" field-x="month" field-y="profit"></x-chart-serie-lines>
                <x-chart-reference-line scale="revenue" dimension="y" x-prop:value="state.target" label="Target"></x-chart-reference-line>
                <x-chart-legend></x-chart-legend>
            </x-chart>
        </x-card>
        <h2>Temporal references and plot legends</h2>
        <x-card>
            <x-chart class="calendar" src="dataset:x-demo:chart-financials">
                <x-chart-scale name="timeline" type="time"></x-chart-scale>
                <x-chart-plot name="profit">
                    <x-chart-scale name="amount"></x-chart-scale>
                    <x-chart-serie-lines scale-x="timeline" scale-y="amount" field-x="date" field-y="profit"></x-chart-serie-lines>
                    <x-chart-legend position="right" align="start"></x-chart-legend>
                </x-chart-plot>
                <x-chart-plot name="cost">
                    <x-chart-scale name="amount"></x-chart-scale>
                    <x-chart-serie-lines scale-x="timeline" scale-y="amount" field-x="date" field-y="cost"></x-chart-serie-lines>
                    <x-chart-legend position="left" align="end"></x-chart-legend>
                </x-chart-plot>
                <x-chart-reference-area scale="timeline" dimension="x" from="2026-03-01" to="2026-04-01" label="Review"></x-chart-reference-area>
                <x-chart-reference-line scale="timeline" dimension="x" value="2026-04-04" label="Release" layer="background"></x-chart-reference-line>
                <x-chart-axis scale="timeline" position="bottom" tick-count="4" format='{"month":"short","day":"numeric"}'></x-chart-axis>
                <x-chart-grid scale="timeline" dimension="x"></x-chart-grid>
                <x-chart-legend position="top"></x-chart-legend>
            </x-chart>
        </x-card>
        <h2>Adaptive numerical labels</h2>
        <x-card>
            <x-chart x-prop:value="state.precision">
                <x-chart-scale name="sample" type="point"></x-chart-scale>
                <x-chart-scale name="reading" nice="false"></x-chart-scale>
                <x-chart-axis scale="sample" position="bottom"></x-chart-axis>
                <x-chart-axis scale="reading"></x-chart-axis>
                <x-chart-grid scale="reading" dimension="y"></x-chart-grid>
                <x-chart-serie-lines scale-x="sample" scale-y="reading" field-x="sample" field-y="reading" markers></x-chart-serie-lines>
            </x-chart>
        </x-card>
    `,
    controller({state}) {
        return {
            changeTarget() {
                // Update both a graphical value and the text authored in the title.
                state.target = state.target === 140 ? 165 : 140;
                state.title = `Revenue by month · target ${state.target}`;
            },
            toggleSoftware() {
                // Keep the series mounted so its legend symbol retains the same color.
                state.showSoftware = !state.showSoftware;
            }
        };
    }
};
