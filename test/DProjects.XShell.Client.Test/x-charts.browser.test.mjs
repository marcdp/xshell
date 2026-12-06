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
    const moduleId = "x-charts", modulePath = "/_assets/x-charts/current";
    const delayed = new Map(), jsonValidator = new JsonValidator(), components = new ComponentLoader(), schemas = new SchemaLoader();
    const services = {config: {modules: {[moduleId]: {defaults: {component: {renderEngine: "none", stateEngine: "proxy"}}}}},
        logger: console, modules: {}, navigation: {}, bus: new EventTarget(), jsonValidator,
        i18n: {config: {lang: "en"}, translate: text => text}, loader: {async load(resource) {
            if (typeof resource === "object") return Object.fromEntries(await Promise.all(Object.entries(resource).map(async ([name, id]) => [name, await this.load(id)])));
            if (resource === "state-engine:proxy") return proxy;
            if (resource === "render-engine:none") return renderer;
            if (resource === "style:x-charts:/styles/charts.css") {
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
        return components.load(source ?? `/resources/x-charts${file}`, {resourceName: name, resourcePath: modulePath + file, resourceDefinition: {moduleId, modulePath},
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
    const {configurations} = await import("/resources/x-charts/utils/chart-context.js");
    await until(() => isolatedRoot.querySelector(".test-marker circle"), "Late registration did not trigger a render");
    check(configurations.has(extra), "The test drawing was not registered");
    extra.remove();
    check(!configurations.has(extra), "The test drawing registration survived disconnect");
    await until(() => !isolatedRoot.querySelector(".test-marker"), "A removed drawing was redrawn");
    isolated.append(extra);
    await until(() => isolatedRoot.querySelector(".test-marker circle"), "A reconnected drawing did not register");
    isolated.remove();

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
    await pause();
    check(violations.length === 0, "CSP violations: " + violations.join(", "));
}

const csp = "default-src 'self'; script-src 'self'; style-src 'self'; style-src-attr 'none'; object-src 'none'; base-uri 'self'";

test("XShell charts render and react under enforced strict CSP", chromiumOnly, () => runInChromium(verifyCharts, [""], {
    csp, realTime: true, handleRequest(request, response) {
        if (request.url === "/chart-fixture.css") {
            response.writeHead(200, {"Content-Type": "text/css"}).end(`.sized {width: 660px} .narrow {width: 480px} .zero {width: 0; height: 0}
                .tiny {width: 8px; height: 8px} .dark {color-scheme: dark}
                .colored {--x-chart-serie-color: rebeccapurple; --x-chart-marker-radius: 5px} .updated {--x-chart-serie-color: teal}
                .bad-paint {--x-chart-serie-color: url(/unexpected); --x-chart-bar-radius: -7px}`);
            return true;
        }
        if (request.url === "/x-chart-test-marker.js") {
            response.writeHead(200, {"Content-Type": "text/javascript"}).end(`
                import {configuration} from "/resources/x-charts/utils/chart-context.js";
                import {svgElement} from "/resources/x-charts/utils/svg.js";
                export default {controller: configuration("series", {className: "test-marker", draw(serie, {group, rect}) {
                    svgElement("circle", {cx: rect.x + rect.width / 2, cy: rect.y + rect.height / 2, r: 2}, group);
                }})};`);
            return true;
        }
        return false;
    }
}));
