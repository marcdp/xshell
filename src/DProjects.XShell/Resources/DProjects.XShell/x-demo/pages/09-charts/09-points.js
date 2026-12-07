export default {
    meta: {title: "Scatter and bubbles", description: "Compare independent points and area-proportional magnitudes."},
    state: {event: null},
    template: `
        <h2>Scatter</h2>
        <p>Two observations share the same coordinates. Keyboard navigation visits both in source order.</p>
        <x-card>
            <x-chart src="dataset:x-demo:chart-series">
                <x-chart-scale name="cost" type="logarithmic" min="1" max="100"></x-chart-scale>
                <x-chart-scale name="usage" min="0" max="70"></x-chart-scale>
                <x-chart-axis scale="cost" position="bottom" label="Cost"></x-chart-axis>
                <x-chart-axis scale="usage" label="Usage"></x-chart-axis>
                <x-chart-serie-scatter table="measurements" scale-x="cost" scale-y="usage" field-x="cost" field-y="usage"></x-chart-serie-scatter>
                <x-chart-tooltip></x-chart-tooltip>
            </x-chart>
        </x-card>
        <h2>Bubble sizes</h2>
        <p>Both series use 0–100 customers as their size domain. Zero magnitudes draw no circle and values above 100 use the maximum radius.</p>
        <x-card>
            <x-chart src="dataset:x-demo:chart-series" x-on:pointclick="inspect">
                <x-chart-scale name="cost" type="logarithmic" min="1" max="160"></x-chart-scale>
                <x-chart-scale name="usage" min="0" max="70"></x-chart-scale>
                <x-chart-axis scale="cost" position="bottom" label="Cost"></x-chart-axis>
                <x-chart-axis scale="usage" label="Usage"></x-chart-axis>
                <x-chart-serie-bubble name="actual" label="Actual" table="measurements" scale-x="cost" scale-y="usage" field-x="cost"
                    field-y="usage" field-size="customers" size-min="0" size-max="100"></x-chart-serie-bubble>
                <x-chart-serie-bubble name="planned" label="Planned" table="measurements" scale-x="cost" scale-y="usage" field-x="cost"
                    field-y="usage" field-size="planned" size-min="0" size-max="100"></x-chart-serie-bubble>
                <x-chart-tooltip></x-chart-tooltip>
                <x-chart-selection mode="multiple"></x-chart-selection>
                <x-chart-legend interactive></x-chart-legend>
            </x-chart>
            <x-object name="Last activated observation" expanded x-prop:value="state.event"></x-object>
        </x-card>
    `,
    controller({state}) {
        return {
            inspect({event}) {
                state.event = event.detail.observation;
            }
        };
    }
};
