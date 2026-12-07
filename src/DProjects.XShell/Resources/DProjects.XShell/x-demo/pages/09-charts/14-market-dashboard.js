export default {
    meta: {title: "Financial dashboard", description: "Compare synthetic prices and trading volume on the same timeline."},
    state: {candles: true},
    template: `
        <p>Synthetic market data. Dates use elapsed time, including gaps between sessions. Bands and moving averages come from the DataSet.</p>
        <x-card>
            <x-button x-on:click="showCandles">Candlestick</x-button>
            <x-button x-on:click="showOhlc">OHLC</x-button>
            <x-chart src="dataset:x-demo:chart-market" layout="vertical">
                <x-chart-title>Market overview</x-chart-title>
                <x-chart-scale name="timeline" type="time"></x-chart-scale>
                <x-chart-plot name="price" table="prices" weight="3">
                    <x-chart-scale name="price"></x-chart-scale>
                    <x-chart-axis scale="price" label="EUR"></x-chart-axis>
                    <x-chart-grid scale="price" dimension="y"></x-chart-grid>
                    <x-chart-serie-range-area name="range" label="Expected range" scale-x="timeline" scale-y="price"
                        field-x="date" field-low="lowerBand" field-high="upperBand"></x-chart-serie-range-area>
                    <x-chart-serie-lines name="average" label="Moving average" scale-x="timeline" scale-y="price"
                        field-x="date" field-y="average"></x-chart-serie-lines>
                    <x-chart-serie-candlestick name="candles" label="Candlesticks" scale-x="timeline" scale-y="price"
                        field-x="date" field-open="open" field-high="high" field-low="low" field-close="close"
                        x-prop:visible="state.candles"></x-chart-serie-candlestick>
                    <x-chart-serie-ohlc name="ohlc" label="OHLC" scale-x="timeline" scale-y="price"
                        field-x="date" field-open="open" field-high="high" field-low="low" field-close="close"
                        x-prop:visible="!state.candles"></x-chart-serie-ohlc>
                </x-chart-plot>
                <x-chart-plot name="volume" table="volume">
                    <x-chart-scale name="volume" zero></x-chart-scale>
                    <x-chart-axis scale="volume"></x-chart-axis>
                    <x-chart-grid scale="volume" dimension="y"></x-chart-grid>
                    <x-chart-serie-bars name="volume" label="Volume" scale-x="timeline" scale-y="volume"
                        field-x="date" field-y="traded"></x-chart-serie-bars>
                </x-chart-plot>
                <x-chart-axis scale="timeline" position="bottom"></x-chart-axis>
                <x-chart-grid scale="timeline" dimension="x"></x-chart-grid>
                <x-chart-viewport scale="timeline" dimension="x" wheel></x-chart-viewport>
                <x-chart-navigator scale="timeline" dimension="x"></x-chart-navigator>
                <x-chart-crosshair scale="timeline" dimension="x" snap="observation"></x-chart-crosshair>
                <x-chart-tooltip mode="scale" scale="timeline" dimension="x"></x-chart-tooltip>
                <x-chart-selection mode="multiple"></x-chart-selection>
                <x-chart-legend interactive></x-chart-legend>
            </x-chart>
        </x-card>
    `,
    controller({state}) {
        return {
            showCandles() { state.candles = true; },
            showOhlc() { state.candles = false; }
        };
    }
};
