export default {
    meta: {title: "Viewport scales", description: "Navigate logarithmic, linear and categorical scales alongside a radial plot."},
    template: `
        <h2>Independent numerical viewports</h2>
        <p>The bottom navigator controls logarithmic Cost. The right navigator controls linear Usage.
            Drag the chart to pan both axes, or drag an individual navigator handle to zoom only its axis.</p>
        <x-card>
            <x-chart src="dataset:x-demo:chart-series">
                <x-chart-scale name="cost" type="logarithmic" min="1" max="200"></x-chart-scale>
                <x-chart-scale name="usage" min="0" max="70"></x-chart-scale>
                <x-chart-axis scale="cost" position="bottom"></x-chart-axis>
                <x-chart-axis scale="usage"></x-chart-axis>
                <x-chart-serie-scatter table="measurements" scale-x="cost" scale-y="usage" field-x="cost" field-y="usage"></x-chart-serie-scatter>
                <x-chart-serie-bubble table="measurements" label="Actual" scale-x="cost" scale-y="usage" field-x="cost" field-y="usage"
                    field-size="customers"></x-chart-serie-bubble>
                <x-chart-viewport scale="cost" dimension="x" min-span="2" value="[4,100]" wheel></x-chart-viewport>
                <x-chart-viewport scale="usage" dimension="y" min-span="10" value="[10,60]" wheel></x-chart-viewport>
                <x-chart-navigator scale="cost" dimension="x"></x-chart-navigator>
                <x-chart-navigator scale="usage" dimension="y" position="right"></x-chart-navigator>
                <x-chart-tooltip></x-chart-tooltip>
                <x-chart-selection></x-chart-selection>
                <x-chart-legend interactive></x-chart-legend>
            </x-chart>
        </x-card>
        <h2>Categorical range and radial distribution</h2>
        <p>Move through the monthly categories with the bottom navigator. The distribution uses its own source values.</p>
        <x-card>
            <x-chart src="dataset:x-demo:chart-financials" layout="horizontal">
                <x-chart-scale name="month" type="band"></x-chart-scale>
                <x-chart-viewport scale="month" dimension="x" value='["Feb","Apr"]' wheel></x-chart-viewport>
                <x-chart-plot name="history" weight="2">
                    <x-chart-scale name="amount" zero></x-chart-scale>
                    <x-chart-axis scale="month" position="bottom"></x-chart-axis>
                    <x-chart-axis scale="amount"></x-chart-axis>
                    <x-chart-serie-area scale-x="month" scale-y="amount" field-x="month" field-y="software" markers></x-chart-serie-area>
                    <x-chart-navigator scale="month" dimension="x"></x-chart-navigator>
                </x-chart-plot>
                <x-chart-plot name="summary" coordinate="none">
                    <x-chart-serie-doughnut field-category="month" field-value="hardware" inner-radius="0.55"></x-chart-serie-doughnut>
                </x-chart-plot>
                <x-chart-tooltip></x-chart-tooltip>
            </x-chart>
        </x-card>
    `
};
