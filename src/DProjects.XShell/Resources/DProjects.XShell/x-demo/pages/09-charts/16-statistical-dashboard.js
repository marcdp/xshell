export default {
    meta: {title: "Statistical dashboard", description: "Explore authored distributions, histogram bins and confidence intervals."},
    template: `
        <x-card>
            <p>The boxplot uses precomputed whiskers and quartiles. The original outliers are supplied in a separate table.</p>
            <x-chart src="dataset:x-demo:chart-statistics">
                <x-chart-title>Processing duration by queue</x-chart-title>
                <x-chart-scale name="queue" type="band"></x-chart-scale>
                <x-chart-scale name="duration"></x-chart-scale>
                <x-chart-axis scale="queue" position="bottom"></x-chart-axis>
                <x-chart-axis scale="duration" label="Milliseconds"></x-chart-axis>
                <x-chart-serie-boxplot table="summaries" name="summaries" label="Distribution" scale-x="queue" scale-y="duration"
                    field-x="group" field-low="low" field-q1="q1" field-median="median" field-q3="q3" field-high="high"></x-chart-serie-boxplot>
                <x-chart-serie-scatter table="outliers" label="Outliers" scale-x="queue" scale-y="duration" field-x="group" field-y="duration"></x-chart-serie-scatter>
                <x-chart-tooltip></x-chart-tooltip>
                <x-chart-selection mode="multiple"></x-chart-selection>
                <x-chart-legend interactive></x-chart-legend>
            </x-chart>
        </x-card>
        <x-card>
            <p>The first histogram uses equal-width count bins. The second uses unequal-width bins with a precomputed density so area represents count.</p>
            <x-chart src="dataset:x-demo:chart-statistics">
                <x-chart-scale name="interval"></x-chart-scale>
                <x-chart-plot name="counts" table="counts">
                    <x-chart-scale name="count"></x-chart-scale>
                    <x-chart-axis scale="count" label="Count"></x-chart-axis>
                    <x-chart-serie-histogram name="counts" label="Equal-width counts" scale-x="interval" scale-y="count"
                        field-from="from" field-to="to" field-value="count"></x-chart-serie-histogram>
                </x-chart-plot>
                <x-chart-plot name="density" table="densities">
                    <x-chart-scale name="density"></x-chart-scale>
                    <x-chart-axis scale="density" label="Count per ms"></x-chart-axis>
                    <x-chart-serie-histogram name="density" label="Unequal-width density" scale-x="interval" scale-y="density"
                        field-from="from" field-to="to" field-value="density"></x-chart-serie-histogram>
                </x-chart-plot>
                <x-chart-axis scale="interval" position="bottom" label="Milliseconds"></x-chart-axis>
                <x-chart-viewport scale="interval" dimension="x" wheel></x-chart-viewport>
                <x-chart-crosshair scale="interval" dimension="x"></x-chart-crosshair>
                <x-chart-tooltip></x-chart-tooltip>
                <x-chart-selection></x-chart-selection>
                <x-chart-legend interactive></x-chart-legend>
            </x-chart>
        </x-card>
        <x-card>
            <p>Confidence limits are authored per sample period. A missing row breaks the band. At period 4 both limits have the same value.</p>
            <x-chart src="dataset:x-demo:chart-statistics">
                <x-chart-title>Confidence limits by sample period</x-chart-title>
                <x-chart-scale name="period"></x-chart-scale>
                <x-chart-scale name="estimate"></x-chart-scale>
                <x-chart-axis scale="period" position="bottom"></x-chart-axis>
                <x-chart-axis scale="estimate"></x-chart-axis>
                <x-chart-serie-range-area table="confidence" name="confidence" label="Confidence interval" scale-x="period" scale-y="estimate"
                    field-x="sample" field-low="lower" field-high="upper" markers></x-chart-serie-range-area>
                <x-chart-tooltip></x-chart-tooltip>
                <x-chart-selection></x-chart-selection>
                <x-chart-legend></x-chart-legend>
            </x-chart>
        </x-card>
    `
};
