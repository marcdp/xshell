import assert from "node:assert/strict";
import {readdir} from "node:fs/promises";
import test from "node:test";
import JsonValidator from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/json-validator.js";
import contractSchema from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/schemas/contract.schema.json" with {type: "json"};
import {calculateDomain, parseTime, project, scaleDefinition, tickValues} from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-chart/utils/chart-scales.js";
import {coordinateRanges, coordinateSeries, rangeAccommodation} from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-chart/utils/chart-coordinator.js";
import {chartLayout} from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-chart/utils/chart-layout.js";
import {bindField, contributeCoordinates, prepareCartesian} from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-chart/utils/chart-data.js";
import {numberFormatter, observationFormatting} from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-chart/utils/chart-format.js";
import {inDomain, referenceInterval} from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-chart/utils/chart-references.js";
import {activateScale, compoundObservation, contains, pointSegmentDistance, observationDescriptor, contributeObservation, graphicalHit, rectangleObservation, pointObservation, indexObservations, matchingObservations} from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-chart/utils/chart-observations.js";
import areaComponent, {areaIntervals} from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-chart/components/x-chart-serie-area.js";
import {configurations} from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-chart/utils/chart-context.js";
import {bubbleDomain, bubbleRadius} from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-chart/utils/chart-circles.js";
import {radialSectors, sectorGeometry} from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-chart/utils/chart-radial.js";
import {prepareViewport, panViewport, pointerFraction, resizeViewport, viewportRange, zoomViewport, wheelAnchor, wheelWindow} from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-chart/utils/chart-viewport.js";
import {intervalMidpoint, polygonPath, polylinePath} from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-chart/utils/chart-geometry.js";

import candlestickComponent from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-chart/components/x-chart-serie-candlestick.js";
import ohlcComponent from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-chart/components/x-chart-serie-ohlc.js";
import boxplotComponent from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-chart/components/x-chart-serie-boxplot.js";
import histogramComponent from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-chart/components/x-chart-serie-histogram.js";
import rangeAreaComponent from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-chart/components/x-chart-serie-range-area.js";

import {angularProjection, polarContext, radians, turn} from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-chart/utils/chart-polar.js";
import {colorDomain, colorMapping} from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-chart/utils/chart-color.js";

import {inheritedGridTicks, prepareGridTicks} from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-chart/utils/chart-grid-ticks.js";
import {prepareHierarchy, prepareNetwork, weightShare} from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-chart/utils/chart-relationships.js";
import {sunburstLayout, treemapLayout, treeLayout} from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-chart/utils/chart-hierarchy-layout.js";
import {networkLayout, quadraticPoint, sankeyLayout} from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-chart/utils/chart-network-layout.js";
import {quadraticDistance} from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-chart/utils/chart-relational-geometry.js";

function scale(type, values = [], options = {}) {
    const scale = scaleDefinition({name: type, type, nice: true, ...options});
    values.forEach(value => scale.values.add(scale.parse(value)));
    scale.domain = calculateDomain(scale);
    return scale;
}

test("the complete chart Component inventory declares valid inline public contracts", async () => {
    const components = new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/x-chart/components/", import.meta.url);
    const files = (await readdir(components)).filter(name => name.endsWith(".js"));
    const validator = new JsonValidator();
    assert.equal(files.length, 40);
    assert.equal(files.filter(name => name.startsWith("x-chart-serie-")).length, 22);
    for (const file of files) {
        const {default: {contract}} = await import(new URL(file, components));
        const result = validator.validate(contract, contractSchema);
        assert.ok(result.valid, file + " " + JSON.stringify(result.errors));
        if (file.startsWith("x-chart-serie-")) {
            for (const name of ["name", "label", "table", "visible"]) {
                assert.equal(contract.properties[name].default, name === "visible" ? true : "", file + " " + name);
                assert.equal(contract.properties[name].state && contract.properties[name].attribute, true, file + " " + name);
            }
        }
        if (file === "x-chart.js") {
            assert.deepEqual(Object.keys(contract.methods).sort(), ["exportPng", "exportSvg", "refresh"]);
            for (const name of ["accessibleLabel", "accessibleDescription"]) assert.deepEqual(contract.properties[name],
                {type: "string", default: "", state: true, attribute: true});
        }
    }
});

test("scale inversion uses the mathematical domain inside accommodated and reversed ranges", () => {
    const accommodation = {low: 0.1, high: 0.25};
    for (const reverse of [false, true]) {
        for (const [type, domain, middle] of [
            ["linear", [-50, 150], 50], ["logarithmic", [1, 1000], 10], ["time", [-8.64e15, 8.64e15], 12345]
        ]) {
            const projection = project(scale(type, [], {domain, reverse}), 190, 10, accommodation);
            assert.equal(projection.invert(reverse ? -50 : 250), domain[0]);
            assert.equal(projection.invert(reverse ? 250 : -50), domain[1]);
            assert.equal(projection.invert(Infinity), null);
            const roundTrip = projection.invert(projection.map(middle));
            assert.ok(type === "time" ? Math.abs(roundTrip - middle) <= 1 : Math.abs(roundTrip - middle) < 1e-10);
        }
    }
    const wide = project(scale("linear", [-Number.MAX_VALUE, Number.MAX_VALUE]), 0, 100);
    assert.deepEqual([0, 50, 100].map(wide.invert), [-Number.MAX_VALUE, 0, Number.MAX_VALUE]);
    for (const x of [25, 75]) assert.ok(Math.abs(wide.map(wide.invert(x)) - x) < 1e-12);
    for (const [type, domain] of [["logarithmic", [1e300, 1e300 + 2e284]], ["linear", [0, Number.MIN_VALUE]],
        ["logarithmic", [Number.MIN_VALUE, Number.MAX_VALUE]]]) {
        const projection = project(scale(type, [], {domain}), 10, 90);
        assert.deepEqual([10, 90].map(projection.invert), domain);
        assert.ok(Number.isFinite(projection.invert(50)));
    }
});

test("categorical inversion clamps outside positions and breaks ties in domain order, including band padding", () => {
    for (const type of ["point", "band"]) {
        const projection = project(scale(type, [], {domain: ["A", "B", "C"], reverse: true}), 0, 100);
        const midpoint = (projection.map("B") + projection.map("C")) / 2;
        // Use an exactly representable boundary to avoid floating-point tie drift.
        const exact = project(scale(type, [], {domain: ["A", "B", "C"], reverse: true}), 0, 120);
        assert.equal(exact.invert((exact.map("B") + exact.map("C")) / 2), "B");
        assert.equal(projection.invert(midpoint - 0.01), "C");
        assert.equal(projection.invert(midpoint + 0.01), "B");
        assert.deepEqual([1000, -1000].map(projection.invert), ["A", "C"]);
        assert.equal(project(scale(type), 0, 100).invert(10), null);
    }
    assert.equal(project(scale("point", ["one"]), 0, 100, {low: 0.4}).invert(0), "one");
});

test("graphical hits prioritize exact marks, honor rounded and clipped boundaries and use CSS distances", () => {
    const bounds = {x: 0, y: 0, width: 100, height: 100};
    const first = {geometry: rectangleObservation({x: -5, y: 10, width: 30, height: 20}, bounds, 0)};
    const last = {geometry: rectangleObservation({x: 5, y: 10, width: 35, height: 20}, bounds, 5)};
    const pointer = (x, y) => ({x, y, matrix: {a: 2, d: 2, b: 0, c: 0}});
    let dot;
    pointObservation({cx: 15, cy: 15}, bounds, 0, (_, geometry) => dot = {geometry});
    assert.equal(rectangleObservation({x: -5, y: 3, width: 4, height: 9}, bounds, 0), null);
    assert.deepEqual(first.geometry.anchor, {x: 12.5, y: 20});
    assert.equal(graphicalHit([first, last, dot], pointer(15, 15), 10), last);
    assert.equal(graphicalHit([first, last], pointer(5, 10), 10), first);
    assert.equal(graphicalHit([dot], pointer(20, 15), 10), dot);
    assert.equal(graphicalHit([dot], pointer(20, 15), 9), null);
    const later = {...dot};
    assert.equal(graphicalHit([dot, later], pointer(15, 15), 0), later);
});

test("shared-scale lookups keep scale identity, direction, per-series coordinates and bounded nearest matches", () => {
    const timeline = scale("time", [0, 100], {reverse: true}), local = scale("time", [0, 100]);
    const serie = {scales: {y: timeline}}, other = {scales: {y: timeline}};
    const item = (serie, y) => ({serie, normalizedValues: {y}});
    const actual = item(serie, 70), near = item(other, 72), far = item(other, 78);
    const region = {observations: [item(serie, 0), actual, far, near], project: scale => project(scale, 200, 0)};
    region.indexes = indexObservations(region);
    const policy = {scale: timeline, dimension: "y", match: "exact"};
    assert.deepEqual(matchingObservations(region, policy, 70, 1), [actual]);
    assert.deepEqual(matchingObservations(region, {...policy, match: "nearest", tolerance: 2}, 70, 1), [actual, near]);
    assert.deepEqual(matchingObservations(region, {...policy, match: "nearest", tolerance: 1}, 70, 1), [actual]);
    assert.deepEqual(matchingObservations(region, {...policy, match: "nearest"}, 70, 4), [actual]);
    assert.deepEqual(matchingObservations(region, {...policy, scale: local}, 70, 1), []);
    assert.deepEqual(matchingObservations(region, {...policy, dimension: "x"}, 70, 1), []);
    assert.deepEqual(matchingObservations(region, {...policy, match: "nearest", tolerance: 4}, 75, 1), [near]);
});

test("zero rectangles keep anchors and normalized coordinates without interfering with hits", () => {
    const bounds = {x: 0, y: 0, width: 100, height: 100};
    const vertical = rectangleObservation({x: -5, y: 20, width: 15, height: 0}, bounds, 0, true);
    const horizontal = rectangleObservation({x: 100, y: 40, width: 0, height: 20}, bounds, 0, true);
    assert.deepEqual(vertical.anchor, {x: 5, y: 20});
    assert.deepEqual(horizontal.anchor, {x: 100, y: 50});
    assert.deepEqual(rectangleObservation({x: -10, y: 20, width: 10, height: 0}, bounds, 0, true).anchor, {x: 0, y: 20});
    assert.equal(rectangleObservation({x: -10, y: 20, width: 9, height: 2}, bounds, 0), null);
    assert.equal(rectangleObservation({x: 5, y: -1, width: 15, height: 0}, bounds, 0, true), null);
    const region = {plot: {id: "plot"}, observations: [], project: scale => project(scale, 0, 100)};
    const x = scale("band", ["A", "B"]), y = scale("linear", [0, 10]);
    const serie = {table: {name: "data"}, columns: {x: {name: "category"}, y: {name: "amount"}}, scales: {x, y}};
    contributeObservation(region, serie, {row: {category: "A", amount: 0}, rowIndex: 0, x: "A", y: 0}, vertical);
    contributeObservation(region, serie, {row: {category: "B", amount: 10}, rowIndex: 1, x: "B", y: 10},
        rectangleObservation({x: 0, y: 20, width: 10, height: 20}, bounds, 0));
    region.indexes = indexObservations(region);
    const [zero, bar] = region.observations;
    assert.equal(graphicalHit([bar, zero], {x: 5, y: 20}, 12), bar);
    assert.equal(graphicalHit([zero], {x: 5, y: 20}, 12), null);
    assert.deepEqual(matchingObservations(region, {scale: x, dimension: "x", match: "exact"}, "A", 1), [zero]);
    assert.deepEqual(zero.values, {x: "A", y: 0});
});

