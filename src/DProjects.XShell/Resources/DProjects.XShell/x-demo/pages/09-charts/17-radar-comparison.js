export default {
    meta: {title: "Radar comparison", description: "Compare authored capability scores by angular category."},
    template: `
        <x-card>
            <p>Product B has a missing efficiency score. Its boundary stops at that gap, while Product A has a complete polygon.</p>
            <x-chart src="dataset:x-demo:chart-capabilities">
                <x-chart-title>Capability assessment</x-chart-title>
                <x-chart-plot coordinate="polar">
                    <x-chart-scale name="capability" type="point"></x-chart-scale>
                    <x-chart-scale name="score" min="0" max="100"></x-chart-scale>
                    <x-chart-polar-axis scale="capability" dimension="angle"></x-chart-polar-axis>
                    <x-chart-polar-axis scale="score" dimension="radius" angle="15" tick-count="4"></x-chart-polar-axis>
                    <x-chart-polar-grid scale="capability" dimension="angle"></x-chart-polar-grid>
                    <x-chart-polar-grid scale="score" dimension="radius" shape="polygon" angle-scale="capability"></x-chart-polar-grid>
                    <x-chart-serie-radar name="product-a" label="Product A" scale-angle="capability" scale-radius="score"
                        field-angle="capability" field-radius="a" markers></x-chart-serie-radar>
                    <x-chart-serie-radar name="product-b" label="Product B" scale-angle="capability" scale-radius="score"
                        field-angle="capability" field-radius="b" markers></x-chart-serie-radar>
                    <x-chart-crosshair scale="capability" dimension="angle"></x-chart-crosshair>
                    <x-chart-tooltip mode="scale" scale="capability" dimension="angle"></x-chart-tooltip>
                    <x-chart-legend interactive></x-chart-legend>
                </x-chart-plot>
                <x-chart-selection mode="multiple"></x-chart-selection>
            </x-chart>
        </x-card>
    `
};
