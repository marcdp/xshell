export default {
    meta: {title: "Financial marks", description: "Read price ranges on a logarithmic scale with uniform session spacing."},
    template: `
        <p>Synthetic prices on a logarithmic scale. The point scale gives each observed session equal space. Hollow candle bodies indicate a rise.
            A horizontal mark represents an unchanged price.</p>
        <x-card>
            <x-chart src="dataset:x-demo:chart-market">
                <x-chart-title>Prices by trading session</x-chart-title>
                <x-chart-scale name="session" type="point"></x-chart-scale>
                <x-chart-scale name="price" type="logarithmic"></x-chart-scale>
                <x-chart-axis scale="session" position="bottom"></x-chart-axis>
                <x-chart-axis scale="price" label="EUR"></x-chart-axis>
                <x-chart-serie-candlestick name="candles" label="Candlesticks" scale-x="session" scale-y="price"
                    field-x="date" field-open="open" field-high="high" field-low="low" field-close="close"></x-chart-serie-candlestick>
                <x-chart-serie-ohlc name="ohlc" label="OHLC" visible="false" scale-x="session" scale-y="price"
                    field-x="date" field-open="open" field-high="high" field-low="low" field-close="close"></x-chart-serie-ohlc>
                <x-chart-viewport scale="session" dimension="x" wheel></x-chart-viewport>
                <x-chart-tooltip></x-chart-tooltip>
                <x-chart-selection></x-chart-selection>
                <x-chart-legend interactive></x-chart-legend>
            </x-chart>
        </x-card>
    `
};
