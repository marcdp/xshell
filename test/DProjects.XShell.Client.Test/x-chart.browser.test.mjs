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
}

const csp = "default-src 'self'; script-src 'self'; style-src 'self'; style-src-attr 'none'; object-src 'none'; base-uri 'self'";

test("XShell charts render and interact under enforced strict CSP", chromiumOnly, async () => {
    let unexpectedRequests = 0;
    await runInChromium(verifyCharts, [""], {
        csp, realTime: true, handleRequest(request, response) {
            if (request.url === "/unexpected") unexpectedRequests++;
            if (request.url === "/chart-fixture.css") {
                response.writeHead(200, {"Content-Type": "text/css"}).end(`.sized {width: 660px} .narrow {width: 480px} .zero {width: 0; height: 0}
                    .scaled {width: 660px; transform: scale(.75); transform-origin: top left}
                    .tiny {width: 8px; height: 8px} .dark {color-scheme: dark; --x-font-size-subtitle: 20px}
                    .colored {--x-chart-serie-color: rebeccapurple; --x-chart-marker-radius: 5px} .updated {--x-chart-serie-color: teal}
                    .bad-paint {--x-chart-serie-color: url(/unexpected); --x-chart-bar-radius: -7px}
                    .bad-graphic {--x-chart-annotation-leader-color: url(/unexpected); --x-chart-grid-dasharray: 2, url(/unexpected); --x-chart-grid-color: url(/unexpected)}
                    .bad-interaction {--x-chart-tooltip-background: url(/unexpected); --x-chart-crosshair-color: url(/unexpected);
                        --x-chart-crosshair-dasharray: 3 url(/unexpected); --x-chart-selection-color: url(/unexpected);
                        --x-chart-tooltip-border-width: -10px; --x-chart-tooltip-opacity: 3}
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
