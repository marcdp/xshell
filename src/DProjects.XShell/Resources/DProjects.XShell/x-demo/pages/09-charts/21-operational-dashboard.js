export default {
    meta: {title: "Operational dashboard", description: "Combine Cartesian, polar, radial and hierarchical marks in one chart."},
    style: `.operations-chart {block-size: clamp(52rem, 100vw, 64rem);}`,
    state: {days: ["Mon", "Thu"]},
    template: `
        <x-card>
            <p>Drag across the activity heatmap to pan its visible days; the other plots retain their own geometry.</p>
            <x-chart class="operations-chart" src="dataset:x-demo:chart-specialized">
                <x-chart-title>Operational dashboard</x-chart-title>
                <x-chart-plot name="activity" table="activity" weight="2">
                    <x-chart-scale name="day" type="band"></x-chart-scale>
                    <x-chart-scale name="hour" type="band"></x-chart-scale>
                    <x-chart-axis scale="day" position="bottom"></x-chart-axis>
                    <x-chart-viewport scale="day" dimension="x" x-prop:value="state.days"></x-chart-viewport>
                    <x-chart-navigator scale="day" dimension="x" position="bottom"></x-chart-navigator>
                    <x-chart-serie-heatmap name="activity" scale-x="day" scale-y="hour" field-x="day" field-y="hour"
                        field-value="amount"></x-chart-serie-heatmap>
                    <x-chart-color-legend series="activity" position="bottom"></x-chart-color-legend>
                </x-chart-plot>
                <x-chart-plot name="capabilities" coordinate="polar" table="scores">
                    <x-chart-scale name="category" type="point"></x-chart-scale>
                    <x-chart-scale name="score" min="0" max="100"></x-chart-scale>
                    <x-chart-polar-axis scale="category" dimension="angle"></x-chart-polar-axis>
                    <x-chart-polar-grid scale="score" dimension="radius"></x-chart-polar-grid>
                    <x-chart-serie-radar name="capabilities" scale-angle="category" scale-radius="score"
                        field-angle="category" field-radius="score" markers></x-chart-serie-radar>
                </x-chart-plot>
                <x-chart-plot name="utilization" coordinate="polar" table="utilization" start-angle="-180" sweep-angle="180">
                    <x-chart-scale name="utilization" min="0" max="100"></x-chart-scale>
                    <x-chart-serie-gauge name="utilization" scale-angle="utilization" field-value="amount"></x-chart-serie-gauge>
                </x-chart-plot>
                <x-chart-plot name="traffic" coordinate="none" table="distribution">
                    <x-chart-serie-doughnut name="traffic" field-category="category" field-value="amount"></x-chart-serie-doughnut>
                </x-chart-plot>
                <x-chart-plot name="allocation" coordinate="none" table="operations">
                    <x-chart-title>Operations allocation</x-chart-title>
                    <x-chart-serie-treemap name="allocation" field-id="id" field-parent="parent" field-label="name"
                        field-value="amount"></x-chart-serie-treemap>
                </x-chart-plot>
                <x-chart-tooltip></x-chart-tooltip>
                <x-chart-selection mode="multiple"></x-chart-selection>
                <x-chart-legend interactive></x-chart-legend>
            </x-chart>
        </x-card>
    `
};
