export default {
    meta: {title: "Polar charts", description: "Compare sector bars and angular scatter on mathematical scales."},
    template: `
        <x-card>
            <p>The direction and radius scales are shared. Each plot draws synchronized guides inside its own angular frame.</p>
            <x-chart src="dataset:x-demo:chart-specialized" layout="horizontal">
                <x-chart-scale name="direction" type="band" reverse></x-chart-scale>
                <x-chart-scale name="reading" min="0" max="20"></x-chart-scale>
                <x-chart-polar-axis scale="direction" dimension="angle"></x-chart-polar-axis>
                <x-chart-polar-grid scale="reading" dimension="radius" tick-interval="5"></x-chart-polar-grid>
                <x-chart-crosshair scale="direction" dimension="angle"></x-chart-crosshair>
                <x-chart-crosshair scale="reading" dimension="radius" snap="none"></x-chart-crosshair>
                <x-chart-tooltip mode="scale" scale="direction" dimension="angle"></x-chart-tooltip>
                <x-chart-selection mode="multiple"></x-chart-selection>
                <x-chart-plot coordinate="polar" table="directions">
                    <x-chart-title>Observations by direction</x-chart-title>
                    <x-chart-reference-area scale="direction" dimension="angle" from="NE" to="SE"></x-chart-reference-area>
                    <x-chart-serie-polar-bars name="count" scale-angle="direction" scale-radius="reading"
                        field-angle="direction" field-radius="count"></x-chart-serie-polar-bars>
                </x-chart-plot>
                <x-chart-plot coordinate="polar" table="directions" start-angle="-150" sweep-angle="300" clockwise="false">
                    <x-chart-title>Peak readings</x-chart-title>
                    <x-chart-reference-line scale="reading" dimension="radius" value="10" label="Threshold"></x-chart-reference-line>
                    <x-chart-reference-area scale="reading" dimension="radius" from="10" to="15"></x-chart-reference-area>
                    <x-chart-serie-polar-scatter name="peak" scale-angle="direction" scale-radius="reading"
                        field-angle="direction" field-radius="peak"></x-chart-serie-polar-scatter>
                </x-chart-plot>
            </x-chart>
        </x-card>
        <x-card>
            <x-chart src="dataset:x-demo:chart-specialized">
                <x-chart-title>Continuous angle and logarithmic radius</x-chart-title>
                <x-chart-plot coordinate="polar" table="angles" start-angle="-160" sweep-angle="220">
                    <x-chart-scale name="angle" min="0" max="90"></x-chart-scale>
                    <x-chart-scale name="radius" type="logarithmic" min="1" max="100" reverse></x-chart-scale>
                    <x-chart-polar-axis scale="angle" dimension="angle" tick-interval="15"></x-chart-polar-axis>
                    <x-chart-polar-grid scale="angle" dimension="angle"></x-chart-polar-grid>
                    <x-chart-reference-line scale="angle" dimension="angle" value="50"></x-chart-reference-line>
                    <x-chart-serie-polar-scatter scale-angle="angle" scale-radius="radius" field-angle="angle" field-radius="radius"></x-chart-serie-polar-scatter>
                    <x-chart-tooltip></x-chart-tooltip>
                </x-chart-plot>
                <x-chart-selection></x-chart-selection>
            </x-chart>
        </x-card>
    `
};
