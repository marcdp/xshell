export default {
    meta: {title: "Operational dashboard", description: "Navigate and export a single chart combining statistical, polar, radial and hierarchical marks."},
    style: `.operations-chart {block-size: clamp(60rem, 110vw, 72rem);}`,
    state: {days: ["Mon", "Thu"], exportError: ""},
    template: `
        <x-card>
            <p>Drag across the activity heatmap to pan its visible days. The latency summary shares that range; the polar and hierarchy plots keep their own geometry.</p>
            <x-datafields>
                <x-datafield label="Image background"><select name="chart-background" aria-label="Image background">
                    <option value="">Transparent</option><option value="#f5f0e2">Solid cream</option></select></x-datafield>
                <x-datafield label="PNG pixel ratio"><select name="chart-density" aria-label="PNG pixel ratio">
                    <option value="1">1×</option><option value="1.5">1.5×</option><option value="2">2×</option></select></x-datafield>
                <label><input type="checkbox" name="chart-selection"> Include visible selection</label>
            </x-datafields>
            <x-button x-on:click="downloadSvg">Download SVG</x-button>
            <x-button x-on:click="downloadPng">Download PNG</x-button>
            <p role="status">{{ state.exportError }}</p>
            <x-chart class="operations-chart" src="dataset:x-demo:chart-specialized"
                accessible-description="Activity and latency share a weekday navigator. Other plots show capability scores, utilization, traffic and allocation.">
                <x-chart-title>Operational dashboard</x-chart-title>
                <x-chart-scale name="day" type="band"></x-chart-scale>
                <x-chart-plot name="activity" table="activity" weight="2">
                    <x-chart-scale name="hour" type="band"></x-chart-scale>
                    <x-chart-axis scale="day" position="bottom"></x-chart-axis>
                    <x-chart-viewport scale="day" dimension="x" x-prop:value="state.days"></x-chart-viewport>
                    <x-chart-navigator scale="day" dimension="x" position="bottom"></x-chart-navigator>
                    <x-chart-serie-heatmap name="activity" scale-x="day" scale-y="hour" field-x="day" field-y="hour"
                        field-value="amount"></x-chart-serie-heatmap>
                    <x-chart-color-legend series="activity" position="bottom"></x-chart-color-legend>
                </x-chart-plot>
                <x-chart-plot name="latency" table="latency-summary">
                    <x-chart-scale name="latency"></x-chart-scale>
                    <x-chart-axis scale="latency" label="Latency (ms)"></x-chart-axis>
                    <x-chart-serie-boxplot name="latency" label="Latency summary" scale-x="day" scale-y="latency"
                        field-x="day" field-low="low" field-q1="q1" field-median="median" field-q3="q3" field-high="high"></x-chart-serie-boxplot>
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
    `,
    controller({state}) {
        return {
            downloadSvg({event}) { return this.downloadChart(event, "svg"); },
            downloadPng({event}) { return this.downloadChart(event, "png"); },
            async downloadChart(event, type) {
                // Download only as a result of an explicit Cookbook action.
                const card = event.currentTarget.closest("x-card"), chart = card.querySelector("x-chart");
                const options = {background: card.querySelector("[name=chart-background]").value || null,
                    includeSelection: card.querySelector("[name=chart-selection]").checked};
                state.exportError = "";
                try {
                    if (type === "png") options.pixelRatio = Number(card.querySelector("[name=chart-density]").value);
                    const blob = await (type === "svg" ? chart.exportSvg(options) : chart.exportPng(options));
                    const url = URL.createObjectURL(blob), link = document.createElement("a");
                    try {
                        link.href = url;
                        link.download = `operations.${type}`;
                        link.click();
                    } finally {
                        setTimeout(() => URL.revokeObjectURL(url), 1000);
                    }
                } catch (error) {
                    state.exportError = error.message;
                }
            }
        };
    }
};