test("clipped zero lanes have no graphical target and can match in-domain scale coordinates", () => {
    const bounds = {x: 0, y: 0, width: 100, height: 100};
    for (const transpose of [false, true]) {
        const lane = (start, width) => rectangleObservation(transpose ? {x: 50, y: start, width: 0, height: width}
            : {x: start, y: 50, width, height: 0}, bounds, 0, true);
        assert.equal(lane(110, 10), null);
        assert.equal(lane(-11, 10), null);
        assert.deepEqual(lane(95, 10).anchor, transpose ? {x: 50, y: 97.5} : {x: 97.5, y: 50});
        assert.deepEqual(lane(100, 10).anchor, transpose ? {x: 50, y: 100} : {x: 100, y: 50});
    }
    const time = scale("time", [], {domain: [1000, 2000], reverse: true});
    const linear = scale("linear", [0, 10]);
    const serie = {scales: {x: time, y: linear}};
    const clipped = {serie, geometry: null, normalizedValues: {x: 1000, y: 0, size: 15}};
    const outside = {serie, geometry: null, normalizedValues: {x: 999, y: 0}};
    const radial = {serie: {scales: {}}, normalizedValues: {category: 1000, value: 0}};
    const region = {observations: [clipped, outside, radial], project: scale => project(scale, 0, 100)};
    region.indexes = indexObservations(region);
    const match = {scale: time, dimension: "x", match: "nearest", tolerance: 100};
    assert.deepEqual(matchingObservations(region, match, 1000, 1), [clipped]);
    assert.deepEqual(matchingObservations(region, match, 999, 1), []);
    assert.deepEqual(matchingObservations(region, {scale: linear, dimension: "y", match: "exact"}, 0, 1), [clipped, outside]);
    assert.equal(graphicalHit([clipped, outside], {x: 100, y: 50}, 8), null);
});

test("signed area stacks align complete keys across tables and leave missing runs unfilled", () => {
    const x = scale("time"), y = scale("linear", [], {nice: false});
    const [first, middle, last] = [1000, 2000, 3000];
    const area = (name, rows) => ({element: {name}, label: name, scales: {x, y}, area: {stack: "shared"},
        points: rows.map(([x, y]) => ({x, y}))});
    const a = area("first table", [[last, -4], [middle, 1000], [first, 5]]);
    const b = area("second table", [[first, 3], [last, -2]]);
    const bar = {element: {name: "bar"}, scales: {x, y}, bars: {key: "x", value: "y", stack: "shared"},
        points: [{x: first, y: 7}]};
    coordinateSeries([a, b, bar]);
    assert.deepEqual(calculateDomain(y), [-6, 8]);
    assert.deepEqual(a.points.map(({area}) => area?.to), [-4, undefined, 5]);
    assert.deepEqual(b.points.map(({y, area: {from, to}}) => [y, from, to]), [[3, 5, 8], [-2, -4, -6]]);
    assert.deepEqual(a.area.pathPoints.map(point => point?.x), [first, undefined, last]);
    assert.deepEqual(b.area.pathPoints.map(point => point?.x), [first, undefined, last]);
    assert.equal(bar.bars.segments[0].from, 0);
    assert.throws(() => coordinateSeries([area("duplicate", [[first, null], [first, 2]])]), /Duplicate area stack position/);
    const categorical = scale("point", [], {domain: ["A", "B", "C"]});
    const emptyCategory = area("explicit categories", [["C", 2], ["A", 3]]);
    emptyCategory.scales.x = categorical;
    coordinateSeries([emptyCategory]);
    assert.deepEqual(emptyCategory.area.pathPoints.map(point => point?.x), ["A", undefined, "C"]);
});

test("area intervals follow signed boundaries at geometric zero crossings", () => {
    const a = {amounts: [4, 6]}, b = {amounts: [-4, -2]};
    const intervals = areaIntervals(a, b, 1, 0);
    assert.deepEqual(intervals.map(({negative, edges}) => [negative, edges[0].t, edges[1].t]), [
        [false, 0, 0.5], [false, 0.5, 0.75], [true, 0.75, 1]
    ]);
    assert.deepEqual(intervals[1].edges[1], {t: 0.75, from: 0, to: 0});
    assert.deepEqual(intervals[2].edges[0], {t: 0.75, from: -2, to: -2});
    const ordinary = areaIntervals({to: -Number.MAX_VALUE}, {to: Number.MAX_VALUE}, null, 0);
    assert.equal(ordinary[0].edges[1].t, 0.5);
    assert.equal(ordinary[0].edges[1].to, 0);
    const tiny = areaIntervals({to: -Number.MIN_VALUE}, {to: Number.MIN_VALUE}, null, 0);
    assert.deepEqual(tiny.map(({negative, edges}) => [negative, edges[1].t]), [[true, 0.5], [false, 1]]);
});

test("stacked zero positions use the rendered signed boundary through zero runs and gaps", () => {
    for (const [amounts, expected] of [
        [[-2, 0, -2], [-5]], [[2, 0, 2], [10]], [[2, 0, -2], [10]], [[-2, 0, 2], [-5]],
        [[-2, 0, 0, 2], [-5, -5]], [[0, 0, -2], [-5, -5]], [[-2, null, 0, null, -2], [10]]
    ]) {
        const x = scale("time"), y = scale("linear"), stack = "signed";
        const series = [amounts.map(() => 10), amounts.map(() => -5), amounts].map((values, i) => ({
            element: {name: String(i)}, scales: {x, y}, area: {stack}, points: values.map((y, x) => ({x, y}))
        }));
        coordinateSeries(series);
        const points = series.at(-1).points;
        assert.deepEqual(points.filter(point => point.y === 0).map(({area}) => area.anchor ?? area.to), expected);
        const path = series.at(-1).area.pathPoints;
        for (const [i, point] of path.entries()) {
            if (point?.y !== 0 || !path[i - 1] && !path[i + 1]) continue;
            const values = [path[i - 1] && areaIntervals(path[i - 1].area, point.area, 2, 0).at(-1).edges[1].to,
                path[i + 1] && areaIntervals(point.area, path[i + 1].area, 2, 0)[0].edges[0].to];
            assert.ok(values.includes(point.area.anchor ?? point.area.to));
        }
    }
});

function viewport(type, fullDomain, value = null, minSpan, options = {}) {
    const element = {value, minSpan}, history = new WeakMap();
    const axis = {...scale(type, fullDomain, {nice: false, ...options}), fullDomain};
    const part = {element, scale: axis};
    prepareViewport(part, history, true);
    return {part, element, axis, history};
}

test("continuous viewport requests preserve the full domain and translate excluded intervals", () => {
    const {part, axis, element, history} = viewport("linear", [0, 100], [-50, -30], 10);
    assert.deepEqual(axis.fullDomain, [0, 100]);
    assert.deepEqual(element.value, [0, 20]);
    assert.deepEqual(panViewport(part, 8), [80, 100]);
    assert.deepEqual(zoomViewport(part, 0.1, 0.5), [5, 15]);
    element.value = [110, 122];
    prepareViewport(part, history, true);
    assert.deepEqual(axis.domain, [88, 100]);
    element.value = [40, 41];
    element.minSpan = 200;
    prepareViewport(part, history, true);
    assert.deepEqual(axis.domain, [0, 100]);
    element.value = [8, 2];
    assert.throws(() => prepareViewport(part, history, true), /ascending/);
    element.value = ["2026-03-01"];
    assert.throws(() => prepareViewport(part, history, true), /two boundaries/);
    const constant = scale("linear", [5], {nice: false}).domain;
    assert.deepEqual(viewport("linear", constant, [4.99, 5.01]).part.domain, [4.99, 5.01]);
});

test("logarithmic and temporal viewports preserve ratio and normalized whole milliseconds", () => {
    const {part} = viewport("logarithmic", [1, 10000], [10, 100], 2);
    const [low, high] = panViewport(part, 1);
    assert.ok(Math.abs(low - 100) < 1e-10 && Math.abs(high - 1000) < 1e-9);
    const zoomed = zoomViewport(part, 0.5, 0);
    assert.equal(zoomed[0], 10);
    assert.ok(Math.abs(zoomed[1] - Math.sqrt(1000)) < 1e-10);
    assert.throws(() => viewport("logarithmic", [1, 100], null, 1), /minSpan/);
    const first = Date.parse("2026-01-01"), middle = Date.parse("2026-02-01"), last = Date.parse("2026-03-01");
    const time = viewport("time", [first, last], ["2026-01-01", "2026-02-01"]).part;
    assert.deepEqual(time.value, [first, middle]);
    assert.equal(panViewport(time, 1)[1], last);
    const small = viewport("time", [100, 110], [104, 106]).part;
    assert.deepEqual(zoomViewport(small, 0.001, 0.5), [105, 106]);
    assert.deepEqual(resizeViewport(small, 0, 1), [105, 106]);
    assert.equal(pointerFraction("y", true, {y: 10, height: 100}, {y: 35}), 0.25);
});

test("categorical viewports use typed inclusive endpoints and reconcile surviving identities", () => {
    const {part, axis, element, history} = viewport("band", ["A", 1, "1", false, "Z"], [1, "1"], 2, {reverse: true});
    assert.deepEqual(part.domain, [1, "1"]);
    assert.deepEqual(viewportRange(part), [0.2, 0.6]);
    assert.deepEqual(panViewport(part, 0.5), ["1", false]);
    assert.deepEqual(resizeViewport(part, 0, 1), [1, "1"]);
    assert.equal(pointerFraction("x", true, {x: 0, width: 100}, {x: 25}), 0.75);
    axis.fullDomain = ["A", "1", false, "Z"];
    prepareViewport(part, history, true);
    assert.deepEqual(element.value, ["A", "1"]);
    axis.fullDomain = [];
    prepareViewport(part, history, true);
    assert.deepEqual(part.domain, []);
    assert.deepEqual(element.value, ["A", "1"]);
    assert.deepEqual(viewport("point", ["one", "two"], ["two", "two"]).part.domain, ["two"]);
    assert.throws(() => viewport("band", ["1", false], [1, false]), /full-domain order/);
});

