export default {
    meta: {title: "Gauges", description: "Read bounded linear and logarithmic gauges."},
    template: `
        <x-card>
            <x-chart src="dataset:x-demo:chart-specialized" layout="horizontal">
                <x-chart-plot name="utilization" coordinate="polar" table="utilization" start-angle="-180" sweep-angle="180">
                    <x-chart-title>Utilization (%)</x-chart-title>
                    <x-chart-scale name="value" min="0" max="100"></x-chart-scale>
                    <x-chart-polar-axis scale="value" dimension="angle" tick-count="4"></x-chart-polar-axis>
                    <x-chart-reference-area scale="value" dimension="angle" from="75" to="90"></x-chart-reference-area>
                    <x-chart-serie-gauge name="utilization" scale-angle="value" field-value="amount"></x-chart-serie-gauge>
                </x-chart-plot>
                <x-chart-plot name="latency" coordinate="polar" table="latency" start-angle="-180" sweep-angle="180">
                    <x-chart-title>Latency (ms)</x-chart-title>
                    <x-chart-scale name="value" type="logarithmic" min="1" max="1000"></x-chart-scale>
                    <x-chart-polar-axis scale="value" dimension="angle" tick-count="4"></x-chart-polar-axis>
                    <x-chart-serie-gauge name="latency" scale-angle="value" field-value="amount" needle="false"></x-chart-serie-gauge>
                </x-chart-plot>
                <x-chart-tooltip></x-chart-tooltip>
                <x-chart-selection></x-chart-selection>
            </x-chart>
        </x-card>
        <x-card>
            <p>Missing and out-of-range values leave their tracks visible. Each gauge has its own explicit range.</p>
            <x-chart src="dataset:x-demo:chart-specialized" layout="horizontal">
                <x-chart-plot name="missing" coordinate="polar" table="missing" start-angle="-180" sweep-angle="180">
                    <x-chart-title>Missing reading</x-chart-title>
                    <x-chart-scale name="value" min="0" max="50"></x-chart-scale>
                    <x-chart-polar-axis scale="value" dimension="angle" tick-count="4"></x-chart-polar-axis>
                    <x-chart-serie-gauge name="missing" scale-angle="value" field-value="amount" show-value="false"></x-chart-serie-gauge>
                </x-chart-plot>
                <x-chart-plot name="outside" coordinate="polar" table="outside" start-angle="-180" sweep-angle="180">
                    <x-chart-title>Out-of-range reading</x-chart-title>
                    <x-chart-scale name="value" min="20" max="100"></x-chart-scale>
                    <x-chart-polar-axis scale="value" dimension="angle" tick-count="4"></x-chart-polar-axis>
                    <x-chart-serie-gauge name="outside" scale-angle="value" field-value="amount"></x-chart-serie-gauge>
                </x-chart-plot>
            </x-chart>
        </x-card>
    `
};
