export default {
    meta: {title: "Lines and mixed charts", description: "Line gaps, shared band centers and independent Y axes."},
    style: `
        .profit {--x-chart-serie-color: #9c4a24; --x-chart-line-width: 3px; --x-chart-marker-radius: 4px;}
        .revenue {--x-chart-serie-color: #3468a6; --x-chart-bar-radius: 4px;}
    `,
    state: {level: {tables: [{name: "levels", rows: [
        {day: "Mon", level: 0}, {day: "Tue", level: null}, {day: "Wed", level: 0}, {day: "Thu", level: null}, {day: "Fri", level: 0}
    ]}]}},
    template: `
        <h2>Lines with missing observations</h2>
        <x-card>
            <x-chart src="dataset:x-demo:chart-financials">
                <x-chart-scale name="month" type="point"></x-chart-scale>
                <x-chart-scale name="amount"></x-chart-scale>
                <x-chart-axis scale="month" position="bottom"></x-chart-axis>
                <x-chart-axis scale="amount"></x-chart-axis>
                <x-chart-serie-lines scale-x="month" scale-y="amount" field-x="month" field-y="software"></x-chart-serie-lines>
                <x-chart-serie-lines class="profit" markers scale-x="month" scale-y="amount" field-x="month" field-y="profit"></x-chart-serie-lines>
            </x-chart>
        </x-card>
        <h2>Constant values and isolated points</h2>
        <p>The numerical scale expands around zero. Readings separated by missing days appear as points.</p>
        <x-card>
            <x-chart x-prop:value="state.level">
                <x-chart-scale name="day" type="point"></x-chart-scale>
                <x-chart-scale name="level"></x-chart-scale>
                <x-chart-axis scale="day" position="bottom"></x-chart-axis>
                <x-chart-axis scale="level"></x-chart-axis>
                <x-chart-serie-lines scale-x="day" scale-y="level" field-x="day" field-y="level"></x-chart-serie-lines>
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
                <x-chart-serie-bars class="revenue" scale-x="month" scale-y="sales" field-x="month" field-y="hardware"></x-chart-serie-bars>
                <x-chart-serie-lines class="profit" markers scale-x="month" scale-y="ratio" field-x="month" field-y="margin"></x-chart-serie-lines>
            </x-chart>
        </x-card>
    `
};
