import assert from "node:assert/strict";
import test from "node:test";
import {calculateDomain, parseTime, project, scaleDefinition, tickValues} from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-charts/utils/chart-scales.js";
import {coordinateSeries} from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-charts/utils/chart-coordinator.js";
import {chartLayout} from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-charts/utils/chart-layout.js";

function scale(type, values = [], options = {}) {
    const scale = scaleDefinition({name: type, type, nice: true, ...options});
    values.forEach(value => scale.values.add(scale.parse(value)));
    scale.domain = calculateDomain(scale);
    return scale;
}

test("linear scale preserves explicit boundaries and supports reverse, constant and empty domains", () => {
    const amount = scale("linear", [1.01, 9.91], {min: 0.19, reverse: true});
    assert.deepEqual(amount.domain, [0.19, 10]);
    assert.equal(project(amount, 0, 100).map(0.19), 100);
    assert.equal(project(amount, 0, 100).map(10), 0);
    assert.deepEqual(scale("linear", [], {domain: [2.41, 2.45], zero: true}).domain, [2.41, 2.45]);
    assert.deepEqual(scale("linear", [17]).domain, [17, 17]);
    assert.equal(project(scale("linear", [17]), 10, 90).map(17), 50);
    assert.deepEqual(scale("linear").domain, [0, 1]);
    assert.deepEqual(tickValues(scale("linear", [], {domain: [-3, 5]}), null, 2), [-2, 0, 2, 4]);
    assert.throws(() => scale("linear", [Infinity]), /Invalid linear/);
    assert.throws(() => scale("linear", ["3"]), /Invalid linear/);
    assert.throws(() => scale("linear", [], {domain: [1, 2], min: 1}), /either/);
    assert.throws(() => scale("linear", [], {min: 2, max: 1}), /ascending/);
});

test("point and band mappings preserve category order, use centers and handle empty domains", () => {
    const band = scale("band", ["B", "A", "B"], {padding: 0.2});
    assert.deepEqual(band.domain, ["B", "A"]);
    assert.equal(project(band, 0, 100).bandwidth, 40);
    assert.equal(project(band, 0, 100).map("B"), 25);
    assert.equal(project(band, 0, 100).map("A"), 75);
    assert.deepEqual(scale("point", ["A", "B"], {domain: ["B", "A"]}).domain, ["B", "A"]);
    assert.equal(project(scale("point", ["A"]), 100, 0).map("A"), 50);
    assert.ok(Number.isNaN(project(scale("band"), 0, 100).map("A")));
    assert.throws(() => scale("band", [], {domain: ["A", "A"]}), /duplicate/);
    assert.throws(() => scale("band", [], {padding: 1}), /padding/);
    assert.throws(() => tickValues(band, null, 1), /tick-interval/);
});

test("time parses deterministic UTC values and logarithmic scales validate positive domains", () => {
    assert.equal(parseTime("2026-03-01"), parseTime("2026-02-28T19:00:00-05:00"));
    for (const invalid of ["2026-02-29", "03/01/2026", "2026-03-01T00:00:00", "2026-13-01", "2026-01-01T24:00Z"]) {
        assert.ok(Number.isNaN(parseTime(invalid)), invalid);
    }
    const time = scale("time", [], {domain: ["2026-01-01", "2026-01-03"]});
    assert.deepEqual(tickValues(time, null, 86_400_000), [1, 2, 3].map(day => Date.UTC(2026, 0, day)));
    const log = scale("logarithmic", [1, 1000]);
    assert.equal(project(log, 0, 3).map(10).toFixed(8), "1.00000000");
    assert.deepEqual(tickValues(log), [1, 10, 100, 1000]);
    assert.throws(() => scale("logarithmic", [0]), /Invalid logarithmic/);
    assert.throws(() => scale("logarithmic", [], {base: 1}), /above 1/);
});

test("stack lanes are stable and totals follow normalized keys and sign", () => {
    const x = scale("time"), y = scale("linear", [], {nice: false});
    const one = parseTime("2026-01-01"), two = parseTime("2026-01-02");
    const bars = (values, stack = "cash") => ({x, y, points: values.map(([x, y]) => ({x, y})),
        element: {}, bars: {key: "x", value: "y", horizontal: false, stack}});
    const first = bars([[one, 10], [two, -2]]), second = bars([[two, -5], [one, 7]]);
    const third = bars([[two, 3], [one, null]], "profit"), fourth = bars([[one, 5]], "");
    const line = {x, y, points: [{x: two, y: 12}]};
    coordinateSeries([first, second, third, fourth, line]);
    assert.deepEqual([first, second, third, fourth].map(serie => serie.bars.lane), [0, 0, 1, 2]);
    assert.equal(first.bars.group.lanes.size, 3);
    assert.deepEqual(second.bars.segments, [{position: two, from: -2, to: -7}, {position: one, from: 10, to: 17}]);
    assert.deepEqual(third.bars.segments, [{position: two, from: 0, to: 3}]);
    assert.deepEqual(calculateDomain(y), [-7, 17]);
    assert.throws(() => coordinateSeries([bars([[one, 1], [one, null]])]), /Duplicate bar key/);
});

test("plot layout uses weights and gaps while aligning the shared dimension", () => {
    const axis = (position, size) => ({position, measurement: {size, start: 0, end: 0}});
    const a = {weight: 2, axes: [axis("left", 20), axis("left", 10)]}, b = {weight: 1, axes: [axis("left", 61)]};
    const shared = axis("bottom", 15);
    const {rectangles: [top, bottom]} = chartLayout({plots: [a, b], sharedAxes: [shared]}, 400, 300, true, 12);
    assert.equal(top.height, bottom.height * 2);
    assert.equal(top.x, bottom.x);
    assert.equal(top.width, bottom.width);
    assert.equal(bottom.y - (top.y + top.height), 12);
    assert.equal(a.axes[1].offset, 20);
    const {rectangles: [left, right]} = chartLayout({plots: [a, b], sharedAxes: []}, 400, 300, false, 14);
    assert.equal(left.y, right.y);
    assert.equal(left.height, right.height);
    assert.equal(left.width, right.width * 2);
    assert.equal(chartLayout({plots: [a], sharedAxes: []}, 0, 0, false, 14), null);
});
