import assert from "node:assert/strict";
import test from "node:test";
import {chromiumOnly, runInChromium} from "./helpers/chromium.mjs";

async function verifyCharts() {
    const violations = [];
    document.addEventListener("securitypolicyviolation", event => violations.push(event.effectiveDirective + ": " + event.blockedURI));
    const stylesheet = document.createElement("link");
    stylesheet.rel = "stylesheet";
    stylesheet.href = "/chart-fixture.css";
    await new Promise((resolve, reject) => {
        stylesheet.addEventListener("load", resolve, {once: true});
        stylesheet.addEventListener("error", reject, {once: true});
        document.head.append(stylesheet);
    });
    const load = path => import("/resources/xshell/" + path + ".js");
    const [{default: ComponentLoader}, {default: Events}, {default: JsonValidator}, {default: proxy}, {default: renderer},
        {default: DatasetLoader}, {default: SchemaLoader}, {default: StyleLoader}] = await Promise.all([
        "loaders/component-js", "services/events", "services/json-validator", "state-engines/proxy", "render-engines/none",
        "loaders/dataset-url", "loaders/schema-json", "loaders/style-css"
    ].map(load));
    const check = (condition, message) => { if (!condition) throw new Error(message); };
    const pause = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    async function until(condition, message) {
        for (let attempt = 0; attempt < 60; attempt++) {
            if (condition()) return;
            await pause();
        }
        throw new Error(message);
    }

    // Exercise real Component lifecycle, property conversion, DataSet loading and stylesheet processing.
    const moduleId = "x-chart", modulePath = "/_assets/x-chart/current";
    const delayed = new Map(), jsonValidator = new JsonValidator(), components = new ComponentLoader(), schemas = new SchemaLoader();
    const services = {config: {modules: {[moduleId]: {defaults: {component: {renderEngine: "none", stateEngine: "proxy"}}}}},
        logger: console, modules: {}, navigation: {}, bus: new EventTarget(), jsonValidator,
        i18n: {config: {lang: "en"}, translate: text => text}, loader: {async load(resource) {
            if (typeof resource === "object") return Object.fromEntries(await Promise.all(Object.entries(resource).map(async ([name, id]) => [name, await this.load(id)])));
            if (resource === "state-engine:proxy") return proxy;
            if (resource === "render-engine:none") return renderer;
            if (resource === "style:x-chart:/styles/charts.css") {
                return new StyleLoader().load(modulePath + "/styles/charts.css", {resourceDefinition: {modulePath}});
            }
            if (resource.startsWith("schema:")) {
                return schemas.load(`/resources/xshell/schemas/${resource.slice(7)}.schema.json`);
            }
            if (resource === "dataset:financials") {
                const url = "/resources/x-demo/datasets/chart-financials.json";
                return new DatasetLoader().load(url, {resource, services});
            }
            if (resource.startsWith("dataset:pending")) {
                const pending = Promise.withResolvers();
                delayed.set(resource, pending);
                return pending.promise;
            }
            throw new Error("Unexpected resource " + resource);
        }}};
    services.services = {beginScope({context}) {
        const events = new Events({scopeContext: context});
        return {resolve: name => name === "events" ? events : services[name], async dispose() { events.dispose(); }};
    }};
    const register = (name, source) => {
        const file = `/components/${name}.js`;
        return components.load(source ?? `/resources/x-chart${file}`, {resourceName: name, resourcePath: modulePath + file, resourceDefinition: {moduleId, modulePath},
            appBasePath: "", services});
    };
    await register("x-chart");
    const add = (parent, name, attributes = {}) => {
        const element = document.createElement(name);
        for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, value);
        parent.append(element);
        return element;
    };
    const chart = add(document.body, "x-chart", {class: "sized"});
    const root = chart.shadowRoot, find = selector => root.querySelector(selector), all = selector => [...root.querySelectorAll(selector)];
    const attr = (element, name) => Number(element.getAttribute(name));
    const near = (a, b) => Math.abs(a - b) < 1e-8;
    const center = (bar, horizontal = false) => attr(bar, horizontal ? "y" : "x") + attr(bar, horizontal ? "height" : "width") / 2;
    const within = (bars, clip, horizontal = false) => {
        const [start, size] = horizontal ? ["y", "height"] : ["x", "width"];
        return [...bars].every(bar => attr(bar, start) >= attr(clip, start) - 1e-8
            && attr(bar, start) + attr(bar, size) <= attr(clip, start) + attr(clip, size) + 1e-8);
    };
    const row = (date, amount) => ({date, amount});
    const data = (rows, second = []) => ({tables: [{name: "first", rows}, {name: "second", rows: second}]});
    const original = data([row("2026-01-02", 3), row("2026-01-08", 9), row("2026-01-13", 5)],
        [row("2026-01-02", 99999), row("2026-01-08", null), row("2026-01-14", 99997), row("2026-01-17", 99993)]);
    chart.value = original;
    const scale = add(chart, "x-chart-scale", {name: "timeline", type: "time"});
    const upper = add(chart, "x-chart-plot", {weight: "2", table: "first"});
    const lower = add(chart, "x-chart-plot", {table: "first"});
    const plotParts = (plot, label) => {
        add(plot, "x-chart-scale", {name: "amount"});
        add(plot, "x-chart-axis", {scale: "amount", label});
    };
    const unsafe = '<script>alert(1)</script><image href="/unexpected">';
    plotParts(upper, "Small amounts");
    plotParts(lower, unsafe);
    const mapping = {"scale-x": "timeline", "scale-y": "amount", "field-x": "date", "field-y": "amount"};
    const series = add(upper, "x-chart-serie-bars", {...mapping, class: "bad-paint"});
    const lines = add(lower, "x-chart-serie-lines", {...mapping, table: "second", markers: "true", class: "colored"});
    const timelineAxis = add(chart, "x-chart-axis", {scale: "timeline", position: "bottom", "tick-interval": "518400000", "tick-count": "3"});
    await pause();
    await Promise.all(["x-chart-plot", "x-chart-scale", "x-chart-axis", "x-chart-serie-bars", "x-chart-serie-lines"].map(name => register(name)));
    await until(() => all(".lines circle").length === 3 && all(".bars rect").length === 3, "Late configuration did not draw both tables: " + find("[role=status]").textContent);
    if (new URLSearchParams(location.search).has("benchmark")) {
        // Measure wall-clock latency through the existing frame scheduler; do not impose CI timing thresholds.
        await Promise.all(["x-chart-legend", "x-chart-selection", "x-chart-tooltip", "x-chart-viewport", "x-chart-crosshair"].map(name => register(name)));
        const reports = [];
        const nextDraw = action => new Promise((resolve, reject) => {
            const start = performance.now(), observer = new MutationObserver(() => {
                clearTimeout(timeout);
                observer.disconnect();
                resolve(performance.now() - start);
            });
            const timeout = setTimeout(() => {
                observer.disconnect();
                reject(new Error("Benchmark did not commit: " + action + " / " + find("[role=status]").textContent));
            }, 2000);
            observer.observe(find("svg"), {childList: true});
            action();
        });
        const sample = async (target, operation, run, iterations = 7) => {
            const times = [];
            for (let i = -2; i < iterations; i++) {
                const start = performance.now(), elapsed = await run(i);
                if (i >= 0) times.push(elapsed ?? performance.now() - start);
            }
            times.sort((a, b) => a - b);
            reports.push({target, operation, elements: find("svg").querySelectorAll("*").length, iterations,
                median: +times[Math.floor(times.length / 2)].toFixed(2), p90: +times[Math.ceil(times.length * .9) - 1].toFixed(2)});
        };
        const [kind, size] = new URLSearchParams(location.search).get("benchmark").split(":");
        const count = Number(size ?? kind), target = `${size ? kind : "line"} ${count}`;
        if (size) {
            // Use deterministic synthetic inputs for workloads that stress different DOM shapes and layout algorithms.
            const names = {bars: ["bars"], scatter: ["scatter"], financial: ["candlestick"], heatmap: ["heatmap"],
                treemap: ["treemap"], network: ["network"], mixed: ["scatter", "polar-bars", "treemap"]}[kind];
            if (!names) throw new Error("Unknown benchmark workflow " + kind);
            await Promise.all(["x-chart-plot", ...names.filter(name => name !== "bars").map(name => "x-chart-serie-" + name)]
                .filter(name => !customElements.get(name)).map(name => register(name)));
            chart.replaceChildren();
            const position = {"scale-x": "x", "scale-y": "y", "field-x": "x", "field-y": "y"};
            const rows = Array.from({length: count}, (_, i) => ({x: i, y: (i * 13) % 97}));
            const tables = [];
            const plot = (coordinate, table) => add(chart, "x-chart-plot", {coordinate, table});
            for (const name of names) {
                if (name === "treemap" || name === "network") {
                    const part = plot("none", name);
                    add(part, "x-chart-serie-" + name, {"field-id": "id", labels: "false",
                        ...(name === "treemap" ? {"field-parent": "parent", "field-value": "value"} :
                            {"edge-table": "links", "field-source": "from", "field-target": "to"})});
                    const nodes = rows.map((row, id) => name === "network" ? {id}
                        : {id, parent: id === 0 ? null : Math.floor((id - 1) / 5), value: 5 * id + 1 >= count ? 1 + row.y : null});
                    tables.push({name, rows: nodes});
                    if (name === "network") {
                        tables.push({name: "links", rows: nodes.flatMap(({id}) => [{from: id, to: (id + 1) % count}, {from: id, to: (id + 7) % count}])});
                    }
                    continue;
                }
                if (name === "polar-bars") {
                    const part = plot("polar", name);
                    add(part, "x-chart-scale", {name: "a", type: "band"});
                    add(part, "x-chart-scale", {name: "r", type: "linear"});
                    add(part, "x-chart-serie-polar-bars", {"scale-angle": "a", "scale-radius": "r", "field-angle": "x", "field-radius": "y"});
                    tables.push({name, rows: rows.slice(0, 20)});
                    continue;
                }
                const part = plot("cartesian", name), type = name === "candlestick" ? "time" : name === "scatter" ? "linear" : "band";
                add(part, "x-chart-scale", {name: "x", type});
                add(part, "x-chart-scale", {name: "y", type: name === "heatmap" ? "band" : "linear"});
                const fields = name === "candlestick" ? {"field-open": "open", "field-high": "high", "field-low": "low", "field-close": "close"}
                    : name === "heatmap" ? {"field-value": "amount"} : {};
                add(part, "x-chart-serie-" + name, {...position, ...fields});
                if (name === "bars") add(part, "x-chart-serie-bars", {...position, "field-y": "other"});
                tables.push({name, rows: rows.map(({x, y}) => name === "candlestick"
                    ? {x: Date.UTC(2020, 0, x + 1), low: y + 3, open: y + 4, close: y + 6, high: y + 8}
                    : name === "heatmap" ? {x: x % 100, y: Math.floor(x / 100), amount: y}
                    : {x, y, other: 100 - y})});
            }
            add(chart, "x-chart-tooltip");
            const initial = await nextDraw(() => { chart.value = {tables}; });
            check(find(".serie :is(rect,circle,line,path)"), "Workload did not draw: " + find("[role=status]").textContent);
            reports.push({target, operation: "first workload draw on mounted chart", elements: find("svg").querySelectorAll("*").length,
                iterations: 1, median: +initial.toFixed(2), p90: +initial.toFixed(2)});
            await sample(target, "refresh", () => nextDraw(() => chart.refresh()), 5);
            const svg = find("svg"), mark = find(".serie :is(rect,circle,line,path)"), box = svg.getBoundingClientRect();
            await sample(target, "pointer + overlays (two frame observation)", async i => {
                svg.dispatchEvent(new PointerEvent("pointermove", {bubbles: true, isPrimary: true, pointerType: "mouse",
                    clientX: box.left + box.width / 2 + i, clientY: box.top + box.height * .45}));
                await pause();
            }, 5);
            check(mark === find(".serie :is(rect,circle,line,path)"), "Benchmark hover rebuilt the drawn workload");
            if (kind === "treemap" || kind === "network") {
                const module = file => import("/resources/x-chart/utils/" + file + ".js");
                const [{prepareHierarchy, prepareNetwork}, {treemapLayout}, {networkLayout}] = await Promise.all(
                    ["chart-relationships", "chart-hierarchy-layout", "chart-network-layout"].map(module));
                const bounds = {x: 0, y: 0, width: 660, height: 320};
                const series = kind === "treemap" ? prepareHierarchy(tables[0], {fieldId: "id", fieldParent: "parent", fieldValue: "value"}, true)
                    : prepareNetwork({tables}, tables[0], {fieldId: "id", edgeTable: "links", fieldSource: "from", fieldTarget: "to"}, false);
                await sample(target, "layout only", () => {
                    if (kind === "treemap") treemapLayout(series, bounds, Infinity, {padding: 2, gap: 2, header: 18});
                    else networkLayout(series, bounds, "circle", 5, 16, 0);
                }, 7);
            }
            await fetch("/chart-benchmark", {method: "POST", body: JSON.stringify({userAgent: navigator.userAgent, reports})});
            return;
        }
        const rows = Array.from({length: count}, (_, i) => row(new Date(Date.UTC(2020, 0, i + 1)).toISOString(), (i * 13) % 97));
        let version = 0;
        const source = () => data(original.tables[0].rows, [{...rows[0], amount: ++version}, ...rows.slice(1)]);
        const selection = add(chart, "x-chart-selection", {mode: "single"});
        const tooltip = add(chart, "x-chart-tooltip", {mode: "scale", scale: "timeline", match: "nearest"});
        const crosshair = add(chart, "x-chart-crosshair", {scale: "timeline", dimension: "x", snap: "none"});
        const viewport = add(chart, "x-chart-viewport", {scale: "timeline", dimension: "x", wheel: ""});
        timelineAxis.tickInterval = null;
        lines.name = "line";
        lower.name = "lower";
        lines.markers = count <= 10000;
        const label = `line ${count}`;
        const initial = await nextDraw(() => { chart.value = source(); });
        reports.push({target: label, operation: "first workload draw on mounted chart", elements: find("svg").querySelectorAll("*").length,
            iterations: 1, median: +initial.toFixed(2), p90: +initial.toFixed(2)});
        await sample(label, "DataSet replacement", () => nextDraw(() => { chart.value = source(); }));
        await sample(label, "refresh", () => nextDraw(() => chart.refresh()));
        await sample(label, "resize", i => nextDraw(() => chart.classList.toggle("narrow", i % 2 === 0)));
        await sample(label, "theme", i => nextDraw(() => chart.classList.toggle("dark", i % 2 === 0)));
        const svg = find("svg"), bounds = all("clipPath rect")[1];
        const screen = new DOMPoint(attr(bounds, "x") + attr(bounds, "width") / 4, attr(bounds, "y") + attr(bounds, "height") / 2)
            .matrixTransform(svg.getScreenCTM());
        const pointAt = i => ({clientX: screen.x + i, clientY: screen.y});
        const move = async i => {
            svg.dispatchEvent(new PointerEvent("pointermove", {bubbles: true, isPrimary: true, pointerType: "mouse",
                ...pointAt(i)}));
            await pause();
        };
        let path = find(".lines path");
        await sample(label, "pointer + tooltip/crosshair (two frame observation)", move);
        check(find(".lines path") === path && find(".crosshair") && find(".chart-tooltip"), "Benchmark overlays did not update independently");
        await nextDraw(() => { tooltip.visible = crosshair.visible = false; });
        path = find(".lines path");
        await sample(label, "pointer without visual overlays (two frame observation)", move);
        check(find(".lines path") === path, "Benchmark pointer rebuilt the line");
        await sample(label, "selection", i => { selection.value = [{plot: "lower", series: "line", table: "second", rowIndex: i + 2}]; });
        await sample(label, "viewport", i => nextDraw(() => { viewport.value = [rows[Math.max(0, i + 2)].date, rows.at(-1 - (i + 2)).date]; }));
        await sample(label, "wheel zoom", i => nextDraw(() => svg.dispatchEvent(new WheelEvent("wheel", {bubbles: true, cancelable: true,
            ...pointAt(i), deltaY: -30}))));
        if (typeof chart.exportSvg === "function") {
            await sample(label, "SVG", async () => { await chart.exportSvg(); }, 5);
            await sample(label, "PNG", async () => { await chart.exportPng(); }, 5);
        }
        await fetch("/chart-benchmark", {method: "POST", body: JSON.stringify({userAgent: navigator.userAgent, reports})});
        return;
    }
    check(chart.value === original && original.tables[1].rows[1].amount === null, "The input DataSet was changed");
    check(all("svg").length === 1 && all(".shared-axis").length === 1 && all("clipPath").length === 2, "Wrong chart structure");
    check(find("svg").getAttribute("role") === "img" && !find("svg").hasAttribute("tabindex") && !find(".interaction-overlay"),
        "A presentation-only chart installed observation interaction");
    check(new Set(all("clipPath").map(clip => clip.id)).size === 2, "Clip identifiers overlap");
    check(attr(all("clipPath rect")[0], "height") === attr(all("clipPath rect")[1], "height") * 2, "Plot weights were not applied");
    const bar = find(".bars rect"), marker = find(".lines circle");
    check(series.scaleX === "timeline" && series.scaleY === "amount" && series.fieldX === "date" && series.fieldY === "amount",
        "Ordinary series attributes did not populate the public properties");
    check(["xScale", "yScale", "xField", "yField"].every(name => !(name in series)), "A retired public property remains");
    check(near(center(bar), attr(marker, "cx")), "Timeline coordinates differ");
    check(within(all(".bars rect"), find("clipPath rect")), "Automatic time bars overflow their plot");
    check((find(".lines path").getAttribute("d").match(/M/g) ?? []).length === 2, "Null data did not break the line");
    check(all(".axis text").some(label => label.textContent === unsafe) && !root.querySelector("script,image"), "An untrusted title was interpreted as markup");
    check(find(".bars").getAttribute("color") === null && bar.getAttribute("rx") === "0", "Invalid paint or length was applied");
    check(getComputedStyle(find(".lines path")).stroke === "rgb(102, 51, 153)" && attr(marker, "r") === 5,
        "Light DOM style did not reach SVG: " + getComputedStyle(find(".lines path")).stroke + " / " + attr(marker, "r"));
    lines.className = "updated";
    await until(() => getComputedStyle(find(".lines path")).stroke === "rgb(0, 128, 128)", "A presentation change did not repaint");

    // Update properties without attributes, reject invalid compositions and preserve alignment on resize.
    lower.visible = false;
    await until(() => all(".plot").length === 1, "A hidden plot consumed space");
    check(attr(find(".bars rect"), "width") > attr(bar, "width"), "Hidden data still extended the timeline domain");
    check(within(all(".bars rect"), find("clipPath rect")), "Both time endpoints were not accommodated");
    chart.value = data([row("2026-01-02", 3)]);
    await until(() => all(".bars rect").length === 1, "A single time observation did not draw");
    check(within(all(".bars rect"), find("clipPath rect")), "A single time bar clipped");
    chart.value = original;
    lower.visible = true;
    timelineAxis.labelRotation = 30;
    await until(() => find(".shared-axis text[transform]"), "A JavaScript property change did not redraw");
    chart.className = "narrow";
    await until(() => find("svg").getAttribute("viewBox")?.startsWith("0 0 480 "), "ResizeObserver did not resize the SVG");
    check(near(center(find(".bars rect")), attr(find(".lines circle"), "cx")), "Resize changed shared alignment");
    const svgBox = find("svg").getBoundingClientRect();
    check(all(".shared-axis text").every(label => {
        const box = label.getBoundingClientRect();
        return box.left >= svgBox.left - 1 && box.right <= svgBox.right + 1 && box.bottom <= svgBox.bottom + 1;
    }), "Rotated shared tick labels exceeded the reserved margin");
    scale.reverse = true;
    await until(() => center(all(".bars rect")[0]) > center(all(".bars rect").at(-1)), "A reversed timeline did not reverse the bars");
    check(near(center(find(".bars rect")), attr(find(".lines circle"), "cx")) && within(all(".bars rect"), find("clipPath rect")),
        "Reverse lost endpoint accommodation or alignment");
    scale.reverse = false;
    scale.setAttribute("min", "2026-01-02");
    await until(() => near(attr(find(".lines circle"), "cx"), attr(find("clipPath rect"), "x")), "The explicit minimum moved away from the plot edge");
    check(!within(all(".bars rect"), find("clipPath rect")) && find(".series").hasAttribute("clip-path"), "Explicit clipping did not cut the first bar");
    upper.clip = false;
    await until(() => !find(".series").hasAttribute("clip-path"), "Disabling the plot clip did not expose explicit overflow");
    upper.clip = true;
    scale.setAttribute("max", "2026-01-02");
    await until(() => /distinct continuous/.test(find("[role=status]").textContent), "Equal time attributes were accepted");
    scale.removeAttribute("min");
    scale.removeAttribute("max");
    chart.className = "zero";
    await until(() => !find(".plot"), "A zero-size chart retained geometry");
    chart.className = "sized";
    series.fieldY = "bad";
    await until(() => find("[role=status]").textContent.includes("Unknown field 'bad'"), "A missing field was accepted");
    series.fieldY = "amount";
    const duplicate = add(upper, "x-chart-scale", {name: "amount"});
    await until(() => !find("[role=status]").hidden && /Duplicate/.test(find("[role=status]").textContent), "Duplicate scales were accepted");
    duplicate.remove();
    const misplaced = add(chart, "x-chart-serie-lines", mapping);
    await until(() => /inside plots/.test(find("[role=status]").textContent), "An ambiguous plot composition was accepted");
    misplaced.remove();
    chart.layout = "horizontal";
    await until(() => /no common range/.test(find("[role=status]").textContent), "An incoherent shared range was accepted");
    chart.layout = "vertical";
    chart.prepend(lower);
    await until(() => all(".plot")[0]?.querySelector(".lines"), "Plot order did not follow DOM order");

    // Switch to a shared Y scale, with grouped horizontal bars and a different time table in the other plot.
    chart.layout = "horizontal";
    timelineAxis.position = "left";
    const horizontalTime = {"scale-x": "amount", "scale-y": "timeline", "field-x": "amount", "field-y": "date"};
    for (const [component, plot] of [[series, upper], [lines, lower]]) {
        Object.assign(component, {scaleX: "amount", scaleY: "timeline", fieldX: "amount", fieldY: "date"});
        plot.querySelector("x-chart-axis").position = "bottom";
    }
    series.orientation = "horizontal";
    const sibling = add(upper, "x-chart-serie-bars", {...horizontalTime, orientation: "horizontal", name: "sibling"});
    await until(() => all(".bars rect").length === 6 && all(".lines circle").length === 3, "Shared Y did not draw both plots");
    const [firstLane, secondLane] = all(".bars").map(group => group.querySelector("rect"));
    const sharedY = attr(find(".lines circle"), "cy");
    check(near((center(firstLane, true) + center(secondLane, true)) / 2, sharedY) && within(all(".bars rect"), all("clipPath rect")[1], true),
        "Grouped horizontal time bars did not fit or align with shared Y");
    const otherGroup = add(lower, "x-chart-serie-bars", {...horizontalTime, orientation: "horizontal", table: "second"});
    await until(() => all(".bars").length === 3, "A second bar group did not draw on the shared Y scale");
    const lowerBar = all(".plot")[0].querySelector(".bars rect");
    const upperLanes = [...all(".plot")[1].querySelectorAll(".bars rect:first-child")];
    check(near(center(lowerBar, true), (center(upperLanes[0], true) + center(upperLanes[1], true)) / 2)
        && within(all(".plot")[0].querySelectorAll(".bars rect"), all("clipPath rect")[0], true), "Distinct bar groups disagreed on shared Y positions");
    otherGroup.remove();
    await until(() => all(".bars").length === 2, "Removed bar group remained visible");
    const namedColor = find('[aria-label="amount"].bars:last-child').dataset.palette;
    const unnamedColor = find(".bars").dataset.palette;
    series.visible = false;
    await until(() => all(".bars").length === 1, "A hidden series still drew");
    check(find(".bars").dataset.palette === namedColor, "Hiding an earlier series changed the named series color");
    series.visible = true;
    upper.prepend(sibling);
    chart.className = "narrow";
    chart.value = structuredClone(original);
    await until(() => all(".bars").length === 2 && find("svg").getAttribute("viewBox")?.startsWith("0 0 480 "), "Restoring and reordering series failed");
    check(find(".bars").dataset.palette === namedColor && all(".bars")[1].dataset.palette === unnamedColor, "Palette changed after reordering, resize or DataSet replacement");
    const lightColor = getComputedStyle(find(".bars rect")).fill;
    document.body.classList.add("dark");
    services.bus.dispatchEvent(new Event("x:theme:changed"));
    await until(() => getComputedStyle(find(".bars rect")).fill !== lightColor, "Default palette did not respond to the color scheme");
    document.body.classList.remove("dark");
    sibling.remove();
    chart.className = "sized";
    chart.layout = "vertical";
    timelineAxis.position = "bottom";
    series.orientation = "vertical";
    for (const [component, plot] of [[series, upper], [lines, lower]]) {
        Object.assign(component, {scaleX: "timeline", scaleY: "amount", fieldX: "date", fieldY: "amount"});
        plot.querySelector("x-chart-axis").position = "left";
    }

    // A second chart can group horizontal bars and share a band center with an overlaid line.
    const mixed = add(document.body, "x-chart", {class: "sized"});
    mixed.value = {tables: [{name: "months", columns: [{name: "month"}, {name: "first", label: "First"}, {name: "second"}],
        rows: [{month: "Jan", first: 5, second: -3}, {month: "Feb", first: 7, second: 6}]}]};
    add(mixed, "x-chart-scale", {name: "amount"});
    const categorical = add(mixed, "x-chart-scale", {name: "month", type: "band"});
    add(mixed, "x-chart-axis", {scale: "month"});
    const horizontal = {"scale-x": "amount", "scale-y": "month", "field-x": "first", "field-y": "month", orientation: "horizontal"};
    const first = add(mixed, "x-chart-serie-bars", horizontal);
    const second = add(mixed, "x-chart-serie-bars", {...horizontal, "field-x": "second"});
    add(mixed, "x-chart-serie-lines", {...horizontal, markers: "true"});
    const svg2 = mixed.shadowRoot;
    await until(() => svg2.querySelectorAll(".bars rect").length === 4, "Grouped horizontal bars did not render");
    const [bar1, , bar2] = svg2.querySelectorAll(".bars rect");
    const middle = svg2.querySelector(".lines circle");
    check(attr(bar1, "y") < attr(middle, "cy") && attr(bar2, "y") >= attr(middle, "cy") - 1e-8, "Grouped lanes do not flank the band center");
    check(bar1.parentElement.getAttribute("aria-label") === "First", "A horizontal bar did not use the value column label");
    check(bar1.parentElement.dataset.palette === "0", "A second chart inherited the first chart's palette assignments");
    check(!all("clipPath").some(clip => clip.id === svg2.querySelector("clipPath").id), "Multiple charts reused clip IDs");
    first.visible = false;
    await until(() => svg2.querySelectorAll(".bars rect").length === 2, "A hidden series still drew bars");
    check(attr(svg2.querySelector(".bars rect"), "height") > attr(bar2, "height"), "A hidden series still reserved a lane");
    categorical.type = "point";
    first.visible = true;
    first.stack = second.stack = "total";
    await until(() => svg2.querySelectorAll(".bars rect").length === 4 && near(center(svg2.querySelector(".bars rect"), true),
        attr(svg2.querySelector(".lines circle"), "cy")), "A point stack did not align to its categories");
    check(within(svg2.querySelectorAll(".bars rect"), svg2.querySelector("clipPath rect"), true), "Point endpoints clip stacked bars");
    categorical.reverse = true;
    mixed.value = {tables: [{name: "months", rows: [{month: "Jan", first: 5, second: 6}]}]};
    await until(() => svg2.querySelectorAll(".bars rect").length === 2, "A single category did not redraw");
    check(within(svg2.querySelectorAll(".bars rect"), svg2.querySelector("clipPath rect"), true), "A single point bar clipped");
    mixed.remove();

    // Verify isolated segments, explicit category exclusions, and a late private drawing implementation.
    const isolated = add(document.body, "x-chart", {class: "sized"}), isolatedRoot = isolated.shadowRoot;
    isolated.value = data([row("Jan", 0), row("Feb", null), row("Mar", 0), row("Apr", 0), row("excluded", 0), row("May", 0)]);
    add(isolated, "x-chart-scale", {name: "timeline", type: "point", domain: JSON.stringify(["Jan", "Feb", "Mar", "Apr", "May"])});
    const amount = add(isolated, "x-chart-scale", {name: "amount"});
    const line = add(isolated, "x-chart-serie-lines", mapping);
    await until(() => isolatedRoot.querySelectorAll(".lines circle").length === 2, "Isolated observations were not marked");
    check((isolatedRoot.querySelector(".lines path").getAttribute("d").match(/L/g) ?? []).length === 1, "The line crossed a gap or categorical exclusion");
    line.markers = true;
    await until(() => isolatedRoot.querySelectorAll(".lines circle").length === 4, "Enabled markers were missing or duplicated");
    line.markers = false;
    const mutable = data([row("Jan", -5)]);
    amount.domain = [-10, 10];
    isolated.value = mutable;
    await until(() => isolatedRoot.querySelectorAll(".lines circle").length === 1, "A single valid observation disappeared");
    const previousY = attr(isolatedRoot.querySelector(".lines circle"), "cy");
    mutable.tables[0].rows[0].amount = 5;
    isolated.refresh();
    await until(() => attr(isolatedRoot.querySelector(".lines circle"), "cy") < previousY, "Explicit refresh did not redraw an in-place data change");
    isolated.className = "tiny";
    await until(() => !isolatedRoot.querySelector(".plot"), "A too-small chart still drew geometry");
    isolated.className = "sized";
    const unknown = add(isolated, "x-chart-unregistered");
    await until(() => isolatedRoot.querySelector("[role=status]").textContent.includes("Unexpected <x-chart-unregistered>"), "An unknown child was ignored");
    unknown.remove();
    const extra = add(isolated, "x-chart-test-marker");
    await until(() => isolatedRoot.querySelector("[role=status]").textContent.includes("Unexpected <x-chart-test-marker>"), "Pending registration was not reported");
    await register("x-chart-test-marker", "/x-chart-test-marker.js");
    const {configurations} = await import("/resources/x-chart/utils/chart-context.js");
    await until(() => isolatedRoot.querySelector(".test-marker circle"), "Late registration did not trigger a render");
    check(configurations.has(extra), "The test drawing was not registered");
    extra.remove();
    check(!configurations.has(extra), "The test drawing registration survived disconnect");
    await until(() => !isolatedRoot.querySelector(".test-marker"), "A removed drawing was redrawn");
    isolated.append(extra);
    await until(() => isolatedRoot.querySelector(".test-marker circle"), "A reconnected drawing did not register");
    isolated.remove();

    // Verify presentation against real SVG geometry under the same enforced CSP as series rendering.
    const dashboard = add(document.body, "x-chart", {class: "sized"});
    const presentation = dashboard.shadowRoot, get = selector => presentation.querySelector(selector);
    const getAll = selector => [...presentation.querySelectorAll(selector)];
    const title = add(dashboard, "x-chart-title", {subtitle: "FY 2026"});
    title.textContent = "  Financial\n  results  ";
    const globalLegend = add(dashboard, "x-chart-legend");
    dashboard.value = original;
    const shared = add(dashboard, "x-chart-scale", {name: "timeline", type: "time"});
    const sales = add(dashboard, "x-chart-plot", {name: "sales", weight: "2", clip: "false"});
    const profit = add(dashboard, "x-chart-plot", {name: "profit"});
    await until(() => get("[role=status]").textContent.includes("Unexpected <x-chart-title>"), "Late title registration fixture was not pending");
    await Promise.all(["title", "legend", "grid", "reference-line", "reference-area", "annotation"].map(part => register("x-chart-" + part)));
    const localTitle = add(sales, "x-chart-title", {align: "start"});
    localTitle.textContent = "Sales";
    plotParts(sales, "Revenue");
    plotParts(profit, "Profit");
    const yGrid = add(sales, "x-chart-grid", {scale: "amount", dimension: "y", class: "valid-dashes"});
    const referenceArea = add(sales, "x-chart-reference-area", {scale: "amount", dimension: "y", from: "7", to: "-1000", label: "Range"});
    const revenue = add(sales, "x-chart-serie-bars", {...mapping, label: "Revenue"});
    const margin = add(profit, "x-chart-serie-lines", {...mapping, label: "Margin", markers: "true", class: "colored"});
    const opposite = add(profit, "x-chart-legend", {position: "right", align: "start"});
    const threshold = add(sales, "x-chart-reference-line", {scale: "amount", dimension: "y", value: "7", label: "Target"});
    const annotation = add(profit, "x-chart-annotation", {"scale-x": "timeline", "scale-y": "amount", "value-x": "2026-01-08", "value-y": "9",
        "offset-x": "-22", "offset-y": "20", align: "end", class: "bad-graphic"});
    annotation.textContent = unsafe;
    const commonAxis = add(dashboard, "x-chart-axis", {scale: "timeline", position: "bottom", "tick-interval": "345600000"});
    const xGrid = add(dashboard, "x-chart-grid", {scale: "timeline", dimension: "x", class: "bad-graphic"});
    const sharedLine = add(dashboard, "x-chart-reference-line", {scale: "timeline", dimension: "x", value: "2026-01-08", label: "Release", layer: "background"});
    await until(() => getAll(".legend-item").length === 3 && get(".annotation text"), "Phase 2 chart did not compose: " + get("[role=status]").textContent);
    check(title.visible === true && title.position === "top" && globalLegend.position === "bottom" && globalLegend.direction === "auto"
        && globalLegend.showHidden === true && yGrid.tickCount === null && threshold.value === 7 && referenceArea.layer === "background"
        && annotation.marker === true && annotation.leader === true, "Wrong defaults or attribute conversion");
    check(get(".chart-title .title").textContent === "Financial results" && get(".chart-title .subtitle").textContent === "FY 2026", "Title text normalization failed");
    check(get(".annotation text").textContent === unsafe && !get("script,image"), "Annotation markup was interpreted");
    const markerAtAnchor = getAll(".lines circle")[1], anchor = get(".annotation circle"), leader = get(".annotation line");
    check(near(attr(anchor, "cx"), attr(markerAtAnchor, "cx")) && near(attr(anchor, "cy"), attr(markerAtAnchor, "cy"))
        && near(attr(leader, "x2") - attr(anchor, "cx"), -22) && near(attr(leader, "y2") - attr(anchor, "cy"), 20)
        && get(".annotation text").getAttribute("text-anchor") === "end", "Annotation projection or offsets were wrong");
    const gridPoints = (group, dimension) => [...group.querySelectorAll("line")].map(line => attr(line, dimension + "1"));
    const [upperClip, lowerClip] = getAll("clipPath rect");
    const [localGrid, sharedGrid1, sharedGrid2] = getAll(".grid");
    const [localAxis] = getAll(".axis:not(.shared-axis)");
    const compareTicks = (axis, grid, dimension) => {
        const axisTicks = gridPoints(axis, dimension).slice(1), gridTicks = gridPoints(grid, dimension);
        return axisTicks.length === gridTicks.length && axisTicks.every((point, i) => near(point, gridTicks[i]));
    };
    check(compareTicks(localAxis, localGrid, "y") && [sharedGrid1, sharedGrid2].every(grid => compareTicks(get(".shared-axis"), grid, "x")),
        "Grids did not reuse local and shared tick coordinates");
    check(attr(upperClip, "x") === attr(lowerClip, "x") && attr(upperClip, "width") === attr(lowerClip, "width")
        && near(attr(upperClip, "height"), 2 * attr(lowerClip, "height")), "A local legend broke shared alignment or plot weights");
    check([sharedGrid1, sharedGrid2].every((grid, i) => {
        const rect = [upperClip, lowerClip][i];
        return [...grid.children].every(line => near(attr(line, "y1"), attr(rect, "y"))
            && near(attr(line, "y2"), attr(rect, "y") + attr(rect, "height")));
    }), "Shared grid lines crossed the plot gap");
    check(!get(".series").hasAttribute("clip-path") && [localGrid, get(".annotation"), get(".reference-area"), get(".reference-line")]
        .every(group => group.getAttribute("clip-path")?.startsWith("url(#x-chart-clip-")), "Decorative graphics did not preserve independent clipping");
    check(getAll("svg > [data-layer]").map(group => group.dataset.layer).join() === "background,grid,series,foreground,axes,annotations,layout"
        && getAll('[data-layer="background"] .reference-label').map(label => label.textContent).join() === "Range,Release,Release"
        && !get(".chart-title").closest("[clip-path]") && !get(".chart-legend").closest("[clip-path]"), "Layer or light DOM ordering failed");
    check(near(attr(get(".reference-area rect"), "y") + attr(get(".reference-area rect"), "height"), attr(upperClip, "y") + attr(upperClip, "height")),
        "A continuous interval was not intersected with the plot domain");
    check(get(".grid line").getAttribute("stroke-dasharray") === "2 4" && !sharedGrid1.firstChild.hasAttribute("stroke-dasharray")
        && !leader.hasAttribute("stroke") && getComputedStyle(get(".legend-symbol line")).stroke === getComputedStyle(get(".lines path")).stroke,
        "Presentation values were unsafe or the legend paint diverged");
    const lightLegendFill = getComputedStyle(get(".legend-symbol rect")).fill;
    document.body.classList.add("dark");
    services.bus.dispatchEvent(new Event("x:theme:changed"));
    await until(() => getComputedStyle(get(".legend-symbol rect")).fill !== lightLegendFill && get(".chart-title .title").getAttribute("font-size") === "20",
        "Legend palette or title font did not change with the theme");
    check(getComputedStyle(get(".legend-symbol rect")).fill === getComputedStyle(get(".bars rect")).fill, "Legend and series colors differed after a theme change");
    document.body.classList.remove("dark");
    threshold.label = "<image href='/unexpected'>";
    await until(() => get('[data-layer="foreground"] .reference-label')?.textContent === threshold.label, "Reference label was not drawn as text");
    check(!get("image"), "A reference label loaded markup");
    const initialBarColor = get(".bars").dataset.palette, initialBarY = attr(get(".bars rect"), "y");
    threshold.value = 1e100;
    referenceArea.from = -20;
    referenceArea.to = -100;
    await until(() => !get('[data-layer="foreground"] .reference-line') && !get(".reference-area"), "Out-of-domain references rendered");
    check(near(initialBarY, attr(get(".bars rect"), "y")), "References changed the automatic domain");
    threshold.value = "bad";
    await until(() => /reference-line.*Invalid linear value/.test(get("[role=status]").textContent), "Invalid reference value was accepted");
    threshold.value = 7;
    annotation.valueY = 500;
    await until(() => get(".grid") && !get(".annotation"), "An out-of-domain annotation rendered");
    annotation.valueY = 9;
    annotation.marker = false;
    annotation.leader = false;
    annotation.firstChild.data = "Updated anchor";
    title.firstChild.data = unsafe;
    title.position = "bottom";
    title.subtitle = "";
    await until(() => get(".annotation text")?.textContent === "Updated anchor" && get('.chart-title[data-position="bottom"] text')?.textContent === unsafe,
        "Title or annotation character data did not refresh");
    check(!get(".annotation circle, .annotation line, .chart-title .subtitle, script, image"), "Optional decoration or SVG text safety failed");
    const global = () => get(`.chart-legend[data-position="${globalLegend.position}"]`);
    const labelOrder = () => [...global().querySelectorAll(".legend-item")].map(item => item.getAttribute("aria-label"));
    const firstAxis = get(".shared-axis line");
    check(attr(firstAxis, "y1") < attr(global().querySelector("text"), "y")
        && attr(global().querySelector("text"), "y") < attr(get('.chart-title[data-position="bottom"] text'), "y"), "Axis, legend and title were not ordered outward");
    revenue.visible = false;
    await until(() => global()?.querySelector('.legend-item[opacity]'), "Hidden series did not receive a muted legend entry");
    check(global().querySelector(".legend-symbol").dataset.palette === initialBarColor, "Hidden series lost its color");
    globalLegend.showHidden = false;
    await until(() => labelOrder().join() === "Margin", "showHidden=false did not omit hidden entries");
    revenue.visible = true;
    const added = add(sales, "x-chart-serie-lines", {...mapping, label: "Forecast"});
    sales.prepend(added);
    await until(() => labelOrder().join() === "Forecast,Revenue,Margin", "Added and reordered series did not update the legend");
    added.remove();
    revenue.label = unsafe;
    margin.label = "Margin from a deliberately long source label";
    dashboard.className = "narrow";
    await until(() => labelOrder().length === 2 && labelOrder()[0] === unsafe && get("svg").getAttribute("viewBox").startsWith("0 0 480 "),
        "Legend did not refresh after label, structure or width changes");
    const legendText = [...global().querySelectorAll("text")];
    check(attr(legendText[0], "y") !== attr(legendText[1], "y") && !get("script,image"), "Legend did not wrap or interpreted a label as markup");
    opposite.position = "left";
    globalLegend.position = "top";
    globalLegend.direction = "vertical";
    await until(() => get('.chart-legend[data-position="left"]') && global(), "Legend position or direction did not update");
    profit.visible = false;
    await until(() => getAll(".plot").length === 1 && labelOrder().length === 1, "Hidden plot still affected the legend or layout");
    sales.visible = false;
    await until(() => !get(".plot, .chart-legend, .grid") && get('.chart-title[data-position="bottom"]'), "All hidden plots suppressed a chart-level title");
    sales.visible = true;
    profit.visible = true;
    const extraAxis = add(sales, "x-chart-axis", {scale: "timeline", position: "bottom", "tick-count": "3"});
    const alternateAxis = add(sales, "x-chart-axis", {scale: "timeline", position: "top", "tick-count": "7"});
    await until(() => /incompatible tick settings/.test(get("[role=status]").textContent), "Ambiguous tick inheritance was accepted");
    xGrid.tickCount = 4;
    await until(() => getAll(".grid").length === 3, "Explicit grid ticks did not override ambiguous axes");
    alternateAxis.remove();
    xGrid.tickCount = null;
    await until(() => compareTicks(get('.axis[data-position="bottom"]:not(.shared-axis)'), getAll(".grid")[1], "x"),
        "Plot-local axis ticks did not take precedence");
    extraAxis.remove();
    shared.reverse = true;
    await until(() => attr(getAll(".bars rect")[0], "x") > attr(getAll(".bars rect").at(-1), "x"), "Projected graphics did not reverse with the shared scale");
    check(compareTicks(get(".shared-axis"), getAll(".grid")[1], "x"), "Reverse changed the shared grid mapping");
    const beforeHide = attr(get("clipPath rect"), "height");
    title.visible = false;
    localTitle.textContent = "  ";
    await until(() => !get(".chart-title") && attr(get("clipPath rect"), "height") > beforeHide, "Hidden or empty titles reserved space");
    const invalid = add(dashboard, "x-chart-annotation", {"scale-x": "timeline", "scale-y": "unknown"});
    await until(() => /annotations inside a plot/.test(get("[role=status]").textContent), "Explicit chart accepted a root annotation");
    invalid.remove();
    globalLegend.direction = "diagonal";
    await until(() => /Invalid direction/.test(get("[role=status]").textContent), "Invalid legend enumeration was accepted");
    globalLegend.direction = "auto";
    sharedLine.value = "2026-01-04";
    await until(() => getAll('[data-layer="background"] .reference-line').length === 2, "Shared reference update did not reach both plots");
    check(commonAxis.tickInterval === 345600000 && !performance.getEntriesByType("resource").some(entry => entry.name.includes("/unexpected")),
        "Unexpected resource request from graphical input");
    dashboard.remove();

    // Exercise implicit categorical layout and scale validation without axes for tick inheritance.
    const categoryChart = add(document.body, "x-chart", {class: "sized"}), categorySvg = categoryChart.shadowRoot;
    const cat = add(categoryChart, "x-chart-scale", {name: "category", type: "band", domain: '["A","B","C"]', reverse: "true", padding: "0.2"});
    add(categoryChart, "x-chart-scale", {name: "amount", type: "logarithmic", domain: "[1,100]"});
    const fallbackGrid = add(categoryChart, "x-chart-grid", {scale: "category", dimension: "x"});
    const logGrid = add(categoryChart, "x-chart-grid", {scale: "amount", dimension: "y"});
    const band = add(categoryChart, "x-chart-reference-area", {scale: "category", dimension: "x", from: "B", to: "B"});
    const categoryLine = add(categoryChart, "x-chart-reference-line", {scale: "category", dimension: "x", value: "B"});
    const categoryAnnotation = add(categoryChart, "x-chart-annotation", {"scale-x": "category", "scale-y": "amount", "value-x": "B", "value-y": "10"});
    await until(() => categorySvg.querySelector(".annotation circle"), "Implicit categorical/logarithmic annotation failed");
    const categoryClip = categorySvg.querySelector("clipPath rect"), bandRect = categorySvg.querySelector(".reference-area rect");
    check(near(attr(bandRect, "width"), attr(categoryClip, "width") * 0.8 / 3)
        && near(center(bandRect), attr(categorySvg.querySelector(".reference-line line"), "x1")), "Single band interval lost its bandwidth or category center");
    check(categorySvg.querySelectorAll(".grid line").length === 6
        && near(attr(categorySvg.querySelector(".annotation circle"), "cy"), attr(categoryClip, "y") + attr(categoryClip, "height") / 2),
        "Default categorical or log ticks and anchor were wrong");
    cat.type = "point";
    await until(() => !categorySvg.querySelector(".reference-area"), "Degenerate point interval produced geometry");
    band.from = "A";
    band.to = "C";
    await until(() => near(attr(categorySvg.querySelector(".reference-area rect") ?? categoryClip, "width"), attr(categoryClip, "width"))
        && categorySvg.querySelector(".reference-area rect"), "Reversed point interval did not span category positions");
    categoryLine.value = "missing";
    categoryAnnotation.valueX = "missing";
    await until(() => !categorySvg.querySelector(".reference-line, .annotation"), "Missing category was drawn");
    fallbackGrid.dimension = "diagonal";
    await until(() => /Invalid dimension/.test(categorySvg.querySelector("[role=status]").textContent), "Grid accepted a bad dimension");
    fallbackGrid.dimension = "x";
    logGrid.tickInterval = 2;
    await until(() => /Grid tick-interval/.test(categorySvg.querySelector("[role=status]").textContent), "Log grid accepted an interval");
    logGrid.tickInterval = null;
    logGrid.scale = "";
    await until(() => /Unknown chart scale '\(missing\)'/.test(categorySvg.querySelector("[role=status]").textContent), "Grid accepted a missing scale");
    categoryChart.remove();

    // Load through src, then supersede delayed results with the latest source and direct data.
    chart.src = "dataset:financials";
    await until(() => chart.value?.tables[0]?.name === "financials", "The ordinary DataSet URL loader did not supply value");
    chart.src = "dataset:pending-one";
    chart.src = "dataset:pending-two";
    chart.value = original;
    delayed.get("dataset:pending-one").resolve(data([]));
    delayed.get("dataset:pending-two").resolve(data([]));
    await until(() => all(".bars rect").length === 3, "Direct data did not win the asynchronous race");
    chart.src = "dataset:pending-reconnect";
    const old = delayed.get(chart.src);
    chart.remove();
    check(!root.querySelector("svg"), "SVG persisted after unmount");
    document.body.append(chart);
    old.resolve(data([]));
    delayed.get(chart.src).resolve(original);
    await until(() => all(".bars rect").length === 3, "A reconnected chart did not resume its DataSet load");
    chart.value = data([]);
    await until(() => !find("[role=status]").hidden && /No chart observations/.test(find("[role=status]").textContent), "Empty rows were not reported");
    chart.value = {tables: []};
    await until(() => /Invalid chart DataSet/.test(find("[role=status]").textContent), "An invalid DataSet shape was accepted");

    await verifyInteractions();
    await verifyHorizontalInteractions();
    await verifyObservationRedraws();
    await pause();
    check(violations.length === 0, "CSP violations: " + violations.join(", "));

    async function verifyInteractions() {
        // Exercise synchronized overlays, normalized events and selection against independent table and plot ranges.
        await Promise.all(["tooltip", "crosshair", "selection"].map(part => register("x-chart-" + part)));
        const interactive = add(document.body, "x-chart", {class: "scaled"});
        const interactionRoot = interactive.shadowRoot;
        const node = selector => interactionRoot.querySelector(selector);
        const nodes = selector => [...interactionRoot.querySelectorAll(selector)];
        const fixture = {tables: [
            {name: "sales", rows: [
                {date: "2026-01-03", amount: 10, extra: 7}, {date: "2026-01-08", amount: -8, extra: -3},
                {date: "2026-01-16", amount: 15, extra: 0}, {date: "2026-02-02", amount: 11, extra: 5}
            ]},
            {name: "profit", rows: [
                {date: "2026-01-03", amount: 500}, {date: "2026-01-08", amount: 800},
                {date: "2026-01-16", amount: null}, {date: "2026-01-17", amount: 680}, {date: "2026-02-02", amount: 780}
            ]}
        ]};
        interactive.value = fixture;
        const shared = add(interactive, "x-chart-scale", {name: "timeline", type: "time", reverse: ""});
        const sales = add(interactive, "x-chart-plot", {name: "sales"});
        const profit = add(interactive, "x-chart-plot", {name: "profit", table: "profit"});
        plotParts(sales, "Sales");
        plotParts(profit, "Profit");
        const salesBars = add(sales, "x-chart-serie-bars", {...mapping, name: "bars", label: "Sales bars", stack: "totals"});
        const extra = add(sales, "x-chart-serie-bars", {...mapping, name: "extra", label: unsafe, "field-y": "extra", stack: "totals", class: "bad-paint"});
        const profitLine = add(profit, "x-chart-serie-lines", {...mapping, name: "profit", label: "Profit line"});
        const crosshair = add(interactive, "x-chart-crosshair", {scale: "timeline", dimension: "x", class: "bad-interaction"});
        const tooltip = add(interactive, "x-chart-tooltip", {mode: "scale", scale: "timeline", class: "bad-interaction"});
        const title = add(interactive, "x-chart-title");
        title.textContent = "Shared timeline";
        const selection = add(interactive, "x-chart-selection", {mode: "multiple", class: "bad-interaction"});
        const legend = add(interactive, "x-chart-legend", {interactive: ""});
        const events = [], selections = [], legends = [];
        for (const name of ["pointhover", "pointclick", "selectionchange", "legendchange"]) {
            interactive.addEventListener(name, event => events.push({type: event.type, detail: event.detail}));
        }
        selection.addEventListener("selectionchange", event => selections.push(event.detail));
        legend.addEventListener("legendchange", event => legends.push(event.detail));
        const count = type => events.filter(event => event.type === type).length;
        const last = type => events.findLast(event => event.type === type)?.detail;
        const bars = () => nodes(".bars rect");
        const clips = () => nodes("clipPath rect");
        const centerOf = mark => [center(mark), center(mark, true)];
        const fire = (type, [x, y], options = {}, target = node("svg")) => {
            const {x: clientX, y: clientY} = new DOMPoint(x, y).matrixTransform(node("svg").getScreenCTM());
            target.dispatchEvent(new PointerEvent(type, {clientX, clientY, bubbles: true, isPrimary: true, pointerType: "mouse", ...options}));
        };
        const key = (key, target = node("svg")) => target.dispatchEvent(new KeyboardEvent("keydown", {key, bubbles: true, cancelable: true}));
        const tip = () => node(".chart-tooltip");
        const boxInside = box => {
            const [, , w, h] = node("svg").getAttribute("viewBox").split(" ").map(Number);
            return attr(box, "x") >= 0 && attr(box, "y") >= 0 && attr(box, "x") + attr(box, "width") <= w && attr(box, "y") + attr(box, "height") <= h;
        };
        await until(() => bars().length === 8 && node('[data-layer="tooltip"]'), "Interactive composition failed: " + node("[role=status]").textContent);
        check(!node(".lines circle") && (node(".lines path").getAttribute("d").match(/M/g) ?? []).length === 2, "Fixture must have markerless lines and a gap");
        const staticNodes = [node(".series"), node(".axis"), node(".legend-item"), ...clips()];
        const barPoint = centerOf(bars()[4]);
        fire("pointermove", barPoint);
        await until(() => tip() && nodes(".crosshair").length === 2, "Hover did not synchronize the shared timeline");
        check(tip().textContent.includes("Profit line") && tip().textContent.includes("extra: 7") && boxInside(node(".tooltip-background")),
            "Tooltip omitted an exact match, used a stacked total, or exceeded the chart");
        check(last("pointhover").observation.values.y === 7 && last("pointhover").observation.rowIndex === 0, "Stacked hover reported the wrong source value");
        check(nodes(".crosshair").every((line, i) => line.getAttribute("clip-path") && near(attr(line, "y1"), attr(clips()[i], "y"))
            && near(attr(line, "x1"), barPoint[0])), "Crosshairs crossed a gap or lost projected alignment");
        check(!node("script, image") && !node(".crosshair").hasAttribute("stroke") && !node(".tooltip-background").hasAttribute("fill"),
            "Unsafe tooltip text or paint was applied");
        check([node(".series"), node(".axis"), node(".legend-item"), ...clips()].every((item, index) => item === staticNodes[index]),
            "Hover rebuilt static SVG nodes");
        fire("pointermove", [barPoint[0], barPoint[1] + 1]);
        await pause();
        check(count("pointhover") === 1, "The same logical observation emitted duplicate hover events");
        fire("click", barPoint);
        fire("click", centerOf(bars()[5]));
        check(selection.value.length === 2 && selection.value[1].values.y === -3 && selection.value[1].row.extra === -3
            && nodes(".selection-indicator rect").length === 2 && last("pointclick").observation.values.y === -3,
            "Multiple selection did not identify both signed stack segments");
        check(count("selectionchange") === 2 && selections.length === 2 && last("selectionchange") === selections.at(-1), "Component event did not bubble once");
        last("selectionchange").value[0].row.extra = -999;
        check(selection.value[0].row.extra === 7 && fixture.tables[0].rows[0].extra === 7, "Event payload mutated selection or its source");

        // Background activation remains synchronized without hovering, clicking or selecting a mark.
        const zero = bars()[6], zeroX = center(zero), background = [zeroX + 6, attr(clips()[0], "y") + 2];
        check(attr(zero, "height") === 0 && near(attr(zero, "y"), attr(bars()[2], "y")), "Stacked zero gained geometry or lost its stack boundary");
        const beforeBackground = count("pointclick"), beforeSelection = count("selectionchange");
        selection.clearOnBackground = false;
        await pause();
        const staticSelectors = [".series", ".axis", ".legend-item", ".chart-title", "defs", ".bars"];
        const structure = staticSelectors.map(node);
        fire("pointermove", background);
        await until(() => last("pointhover")?.observation === null && tip()?.textContent.includes("extra: 0"), "Background activation lost the zero or kept a point hover");
        check(!tip().textContent.includes("Profit line") && nodes(".crosshair").every(line => near(attr(line, "x1"), zeroX)),
            "Exact background activation did not stay snapped or invented a missing point");
        fire("click", background);
        check(count("pointclick") === beforeBackground && count("selectionchange") === beforeSelection && selection.value.length === 2,
            "Scale-only click selected a point or cleared a protected selection");
        check(staticSelectors.every((selector, index) => node(selector) === structure[index]),
            "Background activation rebuilt the chart structure");
        selection.clearOnBackground = true;

        // Exact matching omits a missing row. Nearest labels the independently matched coordinate and enforces tolerance.
        fire("pointermove", centerOf(bars()[2]));
        await until(() => last("pointhover")?.observation?.rowIndex === 2 && tip() && !tip().textContent.includes("Profit line"), "Exact mode invented a missing observation");
        tooltip.match = "nearest";
        tooltip.tolerance = 86_400_000;
        await until(() => tip()?.textContent.includes("Matched") && tip().textContent.includes("Profit line"), "Nearest mode did not reveal the actual matched coordinate");
        tooltip.tolerance = 100;
        await until(() => tip() && !tip().textContent.includes("Profit line"), "Nearest mode exceeded its tolerance");
        const localTip = add(sales, "x-chart-tooltip", {position: "bottom", tolerance: "2"});
        await until(() => tip() && !tip().textContent.includes("extra:") && tip().textContent.includes("Sales bars"), "A plot-local point tooltip did not override the root");
        const duplicate = add(sales, "x-chart-tooltip");
        await until(() => /one chart tooltip/.test(node("[role=status]").textContent), "Duplicate tooltips were accepted");
        duplicate.visible = false;
        await until(() => bars().length === 8, "An inactive tooltip interfered with the visible configuration");
        duplicate.remove();
        localTip.remove();
        await until(() => bars().length === 8, "Removing the invalid tooltip did not recover");
        const firstLinePoint = node(".lines path").getAttribute("d").match(/^M([\d.]+),([\d.]+)/).slice(1).map(Number);
        fire("pointermove", firstLinePoint);
        await until(() => last("pointhover")?.observation?.table === "profit", "Markerless line could not be hit");
        fire("pointercancel", firstLinePoint);
        check(last("pointhover").observation === null && !tip() && !node(".crosshair"), "Cancellation left stale overlays");
        fire("pointermove", centerOf(bars()[0]));
        await until(() => tip(), "Expected an active tooltip before entering the gap");
        const gapY = (attr(clips()[0], "height") + attr(clips()[0], "y") + attr(clips()[1], "y")) / 2;
        fire("pointermove", [barPoint[0], gapY]);
        await until(() => !tip() && !node(".crosshair"), "A gap counted as a plot");
        const empty = [(center(bars()[2]) + center(bars()[3])) / 2, attr(clips()[0], "y") + 2];
        fire("pointermove", empty);
        await pause();
        check(!tip() && !node(".crosshair"), "A large time gap activated an observation");
        crosshair.snap = "none";
        await until(() => nodes(".crosshair").length === 2, "Continuous crosshair failed without a hit");
        check(nodes(".crosshair").every(line => near(attr(line, "x1"), empty[0])) && !tip(), "Continuous inversion snapped or enabled a scale tooltip");
        fire("pointerleave", empty);
        check(!node(".crosshair"), "Leaving the chart retained its crosshair");

        // Exercise programmatic selection, refresh and redraw invalidation without false user events.
        selection.value = [{plot: "profit", series: "profit", table: "profit", rowIndex: 1}];
        check(selection.value[0].row.amount === 800 && node(".selection-indicator circle") && count("selectionchange") === 2,
            "Programmatic assignment did not normalize a markerless selection");
        interactive.className = "narrow dark";
        await until(() => node("svg").getAttribute("viewBox").startsWith("0 0 480") && node(".selection-indicator circle"), "Resize or theme discarded selection");
        const focusedSvg = node("svg");
        focusedSvg.focus();
        key("Home");
        check(node(".observation-focus") && interactionRoot.querySelector(".chart-announcement").textContent.includes("Sales bars"), "Keyboard focus had no visible or spoken observation");
        interactive.refresh();
        await pause();
        check(interactionRoot.activeElement === focusedSvg && node(".observation-focus"), "Geometry redraw discarded the focused observation");
        key("Enter");
        key("ArrowRight");
        key(" ");
        check(selection.value.length === 3 && count("pointclick") === 4, "Keyboard activation did not select independent marks");
        key("Escape");
        check(selection.value.length === 0 && !node(".observation-focus") && !tip(), "Escape retained activity or selection");
        selection.mode = "single";
        await pause();
        fire("click", centerOf(bars()[0]));
        fire("click", centerOf(bars()[1]));
        check(selection.value.length === 1 && selection.value[0].rowIndex === 1, "Single selection retained earlier rows");
        fire("click", [attr(clips()[0], "x") + attr(clips()[0], "width") / 2, attr(clips()[0], "y") + 2]);
        check(selection.value.length === 0, "Background activation did not clear selection");
        selection.value = [{plot: "sales", series: "bars", table: "sales", rowIndex: 1}];
        fixture.tables[0].rows.reverse();
        interactive.refresh();
        await until(() => !selection.value.length, "In-place row reordering kept an ambiguous selection");
        fixture.tables[0].rows.reverse();
        interactive.refresh();
        await pause();
        selection.value = [{plot: "sales", series: "bars", table: "sales", rowIndex: 1}];
        const replaced = node(".legend-item");
        interactive.value = structuredClone(fixture);
        check(!selection.value.length, "DataSet replacement did not invalidate selected rows immediately");
        await until(() => node(".legend-item") && node(".legend-item") !== replaced, "The replacement DataSet did not draw");

        // Interactive legends preserve palette and focus, and reconcile hidden observations.
        selection.value = [{plot: "sales", series: "bars", table: "sales", rowIndex: 0}];
        const legendEntry = () => node('.legend-item[aria-label="Sales bars"]');
        const palette = legendEntry().querySelector(".legend-symbol").dataset.palette;
        legendEntry().focus();
        key(" ", legendEntry());
        await until(() => legendEntry()?.getAttribute("aria-pressed") === "false", "Keyboard legend activation did not hide the series");
        check(interactionRoot.activeElement === legendEntry() && !selection.value.length && bars().length === 4
            && legendEntry().querySelector(".legend-symbol").dataset.palette === palette && legends.length === 1
            && count("legendchange") === 1 && last("legendchange").series === "bars", "Legend redraw lost focus, hidden state, palette or event scope");
        fire("click", centerOf(bars()[0]), {}, legendEntry());
        await until(() => legendEntry()?.getAttribute("aria-pressed") === "true", "Pointer legend activation did not restore the series");
        salesBars.visible = false;
        await until(() => bars().length === 4, "Programmatic visibility did not redraw");
        check(count("legendchange") === 2, "Programmatic visibility reported an activation");
        legend.showHidden = false;
        await until(() => !legendEntry(), "showHidden=false retained hidden entries");
        salesBars.visible = true;
        await until(() => bars().length === 8, "Could not restore a programmatically hidden entry");
        focusedSvg.focus();
        key("End");
        selection.value = [{plot: "profit", series: "profit", table: "profit", rowIndex: 0}];
        profit.visible = false;
        await until(() => !selection.value.length && !node(".lines"), "Hidden plot retained its selection");
        key("Enter");
        check(last("pointclick")?.observation.plot === "sales" && interactionRoot.activeElement === focusedSvg,
            "Hiding the focused plot broke keyboard activation");
        profit.visible = true;
        await until(() => node(".lines"), "Profit plot did not reappear");
        key("End");
        const beforeRemove = count("pointclick");
        profit.remove();
        await until(() => !node(".lines"), "Removed plot still rendered");
        key(" ");
        check(count("pointclick") === beforeRemove + 1 && last("pointclick").observation.plot === "sales",
            "Removing the focused plot left an obsolete keyboard identity");
        interactive.append(profit);
        await until(() => node(".lines"), "Reinserted plot did not recover");
        selection.value = [{plot: "profit", series: "profit", table: "profit", rowIndex: 0}];
        profitLine.remove();
        await until(() => !selection.value.length && !node(".lines"), "Removed series retained its selection");
        profit.append(profitLine);
        const localSelection = add(sales, "x-chart-selection");
        await until(() => /selections cannot be combined/.test(node("[role=status]").textContent), "Overlapping selection scopes were accepted");
        selection.remove();
        const profitSelection = add(profit, "x-chart-selection");
        await until(() => bars().length === 8 && node(".lines"), "Disjoint plot selections did not recover");
        fire("click", centerOf(bars()[0]));
        key("End");
        key("Enter");
        check(localSelection.value[0].plot === "sales" && profitSelection.value[0].plot === "profit", "Plot selections were not independent");
        profitSelection.clear();
        check(!profitSelection.value.length && localSelection.value.length === 1, "Public clear() affected another scope");

        // Cancel queued overlays on disconnection, then exercise the newly mounted chart.
        const detachedSvg = node("svg");
        fire("pointermove", centerOf(bars()[0]));
        interactive.remove();
        const before = events.length;
        detachedSvg.dispatchEvent(new KeyboardEvent("keydown", {key: "Enter", bubbles: true}));
        await pause();
        check(events.length === before && !node("svg"), "Disconnected chart retained active listeners or scheduled work");
        document.body.append(interactive);
        await until(() => bars().length === 8, "Interactive chart did not reconnect");
        fire("pointermove", centerOf(bars()[0]));
        await until(() => tip(), "Reconnected chart did not install interaction listeners");
        check(shared.reverse && extra.visible, "Interactions changed the authored scale or unrelated visibility");
        interactive.src = "dataset:pending-interaction";
        await until(() => delayed.has(interactive.src), "Interactive chart did not start the DataSet load");
        delayed.get(interactive.src).resolve(structuredClone(fixture));
        await until(() => !localSelection.value.length && bars().length === 8, "An asynchronously replaced DataSet retained an old observation identity");
        interactive.remove();
    }

    async function verifyHorizontalInteractions() {
        // Verify grouped horizontal bars and category synchronization with local scales of the same name.
        const horizontal = add(document.body, "x-chart", {layout: "horizontal", class: "sized"});
        const root = horizontal.shadowRoot, find = selector => root.querySelector(selector);
        const all = selector => [...root.querySelectorAll(selector)];
        horizontal.value = {tables: [
            {name: "left", rows: [{category: unsafe, amount: -9, extra: 7}, {category: "middle", amount: null, extra: 0},
                {category: "last", amount: 5, extra: 4}, {category: "excluded", amount: 2, extra: 1}]},
            {name: "right", rows: [{category: unsafe, amount: 2, rating: 19}, {category: "middle", amount: 1, rating: null},
                {category: "last", amount: 3, rating: 13}]}
        ]};
        add(horizontal, "x-chart-scale", {name: "category", type: "band", reverse: "", domain: JSON.stringify([unsafe, "middle", "last"])});
        const left = add(horizontal, "x-chart-plot", {table: "left"});
        const right = add(horizontal, "x-chart-plot", {table: "right", clip: "false"});
        add(left, "x-chart-scale", {name: "amount", domain: "[-3,9]"});
        add(right, "x-chart-scale", {name: "amount", domain: "[0,20]"});
        const mapping = {orientation: "horizontal", "scale-x": "amount", "scale-y": "category", "field-x": "amount", "field-y": "category"};
        add(left, "x-chart-serie-bars", {...mapping, label: "Left"});
        add(left, "x-chart-serie-bars", {...mapping, label: "Grouped", "field-x": "extra"});
        add(right, "x-chart-serie-bars", {...mapping, label: "Right"});
        const {orientation, ...lineMapping} = mapping;
        add(right, "x-chart-serie-lines", {...lineMapping, name: unsafe, label: "Isolated", "field-x": "rating"});
        add(horizontal, "x-chart-tooltip", {mode: "scale", scale: "category", dimension: "y", match: "nearest", tolerance: "99"});
        add(horizontal, "x-chart-crosshair", {scale: "category", dimension: "y"});
        add(right, "x-chart-crosshair", {scale: "amount", dimension: "x", snap: "none"});
        const hover = [];
        horizontal.addEventListener("pointhover", event => hover.push(event.detail.observation));
        const move = (x, y) => {
            const svg = find("svg"), p = new DOMPoint(x, y).matrixTransform(svg.getScreenCTM());
            svg.dispatchEvent(new PointerEvent("pointermove", {pointerType: "mouse", isPrimary: true, clientX: p.x, clientY: p.y}));
        };
        await until(() => all(".bars rect").length === 8 && all(".lines circle").length === 2, "Horizontal interaction fixture did not render");
        const [clipLeft, clipRight] = all("clipPath rect");
        const [clipped, lastBar, grouped] = all(".bars rect");
        check(attr(clipped, "x") < attr(clipLeft, "x") && center(clipped, true) !== center(grouped, true) && attr(lastBar, "width") > 0,
            "The fixture lacks a clipped mark or independent grouped lanes");
        move(attr(clipLeft, "x") + 2, center(clipped, true));
        await until(() => hover.at(-1)?.values.x === -9 && all(".crosshair").length === 2, "Clipped horizontal bar could not be hit in the visible area");
        check(find(".chart-tooltip").textContent.includes("Right") && find(".chart-tooltip").textContent.includes("Isolated")
            && hover.at(-1).row.category === unsafe && !find("script, image"), "Shared Y did not synchronize with safe source data");
        check(all(".crosshair").every((line, i) => near(attr(line, "x1"), attr([clipLeft, clipRight][i], "x"))
            && near(attr(line, "y1"), attr(line, "y2"))), "Shared Y lines crossed the plot gap or a local X scale synchronized across names");
        move(center(grouped), center(grouped, true));
        await until(() => hover.at(-1)?.values.x === 7, "Grouped bar resolved to another lane");
        const zero = all(".bars rect")[3], categoryY = attr(clipLeft, "y") + attr(clipLeft, "height") / 2;
        check(attr(zero, "width") === 0, "A grouped horizontal zero gained visible width");
        move(attr(clipLeft, "x") + 2, categoryY);
        await until(() => hover.at(-1) === null && find(".chart-tooltip")?.textContent.includes("extra: 0"), "Background category lost the grouped zero");
        check(!find(".chart-tooltip").textContent.includes("Left"), "A missing horizontal bar became a zero");
        const isolated = find(".lines circle");
        move(attr(isolated, "cx"), attr(isolated, "cy"));
        await until(() => hover.at(-1)?.series === unsafe && all(".crosshair").length === 3, "Isolated fallback marker or local X crosshair failed");
        check(hover.at(-1).rowIndex === 0 && hover.at(-1).values.x === 19 && hover.at(-1).table === "right", "Marker reported the wrong source");
        check(all(".crosshair").filter(line => near(attr(line, "x1"), attr(line, "x2"))).length === 1,
            "Independent numerical scale did not produce only one local crosshair");
        move(attr(clipLeft, "x") - 4, center(clipped, true));
        await until(() => hover.at(-1) === null && !find(".chart-tooltip"), "A clipped mark was active outside its plot");
        horizontal.remove();
    }

    async function verifyObservationRedraws() {
        // Keep keyboard and presentation assertions independent of the shared-plot event counts.
        const {configurations} = await import("/resources/x-chart/utils/chart-context.js");
        const chart = add(document.body, "x-chart", {class: "sized"});
        const root = chart.shadowRoot, find = selector => root.querySelector(selector);
        const all = selector => [...root.querySelectorAll(selector)];
        const data = {tables: [{name: "zero", columns: [{name: "category", label: "Category"}, {name: "amount", label: "Amount"},
            {name: "other", label: "Other"}], rows: [
                {category: "A", amount: 0, other: 2}, {category: "B", amount: 0, other: 3}, {category: "C", amount: 0, other: 4}
            ]}]};
        chart.value = data;
        const categories = add(chart, "x-chart-scale", {name: "category", type: "band"});
        add(chart, "x-chart-scale", {name: "value", zero: ""});
        const binding = {"scale-x": "category", "scale-y": "value", "field-x": "category"};
        const zero = add(chart, "x-chart-serie-bars", {...binding, "field-y": "amount", name: "zero", label: "Zero", class: "colored"});
        const other = add(chart, "x-chart-serie-bars", {...binding, "field-y": "other", name: "other"});
        const tooltip = add(chart, "x-chart-tooltip", {mode: "scale", scale: "category"});
        const selection = add(chart, "x-chart-selection");
        add(chart, "x-chart-legend", {interactive: ""});
        const events = [];
        for (const type of ["pointclick", "selectionchange"]) chart.addEventListener(type, event => events.push(event));
        const clicks = () => events.filter(event => event.type === "pointclick");
        const announcement = () => find(".chart-announcement").textContent;
        const key = key => find("svg").dispatchEvent(new KeyboardEvent("keydown", {key, bubbles: true, cancelable: true}));
        const move = x => {
            const svg = find("svg"), p = new DOMPoint(x, attr(find("clipPath rect"), "y") + 1).matrixTransform(svg.getScreenCTM());
            svg.dispatchEvent(new PointerEvent("pointermove", {pointerType: "mouse", isPrimary: true, clientX: p.x, clientY: p.y}));
        };
        await until(() => all(".bars rect").length === 6 && find(".legend-item"), "All-zero fixture did not render");
        const zeroMarks = '.bars[aria-label="Zero"] rect', firstZero = find(zeroMarks);
        check(all(zeroMarks).every(rect => attr(rect, "height") === 0), "All-zero series gained graphical height");
        const zeroProtocol = configurations.get(zero), legend = zeroProtocol.legend;
        let legendCalls = 0;
        zeroProtocol.legend = serie => { ++legendCalls; return legend(serie); };
        chart.refresh();
        await until(() => find(zeroMarks) !== firstZero && legendCalls > 0, "Counted legend did not run on redraw");
        const resolved = legendCalls, tip = () => find(".chart-tooltip");
        const occupants = () => all("[data-layer=series] rect");
        move(center(occupants()[0]));
        await until(() => tip()?.textContent.includes("Amount: 0"), "All-zero series did not match in the tooltip");
        for (const bar of occupants().slice(0, 3)) move(center(bar));
        await pause();
        check(legendCalls === resolved && getComputedStyle(find(".chart-tooltip .legend-symbol rect")).fill === "rgb(102, 51, 153)",
            "Pointer coalescing re-resolved legend metadata or lost explicit paint");
        zero.className = "updated";
        zero.label = "Zero revised";
        data.tables[0].columns[1].label = "Revised amount";
        services.bus.dispatchEvent(new Event("x:theme:changed"));
        await until(() => legendCalls > resolved && tip()?.textContent.includes("Revised amount: 0"), "Metadata did not refresh after label and theme changes");
        check(getComputedStyle(find(".chart-tooltip .legend-symbol rect")).fill === "rgb(0, 128, 128)", "Redraw kept obsolete symbol paint");

        selection.value = [{plot: "@plot-0", series: "zero", table: "zero", rowIndex: 1}];
        const anchor = find(".selection-indicator circle");
        check(selection.value[0].values.y === 0 && near(attr(anchor, "cy"), attr(occupants()[1], "y")), "Programmatic zero selection lost its baseline");
        find("svg").focus();
        key("Home");
        key("ArrowRight");
        check(find(".observation-focus circle") && announcement().includes("Category: B"), "Keyboard could not focus a zero bar");
        key("Enter");
        check(clicks().at(-1)?.detail.observation.values.y === 0, "Enter did not activate the zero bar");
        data.tables[0].rows.reverse();
        chart.refresh();
        await pause();
        check(announcement().includes("Category: B"), "Redraw lost the focused zero");
        data.tables[0].rows.unshift(data.tables[0].rows.pop());
        chart.refresh();
        await pause();
        key(" ");
        check(clicks().at(-1)?.detail.observation.rowIndex === 2, "Space activated the old row index after reordering");
        const before = events.length;
        data.tables[0].rows[2].amount = null;
        chart.refresh();
        await until(() => announcement().includes("Other:") && announcement().includes("Category: A"), "Removing the focused zero did not choose its prior successor");
        check(events.length === before, "Keyboard reconciliation emitted a user action");
        key("Enter");
        check(clicks().at(-1)?.detail.observation.series === "other", "Enter failed after the focused row became null");
        categories.domain = ["C"];
        await until(() => announcement().includes("Category: C"), "Domain exclusion left the old keyboard observation active");
        other.visible = false;
        await until(() => announcement().includes("Zero revised"), "Hiding the focused series left a stale observation");
        key(" ");
        check(clicks().at(-1)?.detail.observation.series === "zero", "Space failed after hiding the focused series");
        other.visible = true;
        chart.value = structuredClone(data);
        await until(() => occupants().length === 2, "Replacement DataSet did not draw");
        key("Enter");
        check(clicks().at(-1)?.detail.observation.row.category === "C", "Enter failed after DataSet replacement");
        chart.className = "zero";
        await until(() => !announcement() && !find(".observation-focus"), "Suspended geometry kept an announcement");
        chart.className = "sized";
        await until(() => find(".observation-focus"), "Drawable geometry did not restore keyboard navigation");
        find('.legend-item[aria-label="Zero revised"]').dispatchEvent(new MouseEvent("click", {bubbles: true}));
        await until(() => !zero.visible && announcement().includes("Other:"), "Legend toggle left the focused series active");
        key(" ");
        check(clicks().at(-1)?.detail.observation.series === "other", "Space failed after a legend hid the focused series");
        zero.visible = true;
        await until(() => occupants().length === 2, "Legend-hidden series could not be restored");
        key("Home");
        zero.remove();
        await until(() => !announcement().includes("Zero revised"), "Removed series retained focus metadata");
        key("Enter");
        check(clicks().at(-1)?.detail.observation.series === "other", "Enter failed after removing the focused series");
        const beforeEmpty = clicks().length;
        categories.domain = [];
        await until(() => !find(".observation-focus") && !announcement(), "An empty domain kept an obsolete focus indicator");
        key("Enter");
        check(clicks().length === beforeEmpty, "Enter activated an observation in an empty domain");
        selection.remove();
        tooltip.remove();
        await until(() => !find(".observation-focus") && !announcement(), "Disabled interactions retained stale keyboard state");
        chart.remove();
    }

    // Keep an explicitly dismissed chart quiet across redraws and unavailable layout.
    {
        const chart = add(document.body, "x-chart", {class: "sized"});
        const find = selector => chart.shadowRoot.querySelector(selector);
        chart.value = {tables: [{name: "observations", rows: [{a: 1, b: 2}, {a: 2, b: 3}]}]};
        add(chart, "x-chart-scale", {name: "x"});
        add(chart, "x-chart-scale", {name: "y"});
        const axis = add(chart, "x-chart-axis", {scale: "y"});
        const line = add(chart, "x-chart-serie-lines", {"scale-x": "x", "scale-y": "y", "field-x": "a", "field-y": "b"});
        add(chart, "x-chart-tooltip");
        const selection = add(chart, "x-chart-selection");
        await until(() => find(".lines path"), "Keyboard dismissal fixture did not render");
        const svg = find("svg"), events = [];
        for (const name of ["pointhover", "pointclick", "selectionchange"]) chart.addEventListener(name, event => events.push(event));
        const key = key => svg.dispatchEvent(new KeyboardEvent("keydown", {key, bubbles: true, cancelable: true}));
        svg.focus();
        key("End");
        check(find(".chart-tooltip") && find(".observation-focus"), "End did not establish keyboard activity");
        key("Escape");
        const dismissed = events.length;
        const quiet = () => check(!find(".chart-tooltip") && !find(".observation-focus")
            && !find(".chart-announcement").textContent && events.length === dismissed
            && chart.shadowRoot.activeElement === svg, "A redraw reactivated a dismissed observation or moved focus");
        for (const redraw of [() => chart.refresh(), () => chart.className = "narrow",
            () => services.bus.dispatchEvent(new Event("x:theme:changed")), () => axis.label = "Updated", () => line.markers = true]) {
            const path = find(".lines path");
            redraw();
            await until(() => find(".lines path") && find(".lines path") !== path, "Expected redraw did not occur");
            quiet();
        }
        chart.className = "zero";
        await until(() => !find(".lines path"), "No layout suspension");
        quiet();
        chart.className = "sized";
        await until(() => find(".lines path"), "Layout did not resume");
        quiet();
        key(" ");
        check(selection.value[0]?.rowIndex === 0 && find(".observation-focus") && events.some(event => event.type === "pointclick"),
            "Space could not explicitly reactivate the chart");
        chart.remove();
    }

    // Check graphical versus mathematical eligibility at explicit time boundaries and reversed grouped lanes.
    for (const horizontal of [false, true]) {
        for (const reverse of [false, true]) {
            const chart = add(document.body, "x-chart", {class: "sized"});
            const find = selector => chart.shadowRoot.querySelector(selector);
            const all = selector => [...chart.shadowRoot.querySelectorAll(selector)];
            chart.value = {tables: [{name: "lanes", rows: [{when: 0, amount: 0}, {when: 1000, amount: 0}]}]};
            add(chart, "x-chart-scale", {name: "time", type: "time", min: "0", max: "1000", ...(reverse && {reverse: ""})});
            add(chart, "x-chart-scale", {name: "value", min: "0", max: "10"});
            const rotated = horizontal ? {"scale-x": "value", "scale-y": "time", "field-x": "amount", "field-y": "when", orientation: "horizontal"}
                : {"scale-x": "time", "scale-y": "value", "field-x": "when", "field-y": "amount"};
            const group = Array.from({length: 4}, (_, i) => add(chart, "x-chart-serie-bars", {...rotated, name: "lane-" + i, label: "Lane " + i}));
            add(chart, "x-chart-tooltip", {mode: "scale", scale: "time", dimension: horizontal ? "y" : "x"});
            const selection = add(chart, "x-chart-selection", {mode: "multiple"});
            await until(() => all(".bars rect").length === 8, "Time lanes did not render");
            const clip = find("clipPath rect"), p = horizontal ? "y" : "x", s = horizontal ? "height" : "width";
            const start = attr(clip, p), end = start + attr(clip, s), svg = find("svg");
            const bars = all(".bars rect").filter((_, i) => i % 2 === 0);
            const eligibility = bars.map(bar => attr(bar, p) <= end && attr(bar, p) + attr(bar, s) >= start);
            check(eligibility.includes(false) && eligibility.includes(true), "Fixture does not include clipped and visible zero lanes");
            for (const [i, eligible] of eligibility.entries()) {
                selection.value = [{plot: "@plot-0", series: "lane-" + i, table: "lanes", rowIndex: 0}];
                check(Boolean(selection.value.length) === eligible, "A zero lane had incorrect graphical eligibility");
            }
            const projection = bars.reduce((sum, bar) => sum + attr(bar, p) + attr(bar, s) / 2, 0) / 4;
            const edge = Math.min(end - 1, Math.max(start + 1, projection));
            const pt = (horizontal ? new DOMPoint(attr(clip, "x") + 12, edge) : new DOMPoint(edge, attr(clip, "y") + 12))
                .matrixTransform(svg.getScreenCTM());
            svg.dispatchEvent(new PointerEvent("pointermove", {pointerType: "mouse", isPrimary: true, clientX: pt.x, clientY: pt.y}));
            await until(() => find(".chart-tooltip")?.textContent.includes("Lane 3"), "Mathematical matching lost a clipped zero lane");
            check([0, 1, 2, 3].every(i => find(".chart-tooltip").textContent.includes("Lane " + i)), "Scale output omitted a zero");
            group[3].remove();
            await until(() => all(".bars rect").length === 6, "Grouped lanes did not reflow");
            selection.value = [{plot: "@plot-0", series: "lane-1", table: "lanes", rowIndex: 0}];
            const anchor = find(".selection-indicator circle"), midpoint = attr(anchor, horizontal ? "cy" : "cx");
            check(midpoint > start && midpoint < end && Math.abs(midpoint - projection) < attr(clip, s) / 4,
                "Partially clipped lane did not anchor within its visible intersection");
            chart.remove();
        }
    }

    // Run the new Components through the ordinary loader and a single mixed SVG under the enforced CSP.
    {
        await Promise.all(["area", "scatter", "bubble", "pie", "doughnut"].map(type => register("x-chart-serie-" + type)));
        const chart = add(document.body, "x-chart", {class: "sized dark", layout: "vertical"});
        const find = selector => chart.shadowRoot.querySelector(selector);
        const all = selector => [...chart.shadowRoot.querySelectorAll(selector)];
        const rows = [
            {x: 1, y: 1, z: 2, size: 0}, {x: 10, y: 4, z: 1, size: 1}, {x: 10, y: 4, z: 2, size: 4},
            {x: 20, y: null, z: 0, size: null}, {x: 70, y: -2, z: -4, size: 9}, {x: 101, y: 0, z: 2, size: 16}
        ];
        const categories = [{category: 1, value: 150}, {category: "1", value: 50}, {category: false, value: 0}, {category: "<img src=/unexpected>", value: 25}];
        const table = {name: "radial", rows: categories};
        const input = {tables: [{name: "points", rows, columns: [{name: "x"}, {name: "y"}, {name: "z"}, {name: "size", type: "number", label: "Magnitude"}]},
            table, {name: "stack", rows: [{x: 1, z: 2}, {x: 10, z: -3}, {x: 70, z: -4}, {x: 101, z: 1}]}]};
        chart.value = input;
        const x = add(chart, "x-chart-scale", {name: "x", min: "1", max: "100", reverse: ""});
        add(chart, "x-chart-axis", {scale: "x", position: "bottom"});
        add(chart, "x-chart-grid", {scale: "x", dimension: "x"});
        add(chart, "x-chart-title").textContent = "Mixed chart";
        const cart = add(chart, "x-chart-plot", {name: "cart", weight: "2", coordinate: "cartesian"});
        const ring = add(chart, "x-chart-plot", {coordinate: "none", name: "ring", table: "radial"});
        add(cart, "x-chart-scale", {name: "y", min: "-10", max: "15"});
        const coords = {"scale-x": "x", "scale-y": "y", "field-x": "x"};
        const area = add(cart, "x-chart-serie-area", {...coords, "field-y": "y", name: "area", baseline: "2", markers: ""});
        const scatter = add(cart, "x-chart-serie-scatter", {...coords, "field-y": "y", name: "scatter"});
        const bubble = add(cart, "x-chart-serie-bubble", {...coords, "field-y": "y", name: "bubble", "field-size": "size", "size-max": "4", class: "bubble-style"});
        const doughnut = add(ring, "x-chart-serie-doughnut", {name: "donut", "field-category": "category", "field-value": "value", "start-angle": "720",
            clockwise: "false", "hidden-categories": '["1"]', class: "bad-sector"});
        const legend = add(ring, "x-chart-legend", {interactive: ""});
        const selection = add(chart, "x-chart-selection", {mode: "multiple"});
        const tooltip = add(chart, "x-chart-tooltip");
        add(chart, "x-chart-crosshair", {scale: "x", dimension: "x"});
        const keys = (key, node = find("svg")) => node.dispatchEvent(new KeyboardEvent("keydown", {key, bubbles: true, cancelable: true}));
        const pointer = (kind, x, y) => {
            const svg = find("svg"), p = new DOMPoint(x, y).matrixTransform(svg.getScreenCTM());
            svg.dispatchEvent(new PointerEvent(kind, {bubbles: true, pointerType: "mouse", isPrimary: true, clientX: p.x, clientY: p.y}));
        };
        const bad = pattern => find("[role=status]:not([hidden])") && pattern.test(find("[role=status]").textContent);
        const legends = () => all(".legend-item");
        const events = [];
        for (const name of ["pointclick", "pointhover", "legendchange", "selectionchange"]) chart.addEventListener(name, event => events.push(event));
        const last = name => events.findLast(event => event.type === name)?.detail;
        const tooltipText = () => find(".chart-tooltip")?.textContent ?? "";
        await until(() => all(".sector").length === 2 && all(".bubble circle").length === 5, "Mixed chart did not render");
        const [c, r] = all("clipPath rect"), by = (value, fraction) => attr(value, "y") + attr(value, "height") * fraction;
        const bx = (value, fraction) => attr(value, "x") + attr(value, "width") * fraction;
        check(all("svg").length === 1 && all(".grid").length === 1 && near(attr(c, "height"), 2 * attr(r, "height"))
            && attr(c, "x") === attr(r, "x") && attr(c, "width") === attr(r, "width"), "Mixed plots did not use shared weighted layout");
        check(all(".scatter circle").length === 5 && all(".area-fill").every(path => !/NaN|Infinity/.test(path.getAttribute("d")))
            && all(".area-line").length === 1, "Area or scatter source geometry was lost");
        const [minimum, small, large] = all(".bubble circle");
        check(attr(minimum, "r") === 2 && near(attr(small, "r") ** 2, 28) && attr(large, "r") === 10 && attr(small, "cx") === attr(large, "cx"),
            "Bubble area, clamping or overlap changed");
        const staticParts = [".area-fill", ".scatter circle", ".bubble circle", ".sector", ".axis", ".chart-title", ".legend-item", ".plot", "clipPath"];
        const staticNodes = staticParts.map(find);
        const centerX = attr(large, "cx"), centerY = attr(large, "cy");
        pointer("pointermove", centerX, centerY);
        await until(() => tooltipText().includes("Magnitude: 4"), "Topmost bubble did not report original size");
        pointer("click", centerX, centerY);
        check(last("pointclick").observation.rowIndex === 2 && last("pointclick").observation.values.size === 4, "Bubble event lost row or size");
        const rx = bx(r, 0.5), ry = by(r, 0.5), radius = Math.min(attr(r, "height"), attr(r, "width")) / 2 - 4;
        pointer("pointermove", rx, ry);
        await until(() => last("pointhover")?.observation === null && !tooltipText(), "Doughnut hole intercepted the pointer");
        pointer("pointermove", rx, ry - 0.8 * radius);
        await until(() => /Share: 85[.,]71%/.test(tooltipText()), "Radial tooltip did not report the visible share");
        pointer("click", rx, ry - 0.8 * radius);
        check(last("pointclick").observation.values.category === 1 && last("pointclick").observation.values.value === 150
            && selection.value.length === 2 && find(".selection-indicator path"), "Chart-level selection did not include both coordinate systems");
        check(staticNodes.every((node, i) => node && node === find(staticParts[i])) && !find(".crosshair"), "Hover rebuilt static SVG or entered a radial scale");
        check(getComputedStyle(find(".sector")).fill === getComputedStyle(legends()[0].querySelector(".legend-symbol rect")).fill, "Sector and legend paint differ");
        check(legends().length === 4 && legends()[1].getAttribute("aria-pressed") === "false", "Typed categories or initial visibility were lost");
        const palette = legends().map(entry => entry.querySelector(".legend-symbol").dataset.palette);
        check(new Set(palette).size === 4, "Category palette merged typed identities");
        legends()[0].focus();
        keys("Enter", legends()[0]);
        await until(() => all(".sector").length === 1 && selection.value.length === 1, "Category hiding retained a sector or selection");
        check(last("legendchange").category === 1 && last("legendchange").visible === false && doughnut.visible
            && chart.shadowRoot.activeElement === legends()[0] && (find(".sector").getAttribute("d").match(/A/g).length === 4), "Legend, focus or full ring changed");
        doughnut.hiddenCategories = [1, "1", false, "<img src=/unexpected>"];
        await until(() => !find(".sector"), "All-hidden categories produced a sector");
        legend.showHidden = false;
        await until(() => !legends().length, "Hidden entries stayed visible with showHidden=false");
        legend.showHidden = true;
        doughnut.hiddenCategories = [];
        chart.value = {...input, tables: [input.tables[0], {...table, rows: [...categories].reverse()}, input.tables[2]]};
        await until(() => all(".sector").length === 3 && legends()[0]?.getAttribute("aria-label") === categories.at(-1).category,
            "DataSet replacement did not redraw the category legend");
        check(legends().every((entry, i) => entry.querySelector(".legend-symbol").dataset.palette === palette.at(-1 - i))
            && events.filter(event => event.type === "legendchange").length === 1, "Programmatic state or category reorder disturbed palette and events");
        legends().at(-1).focus();
        chart.value.tables[1].rows.reverse();
        chart.refresh();
        await until(() => legends()[0]?.querySelector(".legend-symbol").dataset.palette === palette[0], "Category reorder did not redraw the legend");
        check(chart.shadowRoot.activeElement === legends()[0], "Category reorder transferred focus to a different primitive identity");
        chart.value.tables[1].rows.reverse();
        chart.refresh();
        await until(() => chart.shadowRoot.activeElement === legends().at(-1), "Category focus did not follow its second reorder");
        find("svg").focus();
        keys("End");
        check(find(".observation-focus path"), "Radial keyboard focus did not outline a sector");
        keys("Enter");
        check(last("pointclick").observation.values.category === 1, "Keyboard did not preserve radial row order or primitive type");

        const beforeTooltipChange = find(".bubble circle");
        tooltip.mode = "scale";
        tooltip.scale = "x";
        await until(() => find(".bubble circle") && find(".bubble circle") !== beforeTooltipChange, "Scale tooltip did not reconfigure");
        pointer("pointermove", centerX, centerY);
        await until(() => tooltipText().includes("Magnitude: 4") && tooltipText().includes("Magnitude: 1"), "Extra dimension interfered with shared-scale indexing");
        bubble.visible = false;
        tooltip.mode = "point";
        await until(() => !find(".bubble"), "Hidden bubble series did not redraw");
        pointer("click", centerX + 6, centerY);
        check(last("pointclick").observation.series === "scatter" && last("pointclick").observation.rowIndex === 2, "Scatter proximity lost the topmost repeated point");
        x.type = "logarithmic";
        await until(() => bad(/Areas need/), "An area accepted a logarithmic X scale");
        area.visible = false;
        await until(() => all(".scatter circle").length === 5, "Scatter failed on a logarithmic scale");
        x.type = "linear";
        scatter.visible = false;
        area.stack = "shared";
        area.baseline = 2;
        area.visible = true;
        await until(() => bad(/baseline/), "A stacked area accepted a nonzero baseline");
        area.baseline = 0;
        area.fieldY = "z";
        const stacked = add(cart, "x-chart-serie-area", {...coords, "field-y": "z", table: "stack", stack: "shared", markers: ""});
        area.fieldY = "y";
        await until(() => bad(/Duplicate area stack position/), "A stacked area accepted repeated keys");
        rows.splice(2, 1);
        chart.refresh();
        await until(() => all(".areas").length === 2 && all(".area-fill").length === 2, "Signed area paths failed after correcting duplicate keys");
        check(all(".area-fill").every(path => !/NaN|Infinity/.test(path.getAttribute("d"))), "Stack produced non-finite SVG coordinates");
        stacked.remove();
        area.visible = false;
        bubble.visible = true;
        rows[1].size = -1;
        chart.refresh();
        await until(() => bad(/nonnegative/), "Negative bubble magnitude was accepted");
        rows[1].size = 1;
        input.tables[0].columns.find(column => column.name === "size").type = "string";
        chart.refresh();
        await until(() => bad(/incompatible.*magnitudes/), "Bubble size column type was accepted");
        input.tables[0].columns.find(column => column.name === "size").type = "number";
        doughnut.innerRadius = 1;
        await until(() => bad(/innerRadius/), "Invalid doughnut radius was accepted");
        doughnut.innerRadius = 0;
        const axis = add(ring, "x-chart-axis", {scale: "x"});
        await until(() => bad(/coordinate-independent plot cannot/), "Radial plot accepted a Cartesian axis");
        axis.remove();
        const extraPie = add(ring, "x-chart-serie-pie", {"field-category": "category", "field-value": "value"});
        await until(() => bad(/Only one independent-layout/), "Two radial series occupied one plot");
        extraPie.remove();
        ring.coordinate = "cartesian";
        await until(() => bad(/incompatible with plot coordinate/), "A radial series was placed in a Cartesian plot");
        ring.coordinate = "none";
        await until(() => all(".sector").length === 3, "Mixed plot did not recover");
        chart.remove();
    }

    // Clip temporal markers in a reversed range and preserve categorical domain exclusions and zero-size matches.
    {
        const chart = add(document.body, "x-chart", {class: "sized"});
        const find = selector => chart.shadowRoot.querySelector(selector);
        const all = selector => [...chart.shadowRoot.querySelectorAll(selector)];
        const data = {tables: [{name: "observations", rows: [
            {when: -4, category: "B", size: 2}, {when: -100, category: "B", size: 4},
            {when: 300, category: "outside", size: 17}, {when: 600, category: "B", size: 0},
            {when: 700, category: null, size: 0}, {when: 500, category: "A", size: null}
        ]}]};
        chart.value = data;
        add(chart, "x-chart-scale", {name: "when", type: "time", min: "0", max: "1000", reverse: ""});
        const category = add(chart, "x-chart-scale", {name: "category", type: "band", domain: '["A","B"]'});
        const binding = {"scale-x": "when", "scale-y": "category", "field-x": "when", "field-y": "category"};
        const scatter = add(chart, "x-chart-serie-scatter", {...binding, name: "scatter"});
        const bubble = add(chart, "x-chart-serie-bubble", {...binding, name: "bubble", "field-size": "size"});
        bubble.visible = false;
        const tooltip = add(chart, "x-chart-tooltip");
        const selection = add(chart, "x-chart-selection");
        let clicked;
        chart.addEventListener("pointclick", event => clicked = event.detail.observation);
        const click = (x, y) => {
            const svg = find("svg"), p = new DOMPoint(x, y).matrixTransform(svg.getScreenCTM());
            svg.dispatchEvent(new MouseEvent("click", {bubbles: true, clientX: p.x, clientY: p.y}));
        };
        await until(() => all(".scatter circle").length === 4, "Temporal scatter lost repeated categories or explicit exclusions");
        const point = find(".scatter circle"), clip = find("clipPath rect"), end = attr(clip, "x") + attr(clip, "width");
        check(attr(point, "cx") > end && attr(point, "cx") - attr(point, "r") < end, "Scatter fixture did not partially clip a circle");
        click(end - 0.1, attr(point, "cy"));
        check(clicked?.rowIndex === 0, "The visible part of a clipped scatter point did not hit");
        clicked = null;
        click(end - 5, attr(point, "cy"));
        check(clicked === null, "A scatter point hit beyond its clipped circle");
        selection.value = [{plot: "@plot-0", series: "scatter", table: "observations", rowIndex: 1}];
        check(selection.value.length === 0, "Fully clipped scatter point could be selected");
        category.type = "point";
        scatter.visible = false;
        bubble.visible = true;
        tooltip.mode = "scale";
        tooltip.scale = "when";
        await until(() => all(".bubble circle").length === 2, "Zero or missing sizes drew circles on the point scale");
        const rect = find("clipPath rect");
        click(attr(rect, "x") + attr(rect, "width") * 0.4, attr(rect, "y") + attr(rect, "height") / 2);
        check(find(".chart-tooltip")?.textContent.includes("size: 0") && clicked === null, "A zero bubble could not match its time coordinate");
        selection.value = [{plot: "@plot-0", series: "bubble", table: "observations", rowIndex: 3}];
        check(selection.value.length === 0 && !find(".selection-indicator"), "A zero-radius bubble gained a graphical anchor");
        chart.remove();
    }

    // Cover implicit radial inference, duplicate values, and empty or complete pies.
    {
        const chart = add(document.body, "x-chart", {class: "sized"});
        const find = selector => chart.shadowRoot.querySelector(selector);
        const rows = [{category: "A", value: Number.MAX_VALUE}, {category: "B", value: 0}, {category: null, value: 12}];
        chart.value = {tables: [{name: "pie", rows}]};
        add(chart, "x-chart-serie-pie", {"field-category": "category", "field-value": "value", "start-angle": "1e308"});
        add(chart, "x-chart-legend");
        add(chart, "x-chart-tooltip");
        await until(() => find(".sector"), "Implicit pie was not inferred");
        check(find(".sector").getAttribute("d").match(/A/g).length === 2 && !find(".axis"), "Complete pie did not use two arcs without axes");
        rows[0].value = 0;
        chart.refresh();
        await until(() => !find(".sector") && find(".legend-item"), "All-zero pie drew a circle or lost its legend");
        rows[0].value = -1;
        chart.refresh();
        await until(() => /nonnegative/.test(find("[role=status]").textContent), "Pie accepted a negative value");
        rows[0].value = 1;
        rows[1].category = "A";
        chart.refresh();
        await until(() => /Duplicate radial/.test(find("[role=status]").textContent), "Pie accepted a duplicate category");
        add(chart, "x-chart-serie-scatter");
        await until(() => /implicit chart cannot mix/.test(find("[role=status]").textContent), "Mixed implicit coordinate systems were accepted");
        chart.remove();
    }
    // Exercise two aligned plots, canonical time binding, viewport gestures and retained selection.
    {
        await Promise.all(["viewport", "navigator"].map(part => register("x-chart-" + part)));
        const chart = add(document.body, "x-chart", {class: "scaled"});
        const find = selector => chart.shadowRoot.querySelector(selector);
        const all = selector => [...chart.shadowRoot.querySelectorAll(selector)];
        const rows = [0, 100, 300, 500, 700, 900, 1000].map((time, i) => ({time, value: i + 1, size: i === 6 ? 36 : 4}));
        const data = {tables: [{name: "marks", rows}]}, source = JSON.stringify(data);
        chart.value = data;
        const timeline = add(chart, "x-chart-scale", {name: "time", type: "time", min: "0", max: "1000"});
        add(chart, "x-chart-axis", {scale: "time", position: "bottom", "tick-interval": "100"});
        add(chart, "x-chart-grid", {scale: "time", dimension: "x"});
        add(chart, "x-chart-crosshair", {scale: "time", dimension: "x"});
        const viewport = add(chart, "x-chart-viewport", {scale: "time", dimension: "x", "min-span": "100", value: "[200,800]", wheel: ""});
        const nav = add(chart, "x-chart-navigator", {scale: "time", dimension: "x", class: "bad-navigator"});
        add(chart, "x-chart-navigator", {scale: "time", dimension: "x", position: "top"});
        add(chart, "x-chart-tooltip", {mode: "scale", scale: "time"});
        const selection = add(chart, "x-chart-selection", {mode: "multiple"});
        const plots = [
            add(chart, "x-chart-plot", {name: "bars", clip: "false"}),
            add(chart, "x-chart-plot", {name: "lines", clip: "false"})
        ];
        const fields = {"scale-x": "time", "scale-y": "amount", "field-x": "time", "field-y": "value"};
        add(plots[0], "x-chart-scale", {name: "amount", min: "0", max: "10"});
        add(plots[0], "x-chart-serie-bars", {...fields, name: "bars"});
        add(plots[0], "x-chart-reference-line", {scale: "time", dimension: "x", value: "100"});
        add(plots[0], "x-chart-reference-area", {scale: "time", dimension: "x", from: "100", to: "400"});
        add(plots[0], "x-chart-annotation", {"scale-x": "time", "scale-y": "amount", "value-x": "100", "value-y": "3", label: "Outside"});
        add(plots[1], "x-chart-scale", {name: "amount", min: "0", max: "20"});
        add(plots[1], "x-chart-serie-lines", {...fields, name: "line", markers: ""});
        add(plots[1], "x-chart-serie-bubble", {...fields, name: "bubbles", "field-size": "size"});
        const changes = [], clicked = [], selectionChanges = [];
        viewport.addEventListener("viewportchange", event => changes.push(event.detail));
        const bubbled = [];
        chart.addEventListener("viewportchange", event => bubbled.push(event.detail));
        chart.addEventListener("pointclick", event => clicked.push(event.detail));
        chart.addEventListener("selectionchange", event => selectionChanges.push(event.detail));
        const svg = () => find("svg"), point = (x, y) => {
            const transformed = new DOMPoint(x, y).matrixTransform(svg().getScreenCTM());
            return {x: transformed.x, y: transformed.y};
        };
        const pointer = (kind, {x, y}, target = svg(), pointerType = "mouse") => target.dispatchEvent(new PointerEvent(kind, {
            bubbles: true, cancelable: true, clientX: x, clientY: y, pointerType, pointerId: 7, isPrimary: true, button: 0
        }));
        const wheel = (deltaY, {x, y}, extra = {}) => svg().dispatchEvent(new WheelEvent("wheel", {bubbles: true, cancelable: true, clientX: x, clientY: y, deltaY, ...extra}));
        const key = (node, key, extra = {}) => node.dispatchEvent(new KeyboardEvent("keydown", {key, bubbles: true, cancelable: true, ...extra}));
        const path = () => find(".lines path");
        const clip = () => find("clipPath rect");
        const barNodes = () => all(".bars rect");
        await until(() => path() && all(".chart-navigator").length === 2, "Time viewport fixture did not render");
        const firstClip = clip(), right = attr(firstClip, "x") + attr(firstClip, "width");
        const secondClip = all("clipPath rect")[1];
        check(attr(firstClip, "x") === attr(secondClip, "x") && attr(firstClip, "width") === attr(secondClip, "width"), "Shared viewport did not align plots");
        check(all(".series").every(group => group.getAttribute("clip-path")) && !find(".reference-line") && !find(".annotation"),
            "Viewport clipping was bypassed by clip=false or offscreen annotations");
        check(near(attr(find(".reference-area rect"), "x"), attr(firstClip, "x")), "Reference range was not intersected");
        const coords = [...path().getAttribute("d").matchAll(/[ML]([^, ]+),/g)].map(match => Number(match[1]));
        check(near(coords[0], attr(firstClip, "x")) && near(coords.at(-1), right), "Continuous line did not reach both viewport edges");
        const ticks = [...all(".shared-axis line")].slice(1).map(node => attr(node, "x1"));
        check(ticks.length === 7 && all(".grid").every(group => [...group.querySelectorAll("line")].every((line, i) => attr(line, "x1") === ticks[i])),
            "Grid and axis ticks diverged in a shared viewport");
        const staticNodes = [path(), firstClip, find(".shared-axis"), find(".navigator-track")];
        pointer("pointermove", point(attr(firstClip, "x") + attr(firstClip, "width") / 6, attr(firstClip, "y") + 12));
        await until(() => all(".crosshair").length === 2, "Hover did not synchronize the shared viewport");
        check(staticNodes.every((node, i) => node === [path(), clip(), find(".shared-axis"), find(".navigator-track")][i]),
            "Hover rebuilt viewport geometry");
        selection.value = [{plot: "bars", series: "bars", table: "marks", rowIndex: 2}];
        check(selection.value[0]?.rowIndex === 2 && find(".selection-indicator"), "The initial visible selection was rejected");
        viewport.value = [600, 800];
        await until(() => !find(".selection-indicator"), "Off-viewport selection indicator stayed visible");
        check(selection.value[0]?.rowIndex === 2 && !changes.length && !selectionChanges.length, "Programmatic zoom discarded selection or emitted user events");
        viewport.reset();
        await until(() => find(".selection-indicator") && !find('.plot[data-name="bars"] .series').getAttribute("clip-path"), "Reset did not restore selection and ordinary clipping");
        check(viewport.value === null && timeline.min === 0 && timeline.max === 1000 && JSON.stringify(data) === source, "Viewport mutated scale or source");
        viewport.value = [200, 800];
        await until(() => Boolean(find('.plot[data-name="bars"] .series').getAttribute("clip-path")), "Programmatic viewport did not restore clipping");
        const box = clip(), mouse = point(attr(box, "x") + attr(box, "width") * 0.25, attr(box, "y") + attr(box, "height") / 2);
        check(wheel(-80, mouse, {ctrlKey: true}) && wheel(-80, mouse, {metaKey: true}), "Browser modifier zoom was intercepted");
        check(!wheel(-80, mouse) && !wheel(-80, mouse), "Wheel zoom did not consume configured navigation");
        await until(() => changes.length === 1 && viewport.value[0] > 200 && viewport.value[1] < 800, "Wheel zoom did not coalesce");
        check(changes[0] === bubbled[0] && changes[0].plot === null && changes[0].scale === "time" && changes[0].domain.join() === "0,1000",
            "Viewport event did not bubble once with canonical details");
        check(Math.abs((350 - viewport.value[0]) / (viewport.value[1] - viewport.value[0]) - .25) < .004, "Wheel failed to preserve the anchor");
        changes[0].value[0] = -1;
        check(viewport.value[0] > 200, "Viewport event exposed mutable state");
        const beforeRadius = all(".bubble circle").find(circle => Number(circle.getAttribute("r")) === 8);
        check(beforeRadius, "Bubble sizes were renormalized after narrowing the viewport");

        // A plot drag uses one frozen window and cannot activate a point on release.
        await pause();
        const before = [...viewport.value], hit = clip(), center = point(attr(hit, "x") + attr(hit, "width") / 2, attr(hit, "y") + 12);
        pointer("pointerdown", center);
        pointer("pointermove", {...center, x: center.x + 2});
        await pause();
        check(viewport.value.join() === before.join(), `Pan started before the movement threshold (${before} → ${viewport.value}, ${changes.length} events)`);
        const move = {...center, x: center.x + 40};
        pointer("pointermove", move);
        pointer("pointerup", move);
        pointer("click", move);
        await until(() => viewport.value[0] < before[0], "Pan did not translate left");
        check(viewport.value[1] - viewport.value[0] === before[1] - before[0] && !clicked.length, "Pan changed span or activated a point");
        await pause();
        const kept = viewport.value.join();
        pointer("pointerdown", center);
        pointer("pointermove", {...center, x: center.x + 27});
        pointer("pointercancel", center);
        await pause();
        check(viewport.value.join() === kept, "Cancelled pan committed pending work");
        pointer("pointerdown", center);
        pointer("pointermove", {...center, x: center.x + 31});
        pointer("lostpointercapture", center);
        await pause();
        check(viewport.value.join() === kept, "Capture loss committed pending work");
        pointer("pointerdown", center);
        pointer("pointermove", {...center, x: center.x + 31});
        key(svg(), "Escape");
        await pause();
        check(viewport.value.join() === kept, "Escape committed pending navigation");
        const handle = () => find('.chart-navigator[data-position="bottom"] [role=slider]'), firstHandle = handle();
        firstHandle.focus();
        key(firstHandle, "Home");
        await until(() => viewport.value[0] === 0 && handle() !== firstHandle, "Navigator Home did not move its lower bound");
        check(chart.shadowRoot.activeElement === handle() && handle().getAttribute("aria-valuenow") === "0", "Navigator focus or ARIA value was lost");
        const upper = all('.chart-navigator[data-position="bottom"] [role=slider]')[1];
        const thumb = upper.querySelector("rect"), touch = point(attr(thumb, "x") + attr(thumb, "width") / 2, attr(thumb, "y") + 3);
        const end = viewport.value[1];
        pointer("pointerdown", touch, thumb, "touch");
        pointer("pointermove", {...touch, x: touch.x + 26}, svg(), "touch");
        pointer("pointerup", {...touch, x: touch.x + 26}, svg(), "touch");
        await until(() => viewport.value[1] > end, "Touch handle drag did not resize the viewport");
        await pause();
        const track = find('.chart-navigator[data-position="bottom"] .navigator-track'), trackWidth = attr(track, "width");
        const far = point(attr(track, "x") + trackWidth * .95, attr(track, "y") + attr(track, "height") / 2);
        const trackSpan = viewport.value[1] - viewport.value[0];
        pointer("pointerdown", far, track);
        pointer("pointerup", far);
        await until(() => viewport.value[1] === 1000, "Track activation did not recenter the window and clamp at the edge");
        check(viewport.value[1] - viewport.value[0] === trackSpan, "Track activation changed span");
        await pause();
        const selected = find('.chart-navigator[data-position="bottom"] .navigator-selection');
        const middle = point(attr(selected, "x") + attr(selected, "width") / 2, attr(selected, "y") + attr(selected, "height") / 2);
        pointer("pointerdown", middle, selected);
        pointer("pointermove", {...middle, x: middle.x - 26});
        pointer("pointerup", {...middle, x: middle.x - 26});
        await until(() => viewport.value[1] < 1000, "Dragging the navigator range did not pan");
        check(viewport.value[1] - viewport.value[0] === trackSpan, "Dragging the navigator range changed span");
        const span = [...viewport.value];
        viewport.enabled = false;
        await until(() => handle().getAttribute("aria-disabled") === "true", "Disabled navigator stayed enabled");
        check(wheel(-80, mouse) && viewport.value.join() === span.join(), "Disabled viewport consumed input");
        viewport.value = [300, 800];
        await until(() => handle().getAttribute("aria-valuenow") === "300", "Disabled viewport rejected a programmatic range");
        nav.visible = false;
        await until(() => all(".chart-navigator").length === 1, "Hidden navigator retained a layout strip");
        const duplicate = add(plots[1], "x-chart-viewport", {scale: "time", dimension: "x"});
        await until(() => /Duplicate viewport/.test(find("[role=status]").textContent), "Shared viewport accepted multiple owners");
        duplicate.remove();
        await until(() => Boolean(path()), "Removing the duplicate did not restore the chart");
        check(!selectionChanges.length && barNodes().length > 0, "Navigation produced a user selection change");
        chart.remove();
    }

    // Keep an ordinal Y viewport shared across horizontal plots with independent local X viewports.
    {
        const chart = add(document.body, "x-chart", {class: "sized", layout: "horizontal"});
        const find = selector => chart.shadowRoot.querySelector(selector);
        const all = selector => [...chart.shadowRoot.querySelectorAll(selector)];
        chart.value = {tables: [{name: "marks", rows: ["A", "B", "C", "D"].map((category, i) => ({category, value: 4 + 2 * i}))}]};
        const categories = add(chart, "x-chart-scale", {name: "categories", type: "band", domain: '["A","B","C","D"]', reverse: ""});
        add(chart, "x-chart-axis", {scale: "categories", position: "left"});
        const shared = add(chart, "x-chart-viewport", {scale: "categories", dimension: "y", value: '["B","C"]', "min-span": "2"});
        add(chart, "x-chart-navigator", {scale: "categories", dimension: "y", position: "left"});
        const local = [];
        for (const [i, name] of ["first", "second"].entries()) {
            const plot = add(chart, "x-chart-plot", {name});
            add(plot, "x-chart-scale", {name: "value", min: "0", max: "16"});
            local.push(add(plot, "x-chart-viewport", {scale: "value", dimension: "x", value: i ? "[5,15]" : "[0,10]"}));
            const fields = {"scale-x": "value", "scale-y": "categories", "field-x": "value", "field-y": "category"};
            add(plot, "x-chart-serie-bars", {...fields, orientation: "horizontal"});
            add(plot, "x-chart-serie-scatter", fields);
        }
        await until(() => all(".bars rect").length === 4 && all(".scatter circle").length === 4, "Categorical viewport did not limit both plots");
        const [first, second] = all("clipPath rect");
        check(attr(first, "y") === attr(second, "y") && attr(first, "height") === attr(second, "height"), "Shared Y bounds lost alignment");
        const [a, b, c, d] = all(".scatter circle");
        check(attr(a, "cy") === attr(c, "cy") && attr(b, "cy") === attr(d, "cy")
            && attr(a, "cx") - attr(first, "x") > attr(c, "cx") - attr(second, "x"), "Local X viewport identities or reversed Y projections were lost");
        const svg = find("svg"), matrix = svg.getScreenCTM();
        const send = (type, fractionX, fractionY) => {
            const p = new DOMPoint(attr(first, "x") + attr(first, "width") * fractionX,
                attr(first, "y") + attr(first, "height") * fractionY).matrixTransform(matrix);
            svg.dispatchEvent(new PointerEvent(type, {clientX: p.x, clientY: p.y, bubbles: true, pointerId: 9, pointerType: "mouse", isPrimary: true}));
        };
        const updated = [];
        chart.addEventListener("viewportchange", event => updated.push(event.detail.dimension));
        send("pointerdown", .5, .6);
        send("pointermove", .3, .25);
        send("pointerup", .3, .25);
        await until(() => shared.value[0] === "C" && local[0].value[0] > 0, "Diagonal pan did not update both applicable dimensions");
        check(updated.sort().join() === "x,y" && local[1].value.join() === "5,15", "Diagonal pan touched an unrelated scale or duplicated events");
        shared.value = ["B", "C"];
        local[0].value = [0, 10];
        await until(() => find('[role=slider][aria-valuetext="B"]'), "Programmatic shared Y reset did not redraw");
        const range = find('.navigator-control[role="group"]');
        range.focus();
        range.dispatchEvent(new KeyboardEvent("keydown", {key: "ArrowUp", bubbles: true, cancelable: true}));
        await until(() => shared.value[0] === "A", "Reversed vertical categorical keyboard pan used the wrong direction");
        check(JSON.stringify(local.map(part => part.value)) === "[[0,10],[5,15]]", "Navigating shared Y changed a local X viewport");
        categories.domain = ["B", "C", "D"];
        await until(() => shared.value.join() === "B,C", "Removed categories did not reconcile to the minimum span");
        shared.remove();
        await until(() => /needs a viewport/.test(find("[role=status]").textContent), "Orphan navigator did not report its missing owner");
        chart.querySelector("x-chart-navigator").remove();
        await until(() => all(".scatter circle").length === 6, "Removing a viewport did not restore the full category domain");
        chart.remove();
    }

    // Compare scale-only observations through all Cartesian geometries, including clipped stack segments.
    {
        const chart = add(document.body, "x-chart", {class: "sized"});
        const find = selector => chart.shadowRoot.querySelector(selector);
        const all = selector => [...chart.shadowRoot.querySelectorAll(selector)];
        chart.value = {tables: [{name: "marks", rows: [{date: 100, y: 30, size: 3}, {date: 500, y: 35, size: 4}, {date: 900, y: 40, size: 5}]}]};
        add(chart, "x-chart-scale", {name: "date", type: "time", min: "0", max: "1000", reverse: ""});
        add(chart, "x-chart-scale", {name: "amount", min: "0", max: "10", reverse: ""});
        const fields = {"scale-x": "date", "scale-y": "amount", "field-x": "date", "field-y": "y"};
        add(chart, "x-chart-serie-bars", {...fields, label: "Base", stack: "bars"});
        add(chart, "x-chart-serie-bars", {...fields, label: "Clipped bar", stack: "bars"});
        for (const [type, label] of [["lines", "Clipped line"], ["area", "Clipped area"], ["scatter", "Clipped scatter"], ["bubble", "Clipped bubble"]]) {
            add(chart, "x-chart-serie-" + type, {...fields, label, ...(type === "bubble" && {"field-size": "size"})});
        }
        add(chart, "x-chart-viewport", {scale: "date", dimension: "x", value: "[200,800]"});
        add(chart, "x-chart-tooltip", {scale: "date", mode: "scale"});
        const selection = add(chart, "x-chart-selection");
        await until(() => all(".bars").length === 2, "Clipped tooltip fixture did not render");
        const clip = find("clipPath rect"), svg = find("svg");
        const p = new DOMPoint(attr(clip, "x") + attr(clip, "width") / 2, attr(clip, "y") + 20).matrixTransform(svg.getScreenCTM());
        svg.dispatchEvent(new PointerEvent("pointermove", {pointerType: "mouse", isPrimary: true, clientX: p.x, clientY: p.y}));
        const tooltip = () => find(".chart-tooltip")?.textContent ?? "";
        await until(() => ["bar", "line", "area", "scatter", "bubble"].every(type => tooltip().includes("Clipped " + type)),
            "Clipped Cartesian observations were reported inconsistently");
        check(!find(".observation-focus") && selection.value.length === 0 && !/NaN|Infinity/.test(svg.innerHTML), "Clipped observations acquired invalid interaction geometry");
        chart.remove();
    }

    // Verify a reversed stacked zero at its rendered boundary with and without a visible marker.
    {
        const chart = add(document.body, "x-chart", {class: "sized"});
        const find = selector => chart.shadowRoot.querySelector(selector);
        const rows = [0, 1, 2].map((x, i) => ({x, a: 10, b: -5, c: i === 1 ? 0 : -2}));
        chart.value = {tables: [{name: "signed", rows}]};
        add(chart, "x-chart-scale", {name: "x", reverse: ""});
        add(chart, "x-chart-scale", {name: "y", reverse: "", min: "-10", max: "15"});
        const fields = {"scale-x": "x", "scale-y": "y", "field-x": "x", stack: "signed"};
        for (const field of ["a", "b"]) add(chart, "x-chart-serie-area", {...fields, "field-y": field});
        const zeroes = add(chart, "x-chart-serie-area", {...fields, "field-y": "c", label: "Signed zeros", markers: ""});
        add(chart, "x-chart-tooltip");
        const selection = add(chart, "x-chart-selection");
        const area = () => find('.areas[aria-label="Signed zeros"]');
        await until(() => area()?.querySelectorAll("circle").length === 3, "Signed zero fixture did not render");
        const marker = area().querySelectorAll("circle")[1], x = attr(marker, "cx"), y = attr(marker, "cy"), clip = find("clipPath rect");
        check(near(y, attr(clip, "y") + attr(clip, "height") / 5)
            && area().querySelector(".area-line").getAttribute("d").includes(`${x},${y}`), "Zero marker did not share the rendered negative boundary");
        zeroes.markers = false;
        await until(() => !area()?.querySelector("circle"), "Markerless area did not redraw");
        const svg = find("svg"), p = new DOMPoint(x, y).matrixTransform(svg.getScreenCTM());
        svg.dispatchEvent(new MouseEvent("click", {bubbles: true, clientX: p.x, clientY: p.y}));
        check(selection.value[0]?.values.y === 0 && near(attr(find(".selection-indicator circle"), "cy"), y), "Markerless zero hit used the wrong signed boundary");
        chart.remove();
    }
    // Keep local and shared requests intact while the corresponding automatic domains are unavailable.
    {
        const chart = add(document.body, "x-chart", {class: "sized"});
        const find = selector => chart.shadowRoot.querySelector(selector);
        const all = selector => [...chart.shadowRoot.querySelectorAll(selector)];
        const dataset = (end, endB = end) => ({tables: [
            {name: "a", rows: [{x: 0, y: 1}, {x: end, y: 10}]},
            {name: "b", rows: [{x: 0, y: 1}, {x: endB, y: 10}]}
        ]});
        chart.value = dataset(100);
        add(chart, "x-chart-scale", {name: "shared"});
        add(chart, "x-chart-axis", {scale: "shared", position: "bottom"});
        add(chart, "x-chart-navigator", {scale: "shared", dimension: "x"});
        const a = add(chart, "x-chart-plot", {name: "a", table: "a"}), b = add(chart, "x-chart-plot", {name: "b", table: "b"});
        add(a, "x-chart-scale", {name: "local"});
        add(b, "x-chart-scale", {name: "local", type: "logarithmic", min: "1", max: "100"});
        const local = add(a, "x-chart-viewport", {scale: "local", dimension: "x", value: "[20,40]", pan: "false"});
        const shared = add(a, "x-chart-viewport", {scale: "shared", dimension: "x", value: "[20,40]", wheel: ""});
        const explicit = add(b, "x-chart-viewport", {scale: "local", dimension: "y", pan: "false"});
        add(a, "x-chart-scale", {name: "y"});
        add(a, "x-chart-serie-lines", {"scale-x": "shared", "scale-y": "y", "field-x": "x", "field-y": "y"});
        add(b, "x-chart-serie-lines", {"scale-x": "shared", "scale-y": "local", "field-x": "x", "field-y": "y"});
        add(a, "x-chart-serie-lines", {"scale-x": "local", "scale-y": "y", "field-x": "x", "field-y": "y"});
        const events = [];
        chart.addEventListener("viewportchange", event => events.push(event.detail));
        await until(() => all(".plot").length === 2, "Hidden viewport fixture did not render");
        a.visible = false;
        await until(() => all(".plot").length === 1, "Local owner did not hide");
        check(local.value.join() === "20,40" && shared.value.join() === "20,40", "Hiding the owner reset an accepted viewport");
        const clip = find("clipPath rect"), svg = find("svg");
        const pos = new DOMPoint(attr(clip, "x") + attr(clip, "width") / 2, attr(clip, "y") + 10).matrixTransform(svg.getScreenCTM());
        svg.dispatchEvent(new WheelEvent("wheel", {bubbles: true, cancelable: true, clientX: pos.x, clientY: pos.y, deltaY: -120}));
        await until(() => events.length === 1, "A shared viewport with a hidden owner could not navigate");
        const accepted = shared.value.join();
        b.visible = false;
        await until(() => !find(".plot") && !find(".navigator-control"), "A navigator stayed active against a fallback domain");
        check(shared.value.join() === accepted, "All plots hidden reset the shared viewport");
        local.value = [50, 70];
        explicit.value = [10, 10000];
        await until(() => explicit.value.join() === "1,100", "An explicit logarithmic domain did not reconcile while hidden");
        chart.src = "dataset:pending-hidden-phase6";
        await until(() => delayed.has("dataset:pending-hidden-phase6"), "Hidden data request did not start");
        delayed.get("dataset:pending-hidden-phase6").resolve(dataset(120, 110));
        await until(() => chart.value?.tables[0].rows[1].x === 120, "Hidden replacement DataSet was not loaded");
        check(local.value.join() === "50,70", "Hidden programmatic request was clamped against fallback data");
        a.visible = b.visible = true;
        await until(() => all(".plot").length === 2, "Restored plots did not render");
        check(local.value.join() === "50,70" && shared.value.join() === accepted && events.length === 1,
            "Restoring plots lost accepted requests or emitted an automatic navigation event");
        chart.remove();
    }

    // Zoom an unrestricted bar chart from its actual first center, twice before the redraw.
    for (const [type, vertical, reverse] of [["time", false, false], ["time", false, true], ["time", true, true], ["point", false, true]]) {
        const chart = add(document.body, "x-chart", {class: "sized"});
        const find = selector => chart.shadowRoot.querySelector(selector);
        const all = selector => [...chart.shadowRoot.querySelectorAll(selector)];
        const keys = type === "time" ? [0, 10, 35, 100] : ["a", "b", "c", "d", "e"];
        chart.value = data(keys.map((key, index) => ({key, value: index + 2})));
        add(chart, "x-chart-scale", {name: "key", type, ...(reverse && {reverse: ""})});
        add(chart, "x-chart-scale", {name: "amount"});
        const axes = vertical ? ["amount", "key", "value", "key"] : ["key", "amount", "key", "value"];
        add(chart, "x-chart-serie-bars", {"scale-x": axes[0], "scale-y": axes[1], "field-x": axes[2], "field-y": axes[3],
            orientation: vertical ? "horizontal" : "vertical"});
        const viewport = add(chart, "x-chart-viewport", {scale: "key", dimension: vertical ? "y" : "x", wheel: ""});
        const updates = [];
        chart.addEventListener("viewportchange", event => updates.push(event.detail));
        await until(() => all(".bars rect").length === keys.length, "Unrestricted bar zoom fixture did not render");
        const bar = find(".bars rect"), svg = find("svg");
        const first = new DOMPoint(center(bar), center(bar, true)).matrixTransform(svg.getScreenCTM());
        const wheel = modifiers => svg.dispatchEvent(new WheelEvent("wheel", {clientX: first.x, clientY: first.y,
            deltaY: -300 * Math.log(2), cancelable: true, ...modifiers}));
        check(wheel({ctrlKey: true}) && wheel({metaKey: true}) && updates.length === 0, "Browser zoom modifiers were intercepted");
        check(!wheel() && !wheel(), "Wheel events did not navigate or coalesce");
        await until(() => updates.length === 1, "Repeated wheel inputs did not coalesce to one event");
        check(viewport.value.join() === (type === "time" ? "0,25" : "a,b"), "Zoom displaced the anchored bar: " + viewport.value);
        chart.remove();
    }

    // Exercise source geometry, events, shared financial projection and overlay-only hover under strict CSP.
    {
        await Promise.all(["candlestick", "ohlc", "range-area", "boxplot", "histogram"].map(type => register("x-chart-serie-" + type)));
        const chart = add(document.body, "x-chart", {class: "scaled"});
        const find = selector => chart.shadowRoot.querySelector(selector);
        const all = selector => [...chart.shadowRoot.querySelectorAll(selector)];
        const prices = [
            {date: "2026-03-01", open: 100, close: 110, low: 90, high: 120, lower: 85, upper: 125},
            {date: "2026-03-02", open: 110, close: 95, low: 90, high: 130, lower: 90, upper: 130},
            {date: "2026-03-04", open: null, close: null, low: null, high: null, lower: null, upper: null},
            {date: "2026-03-06", open: 100, close: 100, low: 100, high: 100, lower: 100, upper: 100},
            {date: "2026-03-08", open: 105, close: 115, low: 102, high: 119, lower: 102, upper: 119}
        ];
        chart.value = {tables: [{name: "price", rows: prices, columns: Object.keys(prices[0]).map(name =>
            ({name, type: name === "date" ? "date" : "number", label: name === "open" ? unsafe : name}))},
            {name: "volume", rows: prices.map(({date}, i) => ({date, amount: i + 1}))}]};
        const dates = add(chart, "x-chart-scale", {name: "dates", type: "time", reverse: ""});
        add(chart, "x-chart-axis", {scale: "dates", position: "bottom"});
        const viewport = add(chart, "x-chart-viewport", {scale: "dates", dimension: "x", wheel: ""});
        add(chart, "x-chart-navigator", {scale: "dates", dimension: "x"});
        add(chart, "x-chart-crosshair", {scale: "dates", dimension: "x", snap: "observation"});
        const price = add(chart, "x-chart-plot", {name: "price", table: "price", weight: "2"});
        const volume = add(chart, "x-chart-plot", {name: "volume", table: "volume"});
        add(price, "x-chart-scale", {name: "money", type: "logarithmic", reverse: "", min: "80", max: "140"});
        const priceViewport = add(price, "x-chart-viewport", {scale: "money", dimension: "y", pan: "false"});
        add(volume, "x-chart-scale", {name: "amount"});
        const tooltip = add(chart, "x-chart-tooltip");
        const selection = add(chart, "x-chart-selection");
        add(chart, "x-chart-legend", {interactive: ""});
        const fields = {"scale-x": "dates", "scale-y": "money", "field-x": "date"};
        const financial = {...fields, "field-open": "open", "field-close": "close", "field-low": "low", "field-high": "high"};
        add(price, "x-chart-serie-range-area", {...fields, "field-low": "lower", "field-high": "upper", markers: ""});
        const candles = add(price, "x-chart-serie-candlestick", {...financial, name: "candle", label: "Candle", class: "bad-financial"});
        const ohlc = add(price, "x-chart-serie-ohlc", {...financial, name: "ohlc", visible: "false"});
        add(volume, "x-chart-serie-bars", {"scale-x": "dates", "scale-y": "amount", "field-x": "date", "field-y": "amount", label: "Volume"});
        await until(() => all(".candle-wick").length === 4, "Financial compound series did not render");
        const [clip] = all("clipPath rect");
        const priceY = value => attr(clip, "y") + attr(clip, "height") * Math.log(value / 80) / Math.log(140 / 80);
        const [first, second] = all(".candle-wick"), body = find("rect.candle-body"), x = attr(first, "x1"), svg = find("svg");
        check(near(attr(first, "y1"), priceY(90)) && near(attr(first, "y2"), priceY(120))
            && near(attr(body, "y"), priceY(100)) && near(attr(body, "height"), priceY(110) - priceY(100)), "Reversed logarithmic candle endpoints are wrong");
        check(first.classList.contains("financial-up") && second.classList.contains("financial-down") && attr(body, "fill-opacity") === 0
            && all("line.candle-body").length === 1 && getComputedStyle(first).stroke !== "none", "Financial direction or doji appearance is wrong");
        check(near(x, center(find(".bars rect"))) && near(x, attr(find(".range-areas circle"), "cx")), "Financial and volume projections are misaligned");
        check((find(".range-area-fill").getAttribute("d").match(/M/g) ?? []).length === 2, "A missing financial row did not break the range fill");
        const send = (type, x, y) => {
            const p = new DOMPoint(x, y).matrixTransform(svg.getScreenCTM());
            return type === "click" ? svg.dispatchEvent(new MouseEvent(type, {clientX: p.x, clientY: p.y, bubbles: true}))
                : svg.dispatchEvent(new PointerEvent(type, {clientX: p.x, clientY: p.y, pointerType: "mouse", isPrimary: true}));
        };
        const y = priceY(117);
        send("pointermove", x, y);
        await until(() => find(".chart-tooltip")?.textContent.includes("close: 110"), "Multi-field tooltip omitted prices");
        check(find(".candle-wick") === first && find("rect.candle-body") === body && !find("script,image"),
            "Hover replaced static graphics or parsed tooltip text as markup");
        const clicks = [];
        chart.addEventListener("pointclick", event => clicks.push(event.detail.observation));
        selection.value = [{plot: "price", series: "candle", table: "price", rowIndex: 0}];
        check(selection.value[0]?.normalizedValues.x === Date.parse("2026-03-01") && find(".selection-indicator rect"),
            "A programmatic candle selection did not resolve its source row");
        selection.value = [];
        send("click", x, y);
        check(clicks.length === 1 && clicks[0].series === "candle" && clicks[0].values.open === 100
            && clicks[0].values.y === undefined && clicks[0].coordinates === undefined
            && selection.value[0].rowIndex === 0 && find(".selection-indicator rect"), "A compound wick hit did not select its original candle");
        viewport.value = ["2026-03-04", "2026-03-08"];
        await until(() => all(".candle-wick").length === 2, "Viewport did not clip excluded candles");
        const zoomedBody = find("rect.candle-body"), plotWidth = attr(find("clipPath rect"), "width");
        check(near(attr(zoomedBody, "width"), plotWidth * 0.7 / 4 / 2), "A partially visible candle did not keep its mathematical width");
        check(selection.value[0]?.rowIndex === 0 && !find(".selection-indicator"), "Off-viewport candle selection was lost");
        viewport.reset();
        await until(() => find(".selection-indicator rect"), "Restored candle selection could not be outlined");
        tooltip.mode = "scale";
        tooltip.scale = "dates";
        await until(() => find(".chart-tooltip")?.textContent.includes("Volume"), "Shared-scale tooltip did not include both DataSet tables");
        candles.visible = false;
        ohlc.visible = true;
        await until(() => all(".ohlc-stem").length === 4, "OHLC marks did not render");
        const open = find(".ohlc-open"), close = find(".ohlc-close"), stem = find(".ohlc-stem");
        check(attr(open, "x1") < attr(stem, "x1") && attr(open, "x2") === attr(stem, "x1")
            && attr(close, "x1") === attr(stem, "x1") && attr(close, "x2") > attr(stem, "x1")
            && near(attr(open, "y1"), priceY(100)) && near(attr(close, "y1"), priceY(110)), "OHLC ticks lost their side or price under reversal");
        dates.reverse = false;
        await until(() => attr(find(".ohlc-stem"), "x1") < attr(all(".ohlc-stem")[1], "x1"), "Changing scale reversal did not redraw OHLC");
        priceViewport.value = [108, 116];
        await until(() => all(".ohlc-close").length === 2 && all(".ohlc-open").length === 1,
            "Clipped OHLC ticks were drawn at prices outside the visible domain");
        const firstClose = find(".ohlc-close");
        send("click", (attr(firstClose, "x1") + attr(firstClose, "x2")) / 2, attr(firstClose, "y1"));
        check(clicks.at(-1)?.series === "ohlc" && clicks.at(-1)?.values.close === 110,
            "An OHLC tick did not activate its original row");
        priceViewport.reset();
        await until(() => all(".ohlc-open").length === 4, "Price viewport did not reset");
        const rangeMarker = find(".range-areas circle");
        send("click", attr(rangeMarker, "cx"), attr(rangeMarker, "cy"));
        check(clicks.at(-1)?.values.low === 85 && clicks.at(-1)?.values.high === 125,
            "Range marker did not report both original boundaries");
        chart.remove();
    }

    // Validate numerical widths, zero-bin matching, source descriptors and statistical clipping.
    {
        const chart = add(document.body, "x-chart", {class: "sized"});
        const find = selector => chart.shadowRoot.querySelector(selector);
        const all = selector => [...chart.shadowRoot.querySelectorAll(selector)];
        chart.value = {tables: [{name: "bins", rows:
            [{from: 0, to: 10, value: 3}, {from: 10, to: 15, value: 6}, {from: 15, to: 20, value: 0}, {from: 25, to: 28, value: 1.5}]},
            {name: "boxes", rows: [{x: "a", low: 2, q1: 4, median: 7, q3: 8, high: 10}, {x: "b", low: 4, q1: 4, median: 4, q3: 4, high: 4}]}]};
        const hist = add(chart, "x-chart-plot", {table: "bins", name: "hist"});
        const box = add(chart, "x-chart-plot", {table: "boxes", name: "box"});
        for (const [parent, name, type] of [[hist, "interval", "linear"], [hist, "amount", "linear"], [box, "category", "band"], [box, "duration", "linear"]]) {
            add(parent, "x-chart-scale", {name, type, ...(name === "duration" && {min: "0", max: "12"})});
        }
        const viewport = add(hist, "x-chart-viewport", {scale: "interval", dimension: "x"});
        add(hist, "x-chart-viewport", {scale: "amount", dimension: "y", value: "[0,6]"});
        add(hist, "x-chart-serie-histogram", {name: "bins", label: "Bins", "scale-x": "interval", "scale-y": "amount",
            "field-from": "from", "field-to": "to", "field-value": "value"});
        add(box, "x-chart-serie-boxplot", {name: "summaries", "scale-x": "category", "scale-y": "duration", "field-x": "x",
            "field-low": "low", "field-q1": "q1", "field-median": "median", "field-q3": "q3", "field-high": "high"});
        const tip = add(hist, "x-chart-tooltip", {mode: "scale", scale: "interval"});
        add(box, "x-chart-tooltip");
        const selection = add(chart, "x-chart-selection", {mode: "multiple"});
        add(chart, "x-chart-legend", {interactive: ""});
        await until(() => all(".histogram-bin").length === 3 && all(".serie .boxplot-median").length === 2, "Statistical series did not render");
        const [a, b] = all(".histogram-bin"), [h, p] = all("clipPath rect");
        check(near(attr(a, "width"), attr(b, "width") * 2) && near(attr(a, "x") + attr(a, "width"), attr(b, "x")),
            "Adjacent unequal bins do not cover their actual interval widths");
        const median = find(".boxplot-median"), whisker = find(".boxplot-cap");
        check(near(attr(median, "y1"), attr(p, "y") + attr(p, "height") * 5 / 12)
            && near(attr(whisker, "y1"), attr(p, "y") + attr(p, "height") * 10 / 12)
            && all(".serie .boxplot-box").length === 1, "Boxplot summary or degenerate box geometry is wrong");
        const svg = find("svg");
        const input = (type, x, y) => {
            const q = new DOMPoint(x, y).matrixTransform(svg.getScreenCTM());
            const args = {clientX: q.x, clientY: q.y, pointerType: "mouse", isPrimary: true, bubbles: true};
            svg.dispatchEvent(type === "click" ? new MouseEvent(type, args) : new PointerEvent(type, args));
        };
        const zeroX = attr(a, "x") + attr(a, "width") * 1.75;
        input("pointermove", zeroX, attr(h, "y") + 10);
        await until(() => find(".chart-tooltip")?.textContent.includes("value: 0"), "Zero-frequency bin did not match its interval midpoint");
        tip.mode = "point";
        selection.value = [{plot: "hist", series: "bins", table: "bins", rowIndex: 1}, {plot: "box", series: "summaries", table: "boxes", rowIndex: 1}];
        check(selection.value[0]?.values.value === 6 && selection.value[1]?.values.median === 4 && all(".selection-indicator").length === 2,
            "Programmatic statistical selection did not resolve bins and degenerate summaries");
        selection.value = [];
        input("click", center(a), center(a, true));
        input("click", (attr(median, "x1") + attr(median, "x2")) / 2, attr(median, "y1"));
        check(selection.value[0]?.values.from === 0 && selection.value[0]?.values.to === 10 && selection.value[0]?.values.x === undefined
            && selection.value[1]?.values.median === 7 && !("y" in selection.value[1].values), "Selection exposed synthetic source values");
        viewport.value = [8, 14];
        await until(() => all(".histogram-bin").length === 2, "Viewport did not clip bins to overlapping intervals");
        check(near(attr(find(".histogram-bin"), "width"), attr(find("clipPath rect"), "width") / 3)
            && selection.value[0]?.values.to === 10 && !/Infinity|NaN/.test(svg.innerHTML), "A clipped histogram changed its interval or width");
        chart.remove();
    }

    // Keep source-order turns and repeated positions out of self-crossing range fill contours.
    {
        const chart = add(document.body, "x-chart", {class: "sized"});
        const find = selector => chart.shadowRoot.querySelector(selector);
        const all = selector => [...chart.shadowRoot.querySelectorAll(selector)];
        chart.value = data([
            {key: "a", low: 2, high: 6}, {key: "b", low: 2, high: 6}, {key: "b", low: 3, high: 7},
            {key: "c", low: 3, high: 7}, {key: "b", low: 1, high: 4}, {key: "d", low: null, high: null},
            {key: "e", low: 5, high: 5}
        ]);
        add(chart, "x-chart-scale", {name: "category", type: "band", domain: '["a","b","c","d","e"]', reverse: ""});
        add(chart, "x-chart-scale", {name: "amount"});
        add(chart, "x-chart-serie-range-area", {"scale-x": "category", "scale-y": "amount", "field-x": "key",
            "field-low": "low", "field-high": "high", markers: ""});
        const viewport = add(chart, "x-chart-viewport", {scale: "category", dimension: "x"});
        add(chart, "x-chart-tooltip");
        const fill = () => find(".range-area-fill")?.getAttribute("d").match(/M/g).length;
        await until(() => all(".range-areas circle").length === 11, "Range markers did not preserve repeated and isolated rows");
        check(fill() === 3 && all(".range-area-line").length === 1, "Range turns produced a misleading contour or broke a boundary");
        viewport.value = ["b", "c"];
        await until(() => all(".range-areas circle").length === 8, "The categorical viewport did not filter the range markers");
        check(fill() === 2, "Filtering the range changed its source order");
        chart.remove();
    }
    // Keep unrestricted geometry intact while restricting interaction and viewport drawing to the plot.
    {
        const chart = add(document.body, "x-chart", {class: "sized"});
        const root = chart.shadowRoot, find = selector => root.querySelector(selector);
        chart.value = data([{from: -2, to: 2, value: 5}, {from: 6, to: 8, value: 7}]);
        const plot = add(chart, "x-chart-plot", {clip: "false"});
        add(plot, "x-chart-scale", {name: "x", min: "0", max: "10"});
        add(plot, "x-chart-scale", {name: "y", min: "0", max: "10"});
        add(plot, "x-chart-serie-histogram", {"scale-x": "x", "scale-y": "y", "field-from": "from", "field-to": "to", "field-value": "value"});
        const viewport = add(plot, "x-chart-viewport", {scale: "x", dimension: "x"});
        add(plot, "x-chart-tooltip");
        await until(() => find(".histogram-bin"), "Unrestricted histogram did not render");
        const bounds = find("clipPath rect");
        check(near(attr(find(".histogram-bin"), "x"), attr(bounds, "x") - attr(bounds, "width") * .2)
            && near(attr(find(".histogram-bin"), "width"), attr(bounds, "width") * .4) && !find(".series").hasAttribute("clip-path"),
            "clip=false changed the authored numerical interval");
        plot.clip = true;
        await until(() => find(".series")?.hasAttribute("clip-path"), "Ordinary clipping did not apply the chart clip");
        check(attr(find(".histogram-bin"), "x") < 0, "Ordinary clip discarded original coordinates");
        plot.clip = false;
        viewport.value = [1, 6];
        await until(() => find(".series")?.hasAttribute("clip-path") && root.querySelectorAll(".histogram-bin").length === 1,
            "Restricted viewport did not enforce clipping");
        check(near(attr(find(".histogram-bin"), "width"), attr(find("clipPath rect"), "width") / 5), "Restricted interval projected the wrong width");
        chart.remove();
    }

    // Invisible ranges still match scales without acquiring point, keyboard or selection geometry.
    {
        const chart = add(document.body, "x-chart", {class: "sized"});
        const root = chart.shadowRoot, find = selector => root.querySelector(selector);
        chart.value = data([{x: 1, high: 6, low: 2}, {x: 2, high: null, low: null}, {x: 3, high: 4, low: 4}, {x: 4, high: 4, low: 4}]);
        add(chart, "x-chart-scale", {name: "x", min: "0", max: "5"});
        add(chart, "x-chart-scale", {name: "y", min: "0", max: "8"});
        const range = add(chart, "x-chart-serie-range-area", {line: "false", "scale-x": "x", "scale-y": "y", "field-x": "x",
            "field-low": "low", "field-high": "high"});
        const tip = add(chart, "x-chart-tooltip", {mode: "scale", scale: "x"});
        add(chart, "x-chart-selection");
        let clicks = 0, hovers = 0;
        chart.addEventListener("pointclick", () => clicks++);
        chart.addEventListener("pointhover", event => hovers += Number(event.detail.observation != null));
        await until(() => find(".range-areas"), "Invisible range fixture did not render");
        const action = (type, fractionX, fractionY) => {
            const svg = find("svg"), bounds = find("clipPath rect");
            const at = new DOMPoint(attr(bounds, "x") + attr(bounds, "width") * fractionX, attr(bounds, "y") + attr(bounds, "height") * fractionY);
            const {x, y} = at.matrixTransform(svg.getScreenCTM());
            const args = {clientX: x, clientY: y, pointerType: "mouse", isPrimary: true};
            svg.dispatchEvent(type === "click" ? new MouseEvent(type, args) : new PointerEvent(type, args));
        };
        action("pointermove", .2, .5);
        await until(() => find(".chart-tooltip")?.textContent.includes("high: 6"), "Invisible source row could not match its scale coordinate");
        action("click", .2, .5);
        action("click", .6, .5);
        check(clicks === 0 && hovers === 0 && !find(".selection-indicator, .observation-focus, .range-areas path"),
            "Invisible ranges acquired graphical targets");
        range.markers = true;
        tip.mode = "point";
        await until(() => root.querySelectorAll(".range-areas circle").length === 4, "Explicit markers did not render");
        action("click", .2, .5);
        check(clicks === 0, "Marker-only range created an invisible connecting hit");
        action("click", .2, .25);
        check(clicks === 1 && find(".selection-indicator circle"), "Visible isolated marker could not be selected");
        chart.remove();
    }

    // Keep original candle, OHLC, box and range geometry under explicit reversed scales.
    {
        const chart = add(document.body, "x-chart", {class: "sized"});
        const root = chart.shadowRoot, find = selector => root.querySelector(selector);
        chart.value = data([0, 5].map(x => ({x, low: -2, high: 14, open: 2, close: 12, q1: 1, median: 7, q3: 12})));
        const plot = add(chart, "x-chart-plot", {clip: "false"});
        add(plot, "x-chart-scale", {name: "x", min: "0", max: "10", type: "time", reverse: ""});
        add(plot, "x-chart-scale", {name: "y", min: "0", max: "10", reverse: ""});
        const pair = {"scale-x": "x", "scale-y": "y", "field-x": "x", "field-low": "low", "field-high": "high"};
        add(plot, "x-chart-serie-range-area", pair);
        add(plot, "x-chart-serie-candlestick", {...pair, "field-open": "open", "field-close": "close"});
        add(plot, "x-chart-serie-ohlc", {...pair, "field-open": "open", "field-close": "close"});
        add(plot, "x-chart-serie-boxplot", {...pair, "field-q1": "q1", "field-median": "median", "field-q3": "q3"});
        add(plot, "x-chart-tooltip");
        const viewport = add(plot, "x-chart-viewport", {scale: "x", dimension: "x"});
        await until(() => find(".boxplot-box") && find(".range-area-fill"), "Unrestricted interval marks did not render");
        const rect = find("clipPath rect"), right = attr(rect, "x") + attr(rect, "width"), bottom = attr(rect, "y") + attr(rect, "height");
        check(attr(find(".candle-wick"), "y1") < attr(rect, "y") && attr(find(".ohlc-close"), "x2") > right
            && attr(find(".boxplot-box"), "y") + attr(find(".boxplot-box"), "height") > bottom
            && find(".range-area-fill").getAttribute("d").includes(String(attr(find(".candle-wick"), "y2"))),
            "An unrestricted position mark or range was clipped before rendering");
        viewport.value = [0, 8];
        await until(() => find(".series")?.hasAttribute("clip-path"), "Restricted financial viewport did not use a clip");
        check(attr(find(".candle-wick"), "y1") === attr(find("clipPath rect"), "y")
            && attr(find(".ohlc-open"), "x2") <= right && !/Infinity|NaN/.test(find("svg").innerHTML), "Restricted marks overflowed the finite plot");
        chart.remove();
    }

    // Exercise shared polar scales, per-plot frames, coordinate clipping, SVG identity and public descriptors.
    {
        await Promise.all(["serie-radar", "serie-polar-bars", "serie-polar-scatter", "serie-gauge", "serie-heatmap",
            "polar-axis", "polar-grid", "color-legend"].map(type => register("x-chart-" + type)));
        const chart = add(document.body, "x-chart", {class: "scaled", layout: "horizontal"});
        const root = chart.shadowRoot, find = selector => root.querySelector(selector), all = selector => [...root.querySelectorAll(selector)];
        chart.value = data([{az: "N", level: 8}, {az: "E", level: 6}, {az: "S", level: 4}, {az: "W", level: 0}]);
        add(chart, "x-chart-scale", {name: "az", type: "band", padding: "0", domain: '["N","E","S","W"]'});
        add(chart, "x-chart-scale", {name: "level", min: "0", max: "10"});
        const full = add(chart, "x-chart-plot", {name: "full", coordinate: "polar"});
        const partial = add(chart, "x-chart-plot", {name: "partial", coordinate: "polar", "sweep-angle": "180", clockwise: "false"});
        add(chart, "x-chart-polar-axis", {scale: "az", dimension: "angle"});
        add(full, "x-chart-polar-axis", {scale: "level", dimension: "radius", "tick-interval": "5"});
        const grid = add(full, "x-chart-polar-grid", {scale: "level", dimension: "radius", shape: "polygon", "angle-scale": "az"});
        add(partial, "x-chart-polar-grid", {scale: "az", dimension: "angle"});
        add(partial, "x-chart-reference-area", {scale: "az", dimension: "angle", from: "N", to: "E"});
        add(full, "x-chart-reference-line", {scale: "level", dimension: "radius", value: "5"});
        const fields = {"scale-angle": "az", "scale-radius": "level", "field-angle": "az", "field-radius": "level"};
        add(full, "x-chart-serie-polar-bars", {...fields, name: "bars"});
        add(full, "x-chart-serie-radar", {...fields, name: "radar", markers: ""});
        add(partial, "x-chart-serie-polar-scatter", {...fields, name: "scatter"});
        add(chart, "x-chart-tooltip", {mode: "scale", scale: "az", dimension: "angle"});
        add(chart, "x-chart-crosshair", {scale: "az", dimension: "angle"});
        add(chart, "x-chart-crosshair", {scale: "level", dimension: "radius", snap: "none"});
        const selection = add(chart, "x-chart-selection");
        await until(() => all(".polar-scatter circle").length === 4 && find(".radar-fill"), "Polar composition failed");
        check(all(".polar-axis[data-dimension=angle]").length === 2 && all(".polar-grid polygon").length === 2
            && all("clipPath circle").length === 1 && all("clipPath path").length === 1 && all(".polar-bar").length === 3,
            "Polar axis, tick inheritance, clip or nonzero sectors are wrong");
        const [dot] = all(".polar-scatter circle"), svg = find("svg"), circle = find("clipPath circle"), radar = find(".radar-fill");
        const [n] = all(".radar circle");
        check(near(Math.hypot(attr(n, "cx") - attr(circle, "cx"), attr(n, "cy") - attr(circle, "cy")), .8 * attr(circle, "r")),
            "Radar radius did not follow the mathematical scale");
        let click;
        chart.addEventListener("pointclick", event => click = event.detail.observation);
        const point = new DOMPoint(attr(dot, "cx"), attr(dot, "cy")).matrixTransform(svg.getScreenCTM());
        svg.dispatchEvent(new PointerEvent("pointermove", {clientX: point.x, clientY: point.y, pointerType: "mouse", isPrimary: true}));
        await until(() => all(".crosshair").length === 4 && find(".chart-tooltip")?.textContent.includes("level"),
            "Polar crosshairs or scale tooltips did not synchronize");
        svg.dispatchEvent(new MouseEvent("click", {clientX: point.x, clientY: point.y}));
        check(click?.series === "scatter" && click.values.angle === "N" && click.values.radius === 8 && !("x" in click.values)
            && selection.value[0]?.rowIndex === 0 && find(".radar-fill") === radar && find(".polar-scatter circle") === dot,
            "Polar interaction changed source values, failed selection or rebuilt SVG");
        const sharedOne = add(chart, "x-chart-polar-axis", {scale: "level", dimension: "radius", "tick-interval": "3"});
        const sharedTwo = add(chart, "x-chart-polar-axis", {scale: "level", dimension: "radius", "tick-interval": "2"});
        const compatible = add(full, "x-chart-polar-axis", {scale: "level", dimension: "radius", "tick-interval": "5"});
        await until(() => all(".polar-axis[data-dimension=radius]").length >= 4 && all(".polar-grid polygon").length === 2,
            "Compatible local axes did not win over conflicting shared axes");
        compatible.tickInterval = 4;
        await until(() => /Polar grid.*incompatible tick settings/.test(find("[role=status]").textContent), "A polar grid accepted incompatible local axes");
        compatible.remove();
        full.querySelector("x-chart-polar-axis").visible = false;
        await until(() => /Polar grid.*incompatible tick settings/.test(find("[role=status]").textContent), "A polar grid accepted incompatible shared axes");
        sharedTwo.tickInterval = 3;
        await until(() => all(".polar-grid polygon").length === 3, "Compatible shared axes were not inherited");
        sharedOne.tickInterval = 4;
        grid.tickInterval = 2;
        await until(() => all(".polar-grid polygon").length === 5, "Explicit polar grid interval did not override both scopes");
        full.sweepAngle = 180;
        await until(() => /full sweep/.test(find("[role=status]").textContent), "Partial polygonal grid was accepted");
        full.sweepAngle = 360;
        const wrong = add(chart, "x-chart-plot");
        add(wrong, "x-chart-scale", {name: "y"});
        add(wrong, "x-chart-serie-scatter", {"scale-x": "az", "scale-y": "y", "field-x": "az", "field-y": "level"});
        await until(() => /incompatible positional roles/.test(find("[role=status]").textContent), "A scale was accepted in incompatible coordinate systems");
        chart.remove();
    }

    // Reproduce the CSS-space angular miss in a real non-uniformly transformed SVG.
    {
        const chart = add(document.body, "x-chart", {class: "anisotropic"});
        chart.value = data([0, 60, 120, 270, 350].map(angle => ({angle, radius: 100})));
        const plot = add(chart, "x-chart-plot", {coordinate: "polar", "start-angle": "0"});
        add(plot, "x-chart-scale", {name: "angle", min: "0", max: "360"});
        add(plot, "x-chart-scale", {name: "radius", min: "0", max: "100"});
        add(plot, "x-chart-serie-polar-scatter", {class: "indexed-only", "scale-angle": "angle", "scale-radius": "radius",
            "field-angle": "angle", "field-radius": "radius"});
        add(plot, "x-chart-tooltip", {mode: "scale", scale: "angle", dimension: "angle"});
        const grid = add(plot, "x-chart-polar-grid", {scale: "angle", dimension: "angle", "tick-interval": "90"});
        const get = selector => chart.shadowRoot.querySelector(selector);
        await until(() => get(".polar-grid line"), "Angular regression fixture did not render");
        const svg = get("svg"), frame = get("clipPath circle");
        check(near(svg.getScreenCTM().d, .1) && !get(".polar-scatter circle"), "Expected anisotropic screen matrix and no direct graphical marks");
        const pointer = new DOMPoint(attr(frame, "cx"), attr(frame, "cy") + 50).matrixTransform(svg.getScreenCTM());
        svg.dispatchEvent(new PointerEvent("pointermove", {clientX: pointer.x, clientY: pointer.y, pointerType: "mouse", isPrimary: true}));
        await until(() => get(".chart-tooltip text")?.textContent === "270", "Non-uniform screen-space activation missed the source at 270°");
        grid.remove();
        chart.remove();
    }

    // Verify gauge geometry, heatmap ramps, color legend resolution and mixed coordinate allocation.
    {
        const chart = add(document.body, "x-chart", {class: "sized", layout: "horizontal"});
        const root = chart.shadowRoot, find = selector => root.querySelector(selector), all = selector => [...root.querySelectorAll(selector)];
        chart.value = {tables: [{name: "cells", rows: [{x: "A", y: 1, val: -10}, {x: "B", y: 1, val: 0}, {x: "C", y: 1, val: 10},
            {x: "A", y: 2, val: null}]}, {name: "reading", rows: [{v: 10}]}]};
        const flat = add(chart, "x-chart-plot", {name: "flat", weight: "2"});
        add(flat, "x-chart-scale", {name: "x", type: "band"});
        add(flat, "x-chart-scale", {name: "y", type: "band", reverse: ""});
        const heatmap = add(flat, "x-chart-serie-heatmap", {name: "values", class: "custom-heat", "scale-x": "x", "scale-y": "y", "field-x": "x",
            "field-y": "y", "field-value": "val"});
        const viewport = add(flat, "x-chart-viewport", {scale: "x", dimension: "x"});
        add(flat, "x-chart-color-legend", {series: "values", position: "bottom", "tick-count": "5"});
        const gaugePlot = add(chart, "x-chart-plot", {name: "meter", table: "reading", coordinate: "polar", "start-angle": "0", "sweep-angle": "180"});
        add(gaugePlot, "x-chart-scale", {name: "angle", type: "logarithmic", min: "1", max: "100"});
        const gauge = add(gaugePlot, "x-chart-serie-gauge", {name: "meter", "scale-angle": "angle", "field-value": "v"});
        add(chart, "x-chart-tooltip");
        add(chart, "x-chart-selection");
        await until(() => all(".heatmap-cell").length === 3 && find(".gauge-progress") && find(".color-swatch"), "Mixed gauge and heatmap failed");
        const [a, b, c] = all(".heatmap-cell"), swatches = all(".color-swatch"), needle = find(".gauge-needle");
        check(getComputedStyle(a).fill === getComputedStyle(swatches[0]).fill && getComputedStyle(c).fill === getComputedStyle(swatches.at(-1)).fill
            && getComputedStyle(b).fill === "rgb(128, 0, 128)"
            && near(attr(needle, "x1"), attr(needle, "x2")) && attr(needle, "y2") > attr(needle, "y1"), "Color endpoints or logarithmic gauge midpoint is wrong");
        const fill = getComputedStyle(b).fill, svg = find("svg");
        const pointer = new DOMPoint(center(b), center(b, true)).matrixTransform(svg.getScreenCTM());
        svg.dispatchEvent(new PointerEvent("pointermove", {clientX: pointer.x, clientY: pointer.y, pointerType: "mouse", isPrimary: true}));
        await until(() => find(".chart-tooltip .legend-symbol rect"), "Heatmap observation tooltip did not appear");
        check(find(".heatmap-cell") === a && find(".gauge-needle") === needle && find(".color-swatch") === swatches[0]
            && getComputedStyle(find(".chart-tooltip .legend-symbol rect")).fill === fill, "Hover rebuilt static SVG or lost the cell's symbol color");
        viewport.value = ["B", "B"];
        await until(() => all(".heatmap-cell").length === 1, "Categorical viewport did not filter cells");
        check(getComputedStyle(find(".heatmap-cell")).fill === fill && find(".gauge-needle"), "Viewport changed the full color domain or unrelated gauge");
        gauge.needle = false;
        await until(() => !find(".gauge-needle") && find(".gauge-value")?.textContent === "10", "Gauge option did not update geometry");
        const source = chart.value;
        chart.value = {tables: [source.tables[0], {name: "reading", rows: [{v: 10}, {v: 20}]}]};
        await until(() => /at most one valid source row/.test(find("[role=status]").textContent), "Gauge accepted multiple observations");
        chart.value = {tables: [{name: "cells", rows: [...source.tables[0].rows, {x: "B", y: 1, val: 5}]}, source.tables[1]]};
        await until(() => /Duplicate heatmap cell/.test(find("[role=status]").textContent), "Heatmap accepted duplicate cells");
        chart.value = source;
        await until(() => find(".heatmap-cell") && find(".gauge-track"), "Valid replacement data did not restore the mixed chart");
        heatmap.visible = false;
        await until(() => !find(".heatmap-cell, .color-swatch") && find(".gauge-track"), "A hidden heatmap kept a color legend");
        const duplicate = add(chart, "x-chart-plot", {name: "duplicate", table: "cells", visible: "false"});
        add(duplicate, "x-chart-serie-heatmap", {name: heatmap.name});
        const chartLegend = add(chart, "x-chart-color-legend", {series: heatmap.name});
        await until(() => /unambiguous color-encoded/.test(find("[role=status]").textContent), "A hidden plot did not count towards color legend ambiguity");
        chartLegend.remove();
        duplicate.remove();
        chart.remove();
    }

    // Exercise actual geometry, multi-table source identities and overlay-only interactions under CSP.
    {
        await Promise.all(["treemap", "sunburst", "tree", "sankey", "network"].map(type => register("x-chart-serie-" + type)));
        const chart = add(document.body, "x-chart", {class: "sized relational-fixture", layout: "horizontal"});
        const root = chart.shadowRoot, find = selector => root.querySelector(selector), all = selector => [...root.querySelectorAll(selector)];
        const literal = '<image href="/unexpected">', hierarchy = {name: "forest", rows: [
            {id: "root"}, {id: literal, parent: "root", name: literal, val: 3}, {id: 1, parent: "root", val: 1}, {id: "zero", parent: "root", val: 0}]};
        const nodes = {name: "nodes", rows: [{id: literal, x: .15, y: .5}, {id: 1, x: .85, y: .5}, {id: "1", x: .5, y: .15}]};
        const flows = {name: "flows", rows: [{a: literal, b: 1, val: 5}, {a: literal, b: 1, val: 5}, {a: 1, b: "1", val: 3}, {a: literal, b: "1", val: 0}]};
        const links = {name: "links", rows: [{a: literal, b: 1}, {a: 1, b: literal}, {a: literal, b: 1}]};
        chart.value = {tables: [hierarchy, nodes, flows, links]};
        const hierarchyFields = {table: "forest", "field-id": "id", "field-parent": "parent", "field-label": "name"};
        const graphFields = {table: "nodes", "field-id": "id", "field-source": "a", "field-target": "b"};
        const parts = {};
        for (const [type, fields] of Object.entries({
            treemap: {...hierarchyFields, "field-value": "val"}, sunburst: {...hierarchyFields, "field-value": "val"},
            tree: hierarchyFields, sankey: {...graphFields, "edge-table": "flows", "field-value": "val"},
            network: {...graphFields, "edge-table": "links", "field-x": "x", "field-y": "y", layout: "fixed", directed: ""}
        })) {
            const plot = add(chart, "x-chart-plot", {coordinate: "none", name: type});
            parts[type] = add(plot, "x-chart-serie-" + type, {name: type, ...fields});
        }
        add(chart, "x-chart-tooltip");
        add(chart, "x-chart-legend", {interactive: ""});
        const selection = add(chart, "x-chart-selection", {mode: "multiple"});
        await until(() => all(".relational-mark").length === 19 && all(".network .relational-arrow").length === 3,
            "Relational SVG did not render: " + find("[role=status]").textContent);
        const [parent, large, small] = all(".treemap rect"), tree = all(".tree circle"), ribbons = all(".relational-ribbon");
        check(near(attr(large, "width") * attr(large, "height"), 3 * attr(small, "width") * attr(small, "height"))
            && near(attr(large, "y"), attr(parent, "y") + 18)
            && (near(attr(large, "x") + attr(large, "width"), attr(small, "x"))
                || near(attr(large, "y") + attr(large, "height"), attr(small, "y"))), "Treemap paint did not preserve its weighted subdivision");
        check(all(".sunburst path").every(path => path.getTotalLength() > 0) && !/NaN|Infinity/.test(find("svg").innerHTML)
            && getComputedStyle(find(".sunburst path")).fill !== "none", "Sunburst did not render finite filled sectors");
        check(tree.length === 4 && all(".tree line").length === 3 && attr(tree[0], "cy") < attr(tree[1], "cy"), "Tree did not render its real connectors");
        check(ribbons.length === 3 && getComputedStyle(ribbons[0]).fill !== "none", "Sankey did not draw positive filled ribbons only");
        check(new Set(all(".network .relational-edge").map(path => path.getAttribute("d"))).size === 3, "Parallel or reciprocal paths collapsed");
        check(!find("image") && all(".legend-item").length === 5, "Data was interpreted as SVG or created per-node legends");

        const svg = find("svg"), pointAt = (x, y) => new DOMPoint(x, y).matrixTransform(svg.getScreenCTM());
        const mouse = (type, x, y) => {
            const point = pointAt(x, y), detail = {clientX: point.x, clientY: point.y, pointerType: "mouse", isPrimary: true};
            svg.dispatchEvent(type === "pointermove" ? new PointerEvent(type, detail) : new MouseEvent(type, detail));
        };
        const keyboard = key => svg.dispatchEvent(new KeyboardEvent("keydown", {key, bubbles: true}));
        let click, published;
        chart.addEventListener("pointclick", event => {published = event.detail.observation; click = JSON.parse(JSON.stringify(published));});
        mouse("pointermove", center(large), center(large, true));
        await until(() => find(".chart-tooltip")?.textContent.includes("Derived"), "Hierarchy tooltip did not show derived data");
        mouse("click", center(large), center(large, true));
        check(click?.kind === "node" && click.row.id === literal && click.table === "forest" && click.rowIndex === 1,
            "The containing parent intercepted its child or lost source data");
        published.row.id = "changed";
        check(chart.value.tables[0].rows[1].id === literal && selection.value[0].row.id === literal,
            "Mutating a point event leaked to the source or selection");
        mouse("click", center(parent), attr(parent, "y") + 2);
        check(click?.row.id === "root" && click.normalizedValues.value === null, "Exposed parent did not retain its source identity");

        let inside, outside;
        for (const [index, ribbon] of ribbons.entries()) {
            const box = ribbon.getBBox();
            for (let i = 2; i < 9; i++) for (let j = 1; j < 10; j++) {
                const point = new DOMPoint(box.x + i * box.width / 10, box.y + j * box.height / 10);
                if (index === 0 && ribbon.isPointInFill(point) && !ribbons[1].isPointInFill(point)) inside ??= point;
                if (ribbons.every(node => !node.isPointInFill(point)) && !all(".sankey rect").some(node => node.isPointInFill(point))) outside ??= point;
            }
        }
        check(inside && outside, "Ribbon test did not find an inside/outside pair");
        click = null;
        mouse("click", outside.x, outside.y);
        check(click === null, "An empty part of the Sankey ribbon bounding box was clickable");
        mouse("click", inside.x, inside.y);
        check(click?.kind === "edge" && click.table === "flows" && click.rowIndex === 0 && click.values.value === 5, "Filled ribbon hit lost its edge row");
        const networkEdge = find(".network path.relational-edge"), mid = networkEdge.getPointAtLength(networkEdge.getTotalLength() / 2);
        mouse("click", mid.x, mid.y);
        check(click?.kind === "edge" && click.table === "links" && click.rowIndex === 0 && !("value" in click.values), "Curved network edge hit was lost");
        const node = find(".network circle");
        mouse("click", attr(node, "cx"), attr(node, "cy"));
        check(click?.kind === "node" && click.table === "nodes" && click.rowIndex === 0, "An edge took precedence over its endpoint");
        check(selection.value.some(item => item.table === "links" && item.rowIndex === 0)
            && selection.value.some(item => item.table === "nodes" && item.rowIndex === 0), "Node and edge selection addresses collided");
        selection.value = [{plot: "sankey", series: "sankey", table: "flows", rowIndex: 1}, {plot: "sankey", series: "sankey", table: "nodes", rowIndex: 1}];
        await until(() => all(".selection-indicator").length === 2, "Programmatic multi-table selection did not reconcile");
        svg.focus();
        keyboard("Home");
        keyboard("Enter");
        check(click?.series === "treemap" && click?.rowIndex === 0 && find(".observation-focus rect"), "Keyboard did not follow original node row order");
        keyboard("End");
        keyboard("Enter");
        check(click?.series === "network" && click?.kind === "edge" && click?.rowIndex === 2, "Keyboard did not include source edges");
        check(find(".treemap rect") === parent && find(".tree circle") === tree[0] && find(".relational-ribbon") === ribbons[0]
            && find(".network path.relational-edge") === networkEdge, "Interaction rebuilt static relational SVG");

        const color = getComputedStyle(large).fill;
        chart.value = {tables: [{...hierarchy, rows: [hierarchy.rows[0], hierarchy.rows[2], hierarchy.rows[1], hierarchy.rows[3]]}, nodes, flows, links]};
        await until(() => find(".treemap rect") !== parent && all(".treemap rect").length === 3 && !selection.value.length, "Replacement did not invalidate selection");
        check(getComputedStyle(all(".treemap rect")[2]).fill === color, "Reordered hierarchy changed surviving branch paint");
        // In-place reordering/removal and depth changes cannot silently move an existing selection.
        const address = {plot: "treemap", series: "treemap", table: "forest", rowIndex: 2};
        selection.value = [address];
        await until(() => selection.value[0]?.row.id === literal, "A reordered row could not be selected at its new address");
        const rows = chart.value.tables[0].rows;
        [rows[1], rows[2]] = [rows[2], rows[1]];
        chart.refresh();
        await until(() => !selection.value.length, "In-place row reordering incorrectly preserved the selected index");
        selection.value = [{...address, rowIndex: 1}];
        await until(() => selection.value[0]?.row.id === literal, "A hierarchy row could not be selected");
        parts.treemap.maxDepth = 0;
        await until(() => all(".treemap rect").length === 1 && !selection.value.length, "Depth-hidden row remained selected");
        parts.treemap.maxDepth = null;
        rows.splice(1, 1);
        chart.refresh();
        await until(() => all(".treemap rect").length === 2, "Removed source row still had graphical area");
        const light = getComputedStyle(find(".treemap rect")).fill, palette = find(".treemap rect").dataset.palette;
        chart.classList.add("dark");
        await until(() => find(".treemap rect") && getComputedStyle(find(".treemap rect")).fill !== light, "Relational palette did not follow the theme");
        check(find(".treemap rect").dataset.palette === palette, "A theme change reassigned a surviving branch");
        parts.sunburst.innerRadius = 1;
        await until(() => /innerRadius/.test(find("[role=status]").textContent), "Invalid Sunburst inner radius was accepted");
        parts.sunburst.innerRadius = .3;
        rows.splice(1, 0, hierarchy.rows[1]);
        chart.refresh();
        parts.treemap.maxDepth = 0;
        parts.tree.orientation = "horizontal";
        parts.network.directed = false;
        parts.sankey.orientation = "vertical";
        await until(() => all(".treemap rect").length === 1 && all(".network .relational-arrow").length === 0
            && all(".tree circle").length === 4 && attr(all(".tree circle")[0], "cx") < attr(all(".tree circle")[1], "cx"), "Relational property updates did not redraw");
        selection.value = [{plot: "network", series: "network", table: "nodes", rowIndex: 0}];
        await until(() => selection.value[0]?.kind === "node", "Network node could not be selected");
        parts.network.classList.add("transparent-relational");
        await until(() => find(".network circle") && !selection.value.length, "A transparent series kept a graphical target");
        parts.network.visible = false;
        await until(() => !find(".network") && find('.legend-item[aria-label="network"][aria-pressed=false]'), "Hidden relational series lost its legend");
        chart.remove();

        // Independent layouts infer a compatible implicit plot and reject overlapping composition.
        const implicit = add(document.body, "x-chart", {class: "sized"});
        implicit.value = {tables: [hierarchy]};
        add(implicit, "x-chart-serie-treemap", {...hierarchyFields, "field-value": "val"});
        await until(() => implicit.shadowRoot.querySelector(".treemap rect"), "Implicit relational plot failed");
        add(implicit, "x-chart-serie-tree", hierarchyFields);
        await until(() => /one independent-layout/.test(implicit.shadowRoot.querySelector("[role=status]").textContent), "Overlapping independent layouts were accepted");
        implicit.remove();
    }
    {
        // A painted but fully covered treemap parent is not an independent observation.
        const chart = add(document.body, "x-chart", {class: "sized treemap-header"});
        const root = chart.shadowRoot, find = selector => root.querySelector(selector);
        const boxes = () => [...root.querySelectorAll(".treemap rect")];
        const rows = [{id: "Parent", parent: null, value: null}, {id: "Child", parent: "Parent", value: 100},
            {id: "Zero", parent: "Parent", value: 0}];
        chart.value = {tables: [{name: "forest", rows}]};
        const series = add(chart, "x-chart-serie-treemap", {name: "tree", "field-id": "id", "field-parent": "parent", "field-value": "value"});
        add(chart, "x-chart-tooltip");
        const selection = add(chart, "x-chart-selection");
        const parent = {plot: "plot-1", series: "tree", table: "forest", rowIndex: 0};
        let selectionEvents = 0, activated;
        chart.addEventListener("selectionchange", () => selectionEvents++);
        chart.addEventListener("pointclick", event => { activated = event.detail.observation; });
        await until(() => boxes().length === 2, "Treemap exposure fixture did not render: " + find("[role=status]").textContent);
        const svg = find("svg"), keyboard = key => svg.dispatchEvent(new KeyboardEvent("keydown", {key, bubbles: true}));
        const click = (box, x = .5, y = .5) => {
            const point = new DOMPoint(attr(box, "x") + attr(box, "width") * x, attr(box, "y") + attr(box, "height") * y)
                .matrixTransform(svg.getScreenCTM());
            svg.dispatchEvent(new MouseEvent("click", {bubbles: true, clientX: point.x, clientY: point.y}));
        };
        check(find(".treemap text").textContent === "Parent", "An exposed header did not get a label");
        svg.focus();
        keyboard("Home");
        keyboard("Enter");
        check(activated?.row.id === "Parent" && selectionEvents === 1, "The exposed parent could not be activated");
        parent.plot = activated.plot;
        chart.className = "sized treemap-covered";
        await until(() => !selection.value.length && boxes()[1] && attr(boxes()[0], "height") === attr(boxes()[1], "height"),
            "The newly covered parent selection was not reconciled");
        check(selectionEvents === 1 && !find(".selection-indicator") && ![...root.querySelectorAll(".treemap text")].some(node => node.textContent === "Parent"),
            "Covered parent kept a label, indicator or emitted a user event");
        check(chart.value.tables[0].rows[0] === rows[0], "Parent coverage changed the source rows");
        selection.value = [parent];
        check(!selection.value.length, "Programmatic selection of the covered parent was accepted");
        keyboard("Home");
        keyboard("Enter");
        check(activated.row.id === "Child", "Keyboard still traversed the covered parent");
        click(boxes()[1]);
        check(activated.row.id === "Child", "The parent intercepted a visible child");
        series.maxDepth = 0;
        await until(() => boxes().length === 1, "Depth cutoff did not redraw the treemap");
        selection.value = [parent];
        check(selection.value[0]?.row.id === "Parent" && find(".selection-indicator"), "The depth-limited parent was not selectable");
        series.maxDepth = null;
        for (const kind of ["padding", "gap"]) {
            const before = boxes()[0];
            chart.className = "sized treemap-" + kind;
            await until(() => boxes().length === 2 && boxes()[0] !== before, "Missing " + kind + " variation");
            keyboard("Home");
            keyboard("Enter");
            check(activated.row.id === "Parent", kind + " did not expose a keyboard target");
            click(boxes()[1]);
            check(activated.row.id === "Child", kind + " let a parent intercept its child");
        }
        chart.value = {tables: [{name: "forest", rows: []}]};
        await until(() => /No chart observations/.test(find("[role=status]").textContent), "An empty treemap counted its label group as data");
        chart.remove();
    }

    {
        // Export under enforced host-compatible CSP and render the result as an independent image.
        const chart = add(document.body, "x-chart", {class: "sized", "aria-label": "Authored chart", "accessible-label": unsafe});
        const find = selector => chart.shadowRoot.querySelector(selector);
        const before = data([row("2026-01-02", 5), row("2026-01-08", 9), row("2026-01-13", 8)]);
        chart.value = before;
        const title = add(chart, "x-chart-title", {subtitle: "Monthly totals"});
        title.textContent = "Visible chart";
        add(chart, "x-chart-scale", {name: "timeline", type: "time"});
        add(chart, "x-chart-scale", {name: "amount", min: "0", max: "10"});
        const series = add(chart, "x-chart-serie-bars", {...mapping, class: "colored", name: "actual", label: "Visible export legend"});
        const hidden = add(chart, "x-chart-serie-bars", {...mapping, name: "private", label: "UNRENDERED-SERIES", visible: "false"});
        const viewport = add(chart, "x-chart-viewport", {scale: "timeline", dimension: "x", value: '["2026-01-02","2026-01-08"]'});
        add(chart, "x-chart-navigator", {scale: "timeline", dimension: "x"});
        add(chart, "x-chart-legend", {interactive: "", "show-hidden": "false"});
        add(chart, "x-chart-tooltip");
        const selection = add(chart, "x-chart-selection");
        await until(() => find(".bars rect") && find(".chart-navigator"), "Export chart did not render: " + find("[role=status]").textContent);
        const svg = find("svg"), live = find(".bars rect");
        check(svg.getAttribute("aria-label") === unsafe && find("#x-chart-description").textContent.includes("Monthly totals"), "Accessible name or fallback description is wrong");
        check(svg.getAttribute("role") === "group" && svg.tabIndex === 0, "Interactive chart put its controls inside an image");
        svg.focus();
        svg.dispatchEvent(new KeyboardEvent("keydown", {key: "Home", bubbles: true}));
        svg.dispatchEvent(new KeyboardEvent("keydown", {key: "Enter", bubbles: true}));
        check(find(".selection-indicator") && find(".observation-focus") && find(".chart-tooltip"), "Selection/overlay fixture is not active");
        const selected = selection.value, range = viewport.value, source = JSON.stringify(before);
        const focus = find(".observation-focus"), tooltip = find(".chart-tooltip");
        const parse = async blob => {
            check(blob.type === "image/svg+xml", "SVG Blob MIME type is incorrect");
            const xml = new DOMParser().parseFromString(await blob.text(), "image/svg+xml");
            check(xml.documentElement.namespaceURI === "http://www.w3.org/2000/svg" && !xml.querySelector("parsererror"), "SVG did not parse as XML");
            return xml;
        };
        const bytes = async blob => new Uint8Array(await blob.arrayBuffer());
        const pixels = async blob => {
            const url = URL.createObjectURL(blob), image = new Image(), canvas = document.createElement("canvas");
            try {
                image.src = url;
                await image.decode();
                canvas.width = image.naturalWidth;
                canvas.height = image.naturalHeight;
                const context = canvas.getContext("2d", {willReadFrequently: true});
                context.drawImage(image, 0, 0);
                return {width: canvas.width, height: canvas.height, at: (x, y) => [...context.getImageData(x, y, 1, 1).data]};
            } finally {
                URL.revokeObjectURL(url);
            }
        };
        const reject = async (operation, pattern) => {
            try { await operation(); } catch (error) {
                check(pattern.test(error.message), "Unexpected export rejection: " + error.message);
                return;
            }
            throw new Error("Export accepted an invalid request");
        };
        // Even trusted application DOM edits cannot make the exporter clone unsupported active content or unresolved references.
        const {svgElement} = await import("/resources/x-chart/utils/svg.js");
        const injected = svgElement("g", {}, svg);
        const impostor = document.createElementNS(svg.namespaceURI, "rect");
        impostor.setAttribute("href", "/unexpected");
        impostor.setAttribute("clip-path", "url(#unknown)");
        injected.append(impostor, document.createElementNS(svg.namespaceURI, "foreignObject"), document.createElementNS(svg.namespaceURI, "animate"));
        // Cover SVG visibility overrides and compositing with distinctive text and a clipped color sample.
        const addLabel = (group, text, attributes = {}) => {
            svgElement("text", {x: 4, y: 30, ...attributes}, group).textContent = text;
        };
        const invisible = svgElement("g", {opacity: 0}, injected);
        const nested = svgElement("g", {opacity: 0}, invisible);
        addLabel(nested, "NESTED-ZERO-OPACITY");
        addLabel(svgElement("g", {opacity: 1}, nested), "OPAQUE-CHILD-OF-ZERO");
        addLabel(svgElement("g", {display: "none"}, injected), "DISPLAY-NONE-LABEL", {visibility: "visible"});
        addLabel(injected, "HIDDEN-TEXT-LABEL", {visibility: "hidden"});
        svgElement("rect", {width: 18, height: 18, fill: "magenta", visibility: "hidden"}, injected);
        const clip = svgElement("clipPath", {id: "x-chart-clip-999999"}, find("defs"));
        svgElement("rect", {width: 8, height: 8}, clip);
        svgElement("rect", {y: 26, width: 250, height: 18}, clip);
        const hiddenGroup = svgElement("g", {visibility: "hidden", opacity: .5, transform: "translate(2 2)",
            "clip-path": "url(#x-chart-clip-999999)", fill: "blue", "font-size": 13}, injected);
        addLabel(hiddenGroup, "INHERITED-HIDDEN-LABEL");
        addLabel(hiddenGroup, "VISIBLE-DESCENDANT-LABEL", {visibility: "visible", x: 0, y: 40});
        svgElement("rect", {width: 16, height: 8, visibility: "visible"}, hiddenGroup);

        const blob = await chart.exportSvg(), svgXml = await parse(blob);
        const view = svg.getAttribute("viewBox").split(" ").map(Number), [,, w, h] = view;
        check(svgXml.documentElement.getAttribute("viewBox") === svg.getAttribute("viewBox")
            && attr(svgXml.documentElement, "width") === w && attr(svgXml.documentElement, "height") === h, "SVG dimensions are wrong");
        check(svgXml.querySelector("title").textContent === unsafe && svgXml.querySelector("desc").textContent === "Monthly totals",
            "Export changed accessible text or included keyboard-only instructions");
        check(!svgXml.querySelector("script,image,foreignObject,animate,[style],[tabindex],[aria-pressed],[aria-valuetext],[href],[onclick]")
            && !svgXml.querySelector("[stroke-dasharray='4px, 2px'],[stroke-dasharray='4px 2px']")
            && !svgXml.documentElement.textContent.includes("UNRENDERED-SERIES"), "SVG copied interactive, hidden or executable markup");
        const exportedText = await blob.text();
        check(["NESTED-ZERO-OPACITY", "OPAQUE-CHILD-OF-ZERO", "DISPLAY-NONE-LABEL", "HIDDEN-TEXT-LABEL", "INHERITED-HIDDEN-LABEL"]
            .every(label => !exportedText.includes(label)) && !svgXml.querySelector("rect[width='18'][height='18']"),
            "SVG copied invisible shapes or source labels");
        const visibleLabel = [...svgXml.querySelectorAll("text")].find(node => node.textContent === "VISIBLE-DESCENDANT-LABEL");
        check(visibleLabel?.getAttribute("visibility") === "visible" && visibleLabel.parentElement.getAttribute("font-size") === "13px"
            && visibleLabel.parentElement.getAttribute("opacity") === "0.5" && exportedText.includes("Visible export legend"),
            "SVG lost a visibility override, inherited presentation, partial opacity or a visible legend");
        const clips = [...svgXml.querySelectorAll("[clip-path]")];
        check(clips.length && clips.every(node => svgXml.getElementById(node.getAttribute("clip-path").slice(5, -1))?.localName === "clipPath"),
            "Export clipping references are incomplete");
        check([...svgXml.querySelectorAll("*")].every(node => [...node.attributes].every(({localName, value}) =>
            !/^(?:on|href$)/i.test(localName) && (!/url\(/i.test(value) || (localName === "clip-path" && /^url\(#clip-\d+\)$/.test(value))))),
            "SVG copied an event handler or a nonlocal resource reference");
        const included = await parse(await chart.exportSvg({includeSelection: true}));
        check(included.querySelector("[stroke-dasharray='4px, 2px'],[stroke-dasharray='4px 2px']"), "Requested graphical selection was not exported");
        const independent = await pixels(blob), x = attr(live, "x") + attr(live, "width") / 2, y = attr(live, "y") + attr(live, "height") / 2;
        check(independent.at(x, y).join() === "102,51,153,255" && independent.at(0, 0)[3] === 0, "Standalone SVG lost resolved series color or transparency");
        check(independent.at(4, 4).join() === "0,0,255,128" && independent.at(12, 4)[3] === 0,
            "Standalone SVG lost inherited paint, group opacity, transform or clipping");
        for (const ratio of [1, 1.5, 2]) {
            const png = await chart.exportPng({pixelRatio: ratio, background: ratio === 2 ? "#f5f0e2" : null, includeSelection: ratio === 1.5});
            check(png.type === "image/png" && [...(await bytes(png)).slice(0, 8)].join() === "137,80,78,71,13,10,26,10", "Invalid PNG Blob");
            const raster = await pixels(png);
            check(raster.width === Math.round(w * ratio) && raster.height === Math.round(h * ratio), "PNG ratio changed dimensions incorrectly");
            check(raster.at(x * ratio, y * ratio).join() === "102,51,153,255"
                && (ratio === 2 ? raster.at(0, 0).join() === "245,240,226,255" : !raster.at(0, 0)[3]), "PNG lost resolved color or background");
            if (ratio === 1) check(raster.at(4, 4).join() === independent.at(4, 4).join() && raster.at(12, 4).join() === independent.at(12, 4).join(),
                "PNG and standalone SVG rasterizations differ at the visible or clipped sample");
        }

        // Check the standalone SVG and PNG pixels against a clipped, inherited blue fill with group opacity.
        for (const [label, attributes, alpha] of [
            ["default", {}, 128],
            ["partial root opacity", {opacity: ".5"}, 64],
            ["zero root opacity", {opacity: "0"}, 0],
            ["partial root fill opacity", {"fill-opacity": ".5"}, 64],
            ["zero root fill opacity", {"fill-opacity": "0"}, 0],
            ["inherited root stroke", {stroke: "red", "stroke-width": "2"}, 128],
            ["hidden root with a visible descendant", {visibility: "hidden"}, 128]
        ]) {
            for (const [name, value] of Object.entries(attributes)) svg.setAttribute(name, value);
            // Let Chromium reconcile native focus after hiding the focused surface, before taking the baseline.
            if (attributes.visibility) await pause();
            const livePresentation = svg.outerHTML, active = chart.shadowRoot.activeElement;
            const liveFocus = find(".observation-focus"), liveTooltip = find(".chart-tooltip");
            if (!attributes.visibility) check(active === svg && liveFocus === focus && liveTooltip === tooltip, "Export fixture lost active overlays");
            const transparent = await chart.exportSvg(), opaque = await chart.exportSvg({background: "#ffffff"});
            for (const [format, without, withBackground] of [
                ["SVG", transparent, opaque],
                ["PNG", await chart.exportPng(), await chart.exportPng({background: "#ffffff"})]
            ]) {
                const clear = await pixels(without), solid = await pixels(withBackground);
                const context = format + " with " + label;
                check(clear.at(0, 0)[3] === 0 && clear.at(12, 4)[3] === 0 && solid.at(0, 0).join() === "255,255,255,255"
                    && solid.at(12, 4).join() === "255,255,255,255", context + " lost background opacity, transparency or clipping");
                const clearMark = clear.at(4, 4), solidMark = solid.at(4, 4), [r, g, b, a] = solidMark;
                check(clearMark.join() === (alpha ? "0,0,255," + alpha : "0,0,0,0")
                    && Math.abs(r - (255 - alpha)) <= 1 && g === r && b === 255 && a === 255,
                    context + " changed chart compositing: " + clearMark + " / " + solidMark);
            }
            const xml = await parse(opaque), text = xml.documentElement.textContent;
            check(!/NESTED-ZERO-OPACITY|OPAQUE-CHILD-OF-ZERO|DISPLAY-NONE-LABEL|HIDDEN-TEXT-LABEL|INHERITED-HIDDEN-LABEL/.test(text),
                "Explicit background included an invisible label: " + label);
            if (label === "zero root opacity") {
                const empty = await parse(transparent);
                check([...empty.documentElement.children].map(node => node.localName).join() === "title,desc"
                    && [...xml.documentElement.children].map(node => node.localName).join() === "title,desc,rect"
                    && empty.querySelector("title").textContent === unsafe && empty.querySelector("desc").textContent === "Monthly totals",
                    "A zero-opacity surface exported graphics or lost its accessible metadata and background");
            } else {
                check(text.includes("VISIBLE-DESCENDANT-LABEL") && xml.querySelectorAll("[clip-path]").length > 0
                    && [...xml.querySelectorAll("[clip-path]")].every(node => xml.getElementById(node.getAttribute("clip-path").slice(5, -1))?.localName === "clipPath"),
                    "Explicit background lost a visible descendant or its clip references: " + label);
            }
            check(svg === find("svg") && live === find(".bars rect") && svg.outerHTML === livePresentation
                && chart.value === before && JSON.stringify(before) === source && selection.value === selected && viewport.value === range
                && !hidden.visible && series.visible && chart.shadowRoot.activeElement === active
                && find(".observation-focus") === liveFocus && find(".chart-tooltip") === liveTooltip, "Export mutated the current live chart: " + label);
            for (const name of Object.keys(attributes)) svg.removeAttribute(name);
        }
        check(injected.isConnected, "Snapshot sanitization changed the live SVG");
        injected.remove();
        clip.remove();
        await reject(() => chart.exportSvg({background: "url(/unexpected)"}), /background/);
        await reject(() => chart.exportSvg({includeSelection: "true"}), /boolean/);
        await reject(() => chart.exportPng({pixelRatio: Infinity}), /finite positive/);
        await reject(() => chart.exportPng({pixelRatio: 1e-10}), /dimensions/);
        await reject(() => chart.exportPng({pixelRatio: 10000}), /dimensions/);
        await reject(() => chart.exportSvg({background: "#0004"}), /opaque/);
        const decode = HTMLImageElement.prototype.decode, toBlob = HTMLCanvasElement.prototype.toBlob;
        const create = URL.createObjectURL, revoke = URL.revokeObjectURL, urls = new Set(), images = [], canvases = [];
        try {
            URL.createObjectURL = blob => { const url = create(blob); urls.add(url); return url; };
            URL.revokeObjectURL = url => { urls.delete(url); revoke(url); };
            HTMLImageElement.prototype.decode = function () { images.push(this); return decode.call(this); };
            HTMLCanvasElement.prototype.toBlob = function (...args) { canvases.push(this); return toBlob.apply(this, args); };
            await chart.exportPng();
            HTMLImageElement.prototype.decode = async function () { images.push(this); throw new Error("Test decoding failure"); };
            await reject(() => chart.exportPng(), /decode/);
            HTMLImageElement.prototype.decode = function () { images.push(this); return decode.call(this); };
            HTMLCanvasElement.prototype.toBlob = function (callback) { canvases.push(this); callback(null); };
            await reject(() => chart.exportPng(), /encode/);
            check(!urls.size && images.length === 3 && images.every(image => !image.hasAttribute("src"))
                && canvases.length === 2 && canvases.every(canvas => canvas.width === 0 && canvas.height === 0),
                "PNG did not release its Blob URLs, image sources or allocated canvases after success or failure");
        } finally {
            Object.assign(HTMLImageElement.prototype, {decode});
            Object.assign(HTMLCanvasElement.prototype, {toBlob});
            Object.assign(URL, {createObjectURL: create, revokeObjectURL: revoke});
        }

        chart.accessibleLabel = "";
        chart.accessibleDescription = "A new description";
        chart.classList.add("dark");
        const dark = await parse(await chart.exportSvg());
        check(dark.querySelector("title").textContent === "Authored chart" && dark.querySelector("desc").textContent === "A new description",
            "Pending accessible updates were not committed before export");
        check(dark.querySelector("[fill='rgb(121, 178, 250)']") && !svgXml.querySelector("[fill='rgb(121, 178, 250)']"),
            "The dark theme did not preserve its resolved navigator paint independently");
        const zoomStart = find(".bars rect");
        viewport.value = ["2026-01-08", "2026-01-13"];
        const zoomed = await parse(await chart.exportSvg());
        check(find(".bars rect") !== zoomStart && zoomed.querySelector("[aria-valuetext]") == null
            && find(".navigator-control[role=slider]").getAttribute("aria-valuetext") !== "Jan 2",
            "Immediate export did not wait for the viewport property binding");
        const slider = () => find(".navigator-control[role=slider]");
        slider().focus();
        await pause();
        chart.className = "zero";
        await until(() => /dimensions/.test(find("[role=status]").textContent), "Zero geometry did not park navigator focus");
        chart.className = "sized dark";
        await until(() => chart.shadowRoot.activeElement === slider(), "Navigator focus did not return after zero geometry");
        const rangeControl = find(".navigator-control[role=group]");
        rangeControl.focus();
        rangeControl.dispatchEvent(new KeyboardEvent("keydown", {key: "Home", bubbles: true}));
        await until(() => new Date(viewport.value[0]).toISOString().startsWith("2026-01-02"), "Navigator Home did not translate to the start");
        find(".navigator-control[role=group]").dispatchEvent(new KeyboardEvent("keydown", {key: "End", bubbles: true}));
        await until(() => new Date(viewport.value.at(-1)).toISOString().startsWith("2026-01-13"), "Navigator End did not translate to the end");
        series.classList.add("transparent-relational");
        await until(() => find(".bars")?.getAttribute("opacity") === "0" && !selection.value.length, "A transparent Cartesian series kept a selection");
        check(!find(".selection-indicator") && !find(".observation-focus"), "A transparent Cartesian series kept an indicator");
        chart.src = "dataset:pending-export";
        await until(() => /Loading/.test(find("[role=status]").textContent), "Loading state was not exposed");
        await reject(() => chart.exportSvg(), /loading/);
        delayed.get(chart.src).reject(new Error("Private loader details"));
        await until(() => /Could not load/.test(find("[role=status]").textContent), "DataSet load error was not exposed");
        await reject(() => chart.exportSvg(), /Could not load chart DataSet/);
        chart.value = data([]);
        await until(() => /No chart observations/.test(find("[role=status]").textContent), "Valid empty state was not exposed");
        await parse(await chart.exportSvg());
        chart.className = "zero";
        await reject(() => chart.exportSvg(), /dimensions/);
        chart.remove();
        await reject(() => chart.exportSvg(), /disconnected/);

        // Series CSS can leave real hierarchical labels in the live DOM while making the whole subtree transparent.
        const tree = add(document.body, "x-chart", {class: "sized treemap-header"});
        const treePlot = add(tree, "x-chart-plot", {coordinate: "none", table: "forest"});
        const treeSeries = add(treePlot, "x-chart-serie-treemap", {"field-id": "id", "field-parent": "parent", "field-value": "value"});
        const label = "HIDDEN-SOURCE-LABEL";
        const treeGroup = () => tree.shadowRoot.querySelector(".treemap");
        tree.value = {tables: [{name: "forest", rows: [{id: label, parent: null}, {id: "Leaf", parent: label, value: 100}]}]};
        await until(() => treeGroup()?.textContent.includes(label), "Treemap export fixture did not render its label");
        check((await parse(await tree.exportSvg())).documentElement.textContent.includes(label), "Visible treemap label was not exported");
        treeSeries.classList.add("transparent-relational");
        await until(() => treeGroup()?.getAttribute("opacity") === "0", "Treemap fixture did not become transparent");
        check(treeGroup().textContent.includes(label) && !(await (await tree.exportSvg()).text()).includes(label),
            "Zero-opacity series leaked its graphical label into SVG");
        tree.remove();
    }
    check(violations.length === 0, "CSP violations: " + violations.join(", "));
    check(performance.getEntriesByType("resource").every(({name}) => !/^https?:/.test(name) || new URL(name).origin === location.origin),
        "Chart fixture requested an external resource");
}

const csp = "default-src 'self'; script-src 'self'; style-src 'self'; style-src-attr 'none'; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-src 'self' blob:";

test("XShell charts render and interact under enforced strict CSP", chromiumOnly, async () => {
    let unexpectedRequests = 0;
    const workloads = process.env.XSHELL_CHART_BENCHMARK?.split(",").map(workload => "benchmark=" + encodeURIComponent(workload)) ?? [""];
    await runInChromium(verifyCharts, workloads, {
        csp, realTime: true, async handleRequest(request, response) {
            if (request.url === "/chart-benchmark" && process.env.XSHELL_CHART_BENCHMARK) {
                const chunks = [];
                for await (const chunk of request) chunks.push(chunk);
                console.log(Buffer.concat(chunks).toString("utf8"));
                response.writeHead(204).end();
                return true;
            }
            if (request.url === "/unexpected") unexpectedRequests++;
            if (request.url === "/chart-fixture.css") {
                response.writeHead(200, {"Content-Type": "text/css"}).end(`.sized {width: 660px} .narrow {width: 480px} .zero {width: 0; height: 0}
                    .scaled {width: 660px; transform: scale(.75); transform-origin: top left}
                    .anisotropic {width: 660px; transform: scale(1, .1); transform-origin: top left}
                    .indexed-only {--x-chart-polar-scatter-radius: 0}
                    .transparent-relational {--x-chart-serie-opacity: 0}
                    .tiny {width: 8px; height: 8px} .dark {color-scheme: dark; --x-font-size-subtitle: 20px}
                    .colored {--x-chart-serie-color: rebeccapurple; --x-chart-marker-radius: 5px} .updated {--x-chart-serie-color: teal}
                    .bad-paint {--x-chart-serie-color: url(/unexpected); --x-chart-bar-radius: -7px}
                    .bad-graphic {--x-chart-annotation-leader-color: url(/unexpected); --x-chart-grid-dasharray: 2, url(/unexpected); --x-chart-grid-color: url(/unexpected)}
                    .bad-interaction {--x-chart-tooltip-background: url(/unexpected); --x-chart-crosshair-color: url(/unexpected);
                        --x-chart-crosshair-dasharray: 3 url(/unexpected); --x-chart-selection-color: url(/unexpected);
                        --x-chart-tooltip-border-width: -10px; --x-chart-tooltip-opacity: 3}
                    .bubble-style {--x-chart-bubble-min-radius: 2px; --x-chart-bubble-max-radius: 10px; --x-chart-bubble-stroke: url(/unexpected)}
                    .bad-sector {--x-chart-pie-stroke: url(/unexpected); --x-chart-pie-padding: -1px}
                    .relational-fixture {--x-chart-treemap-gap: 0; --x-chart-treemap-padding: 0; --x-chart-network-edge-color: url(/unexpected);
                        --x-chart-treemap-stroke: url(/unexpected); --x-chart-sunburst-label-color: url(/unexpected)}
                    .treemap-header {--x-chart-treemap-header-size: 24px; --x-chart-treemap-gap: 0; --x-chart-treemap-padding: 0}
                    .treemap-covered, .treemap-padding, .treemap-gap {--x-chart-treemap-header-size: 0; --x-chart-treemap-gap: 0; --x-chart-treemap-padding: 0}
                    .treemap-padding {--x-chart-treemap-padding: 8px} .treemap-gap {--x-chart-treemap-gap: 12px}
                    .custom-heat {--x-chart-heatmap-low-color: blue; --x-chart-heatmap-high-color: red}
                    .bad-financial {--x-chart-financial-up-color: url(/unexpected); --x-chart-financial-width-ratio: 2}
                    .bad-navigator {--x-chart-navigator-track-color: url(/unexpected); --x-chart-navigator-handle-size: -1px}
                    .valid-dashes {--x-chart-grid-dasharray: 2px, 4}`);
                return true;
            }
            if (request.url === "/x-chart-test-marker.js") {
                response.writeHead(200, {"Content-Type": "text/javascript"}).end(`
                    import {configuration} from "/resources/x-chart/utils/chart-context.js";
                    import {svgElement} from "/resources/x-chart/utils/svg.js";
                    export default {controller: configuration("series", {className: "test-marker", draw(serie, {group, rect}) {
                        svgElement("circle", {cx: rect.x + rect.width / 2, cy: rect.y + rect.height / 2, r: 2}, group);
                    }})};`);
                return true;
            }
            return false;
        }
    });
    assert.equal(unexpectedRequests, 0, "Unsafe chart content initiated an unexpected request");
});