test("viewport requests survive pending data and reconcile across continuous domain changes", () => {
    const first = Date.parse("2026-03-01"), last = Date.parse("2026-04-01");
    const request = ["2026-03-01", "2026-04-01"], element = {value: request};
    const axis = {...scale("time"), fullDomain: [0, 86400000]};
    const part = {element, scale: axis}, history = new WeakMap();
    prepareViewport(part, history, false);
    assert.equal(element.value, request);
    axis.fullDomain = [Date.parse("2026-01-01"), Date.parse("2026-12-01")];
    prepareViewport(part, history, true);
    assert.deepEqual(element.value, [first, last]);
    axis.fullDomain = [last + 1, last + 10000000000];
    prepareViewport(part, history, true);
    assert.deepEqual(element.value, [last + 1, last + 1 + (last - first)]);
    element.value = null;
    prepareViewport(part, history, true);
    assert.equal(axis.domain, axis.fullDomain);
});

test("extreme continuous windows and clipped paths produce finite coordinates", () => {
    const huge = viewport("linear", [-Number.MAX_VALUE, Number.MAX_VALUE], [-1, 1]);
    assert.deepEqual(huge.part.domain, [-1, 1]);
    assert.deepEqual(zoomViewport(huge.part, 0.5, 0.5), [-0.5, 0.5]);
    assert.deepEqual(zoomViewport(viewport("linear", [-Number.MAX_VALUE, Number.MAX_VALUE]).part, 4, 0),
        [-Number.MAX_VALUE, Number.MAX_VALUE]);
    const tiny = viewport("linear", [0, Number.MIN_VALUE * 4], [Number.MIN_VALUE, Number.MIN_VALUE * 2]);
    assert.ok(zoomViewport(tiny.part, 0.1, 0.5).every(Number.isFinite));
    const axes = [project(huge.axis, 0, 100), project(scale("linear", [], {domain: [-1, 1]}), 100, 0)];
    assert.equal(polylinePath([[-Number.MAX_VALUE, -1], [Number.MAX_VALUE, 1]], axes), "M0,50 L100,50");
    const path = polygonPath([[-Number.MAX_VALUE, -1], [Number.MAX_VALUE, -1], [Number.MAX_VALUE, 1], [-Number.MAX_VALUE, 1]], axes);
    assert.ok(path.startsWith("M") && path.endsWith("Z"));
    assert.doesNotMatch(path, /Infinity|NaN/);
});

test("ordinary area baselines extend only automatic bounds and preserve reversed projections and gaps", () => {
    const host = {baseline: -10, scaleX: "x", scaleY: "y", fieldX: "when", fieldY: "amount", closest: () => null,
        shadowRoot: {replaceChildren() {}}};
    const controller = areaComponent.controller({host});
    controller.mount();
    const {prepare} = configurations.get(host);
    const rows = [{when: 10, amount: 4}, {when: 20, amount: null}, {when: 30, amount: -2}, {when: 25, amount: -3}];
    for (const options of [{}, {domain: [-5, 5]}]) {
        const x = scale("time", [], {reverse: true}), y = scale("linear", [], {nice: false, ...options});
        const serie = {element: host};
        prepare(serie, {rows, scale: key => ({x, y})[key], bind: name => ({name})});
        x.domain = calculateDomain(x);
        assert.deepEqual(calculateDomain(y), options.domain ?? [-10, 4]);
        assert.equal(project(x, 0, 100).map(10), 100);
        assert.deepEqual(serie.points.map(point => [point.x, point.area?.from, point.area?.to]),
            [[10, -10, 4], [20, undefined, undefined], [30, -10, -2], [25, -10, -3]]);
    }
    controller.unmount();
});

test("bubble radii preserve area proportions, explicit clamping, and finite extremes", () => {
    const points = [{x: 1, y: 2, size: 4}, {x: 1, y: 2, size: 1}, {x: null, y: 2, size: 999}];
    assert.deepEqual(bubbleDomain(points, null, null), [0, 4]);
    assert.deepEqual(bubbleDomain(points, 8, null), [8, 8]);
    assert.deepEqual(bubbleDomain(points, null, 2), [0, 2]);
    assert.throws(() => bubbleDomain(points, 8, 7), /sizeMax/);
    assert.throws(() => bubbleDomain(points, -1, null), /nonnegative/);
    assert.equal(bubbleRadius(4, [0, 4], 0, 24), 2 * bubbleRadius(1, [0, 4], 0, 24));
    assert.ok(Math.abs(bubbleRadius(2, [0, 4], 4, 10) ** 2 - 58) < 1e-12);
    assert.equal(bubbleRadius(0, [0, 0], 0, 24), 0);
    assert.equal(bubbleRadius(0, [0, 0], 3, 24), 3);
    assert.equal(bubbleRadius(7, [7, 7], 0, 24), 24);
    assert.equal(bubbleRadius(Number.MAX_VALUE, [0, Number.MAX_VALUE], 0, 24), 24);
    assert.equal(bubbleRadius(Number.MIN_VALUE, [0, Number.MIN_VALUE], 0, 24), 24);
    assert.equal(bubbleRadius(100, [10, 20], 3, 24), 24);
    assert.equal(bubbleRadius(1, [10, 20], 3, 24), 3);
});

test("radial sectors use robust normalized totals and half-open directed angles", () => {
    const turn = 2 * Math.PI, bounds = {x: 0, y: 0, width: 100, height: 100};
    const sectors = radialSectors([{value: Number.MAX_VALUE}, {value: Number.MAX_VALUE}, {value: 0}, {value: 9, hidden: true}]);
    assert.deepEqual(sectors.map(({from, to, share}) => [from, to, share]), [[0, Math.PI, 0.5], [Math.PI, turn, 0.5]]);
    assert.deepEqual(radialSectors([{value: 0}]), []);
    assert.deepEqual(radialSectors([]), []);
    assert.equal(radialSectors([{value: Number.MIN_VALUE}])[0].to, turn);
    const basis = {cx: 50, cy: 50, outer: 40, inner: 20, start: -Math.PI / 2};
    const geometry = (segment, direction = 1, overrides = {}) => sectorGeometry({...basis, ...segment, direction, ...overrides}, bounds);
    const first = geometry(sectors[0]), second = geometry(sectors[1]);
    assert.ok(first.hit(80, 50) && !first.hit(20, 50));
    assert.ok(geometry(sectors[0], -1).hit(20, 50));
    assert.ok(first.hit(50, 20) && !second.hit(50, 20));
    assert.ok(!first.hit(50, 80) && second.hit(50, 80));
    assert.ok(!first.hit(50, 50) && !first.hit(95, 50));
    const full = geometry({from: 0, to: turn});
    assert.equal(full.path.match(/A/g).length, 4);
    assert.ok(full.hit(20, 50) && full.hit(80, 50) && !full.hit(50, 50));
    assert.ok(geometry({from: 0, to: turn}, -1, {inner: 0}).hit(50, 50));
    assert.ok(geometry({from: 0, to: 1.5 * Math.PI}).path.includes(" 0 1,1 "));
    assert.doesNotMatch(geometry({from: 0, to: turn}, 1, {inner: 40 * (1 - 1e-8)}).path, /NaN|Infinity/);
    assert.equal(geometry({from: 0, to: 0}), null);
});

test("scale activation uses projected distance and leaves matching policy independent", () => {
    const make = (axis, values, start = 0, end = 100) => {
        const [first, second] = [{scales: {x: axis}}, {scales: {x: axis}}];
        const observations = values.map(([x, alternate]) => ({serie: alternate ? second : first, normalizedValues: {x}}));
        const region = {observations, project: axis => project(axis, start, end)};
        region.indexes = indexObservations(region);
        const part = {scale: axis, dimension: "x", match: "exact"};
        const at = (x, observation, matrix, scope = [region]) => activateScale(region, part, {x, y: 1e4, matrix}, observation, scope);
        return {region, part, at};
    };
    // On a logarithmic scale, 4 is graphically closer to 9 even though 1 is numerically closer.
    const log = scale("logarithmic", [], {domain: [1, 100]});
    const logarithmic = make(log, [[1], [9]], 0, 36);
    assert.equal(logarithmic.at(logarithmic.region.project(log).map(4)), 9);
    for (const reverse of [false, true]) {
        const axis = scale("linear", [], {domain: [0, 100], reverse}), {at, region} = make(axis, [[30], [50], [120]]);
        const projection = region.project(axis);
        assert.equal(at(projection.map(40)), 30);
        assert.equal(at(projection.map(18)), 30);
        assert.equal(at(projection.map(17)), null);
        assert.equal(at(projection.map(18), null, {a: 0, b: 2, c: -3, d: 0}), null);
        assert.equal(at(projection.map(0), region.observations[1]), 50);
        assert.equal(at(projection.map(120), region.observations[2]), null);
    }
    const time = scale("time", [], {domain: [1000, 5000]});
    const {at, region, part} = make(time, [[1100], [1100], [1300, true], [4900, true]]);
    assert.equal(at(3), 1100);
    assert.equal(at(50), null);
    assert.equal(at(3, null, null, []), null);
    assert.deepEqual(matchingObservations(region, part, at(3), 1), region.observations.slice(0, 2));
    assert.deepEqual(matchingObservations(region, {...part, match: "nearest", tolerance: 199}, at(3), 1), region.observations.slice(0, 2));
    assert.deepEqual(matchingObservations(region, {...part, match: "nearest", tolerance: 200}, at(3), 1), region.observations.slice(0, 3));
    for (const type of ["point", "band"]) {
        const axis = scale(type, [], {domain: ["A", "B"], reverse: true});
        assert.equal(make(axis, []).at(50), "A");
        assert.equal(make(scale(type), []).at(50), null);
    }
});

test("snapshot formatting preserves source precision, locale and UTC instants", () => {
    const time = scale("time"), number = scale("linear"), instant = parseTime("2026-04-04T01:00:00.123+01:00");
    const german = observationFormatting("de-DE"), english = observationFormatting("en-US");
    const observation = {serie: {columns: {x: {name: "date", label: "Date"}, y: {name: "value", label: "Value"}},
        scales: {x: time, y: number}}, values: {y: 1.2345678901234567}, normalizedValues: {x: instant}};
    const germanFields = german.observationFields(observation);
    assert.equal(germanFields, german.observationFields(observation));
    assert.equal(germanFields[1].value, "1,2345678901234567");
    const englishFields = english.observationFields(observation);
    assert.equal(englishFields[1].value, "1.2345678901234567");
    assert.equal(englishFields[0].value, new Intl.DateTimeFormat("en-US", {year: "numeric", month: "short", day: "numeric",
        hour: "numeric", minute: "numeric", second: "numeric", fractionalSecondDigits: 3, timeZone: "UTC"}).format(instant));
    const heading = english.formatMatchedNumbers([1.001, 1.002]);
    assert.notEqual(heading(1.001), heading(1.002));
});

