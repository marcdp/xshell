export default {
    meta: {title: "Reactive charts and empty states", description: "Replace a bound DataSet and inspect empty or invalid charts."},
    style: `.compact {max-inline-size: 34rem; block-size: 15rem;}`,
    state: {dataset: {tables: [{name: "orders", rows: [{day: "Mon", total: 14, plan: 17}, {day: "Tue", total: 22, plan: 20}]}]},
        showActual: true, field: "plan"},
    template: `
        <h2>Reactive data</h2>
        <p>Toggle actual orders to see the other series keep its color. Change its field to compare the values.</p>
        <x-card>
            <x-button x-on:click="addObservation">Add an observation</x-button>
            <x-button x-on:click="clearObservations">Clear observations</x-button>
            <x-button x-on:click="toggleActual">Toggle actual orders</x-button>
            <x-button x-on:click="switchField">Switch comparison field</x-button>
            <x-chart class="compact" x-prop:value="state.dataset">
                <x-chart-scale name="day" type="band"></x-chart-scale>
                <x-chart-scale name="orders" zero></x-chart-scale>
                <x-chart-axis scale="day" position="bottom" label-rotation="-20"></x-chart-axis>
                <x-chart-axis scale="orders" label="Orders"></x-chart-axis>
                <x-chart-serie-bars name="actual" scale-x="day" scale-y="orders" field-x="day" field-y="total" x-prop:visible="state.showActual"></x-chart-serie-bars>
                <x-chart-serie-bars label="Comparison" scale-x="day" scale-y="orders" field-x="day" x-prop:field-y="state.field"></x-chart-serie-bars>
            </x-chart>
        </x-card>
        <h2>Invalid scale reference</h2>
        <x-card>
            <x-chart class="compact" x-prop:value="state.dataset">
                <x-chart-axis scale="missing" position="bottom"></x-chart-axis>
            </x-chart>
        </x-card>
    `,
    controller({state}) {
        return {
            addObservation() {
                // Replace the DataSet so bindings detect the change.
                const {name, rows} = state.dataset.tables[0];
                const next = rows.length + 1;
                state.dataset = {tables: [{name, rows: [...rows, {day: `Day ${next}`, total: 12 + next * 3, plan: 14 + next * 3}]}]};
            },
            clearObservations() {
                state.dataset = {tables: [{name: "orders", rows: []}]};
            },
            toggleActual() {
                // Keep both Components mounted while changing which series contributes observations.
                state.showActual = !state.showActual;
            },
            switchField() {
                // Bind a different DataSet column to the comparison series.
                state.field = state.field === "plan" ? "total" : "plan";
            }
        };
    }
};
