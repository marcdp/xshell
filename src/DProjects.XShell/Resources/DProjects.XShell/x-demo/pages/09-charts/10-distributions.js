export default {
    meta: {title: "Pie and doughnut", description: "Explore circular distributions and category visibility."},
    state: {hidden: []},
    template: `
        <h2>Pie</h2>
        <p>Toggle a legend category to recalculate the visible shares. Use the arrow keys to browse sectors and Enter to select one.</p>
        <x-card>
            <x-chart src="dataset:x-demo:chart-series">
                <x-chart-serie-pie name="revenue" table="distribution" field-category="category" field-value="amount"></x-chart-serie-pie>
                <x-chart-tooltip></x-chart-tooltip>
                <x-chart-selection></x-chart-selection>
                <x-chart-legend interactive></x-chart-legend>
            </x-chart>
        </x-card>
        <h2>Counterclockwise doughnut</h2>
        <p>This ring starts on the right. The Other category has zero revenue and appears only in the legend.</p>
        <x-card>
            <x-button x-on:click="toggleServices">Toggle Services</x-button>
            <x-chart src="dataset:x-demo:chart-series">
                <x-chart-serie-doughnut name="revenue" table="distribution" field-category="category" field-value="amount"
                    start-angle="0" clockwise="false" inner-radius="0.7" x-prop:hidden-categories="state.hidden"></x-chart-serie-doughnut>
                <x-chart-tooltip></x-chart-tooltip>
                <x-chart-legend interactive></x-chart-legend>
            </x-chart>
        </x-card>
        <h2>Full ring and empty distribution</h2>
        <x-card>
            <x-chart src="dataset:x-demo:chart-series" layout="horizontal">
                <x-chart-plot coordinate="none" table="single">
                    <x-chart-title>One category</x-chart-title>
                    <x-chart-serie-doughnut field-category="category" field-value="amount"></x-chart-serie-doughnut>
                    <x-chart-tooltip></x-chart-tooltip>
                </x-chart-plot>
                <x-chart-plot coordinate="none" table="empty">
                    <x-chart-title>No measurements</x-chart-title>
                    <x-chart-serie-pie field-category="category" field-value="amount"></x-chart-serie-pie>
                </x-chart-plot>
            </x-chart>
        </x-card>
    `,
    controller({state}) {
        return {
            toggleServices() {
                state.hidden = state.hidden.length ? [] : ["Services"];
            }
        };
    }
};