test("linear scale preserves explicit boundaries and supports reverse, constant and empty domains", () => {
    const amount = scale("linear", [1.01, 9.91], {min: 0.19, reverse: true});
    assert.deepEqual(amount.domain, [0.19, 10]);
    assert.equal(project(amount, 0, 100).map(0.19), 100);
    assert.equal(project(amount, 0, 100).map(10), 0);
    assert.deepEqual(scale("linear", [], {domain: [2.41, 2.45], zero: true}).domain, [2.41, 2.45]);
    assert.deepEqual(scale("linear").domain, [0, 1]);
    assert.deepEqual(tickValues(scale("linear", [], {domain: [-3, 5]}), null, 2), [-2, 0, 2, 4]);
    assert.throws(() => scale("linear", [Infinity]), /Invalid linear/);
    assert.throws(() => scale("linear", ["3"]), /Invalid linear/);
    assert.throws(() => scale("linear", [], {domain: [1, 2], min: 1}), /either/);
    assert.throws(() => scale("linear", [], {min: 2, max: 1}), /ascending/);
});

test("constant domains preserve finite observations, distinct projections and explicit boundaries", () => {
    for (const [type, values] of Object.entries({linear: [0, 17, -17, Number.MIN_VALUE, -Number.MAX_VALUE, Number.MAX_VALUE],
        time: [Date.UTC(2024, 1, 29), -8.64e15, 8.64e15], logarithmic: [Number.MIN_VALUE, 100, Number.MAX_VALUE]})) {
        for (const value of values) {
            const definition = scale(type, [value, value], {reverse: true});
            const [min, max] = definition.domain;
            const projection = project(definition, 10, 90);
            assert.ok(Number.isFinite(min) && Number.isFinite(max) && min <= value && max >= value && min < max);
            assert.equal(projection.map(min), 90);
            assert.equal(projection.map(max), 10);
            assert.ok(Number.isFinite(projection.map(value)));
        }
        assert.throws(() => scale(type, [], {domain: [values[0], values[0]]}), /distinct continuous/);
        assert.throws(() => scale(type, [], {min: values[0], max: values[0]}), /distinct continuous/);
    }
    assert.deepEqual(scale("linear", [0], {zero: true}).domain, [-1, 1]);
    assert.deepEqual(scale("linear", [], {zero: true}).domain, [-1, 1]);
    assert.deepEqual(scale("time").domain, [0, 86_400_000]);
    assert.deepEqual(scale("logarithmic", [], {base: 2}).domain, [1, 2]);
    assert.deepEqual(scale("linear", [10], {min: 50, nice: false}).domain, [50, 52.5]);
    assert.deepEqual(scale("linear", [], {max: -50, nice: false}).domain, [-52.5, -50]);
    assert.deepEqual(scale("time", [0], {min: 0}).domain, [0, 43_200_000]);
    assert.deepEqual(scale("logarithmic", [], {max: 2}).domain, [1, 2]);
    assert.throws(() => scale("linear", [], {min: Number.MAX_VALUE}), /no representable domain/);
    const wide = scale("linear", [-Number.MAX_VALUE, 0, Number.MAX_VALUE]);
    const extreme = project(wide, 0, 100);
    assert.deepEqual([-Number.MAX_VALUE, 0, Number.MAX_VALUE].map(extreme.map), [0, 50, 100]);
    assert.ok(tickValues(wide).every(value => Number.isFinite(extreme.map(value))));
    const adjacent = scale("logarithmic", [], {domain: [1e300, 1e300 + 2e284]});
    assert.deepEqual(adjacent.domain.map(project(adjacent, 10, 90).map), [10, 90]);
    const narrow = scale("linear", [], {domain: [0, Number.MIN_VALUE]});
    assert.throws(() => project(narrow, 0, 100).map(Number.MAX_VALUE), /finite position/);
});

test("point and band mappings preserve category order, use centers and handle empty domains", () => {
    const band = scale("band", ["B", "A", "B"], {padding: 0.2});
    assert.deepEqual(band.domain, ["B", "A"]);
    assert.equal(project(band, 0, 100).bandwidth, 40);
    assert.equal(project(band, 0, 100).map("B"), 25);
    assert.equal(project(band, 0, 100).map("A"), 75);
    assert.deepEqual(scale("point", ["A", "B"], {domain: ["B", "A"]}).domain, ["B", "A"]);
    assert.equal(project(scale("point", ["A"]), 100, 0).map("A"), 50);
    assert.deepEqual(["A", "B"].map(project(scale("point", ["A", "B"]), 10, 90).map), [10, 90]);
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
    assert.deepEqual(time.domain.map(project(time, 10, 90).map), [10, 90]);
    const log = scale("logarithmic", [1, 1000]);
    assert.equal(project(log, 0, 3).map(10).toFixed(8), "1.00000000");
    assert.deepEqual(tickValues(log), [1, 10, 100, 1000]);
    assert.throws(() => scale("logarithmic", [0]), /Invalid logarithmic/);
    assert.throws(() => scale("logarithmic", [], {base: 1}), /above 1/);
});

test("automatic time ticks align to UTC clock and calendar boundaries", () => {
    const ticks = (low, high, count, reverse) => tickValues(scale("time", [], {domain: [low, high], reverse}), count);
    const dates = (low, high, count, reverse) => ticks(low, high, count, reverse).map(value => new Date(value).toISOString().slice(0, 10));
    assert.deepEqual(ticks(-2, 3, 5), [-2, -1, 0, 1, 2, 3]);
    assert.deepEqual(ticks(-2500, 2500, 5), [-2000, -1000, 0, 1000, 2000]);
    assert.deepEqual(ticks(10_000, 250_000, 4), [60_000, 120_000, 180_000, 240_000]);
    assert.deepEqual(ticks(150_000, 11_000_000, 3), [3_600_000, 7_200_000, 10_800_000]);
    assert.deepEqual(ticks(Date.UTC(2024, 0, 2, 3), Date.UTC(2024, 0, 2, 22), 1), [Date.UTC(2024, 0, 2, 12)]);
    assert.deepEqual(dates("2024-02-28T15:00Z", "2024-03-02T03:00Z", 3), ["2024-02-29", "2024-03-01", "2024-03-02"]);
    assert.deepEqual(dates("1969-12-22", "1970-01-18", 4), ["1969-12-22", "1969-12-29", "1970-01-05", "1970-01-12"]);
    assert.deepEqual(dates("2023-12-20", "2024-04-04", 4, true), ["2024-01-01", "2024-02-01", "2024-03-01", "2024-04-01"]);
    assert.deepEqual(dates("2023-12-20", "2024-11-01", 4), ["2024-01-01", "2024-04-01", "2024-07-01", "2024-10-01"]);
    assert.deepEqual(dates("1999-02-01", "2003-10-01", 5), ["2000-01-01", "2001-01-01", "2002-01-01", "2003-01-01"]);
    const long = ticks(-8.64e15, 8.64e15, 10);
    assert.ok(long.length > 1 && long.length <= 20 && long.every(time => new Date(time).getUTCMonth() === 0));
    assert.deepEqual(tickValues(scale("time", [], {domain: [-11, 11]}), 10, 5), [-10, -5, 0, 5, 10]);
    assert.throws(() => tickValues(scale("time", [], {domain: [0, 200]}), 10, 1), /more than 200/);
});

test("stack lanes are stable and totals follow normalized keys and sign", () => {
    const x = scale("time"), y = scale("linear", [], {nice: false});
    const one = parseTime("2026-01-01"), two = parseTime("2026-01-02");
    const bars = (values, stack = "cash") => ({scales: {x, y}, points: values.map(([x, y]) => ({x, y})),
        element: {}, bars: {key: "x", value: "y", horizontal: false, stack}});
    const first = bars([[one, 10], [two, -2]]), second = bars([[two, -5], [one, 7]]);
    const third = bars([[two, 3], [one, null]], "profit"), fourth = bars([[one, 5]], "");
    coordinateSeries([first, second, third, fourth]);
    assert.deepEqual([first, second, third, fourth].map(serie => serie.bars.lane), [0, 0, 1, 2]);
    assert.equal(first.bars.group.lanes.size, 3);
    assert.deepEqual(second.bars.segments, [{position: two, from: -2, to: -7, point: second.points[0]},
        {position: one, from: 10, to: 17, point: second.points[1]}]);
    assert.deepEqual(third.bars.segments, [{position: two, from: 0, to: 3, point: third.points[0]}]);
    assert.deepEqual(calculateDomain(y), [-7, 17]);
    assert.throws(() => coordinateSeries([bars([[one, 1], [one, null]])]), /Duplicate bar key/);
});

