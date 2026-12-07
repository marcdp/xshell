const rows = [
    {month: "Jan", hardware: 42, software: 32}, {month: "Feb", hardware: 48, software: 38},
    {month: "Mar", hardware: 40, software: 46}, {month: "Apr", hardware: 55, software: 51}
];

export default {
    meta: {title: "Chart accessibility", description: "Use the same sales DataSet in an interactive chart and a keyboard-independent table."},
    state: {
        dataset: {tables: [{name: "sales", rows, columns: [{name: "month", label: "Month", type: "string"},
            {name: "hardware", label: "Hardware orders", type: "number"}, {name: "software", label: "Software orders", type: "number"}]}]},
        selected: null
    },
    template: `
        <x-card>
            <p>Tab to the chart and use the arrow keys, Home and End to browse orders. Press Enter or Space to select and Escape to clear.
                Tab to the range controls to change the visible months, or to the legend to show and hide each series.</p>
            <x-chart x-prop:value="state.dataset" accessible-label="Monthly orders by product"
                accessible-description="Hardware and software orders, January through April. A table below lists all source values."
                x-on:selectionchange="selectObservation">
                <x-chart-title>Monthly orders</x-chart-title>
                <x-chart-scale name="month" type="band"></x-chart-scale>
                <x-chart-scale name="orders" zero></x-chart-scale>
                <x-chart-axis scale="month" position="bottom"></x-chart-axis>
                <x-chart-axis scale="orders" label="Orders"></x-chart-axis>
                <x-chart-serie-bars name="hardware" label="Hardware orders" scale-x="month" scale-y="orders"
                    field-x="month" field-y="hardware"></x-chart-serie-bars>
                <x-chart-serie-bars name="software" label="Software orders" scale-x="month" scale-y="orders"
                    field-x="month" field-y="software"></x-chart-serie-bars>
                <x-chart-viewport scale="month" dimension="x" value='["Jan","Mar"]'></x-chart-viewport>
                <x-chart-navigator scale="month" dimension="x"></x-chart-navigator>
                <x-chart-tooltip></x-chart-tooltip>
                <x-chart-selection></x-chart-selection>
                <x-chart-legend interactive></x-chart-legend>
            </x-chart>
        </x-card>
        <x-card>
            <table>
                <caption>Monthly orders: complete source DataSet</caption>
                <thead><tr><th scope="col">Month</th><th scope="col">Hardware orders</th><th scope="col">Software orders</th></tr></thead>
                <tbody>
                    <tr x-for="row in state.dataset.tables[0].rows" x-key="month">
                        <th scope="row">{{ row.month }}</th><td>{{ row.hardware }}</td><td>{{ row.software }}</td>
                    </tr>
                </tbody>
            </table>
            <p x-if="!state.selected">No observation selected.</p>
            <p x-if="state.selected" data-chart-selection-summary>Selected: {{ state.selected.month }} — {{ state.selected.label }}, {{ state.selected.orders }} orders.</p>
        </x-card>
    `,
    controller({state}) {
        return {
            selectObservation({event}) {
                // Present selected source values without intercepting the chart's own live announcements.
                const item = event.detail.value[0];
                state.selected = item ? {month: item.row.month, label: item.series === "hardware" ? "Hardware" : "Software", orders: item.values.y} : null;
            }
        };
    }
};
