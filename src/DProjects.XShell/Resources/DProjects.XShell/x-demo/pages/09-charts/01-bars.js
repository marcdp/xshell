export default {
    meta: {title: "Bars", description: "Basic, horizontal, grouped and stacked bar charts."},
    dependencies: {financials: "dataset:x-demo:chart-financials"},
    state: {dataset: null},
    template: `
        <h2>Basic bars</h2>
        <x-card>
            <x-chart x-prop:value="state.dataset">
                <x-chart-scale name="month" type="band"></x-chart-scale>
                <x-chart-scale name="sales" zero></x-chart-scale>
                <x-chart-axis scale="month" position="bottom"></x-chart-axis>
                <x-chart-axis scale="sales" label="Hardware"></x-chart-axis>
                <x-chart-serie-bars scale-x="month" scale-y="sales" field-x="month" field-y="hardware"></x-chart-serie-bars>
            </x-chart>
        </x-card>
        <h2>Horizontal bars</h2>
        <x-card>
            <x-chart x-prop:value="state.dataset">
                <x-chart-scale name="month" type="band" reverse></x-chart-scale>
                <x-chart-scale name="sales" zero></x-chart-scale>
                <x-chart-axis scale="month"></x-chart-axis>
                <x-chart-axis scale="sales" position="bottom"></x-chart-axis>
                <x-chart-serie-bars orientation="horizontal" scale-x="sales" scale-y="month" field-x="software" field-y="month"></x-chart-serie-bars>
            </x-chart>
        </x-card>
        <h2>Grouped bars</h2>
        <x-card>
            <x-chart x-prop:value="state.dataset">
                <x-chart-scale name="month" type="band"></x-chart-scale>
                <x-chart-scale name="sales" zero></x-chart-scale>
                <x-chart-axis scale="month" position="bottom"></x-chart-axis>
                <x-chart-axis scale="sales"></x-chart-axis>
                <x-chart-serie-bars scale-x="month" scale-y="sales" field-x="month" field-y="hardware"></x-chart-serie-bars>
                <x-chart-serie-bars scale-x="month" scale-y="sales" field-x="month" field-y="software"></x-chart-serie-bars>
            </x-chart>
        </x-card>
        <h2>Stacked bars</h2>
        <x-card>
            <x-chart x-prop:value="state.dataset">
                <x-chart-scale name="month" type="band"></x-chart-scale>
                <x-chart-scale name="sales" zero></x-chart-scale>
                <x-chart-axis scale="month" position="bottom"></x-chart-axis>
                <x-chart-axis scale="sales"></x-chart-axis>
                <x-chart-serie-bars stack="sales" scale-x="month" scale-y="sales" field-x="month" field-y="hardware"></x-chart-serie-bars>
                <x-chart-serie-bars stack="sales" scale-x="month" scale-y="sales" field-x="month" field-y="software"></x-chart-serie-bars>
            </x-chart>
        </x-card>
        <h2>Positive and negative stacks</h2>
        <x-card>
            <x-chart x-prop:value="state.dataset">
                <x-chart-scale name="month" type="band"></x-chart-scale>
                <x-chart-scale name="sales" zero></x-chart-scale>
                <x-chart-axis scale="month" position="bottom"></x-chart-axis>
                <x-chart-axis scale="sales"></x-chart-axis>
                <x-chart-serie-bars stack="cash" scale-x="month" scale-y="sales" field-x="month" field-y="hardware"></x-chart-serie-bars>
                <x-chart-serie-bars stack="cash" scale-x="month" scale-y="sales" field-x="month" field-y="software"></x-chart-serie-bars>
                <x-chart-serie-bars stack="cash" scale-x="month" scale-y="sales" field-x="month" field-y="cost"></x-chart-serie-bars>
            </x-chart>
        </x-card>
    `,
    controller({dependencies, state}) {
        return {
            load() {
                // Share the same immutable input across all examples on this Page.
                state.dataset = dependencies.financials;
            }
        };
    }
};