test("bar groups merge directional range requirements without extending explicit boundaries", () => {
    const x = scale("time", [0, 10, 30], {min: 0, reverse: true}), y = scale("linear");
    const bars = keys => ({scales: {x, y}, points: keys.map(x => ({x, y: 1})), element: {}, bars: {key: "x", value: "y", horizontal: false}});
    const series = [bars([0, 10, 30]), bars([0, 30])];
    const plots = series.map(serie => ({series: [serie]}));
    plots.forEach(plot => coordinateSeries(plot.series));
    coordinateRanges(plots);
    const projection = project(x, 20, 220, rangeAccommodation(x, "x"));
    assert.equal(projection.map(0), 220);
    assert.ok(projection.map(30) > 20);
    const last = projection.map(30) - series[1].bars.group.relativeWidth * projection.span / 2;
    assert.ok(Math.abs(last - 20) < 1e-10);
    assert.deepEqual(x.domain, [0, 30]);
    assert.equal(rangeAccommodation(x, "y"), undefined);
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

test("shared label overhang and local axes can use the same outer margin", () => {
    const axis = (position, size, overhang = 0) => ({position, measurement: {size, start: overhang, end: overhang}});
    const plots = [{weight: 1, axes: [axis("left", 35), axis("bottom", 12)]}];
    const sharedAxes = [axis("bottom", 10, 40), axis("bottom", 8, 24)];
    const layout = chartLayout({plots, sharedAxes}, 100, 80, true, 0);
    assert.deepEqual(layout.rectangles, [{x: 46, y: 6, width: 8, height: 38}]);
    assert.deepEqual(sharedAxes.map(axis => axis.offset), [12, 22]);
    assert.equal(chartLayout({plots, sharedAxes}, 85, 80, true, 0), null);
    assert.equal(chartLayout({plots: [], sharedAxes}, 100, 80, true, 0), null);
});

test("default numerical labels adapt to tick spacing, magnitude and locale", () => {
    for (const domain of [[1e9, 1e9 + 1], [1, 1.000000001], [-1.000000001, -1], [0, 4e-9],
        [1e-305, 1.1e-305], [Number.MIN_VALUE, 2 * Number.MIN_VALUE], [1e300, 1e300 + 2e284]]) {
        const values = tickValues(scale("linear", [], {domain}));
        const labels = values.map(numberFormatter(values, "en"));
        assert.ok(values.length > 1, domain);
        assert.equal(new Set(labels).size, values.length, domain);
        assert.ok(labels.every(label => label.length < 26), labels);
    }
    const narrow = [1000000000, 1000000000.2, 1000000001];
    assert.deepEqual(narrow.map(numberFormatter(narrow, "de")), ["1.000.000.000", "1.000.000.000,2", "1.000.000.001"]);
    assert.deepEqual([-0, -0.1, 0.1].map(numberFormatter([-0.1, 0, 0.1], "en")), ["0", "-0.1", "0.1"]);
    assert.deepEqual([1e-9, 2e-9].map(numberFormatter([1e-9, 2e-9], "en")), ["1E-9", "2E-9"]);
    const options = {maximumFractionDigits: 0, useGrouping: false};
    assert.deepEqual([1, 1.000000001].map(numberFormatter([1, 1.000000001], "en", options)), ["1", "1"]);
});

test("series retain categorical gaps and ignore unrelated quantitative extrema", () => {
    const rows = Object.freeze([
        {a: "Jan", b: 10}, {a: "Feb", b: null}, {a: "Other", b: 1e6}, {a: null, b: -1e6}, {a: "Mar", b: 20}
    ].map(Object.freeze));
    const binding = {scaleX: "x", scaleY: "y", fieldX: "a", fieldY: "b"};
    const prepare = (x, y, observations = rows) => {
        const serie = {element: binding};
        prepareCartesian(serie, {rows: observations, scale: name => ({x, y})[name], bind: (field, scale) => bindField(null, field, scale)});
        return serie;
    };
    const x = scale("band", [], {domain: ["Jan", "Feb", "Mar"]}), y = scale("linear", [], {nice: false});
    const line = prepare(x, y);
    contributeCoordinates(line);
    assert.deepEqual(line.points.map(({x, y, excluded}) => [x, y, excluded]),
        [["Jan", 10, false], ["Feb", null, false], ["Other", 1e6, true], [null, -1e6, false], ["Mar", 20, false]]);
    assert.deepEqual(calculateDomain(y), [10, 20]);
    y.values.clear();
    const bar = prepare(x, y);
    bar.bars = {key: "x", value: "y", horizontal: false};
    coordinateSeries([bar]);
    assert.deepEqual(calculateDomain(y), [0, 20]);
    assert.deepEqual(bar.bars.segments.map(segment => segment.position), ["Jan", "Mar"]);
    assert.equal(rows[2].b, 1e6);

    const categories = scale("point"), amounts = scale("linear", [], {nice: false});
    contributeCoordinates(prepare(categories, amounts, rows.slice(0, 2)));
    assert.deepEqual(calculateDomain(categories), ["Jan", "Feb"]);
    assert.deepEqual([...amounts.values], [10]);
    const continuous = scale("linear", [], {domain: [0, 1]}), automatic = scale("linear", [], {nice: false});
    const clipped = prepare(continuous, automatic, [{a: -1, b: 50}, {a: 1, b: 20}, {a: null, b: 1e6}, {a: 500, b: null}]);
    contributeCoordinates(clipped);
    assert.deepEqual(calculateDomain(automatic), [20, 50]);
    assert.equal(project(continuous, 0, 20).map(clipped.points[0].x), -20);
    assert.deepEqual([...continuous.values], [-1, 1]);

    const time = scale("time"), timedAmounts = scale("linear", [], {nice: false});
    const temporalBars = prepare(time, timedAmounts, [{a: 1, b: 3}, {a: 2, b: 5}, {a: 10, b: null}, {a: null, b: 1e6}]);
    temporalBars.bars = {key: "x", value: "y", horizontal: false};
    coordinateSeries([temporalBars]);
    assert.deepEqual(calculateDomain(time), [1, 2]);
    assert.deepEqual(calculateDomain(timedAmounts), [0, 5]);
    assert.deepEqual([...temporalBars.bars.group.keys], [1, 2, 10]);
});

test("reference geometry intersects continuous intervals and respects categorical bandwidth", () => {
    const continuous = scale("linear", [], {domain: [0, 10], reverse: true});
    const time = scale("time", [], {domain: [0, 10]});
    for (const s of [continuous, time]) {
        const projection = project(s, 0, 100);
        assert.deepEqual(referenceInterval(s, projection, 5, -Number.MAX_VALUE), s.reverse ? [50, 100] : [0, 50]);
        assert.equal(referenceInterval(s, projection, 10, 50), null);
        assert.equal(inDomain(s, -1), false);
    }
    const logarithmic = scale("logarithmic", [], {domain: [1, 100]});
    assert.deepEqual(referenceInterval(logarithmic, project(logarithmic, 0, 100), 0.01, 10), [0, 50]);
    const band = scale("band", ["A", "B", "C"], {padding: 0.2, reverse: true}), bandProjection = project(band, 0, 300);
    assert.deepEqual(referenceInterval(band, bandProjection, "C", "A"), [10, 290]);
    assert.deepEqual(referenceInterval(band, bandProjection, "B", "B"), [110, 190]);
    assert.equal(referenceInterval(band, bandProjection, "A", "missing"), null);
    const point = scale("point", ["A", "B", "C"], {reverse: true}), pointProjection = project(point, 0, 100);
    assert.deepEqual(referenceInterval(point, pointProjection, "B", "C"), [0, 50]);
    assert.equal(referenceInterval(point, pointProjection, "A", "A"), null);
});

test("layout orders multiple decorations after axes and shares the largest cross inset", () => {
    const participant = (position, size) => ({position, measure: () => ({size})});
    const axis = position => ({position, measurement: {size: 12, start: 0, end: 0}});
    const first = {weight: 2, axes: [axis("left")], decorations: [participant("left", 60), participant("top", 20)]};
    const second = {weight: 1, axes: [axis("left")], decorations: [participant("left", 24)]};
    const shared = axis("bottom");
    const decorations = [participant("bottom", 19), participant("bottom", 15), participant("bottom", 16)];
    const model = {plots: [first, second], sharedAxes: [shared], decorations};
    const {rectangles: [top, bottom]} = chartLayout(model, 430, 330, true, 12, {});
    assert.deepEqual([top.x, top.width], [bottom.x, bottom.width]);
    assert.equal(top.height, bottom.height * 2);
    assert.equal(bottom.y - (top.y + top.height), 12);
    assert.deepEqual(first.decorations.map(part => part.offset), [12, 0]);
    assert.deepEqual(decorations.map(part => part.offset), [12, 31, 46]);
    const horizontal = chartLayout(model, 430, 330, false, 14, {});
    assert.equal(horizontal.rectangles[0].y, horizontal.rectangles[1].y);
    assert.equal(horizontal.rectangles[0].height, horizontal.rectangles[1].height);
    assert.equal(chartLayout(model, 40, 30, true, 12, {}), null);
});
function prepareCompound(component, x, y, rows, columns, fields = {}) {
    // Use the same registered private protocol and column binder as the chart model.
    const element = {name: "compound", localName: "x-chart-test", scaleX: "x", scaleY: "y", closest: () => null, ...fields};
    for (const name of Object.keys(component.contract.properties).filter(name => name.startsWith("field"))) {
        element[name] ??= name[5].toLowerCase() + name.slice(6);
    }
    const table = {name: "sample", rows, columns};
    component.controller({host: element}).mount();
    const serie = {element, table, columnLabel: name => columns?.find(column => column.name === name)?.label ?? name,
        style: {getPropertyValue: () => ""}, ...configurations.get(element)};
    serie.present?.(serie);
    serie.prepare(serie, {rows, scale: name => name === "x" ? x : y, bind: (field, scale) => bindField(table, field, scale)});
    return serie;
}

test("unavailable viewport domains preserve accepted requests and defer new requests across scale types", () => {
    for (const [type, full, value, fallback, hiddenRequest, restored] of [
        ["linear", [0, 100], [20, 40], [0, 1], [45, 70], [45, 70]],
        ["time", [0, 200], [50, 80], [0, 1], [100, 120], [100, 120]],
        ["logarithmic", [1, 1000], [20, 40], [1, 10], [50, 100], [50, 100]],
        ["point", ["a", "b", "c"], ["b", "c"], [], ["d", "e"], ["d", "e"]]
    ]) {
        const axis = {...scale(type), fullDomain: full, element: {}}, history = new WeakMap(), element = {value};
        const part = {element, scale: axis};
        prepareViewport(part, history, true);
        axis.fullDomain = fallback;
        prepareViewport(part, history, false);
        assert.equal(part.available, false);
        assert.deepEqual(element.value, value);
        element.value = hiddenRequest;
        prepareViewport(part, history, false);
        assert.equal(element.value, hiddenRequest);
        axis.fullDomain = type === "point" ? ["d", "e", "f"] : full;
        prepareViewport(part, history, true);
        assert.deepEqual(part.value, restored);
        element.value = null;
        prepareViewport(part, history, false);
        assert.equal(element.value, null);
    }
});

test("wheel zoom keeps temporal endpoints, prospective continuous anchors and categories under coalesced input", () => {
    const rect = {x: 10, y: 20, width: 200, height: 100};
    for (const dimension of ["x", "y"]) {
        for (const reverse of [false, true]) {
            const axis = scale("time", [0, 1000], {reverse});
            axis.fullDomain = axis.domain;
            axis.rangeRequests = {[dimension]: [{low: 0.1, high: 0.2}]};
            const part = {scale: axis, dimension, domain: axis.domain};
            const [a, b] = dimension === "x" ? [10, 210] : [120, 20];
            const projection = project(axis, a, b, rangeAccommodation(axis, dimension));
            const anchorPointer = {[dimension]: projection.map(0)};
            const anchor = wheelAnchor(part, rect, anchorPointer);
            assert.deepEqual(wheelWindow(part, 0.5, anchor), [0, 500]);
            const pending = {...part, domain: [0, 500]};
            assert.deepEqual(wheelWindow(pending, 0.5, wheelAnchor(pending, rect, anchorPointer, anchor)), [0, 250]);
            const center = {[dimension]: projection.map(500)};
            const current = wheelAnchor(part, rect, center);
            const next = wheelWindow(part, 0.5, current);
            assert.equal(current.value, 500);
            assert.ok(Math.abs(project({...axis, domain: next}, a, b).map(500) - center[dimension]) <= 0.2);
        }
    }
    for (const type of ["point", "band"]) {
        const axis = scale(type, [], {domain: ["a", "b", "c", "d", "e"], reverse: true});
        axis.fullDomain = axis.domain;
        axis.rangeRequests = {x: [{ratio: 1, positions: new Set(["a", "b", "d", "e"])}]};
        const part = {scale: axis, dimension: "x", domain: axis.domain};
        const p = project(axis, 10, 210, rangeAccommodation(axis, "x")), x = p.map("d");
        const anchor = wheelAnchor(part, rect, {x});
        assert.equal(anchor.value, "d");
        const next = wheelWindow(part, 0.6, anchor);
        const domain = axis.domain.slice(axis.domain.indexOf(next[0]), axis.domain.indexOf(next[1]) + 1);
        assert.ok(domain.includes("d"));
        assert.deepEqual(wheelWindow({...part, domain}, 0.1, anchor), ["d", "d"]);
    }
    const axis = scale("logarithmic", [], {domain: [1, 10000]});
    axis.fullDomain = axis.domain;
    const part = {scale: axis, domain: axis.domain, dimension: "x", minimum: 10};
    const anchor = wheelAnchor(part, rect, {x: 110});
    const bounds = wheelWindow(part, 0.1, anchor);
    assert.ok(Math.abs(bounds[1] / bounds[0] - 10) < 1e-10);
    assert.ok(Math.abs(project({...axis, domain: bounds}, 10, 210).map(100) - 110) < 1e-9);
    const time = project(scale("time", [], {domain: [8.64e15 - 1, 8.64e15]}), 10, 210);
    assert.ok(Math.abs(time.boundedMap(8.64e15, -0.35) - 140) < 1e-9);
});

test("financial series share bindings, normalized keys, full-domain widths and representative close", () => {
    assert.equal(candlestickComponent.contract.properties, ohlcComponent.contract.properties);
    const rows = Object.freeze([
        {x: "2026-03-01", open: -5, high: 4, low: -8, close: 1},
        {x: "2026-03-02", open: 5, high: 8, low: -3, close: 0},
        {x: "2026-03-06", open: 3, high: 3, low: 3, close: 3},
        {x: "2026-03-09", open: null, high: null, low: null, close: null}
    ].map(Object.freeze));
    for (const component of [candlestickComponent, ohlcComponent]) {
        const x = scale("time"), y = scale("linear", [], {nice: false});
        const columns = ["x", "open", "high", "low", "close"].map(name => ({name, type: name === "x" ? "date" : "integer", label: name.toUpperCase()}));
        const serie = prepareCompound(component, x, y, rows, columns);
        assert.equal(serie.points[0].row, rows[0]);
        assert.equal(serie.points[3], null);
        assert.deepEqual(serie.points.slice(0, 3).map(point => point.direction), ["up", "down", "neutral"]);
        assert.deepEqual(calculateDomain(y), [-8, 8]);
        x.domain = x.fullDomain = calculateDomain(x);
        coordinateRanges([{series: [serie]}]);
        assert.equal(serie.positionMark.timeWidth, 86400000 * 0.7);
        const accommodation = rangeAccommodation(x, "x");
        assert.ok(accommodation.low > 0 && accommodation.high > 0);
        const point = serie.points[0], window = [point.x, point.x + 10000];
        assert.equal(rangeAccommodation(x, "x", window), undefined);
        assert.equal(serie.positionMark.timeWidth, 86400000 * 0.7);
        const region = {plot: {id: "price"}, observations: [], project: axis => project(axis, 0, 100)};
        contributeObservation(region, serie, point, null);
        const observation = region.observations[0], descriptor = observationDescriptor(observation);
        assert.equal(descriptor.values.x, rows[0].x);
        assert.equal(descriptor.normalizedValues.x, parseTime(rows[0].x));
        assert.deepEqual(Object.keys(descriptor.values), ["x", "open", "high", "low", "close"]);
        assert.deepEqual(observation.coordinates, {x: point.x, y: 1});
        assert.equal(descriptor.coordinates, undefined);
        descriptor.row.close = 99;
        assert.equal(observationDescriptor(observation).row.close, 1);
        y.domain = calculateDomain(y);
        region.indexes = indexObservations(region);
        assert.deepEqual(matchingObservations(region, {scale: y, dimension: "y", match: "exact"}, -8, 1), []);
        assert.deepEqual(matchingObservations(region, {scale: y, dimension: "y", match: "exact"}, 1, 1), [observation]);

        const good = {x: "2026-03-01", open: 2, high: 4, low: 1, close: 3};
        const time = scale("time", [], {domain: [parseTime(good.x) - 100, parseTime(good.x) + 100]});
        const single = prepareCompound(component, time, scale("logarithmic"), [good], columns);
        time.fullDomain = time.domain;
        coordinateRanges([{series: [single]}]);
        assert.equal(single.positionMark.timeWidth, 35);
        assert.deepEqual(rangeAccommodation(time, "x"), {low: 0, high: 0});
        const check = (changed, error, axis = "linear") => assert.throws(() =>
            prepareCompound(component, scale("time"), scale(axis), [{...good, ...changed}], columns), error);
        check({high: 0}, /Invalid financial values.*row 0/);
        check({open: 7}, /Invalid financial values/);
        check({close: -1}, /Invalid financial values/);
        check({open: 2.5}, /open.*integer/);
        check({low: 0}, /low.*Invalid logarithmic/, "logarithmic");
        assert.throws(() => prepareCompound(component, scale("time"), scale("linear"), [good, {...good, x: "2026-02-28T19:00:00-05:00"}]),
            /Duplicate position/);
        assert.throws(() => prepareCompound(component, scale("time"), scale("linear"), [good], [{name: "x", type: "date"}]), /Unknown field 'open'/);
    }
});

test("statistical preparation preserves authored summaries, histogram magnitudes and logarithmic midpoints", () => {
    const summary = {x: "A", low: 0, q1: 0, median: 0, q3: 0, high: 0};
    const box = prepareCompound(boxplotComponent, scale("band", [], {domain: ["A"]}), scale("linear"),
        [summary, {...summary, x: "excluded", high: 500}, {...summary, x: "missing", high: null}]);
    assert.deepEqual(box.points.map(point => point?.coordinates ?? null), [{x: "A", y: 0}, null, null]);
    assert.throws(() => prepareCompound(boxplotComponent, scale("band"), scale("linear"), [summary, summary]), /Duplicate position/);
    assert.throws(() => prepareCompound(boxplotComponent, scale("band"), scale("linear"), [{...summary, q1: 10}]), /Invalid boxplot summary/);

    const bins = [{from: 0, to: 5, value: 1.25}, {from: -10, to: -2, value: 0}, {from: -2, to: 0, value: 5}];
    const x = scale("linear", [], {nice: false}), y = scale("linear", [], {nice: false});
    const histogram = prepareCompound(histogramComponent, x, y, bins);
    assert.deepEqual(histogram.points.map(point => point.coordinates), [{x: 2.5, y: 1.25}, {x: -6, y: 0}, {x: -1, y: 5}]);
    assert.deepEqual(histogram.points.map(point => point.row), bins);
    assert.deepEqual(calculateDomain(x), [-10, 5]);
    assert.deepEqual(calculateDomain(y), [0, 5]);
    for (const invalid of [{from: 5, to: 5, value: 1}, {from: 6, to: 5, value: 1}, {from: 5, to: 6, value: -1}]) {
        assert.throws(() => prepareCompound(histogramComponent, scale("linear"), scale("linear"), [...bins, invalid]), /Invalid histogram bin/);
    }
    assert.throws(() => prepareCompound(histogramComponent, scale("linear"), scale("linear"), [...bins, {from: 4, to: 6, value: 1}]), /Overlapping/);
    assert.throws(() => prepareCompound(histogramComponent, scale("logarithmic"), scale("linear"), bins), /linear X and Y/);

    const boundaries = [{x: 0, low: 1, high: 100}, {x: 1, low: null, high: 1000}, {x: 1, low: 10, high: 10}, {x: -1, low: 1, high: 100}];
    const range = prepareCompound(rangeAreaComponent, scale("linear"), scale("logarithmic"), boundaries);
    assert.deepEqual(range.points.map(point => point?.rowIndex ?? null), [0, null, 2, 3]);
    assert.equal(range.points[0].coordinates.y, 10);
    assert.equal(range.points[2].coordinates.y, 10);
    assert.deepEqual(calculateDomain(range.scales.y), [1, 100]);
    assert.throws(() => prepareCompound(rangeAreaComponent, scale("linear"), scale("linear"), [{x: 1, low: 10, high: 1}]), /Invalid range/);
    assert.equal(intervalMidpoint(x, -Number.MAX_VALUE, Number.MAX_VALUE), 0);
    assert.ok(Number.isFinite(intervalMidpoint(range.scales.y, Number.MIN_VALUE, Number.MAX_VALUE)));
});

test("compound graphical hits measure thin segments in transformed CSS pixels and prefer exact marks", () => {
    const bounds = {x: 0, y: 0, width: 100, height: 100};
    const wick = {tag: "line", shape: {x1: 20, x2: 20, y1: 10, y2: 80}, width: 1};
    const tick = {tag: "line", shape: {x1: 20, x2: 32, y1: 65, y2: 65}, width: 1};
    const compound = {geometry: compoundObservation([wick, tick], {x: 20, y: 90}, bounds)};
    const rectangle = {geometry: rectangleObservation({x: 22, y: 30, width: 8, height: 10}, bounds, 0)};
    const point = (x, y) => ({x, y, matrix: {a: 3, b: 0, c: 1, d: 2}});
    assert.deepEqual(compound.geometry.anchor, {x: 20, y: 80});
    assert.equal(graphicalHit([rectangle, compound], point(25, 35), 8), rectangle);
    assert.equal(graphicalHit([compound], point(22, 50), 8), compound);
    assert.equal(graphicalHit([compound], point(24, 50), 8), null);
    assert.equal(graphicalHit([compound], point(29, 65), 0), compound);
    assert.ok(Math.abs(pointSegmentDistance(point(24, 50), wick.shape) - 24 / Math.sqrt(5)) < 1e-10);
});
test("polar projections keep a canonical seam, distinct point positions and padded angular slots", () => {
    const rect = {x: 10, y: 20, width: 300, height: 200};
    const settings = {start: radians(630), sweep: turn, direction: -1, full: true, padding: 6};
    const polar = polarContext(settings, rect, [], {});
    assert.equal(polar.outer, 94);
    assert.deepEqual(polar.coordinates({x: polar.cx, y: polar.cy}), {angle: null, radius: 0});
    assert.equal(polar.invert(scale("linear", [], {domain: [0, 360]}), "angle", {x: polar.cx, y: polar.cy}), null);
    assert.equal(polar.contains(rect.x, rect.y), false);
    const categories = ["A", "B", "C", "D"];
    const angular = angularProjection(scale("point", categories), turn, true);
    assert.deepEqual(categories.map(angular.map), [0, Math.PI / 2, Math.PI, 3 * Math.PI / 2]);
    assert.equal(angular.invert(turn - 0.01), "A");
    assert.equal(angular.invert(turn - Math.PI / 4), "A");
    const reversed = angularProjection(scale("point", categories, {reverse: true}), Math.PI, false);
    assert.equal(reversed.map("A"), Math.PI);
    assert.equal(reversed.map("D"), 0);
    const band = angularProjection(scale("band", ["only"], {padding: 0.2}), Math.PI, false);
    assert.deepEqual(band.slot("only"), [0, Math.PI]);
    assert.ok(Math.abs((band.slot("only", true)[1] - band.slot("only", true)[0]) / Math.PI - 0.8) < 1e-12);
    assert.equal(angularProjection(scale("point"), turn, true).invert(0), null);
    for (const reverse of [false, true]) {
        const angle = scale("time", [], {domain: ["2026-01-01", "2026-01-02"], reverse});
        const r = scale("logarithmic", [], {domain: [1, 1000], reverse});
        const instant = parseTime("2026-01-01T06:00:00Z");
        const point = polar.at(polar.project(angle, "angle").map(instant), polar.project(r, "radius").map(10));
        assert.equal(polar.invert(angle, "angle", point), instant);
        assert.ok(Math.abs(polar.invert(r, "radius", point) - 10) < 1e-10);
        assert.equal(polar.invert(angle, "angle", polar.at(turn, 50)), angle.domain[reverse ? 1 : 0]);
    }
    const partial = polarContext({...settings, sweep: Math.PI / 2, full: false}, rect, [], {});
    assert.equal(partial.contains(...Object.values(partial.at(Math.PI, 30))), false);
});

test("polar activation distinguishes center, seam hits, nearby angles and radial coordinates", () => {
    const rect = {x: 0, y: 0, width: 220, height: 220};
    const polar = polarContext({start: 0, sweep: turn, direction: 1, full: true, padding: 0}, rect, [], {});
    const angle = scale("linear", [], {domain: [0, 360]}), radius = scale("linear", [], {domain: [0, 10]});
    const serie = {scales: {angle, radius}};
    const observations = [0, 5, 358, 360].map((value, i) => ({serie, coordinates: {angle: value, radius: i + 2}}));
    const region = {polar, observations};
    region.indexes = indexObservations(region);
    const pointer = {...polar.at(0, 75), matrix: {a: 2, b: 0, c: 0, d: 1}};
    assert.equal(activateScale(region, {scale: angle, dimension: "angle"}, pointer, null, [region]), 0);
    assert.equal(activateScale(region, {scale: angle, dimension: "angle"}, pointer, observations[3], [region]), 360);
    assert.equal(activateScale(region, {scale: angle, dimension: "angle"}, {x: polar.cx, y: polar.cy}, null, [region]), null);
    assert.equal(activateScale(region, {scale: radius, dimension: "radius"}, polar.at(1.7, 33), null, [region]), 3);
    const matches = matchingObservations(region, {scale: angle, dimension: "angle", match: "nearest", tolerance: 2},
        358.4, {pointer, source: polar});
    assert.deepEqual(matches, [observations[2]]);
});

test("heatmap color domains retain explicit, constant and extreme source magnitudes", () => {
    assert.equal(colorDomain([], 0, 1), null);
    assert.deepEqual(colorDomain([-2, 0, 5], null, null), [-2, 5]);
    assert.deepEqual(colorDomain([-2, 0, 5], 10, null), [10, 10]);
    assert.deepEqual(colorDomain([-2, 0, 5], null, -10), [-10, -10]);
    assert.throws(() => colorDomain([], 3, 2), /ascending/);
    const palette = [[0, 0, 0, 255], [100, 200, 80, 255]];
    const map = colorMapping([-Number.MAX_VALUE, Number.MAX_VALUE], palette);
    assert.equal(map(0), "rgba(50,100,40,1)");
    assert.equal(map(-Number.MAX_VALUE), "rgba(0,0,0,1)");
    assert.equal(map(Number.MAX_VALUE), "rgba(100,200,80,1)");
    assert.equal(colorMapping([0, 0], palette)(0), map(0));
    assert.equal(colorMapping([0, 1], palette)(5), map(Number.MAX_VALUE));
});

test("polar nearest activation and matching use the transformed screen metric", () => {
    const rect = radius => ({x: 0, y: 0, width: radius * 2, height: radius * 2});
    const frame = (radius, sweep) => polarContext({start: 0, sweep, direction: 1, full: sweep === turn, padding: 0}, rect(radius), [], {});
    const matrices = [
        {a: 1, b: 0, c: 0, d: 0.1},
        {a: 0.4, b: 0, c: 0, d: 0.4},
        {a: 0, b: .4, c: -.4, d: 0},
        {a: -.4, b: 0, c: 0, d: .4},
        {a: .2, b: 0, c: .3, d: .1},
        {a: -.2, b: .08, c: .28, d: .01}
    ];
    for (const sweep of [turn, radians(300)]) for (const reverse of [false, true]) {
        const angle = scale("linear", [], {domain: [0, 360], reverse}), dimension = "angle", part = {scale: angle, dimension, match: "nearest"};
        const serie = {scales: {angle}}, source = frame(100, sweep), polar = frame(50, sweep);
        const observations = [0, 60, 120, 270, 350].map((value, rowIndex) => ({serie, rowIndex, row: {value}, coordinates: {angle: value}}));
        const region = {polar, observations};
        region.indexes = indexObservations(region);
        const offsets = [radians(90), radians(280), .001];
        for (const matrix of matrices) for (const offset of offsets) {
            const pointer = {...source.at(offset, 50), matrix};
            const active = activateScale({polar: source}, part, pointer, null, [region]);
            const value = source.project(angle, dimension).invert(offset);
            const nearest = radius => {
                const exact = source.at(offset, radius);
                const candidates = observations.map(observation => {
                    const projected = source.project(angle, dimension).map(observation.row.value);
                    const {x, y} = source.at(projected, radius), dx = x - exact.x, dy = y - exact.y;
                    return {observation, distance: sweep !== turn && Math.abs(projected - offset) > Math.PI ? Infinity
                        : Math.hypot(matrix.a * dx + matrix.c * dy, matrix.b * dx + matrix.d * dy)};
                }).sort((a, b) => Math.abs(a.distance - b.distance) < 1e-10
                    ? a.observation.row.value - b.observation.row.value : a.distance - b.distance);
                return candidates[0].distance <= 12 ? candidates[0].observation : null;
            };
            assert.equal(active, nearest(50)?.row.value ?? null);
            const matched = matchingObservations(region, part, value, {pointer, source});
            const expected = nearest(25);
            assert.deepEqual(matched, expected ? [expected] : []);
        }
        if (!reverse && sweep === turn) {
            const pointer = {...source.at(radians(90), 50), matrix: matrices[0]};
            assert.equal(activateScale({polar: source}, part, pointer, null, [region]), 270);
            assert.deepEqual(matchingObservations({...region, polar: source}, part, 90, {pointer, source}), [observations[3]]);
            assert.deepEqual(matchingObservations(region, {...part, tolerance: 29}, 90, {pointer, source}), []);
            assert.deepEqual(matchingObservations(region, {...part, tolerance: 30}, 90, {pointer, source}), [observations[1]]);
            assert.deepEqual(matchingObservations(region, {...part, tolerance: 0}, 270, {pointer, source}), [observations[3]]);
        }
    }
});

test("grid inheritance validates only the highest-priority scope and shares tick arrays", () => {
    for (const [dimension, label] of [["x", "Grid"], ["angle", "Polar grid"]]) {
        const domain = scale("linear", [], {domain: [0, 12]}), part = {scale: domain, dimension, element: {}};
        const axis = (element, values) => ({scale: domain, dimension, element, values});
        const local = axis({tickCount: 6}, [0, 2, 4, 6, 8, 10, 12]), compatible = axis({}, [...local.values]);
        const shared = axis({tickInterval: 3}, [0, 3, 6, 9, 12]), conflict = axis({tickInterval: 4}, [0, 4, 8, 12]);
        assert.equal(inheritedGridTicks(part, [local, compatible], [shared, conflict], label), local.values);
        assert.equal(inheritedGridTicks(part, [], [shared], label), shared.values);
        assert.throws(() => inheritedGridTicks(part, [local, conflict], [shared], label), /incompatible tick settings/);
        assert.throws(() => inheritedGridTicks(part, [], [shared, conflict], label), /incompatible tick settings/);
        assert.deepEqual(inheritedGridTicks(part, [], [], label), tickValues(domain));
        part.element.tickInterval = 2;
        part.explicitTicks = prepareGridTicks(part, label);
        assert.equal(inheritedGridTicks(part, [local, conflict], [shared, conflict], label), part.explicitTicks);
    }
});

const hierarchyFields = {fieldId: "id", fieldParent: "parent", fieldLabel: "name", fieldValue: "v"};
const relationalRect = {x: 10, y: 20, width: 300, height: 200};
const hierarchy = (rows, weighted = true) => prepareHierarchy({name: "hierarchy", rows}, hierarchyFields, weighted);

test("hierarchies keep typed identities, validate forest relationships and walk deeply without recursion", () => {
    const rows = Object.freeze([Object.freeze({id: 1}), Object.freeze({id: "1", parent: 1, v: 2, name: null}), Object.freeze({id: 2, v: 0})]);
    const graph = hierarchy(rows);
    assert.deepEqual(graph.nodes.map(node => node.id), [1, "1", 2]);
    assert.deepEqual(graph.roots.map(node => node.id), [1, 2]);
    assert.equal(graph.nodes[1].parentNode, graph.nodes[0]);
    assert.equal(graph.nodes[1].observationSource.row, rows[1]);
    assert.equal(graph.nodes[1].text, "1");
    assert.deepEqual(hierarchy([]).order, []);
    for (const [invalid, error] of [
        [[{id: ""}], /Invalid node identifier/], [[{id: 1}, {id: 1}], /Duplicate node/],
        [[{id: "a", parent: "ghost"}], /Unknown parent/], [[{id: "a", parent: "a"}], /own parent/],
        [[{id: 1, parent: 2}, {id: 2, parent: 1}], /cycle/], [[{id: 1, v: null}], /Missing magnitude/],
        [[{id: 1}], /Missing magnitude/], [[{id: 1, v: -1}], /finite nonnegative/],
        [[{id: 1, v: 0}, {id: 2, parent: 1, v: 1}], /Internal node/]
    ]) assert.throws(() => hierarchy(invalid), error);
    const deep = hierarchy(Array.from({length: 15000}, (_, id) => id ? {id, parent: id - 1} : {id}), false);
    assert.equal(deep.order.at(-1).depth, 14999);
    assert.equal(treeLayout(deep, relationalRect, Infinity, true, 6).items.size, 15000);
});

test("treemap and sunburst partition extreme weights, preserve containment and handle zero and depth limits", () => {
    const graph = hierarchy([{id: "r"}, {id: "a", parent: "r", v: Number.MAX_VALUE}, {id: "b", parent: "r", v: Number.MAX_VALUE},
        {id: "c", parent: "r", v: 0}, {id: "tiny", v: Number.MIN_VALUE}]);
    assert.equal(graph.weight.scale, Number.MAX_VALUE);
    assert.equal(graph.weight.units, 2);
    assert.equal(weightShare(graph.nodes[1].weight, graph.weight), 0.5);
    assert.equal(graph.nodes.at(-1).weight.scale, Number.MIN_VALUE);
    const spacing = {gap: 0, header: 0, padding: 0};
    const layout = treemapLayout(graph, relationalRect, Infinity, spacing);
    const [root, a, b] = layout.map(item => item.box);
    assert.deepEqual(root, relationalRect);
    assert.equal(a.width * a.height, root.width * root.height / 2);
    assert.equal(a.x + a.width, b.x);
    assert.equal(b.x + b.width, root.x + root.width);
    assert.deepEqual(treemapLayout(graph, relationalRect, Infinity, spacing), layout);
    assert.equal(treemapLayout(graph, relationalRect, 0, spacing).length, 1);
    const padded = treemapLayout(graph, relationalRect, Infinity, {gap: 4, header: 12, padding: 6});
    assert.ok(padded[1].box.x > padded[0].box.x && padded[1].box.y > padded[0].box.y && padded[1].box.width < a.width);
    const ring = sunburstLayout(graph, Infinity, 15, 75);
    assert.deepEqual(ring.map(({from, to, inner, outer}) => [from, to, inner, outer]), [
        [0, turn, 15, 45], [0, Math.PI, 45, 75], [Math.PI, turn, 45, 75]]);
    for (const direction of [1, -1]) {
        const options = {cx: 80, cy: 80, start: radians(300), direction};
        const annulus = sectorGeometry({...ring[0], ...options}, {x: 0, y: 0, width: 160, height: 160});
        const sector = sectorGeometry({...ring[1], ...options}, {x: 0, y: 0, width: 160, height: 160});
        assert.ok(!/NaN|Infinity/.test(annulus.path + sector.path));
        assert.ok(!annulus.hit(80, 80) && sector.hit(sector.anchor.x, sector.anchor.y) && !sector.hit(80, 95));
    }
    assert.equal(sunburstLayout(graph, 0, 15, 75)[0].outer, 75);
    const forest = hierarchy([{id: "left", v: 1}, {id: "right", v: 3}]);
    assert.deepEqual(treemapLayout(forest, relationalRect, Infinity, spacing).map(({box}) => box.width), [75, 225]);
    assert.deepEqual(sunburstLayout(forest, Infinity, 15, 75).map(({to}) => to), [Math.PI / 2, turn]);
    for (const input of [[], [{id: 1, v: 0}], [{id: 1, v: Number.MIN_VALUE}]]) {
        const data = hierarchy(input), count = input[0]?.v ? 1 : 0;
        assert.equal(treemapLayout(data, {x: 0, y: 0, width: 1, height: 1}, 0, {gap: 4, header: 10, padding: 3}).length, count);
        assert.equal(sunburstLayout(data, 0, 0, 1).length, count);
    }
});

test("layered tree preserves sibling order and chooses finite positions for both orientations", () => {
    const forest = hierarchy([{id: "root"}, {id: "x", parent: "root"}, {id: "z", parent: "x"}, {id: "y", parent: "root"}, {id: "other"}], false);
    for (const vertical of [true, false]) {
        const {items} = treeLayout(forest, relationalRect, Infinity, vertical, 10);
        const [root, x, z, y, other] = [...items.values()];
        const a = vertical ? "cy" : "cx", b = vertical ? "cx" : "cy";
        assert.ok(root[a] < x[a] && x[a] < z[a] && x[a] === y[a] && root[a] === other[a]);
        assert.ok(root[b] > x[b] && root[b] < y[b] && other[b] > y[b]);
        assert.equal(treeLayout(forest, relationalRect, 1, vertical, 10).items.size, 4);
    }
});

test("treemap parents expose only real space left by drawable children", () => {
    const graph = (...values) => hierarchy([{id: "parent", v: null},
        ...values.map((v, i) => ({id: i, parent: "parent", v}))]);
    const spacing = {gap: 0, header: 0, padding: 0};
    const tiny = {x: 0, y: 0, width: 0.001, height: 0.002};
    for (const rect of [relationalRect, tiny, {x: .37, y: .53, width: 91.79, height: 142.63}]) {
        for (const values of [[100], [52, 48], [16, 0, 84], [Number.MIN_VALUE, 100, 0]]) {
            const [root, ...children] = treemapLayout(graph(...values), rect, Infinity, spacing);
            assert.deepEqual(root.exposed, []);
            assert.equal(root.anchorBox, null);
            assert.equal(children.length, values.filter(value => value >= 1).length);
        }
    }
    const data = graph(30, 70, 0);
    for (const insets of [{header: 18}, {padding: 8}, {gap: 10}, {padding: 8, header: 18, gap: 6}]) {
        const [root, ...children] = treemapLayout(data, relationalRect, Infinity, {...spacing, ...insets});
        assert.ok(root.anchorBox);
        const x = root.anchorBox.x + root.anchorBox.width / 2, y = root.anchorBox.y + root.anchorBox.height / 2;
        assert.ok(root.exposed.some(box => contains(box, x, y)));
        assert.ok(children.every(({box}) => !contains(box, x, y)));
        if (insets.header) assert.ok(root.headerBox && y < children[0].box.y);
    }
    for (const [bounds, depth, padding] of [[relationalRect, 0, 0], [tiny, Infinity, 4]]) {
        const [last, ...children] = treemapLayout(data, bounds, depth, {...spacing, padding});
        assert.equal(children.length, 0);
        assert.deepEqual(last.exposed, [bounds]);
        assert.equal(last.anchorBox, last.box);
    }
});

const graphFields = {edgeTable: "edges", fieldId: "id", fieldSource: "a", fieldTarget: "b", fieldLabel: "name", fieldValue: "v", fieldX: "x", fieldY: "y"};
function graphData(rows, edges, sankey, options) {
    const table = {name: "nodes", rows}, dataset = {tables: [table, {name: "edges", rows: edges}]};
    return prepareNetwork(dataset, table, {...graphFields, ...options}, sankey);
}

test("graph bindings validate independently and preserve parallel, reciprocal and disconnected source records", () => {
    const rows = [{id: 1, x: 0, y: .5}, {id: "1", x: 1, y: .5}, {id: "isolated", x: .5, y: 0}];
    const edges = [{a: 1, b: "1"}, {a: 1, b: "1"}, {a: "1", b: 1}];
    const graph = graphData(rows, edges, false, {layout: "fixed"});
    assert.equal(graph.edges.length, 3);
    assert.equal(graph.edges[0].observationSource.row, edges[0]);
    assert.equal(graph.edges[0].from.observationSource.row, rows[0]);
    assert.throws(() => graphData(rows, edges.map(edge => ({...edge, v: 0})), true), /acyclic/);
    assert.throws(() => graphData(rows, [{a: 1, b: "unknown", v: -5}], true), /Unknown edge target/);
    assert.throws(() => graphData(rows, [{a: "unknown", b: 1, v: -5}], true), /Unknown edge source/);
    assert.throws(() => graphData(rows, [{a: 1, b: 1}], false), /Self-links/);
    assert.throws(() => graphData(rows, edges, false, {edgeTable: "nodes"}), /different DataSet tables/);
    assert.throws(() => graphData(rows, edges, false, {edgeTable: "missing"}), /Unknown DataSet table/);
    assert.throws(() => graphData(rows, edges, false, {edgeTable: ""}), /edgeTable binding/);
    assert.throws(() => graphData(rows, edges, false, {layout: "fixed", fieldY: ""}), /column name/);
    assert.throws(() => graphData([{...rows[0], x: 1.2}, ...rows.slice(1)], edges, false, {layout: "fixed"}), /finite numbers in/);
});

test("Sankey uses topological stages and one width ratio even with extreme, unequal and parallel flows", () => {
    const v = Number.MAX_VALUE, rows = [1, 2, 3, 4, 5].map(id => ({id}));
    const edges = [{a: 1, b: 2, v}, {a: 1, b: 2, v}, {a: 1, b: 3, v: v / 2}, {a: 2, b: 4, v}, {a: 3, b: 4, v: 0}];
    const graph = graphData(rows, edges, true);
    assert.deepEqual(graph.nodes.map(node => node.stage), [0, 1, 1, 2, 0]);
    assert.throws(() => graphData(rows, [{a: 1, b: 2, v: -1}], true), /nonnegative/);
    for (const vertical of [true, false]) {
        const {items, ribbons} = sankeyLayout(graph, relationalRect, vertical, 16, 10);
        assert.equal(items.size, 4);
        assert.equal(ribbons.length, 4);
        assert.ok(ribbons.every(ribbon => !/NaN|Infinity/.test(ribbon.d)));
        assert.equal(ribbons[0].thickness, ribbons[1].thickness);
        assert.equal(ribbons[1].thickness, ribbons[3].thickness);
        assert.equal(ribbons[2].thickness, ribbons[0].thickness / 2);
        const cross = vertical ? "x" : "y", depth = vertical ? "y" : "x";
        assert.ok(Math.abs(ribbons[1].from[cross] - ribbons[0].from[cross] - ribbons[0].thickness) < 1e-10);
        assert.ok(Math.abs(ribbons[1].to[cross] - ribbons[0].to[cross] - ribbons[0].thickness) < 1e-10);
        assert.ok(ribbons.every(ribbon => ribbon.from[depth] < ribbon.to[depth]));
        assert.equal(items.get(graph.nodes[1]).incoming.units, 2);
        assert.equal(items.get(graph.nodes[1]).outgoing.units, 1);
    }
});

test("network layouts distinguish curve offsets and measure edge proximity in CSS pixels", () => {
    const graph = graphData([{id: 1, x: .2, y: .5}, {id: 2, x: .8, y: .5}], [{a: 1, b: 2}, {a: 1, b: 2}, {a: 2, b: 1}], false, {layout: "fixed"});
    for (const mode of ["circle", "fixed"]) {
        const layout = networkLayout(graph, relationalRect, mode, 6, 20, 0);
        assert.deepEqual(layout, networkLayout(graph, relationalRect, mode, 6, 20, 0));
        assert.equal(new Set(layout.links.map(link => JSON.stringify(quadraticPoint(link, .5)))).size, 3);
        const [link] = layout.links, center = layout.items.get(link.edge.to);
        assert.ok(Math.abs(Math.hypot(center.x - link.p2.x, center.y - link.p2.y) - layout.radius) < 1e-10);
        const mid = quadraticPoint(link, .5);
        assert.ok(quadraticDistance({...mid, matrix: {a: 1.5, b: .2, c: 0, d: .35}}, link) <= .25);
    }
    const graphSingle = graphData([{id: 1}], [], false);
    assert.deepEqual(networkLayout(graphSingle, relationalRect, "circle", 4, 20, 0).items.get(graphSingle.nodes[0]), {x: 160, y: 120});
});

test("relational descriptors keep actual table and kind without exposing private layout or derived totals", () => {
    const graph = graphData([{id: 1}, {id: 2, name: "B"}], [{a: 1, b: 2, v: 5}], true);
    const region = {plot: {id: "plot"}, observations: []}, serie = {id: "flow", identity: 1};
    contributeObservation(region, serie, graph.nodes[0], null, 0, {details: () => [{label: "Derived", format: "total", value: {scale: Number.MAX_VALUE, units: 2}}]});
    contributeObservation(region, serie, graph.edges[0], null);
    const [node, edge] = region.observations;
    assert.notEqual(node.key, edge.key);
    assert.deepEqual([node.table, edge.table, node.rowIndex, edge.rowIndex], ["nodes", "edges", 0, 0]);
    assert.deepEqual(observationDescriptor(edge), {plot: "plot", series: "flow", table: "edges", rowIndex: 0,
        row: {a: 1, b: 2, v: 5}, values: {source: 1, target: 2, value: 5}, normalizedValues: {source: 1, target: 2, value: 5}, kind: "edge"});
    observationDescriptor(node).row.id = false;
    assert.equal(node.row.id, 1);
    assert.deepEqual(edge.coordinates, {});
    assert.equal(observationFormatting("en").observationFields(node).at(-1).value, "Outside the numerical range");
});
