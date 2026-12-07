export default {
    meta: {title: "Heatmaps", description: "Explore numerical color and categorical navigation."},
    template: `
        <x-card>
            <p>Zero is a measured value. Empty cells have no reading. The legend uses the same fixed color range while you zoom or pan the weekdays.</p>
            <x-chart src="dataset:x-demo:chart-specialized">
                <x-chart-scale name="day" type="band" padding="0.05"></x-chart-scale>
                <x-chart-scale name="hour" type="band" padding="0.05"></x-chart-scale>
                <x-chart-axis scale="day" position="bottom"></x-chart-axis>
                <x-chart-axis scale="hour"></x-chart-axis>
                <x-chart-serie-heatmap table="activity" name="activity" scale-x="day" scale-y="hour" field-x="day" field-y="hour"
                    field-value="amount" color-min="-40" color-max="80"></x-chart-serie-heatmap>
                <x-chart-viewport scale="day" dimension="x" wheel></x-chart-viewport>
                <x-chart-navigator scale="day" dimension="x"></x-chart-navigator>
                <x-chart-color-legend series="activity"></x-chart-color-legend>
                <x-chart-crosshair scale="day" dimension="x"></x-chart-crosshair>
                <x-chart-tooltip></x-chart-tooltip>
                <x-chart-selection mode="multiple"></x-chart-selection>
                <x-chart-legend interactive></x-chart-legend>
            </x-chart>
        </x-card>
        <x-card>
            <x-chart src="dataset:x-demo:chart-specialized">
                <x-chart-title>Uniform zero values</x-chart-title>
                <x-chart-scale name="day" type="band"></x-chart-scale>
                <x-chart-scale name="hour" type="band"></x-chart-scale>
                <x-chart-serie-heatmap table="constant" name="constant" scale-x="day" scale-y="hour"
                    field-x="day" field-y="hour" field-value="amount"></x-chart-serie-heatmap>
                <x-chart-color-legend series="constant" label="Change" position="bottom"></x-chart-color-legend>
                <x-chart-tooltip></x-chart-tooltip>
            </x-chart>
        </x-card>
    `
};
