export default {
    meta: {title: "Financial navigation", description: "Explore a shared financial timeline with zoom, pan and a range navigator."},
    state: {range: null, selection: [], detail: null},
    template: `
        <p>Scroll over either plot to zoom toward the pointer, then drag to pan. Tab to a navigator handle and use the arrow keys to resize the range.</p>
        <x-card>
            <x-button x-on:click="selectJanuary">Select January hardware</x-button>
            <x-button x-on:click="showQuarter">Show April through June</x-button>
            <x-button x-on:click="resetViewport">Reset viewport</x-button>
            <x-chart src="dataset:x-demo:chart-navigation" layout="vertical">
                <x-chart-title>Financial dashboard</x-chart-title>
                <x-chart-scale name="timeline" type="time"></x-chart-scale>
                <x-chart-plot name="sales" weight="2">
                    <x-chart-title align="start">Revenue</x-chart-title>
                    <x-chart-scale name="amount" zero></x-chart-scale>
                    <x-chart-axis scale="amount"></x-chart-axis>
                    <x-chart-grid scale="amount" dimension="y"></x-chart-grid>
                    <x-chart-serie-bars name="hardware" scale-x="timeline" scale-y="amount" field-x="date" field-y="hardware" stack="sales"></x-chart-serie-bars>
                    <x-chart-serie-bars name="software" scale-x="timeline" scale-y="amount" field-x="date" field-y="software" stack="sales"></x-chart-serie-bars>
                </x-chart-plot>
                <x-chart-plot name="profit" table="profit">
                    <x-chart-title align="start">Profit</x-chart-title>
                    <x-chart-scale name="amount" zero></x-chart-scale>
                    <x-chart-axis scale="amount"></x-chart-axis>
                    <x-chart-serie-lines name="profit" scale-x="timeline" scale-y="amount" field-x="date" field-y="profit"></x-chart-serie-lines>
                </x-chart-plot>
                <x-chart-axis scale="timeline" position="bottom"></x-chart-axis>
                <x-chart-grid scale="timeline" dimension="x"></x-chart-grid>
                <x-chart-viewport scale="timeline" dimension="x" min-span="2592000000" wheel
                    x-prop:value="state.range" x-on:viewportchange="inspectViewport"></x-chart-viewport>
                <x-chart-navigator scale="timeline" dimension="x"></x-chart-navigator>
                <x-chart-crosshair scale="timeline" dimension="x"></x-chart-crosshair>
                <x-chart-tooltip mode="scale" scale="timeline" dimension="x"></x-chart-tooltip>
                <x-chart-selection x-prop:value="state.selection" mode="multiple" x-on:selectionchange="inspectSelection"></x-chart-selection>
                <x-chart-legend interactive></x-chart-legend>
            </x-chart>
            <p>Select January, show April through June, then reset to see how selection survives outside the visible range.</p>
            <x-object name="Last navigation event" expanded x-prop:value="state.detail"></x-object>
        </x-card>
    `,
    controller({state}) {
        return {
            selectJanuary() {
                state.selection = [{plot: "sales", series: "hardware", table: "sales", rowIndex: 0}];
            },
            showQuarter() {
                state.range = ["2026-04-01", "2026-06-30"];
            },
            resetViewport({event}) {
                // Reset through the viewport API and synchronize the bound request.
                event.currentTarget.closest("x-card").querySelector("x-chart-viewport").reset();
                state.range = null;
            },
            inspectViewport({event}) {
                state.range = event.detail.value;
                state.detail = event.detail;
            },
            inspectSelection({event}) {
                state.selection = event.detail.value;
            }
        };
    }
};
