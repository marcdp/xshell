export default {
    meta: {title: "Lines and mixed charts", description: "Line gaps, shared band centers and independent Y axes."},
    style: `
        .profit {--x-chart-serie-color: #9c4a24; --x-chart-line-width: 3px; --x-chart-marker-radius: 4px;}
        .revenue {--x-chart-serie-color: #3468a6; --x-chart-bar-radius: 4px;}
    `,
    template: `
        <h2>Lines with missing observations</h2>
        <x-card>
            <x-chart src="dataset:x-demo:chart-financials">
                <x-chart-scale name="month" type="point"></x-chart-scale>
                <x-chart-scale name="amount"></x-chart-scale>
                <x-chart-axis scale="month" position="bottom"></x-chart-axis>
                <x-chart-axis scale="amount"></x-chart-axis>
                <x-chart-serie-lines x-attr:x-scale="'month'" y-scale="amount" x-attr:x-field="'month'" y-field="software"></x-chart-serie-lines>
                <x-chart-serie-lines class="profit" markers x-attr:x-scale="'month'" y-scale="amount" x-attr:x-field="'month'" y-field="profit"></x-chart-serie-lines>
            </x-chart>
        </x-card>
        <h2>Bars and lines with separate Y axes</h2>
        <x-card>
            <x-chart src="dataset:x-demo:chart-financials">
                <x-chart-scale name="month" type="band"></x-chart-scale>
                <x-chart-scale name="sales" zero></x-chart-scale>
                <x-chart-scale name="ratio" min="0" max="0.25"></x-chart-scale>
                <x-chart-axis scale="month" position="bottom"></x-chart-axis>
                <x-chart-axis scale="sales" label="Sales"></x-chart-axis>
                <x-chart-axis scale="ratio" position="right" label="Margin" format='{"style":"percent"}'></x-chart-axis>
                <x-chart-serie-bars class="revenue" x-attr:x-scale="'month'" y-scale="sales" x-attr:x-field="'month'" y-field="hardware"></x-chart-serie-bars>
                <x-chart-serie-lines class="profit" markers x-attr:x-scale="'month'" y-scale="ratio" x-attr:x-field="'month'" y-field="margin"></x-chart-serie-lines>
            </x-chart>
        </x-card>
    `
};
