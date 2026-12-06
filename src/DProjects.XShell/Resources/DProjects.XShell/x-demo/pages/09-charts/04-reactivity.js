export default {
    meta: {title: "Reactive charts and empty states", description: "Replace a bound DataSet and inspect empty or invalid charts."},
    style: `.compact {max-inline-size: 34rem; block-size: 15rem;}`,
    state: {dataset: {tables: [{name: "orders", rows: [{day: "Mon", total: 14}, {day: "Tue", total: 22}]}]}},
    template: `
        <h2>Reactive data</h2>
        <x-card>
            <x-button x-on:click="addObservation">Add an observation</x-button>
            <x-button x-on:click="clearObservations">Clear observations</x-button>
            <x-chart class="compact" x-prop:value="state.dataset">
                <x-chart-scale name="day" type="band"></x-chart-scale>
                <x-chart-scale name="orders" zero></x-chart-scale>
                <x-chart-axis scale="day" position="bottom" label-rotation="-20"></x-chart-axis>
                <x-chart-axis scale="orders" label="Orders"></x-chart-axis>
                <x-chart-serie-bars x-attr:x-scale="'day'" y-scale="orders" x-attr:x-field="'day'" y-field="total"></x-chart-serie-bars>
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
                state.dataset = {tables: [{name, rows: [...rows, {day: `Day ${next}`, total: 12 + next * 3}]}]};
            },
            clearObservations() {
                state.dataset = {tables: [{name: "orders", rows: []}]};
            }
        };
    }
};
