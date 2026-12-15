import test from "node:test";
import {chromiumOnly, runInChromium} from "./helpers/chromium.mjs";

async function verifyLogsPage() {
    const [
        {createPageClassFromJsDefinition},
        {createComponentClassFromJsDefinition}, {default: renderer}, {default: proxy}, {default: LogReader}, {default: Events}, {default: Navigation}
    ] = await Promise.all([
        "xshell/loaders/page-js.js",
        "xshell/loaders/component-js.js", "xshell/render-engines/x-client.js", "xshell/state-engines/proxy.js", "x-logs/services/log-reader.js",
        "xshell/services/events.js", "xshell/services/navigation.js"
    ].map(path => import("/resources/" + path)));
    const check = (condition, message) => { if (!condition) throw new Error(message); };
    let renderError;
    window.addEventListener("error", event => { renderError ??= event.error; });
    const wait = (ms = 10) => new Promise(resolve => setTimeout(resolve, ms));
    const until = async (condition, message) => {
        for (let attempt = 0; attempt < 100; attempt++) {
            if (renderError) throw renderError;
            if (condition()) return;
            await wait();
        }
        throw new Error(message);
    };
    const queries = [];
    const detailQueries = [];
    const subscriptions = [];
    const diagnostics = [];
    let discoveries = 0;
    const params = new URLSearchParams(location.search);
    const noReader = params.has("disabled");
    const live = params.has("live");
    const pagePath = live ? "/pages/live-logs.js" : "/pages/logs.js";
    const logReader = noReader ? new LogReader({}) : {
        getCategories() {
            return ++discoveries === 1 ? [null, "inventory,棚卸し", "Uncategorized"] : ["new category"];
        },
        subscribe(callback) {
            const subscription = {...Promise.withResolvers(), callback, cleaned: 0};
            subscriptions.push(subscription);
            return subscription.promise;
        },
        query(options) {
            const query = {...Promise.withResolvers(), options};
            if (options.from !== undefined && options.from === options.to) detailQueries.push(query);
            else queries.push(query);
            return query.promise;
        }
    };

    // Mount through the real Page, Component and renderer factories and supply reader responses at the service boundary.
    const logger = Object.fromEntries(["trace", "debug", "info", "warn", "error"].map(level =>
        [level, (...args) => diagnostics.push([level, ...args])]));
    const config = {
        app: {basePath: "", baseUrl: location.origin + "/"},
        xshell: {},
        modules: Object.fromEntries(["x", "x-logs"].map(id => [id, {defaults: {
            page: {renderEngine: "x-client", stateEngine: "proxy"}, component: {renderEngine: "x-client", stateEngine: "proxy"}
        }}]))
    };
    const loader = {async load(resource) {
        if (typeof resource !== "string" || resource.startsWith("schema:")) return {};
        if (resource.startsWith("state-engine:")) return proxy;
        if (resource.startsWith("render-engine:")) return renderer;
        throw new Error("Unexpected resource " + resource);
    }};
    const bus = {emit() {}};
    const services = {logger, config, bus, logReader, loader, modules: {}, navigation: {}, timer: globalThis};
    services.services = {beginScope({context}) {
        const events = new Events({scopeContext: context});
        return {
            resolve: name => name === "events" ? events : services[name],
            async dispose() { events.dispose(); }
        };
    }};
    const context = (moduleId, resourceName, resourcePath) => ({
        resourceName, resourcePath, resourceDefinition: {moduleId, modulePath: "/_assets/" + moduleId + "/current"}, appBasePath: "", services
    });
    const components = params.has("pager") ? ["x-button", "x-pager"] : [
        "x-button", "x-toolbar", "x-object", "x-listview-head", "x-listview-column", "x-listview-body", "x-listview-item", "x-listview",
        "x-datafield", "x-truncate", "x-notice", "x-empty", "x-pager"
    ];
    const pagerButton = (pager, direction) => pager.shadowRoot.querySelector("." + direction)?.shadowRoot.querySelector("button");
    for (const name of components) {
        const owner = "x";
        const file = "/components/" + name + ".js";
        const path = "/_assets/" + owner + "/current" + file;
        const {default: component} = await import("/resources/" + owner + file);
        await createComponentClassFromJsDefinition(path, context(owner, name, path), {
            ...component, meta: {id: name, renderEngine: "x-client"}
        });
    }
    if (params.has("pager")) {
        const pager = document.createElement("x-pager");
        const changes = [];
        pager.addEventListener("change", ({detail}) => changes.push(detail));
        pager.size = 20;
        document.body.append(pager);
        const prev = () => pagerButton(pager, "prev");
        const next = () => pagerButton(pager, "next");

        // Check ranges and both boundaries, including a partially filled final page.
        for (const [total, index, range, previousDisabled, nextDisabled] of [
            [0, 0, "0 - 0 of 0", true, true], [7, 0, "1 - 7 of 7", true, true], [20, 0, "1 - 20 of 20", true, true],
            [40, 0, "1 - 20 of 40", true, false], [40, 1, "21 - 40 of 40", false, true],
            [21, 0, "1 - 20 of 21", true, false], [21, 1, "21 - 21 of 21", false, true]
        ]) {
            Object.assign(pager, {total, index});
            await until(() => pager.shadowRoot.textContent.includes(range) && prev()?.disabled === previousDisabled
                && next()?.disabled === nextDisabled, "Incorrect known-total page: " + range);
        }
        prev().click();

        // Unknown totals show page numbers and preserve the public change event.
        Object.assign(pager, {index: 0, hasMore: true});
        await until(() => pager.shadowRoot.textContent.includes("Page 1") && prev()?.disabled && !next()?.disabled,
            "Incorrect first page without a total");
        check(!pager.shadowRoot.querySelector(".total"), "Unknown-total pager rendered a total");
        prev().click();
        next().click();
        Object.assign(pager, {index: 1, hasMore: false});
        await until(() => pager.shadowRoot.textContent.includes("Page 2") && !prev()?.disabled && next()?.disabled,
            "Incorrect final page without a total");
        next().click();
        prev().click();
        check(JSON.stringify(changes) === JSON.stringify([{index: 0, size: 20}, {index: 1, size: 20}, {index: 0, size: 20}]),
            "Pager change details or disabled behavior changed");
        pager.hasMore = null;
        await until(() => pager.shadowRoot.textContent.includes("21 - 21 of 21"), "Clearing hasMore did not restore known-total pagination");
        return;
    }
    const src = "/_assets/x-logs/current" + pagePath;
    const detailHref = "page:x-logs:/pages/log-record.js";
    const detailPath = "/_assets/x-logs/current/pages/log-record.js";
    let navigation;
    if (!noReader) {
        // Use real stack navigation with lightweight Page hosts for the fixture.
        customElements.define("x-page", class extends HTMLElement {
            get src() { return this.getAttribute("src"); }
            async removePage() {
                await this.instance?.unmount();
                await this.instance?.unload();
                this.remove();
            }
        });
        const container = document.createElement("div");
        document.body.append(container);
        navigation = services.navigation = new Navigation({
            config, bus, logger, areas: {}, menus: {resolvePath: () => null, resolveHref: () => null},
            resolver: {resolve: href => href === detailHref ? {path: detailPath} : null}
        }, {mode: "path"}, {container});
        await navigation.navigate({href: src, open: "top"});
    }
    const {default: definition} = await import("/resources/x-logs" + pagePath);
    const Page = await createPageClassFromJsDefinition(src, context("x-logs", src, src), definition);
    const instance = new Page({src, context: {}, bus});
    const host = document.createElement("main");
    host.setAttribute("src", src);
    (navigation?.getXPage() ?? document.body).append(host);
    const action = label => host.querySelector(`x-button[label="${label}"], x-button[tooltip="${label}"]`)?.shadowRoot.querySelector(".button");
    const record = (id, ...args) => ({id, timestamp: id * 1000 + 5, level: "warn", category: null, args});
    const reply = (index, items, cursor = null) => queries[index].resolve({items, nextCursor: cursor, hasMore: cursor !== null});
    const list = () => host.querySelector(":scope > x-listview");
    const items = () => [...(list()?.querySelectorAll("x-listview-item") ?? [])];
    const rows = () => items().map(element => element.querySelector("x-truncate:last-child")?.text);
    const stackHost = () => navigation?.getXPages()[1];
    const inspector = () => stackHost()?.querySelector("x-object");
    const search = label => list()?.querySelector(`x-listview-head > x-listview-column > x-datafield[placeholder="${label}"]`);
    const date = name => list()?.querySelectorAll('x-listview-head x-datafield[type="datetime-local"]')[name === "From" ? 0 : 1];
    const setField = (field, value, event) => {
        const input = field.shadowRoot.querySelector("input");
        input.value = value;
        input.dispatchEvent(new Event(event, {bubbles: true}));
    };
    const empty = () => host.querySelector('x-empty[label="No matching logs"]');
    const unsubscribe = index => () => subscriptions[index].cleaned++;

    await instance.load();
    check(subscriptions.length === 0, "An unmounted Page subscribed");
    await instance.mount({host});
    const alert = () => host.querySelector('[role="alert"]');
    if (noReader) {
        await until(() => alert()?.message?.includes("No reader provider is configured"), "Disabled reader was not shown");
        check(!host.textContent.includes("No matching logs") && !host.querySelector("x-empty"), "Disabled reader was shown as an empty query");
        await instance.unmount();
        await instance.unload();
        return;
    }
    const nextQuery = async count => until(() => queries.length === count, "Expected query " + count);
    const from = "2025-01-01T00:00:05", to = "2025-01-02T00:00:09";
    const press = async label => {
        await until(() => action(label), "Missing action " + label);
        action(label).click();
    };
    const markup = '<img src="bad" onerror="window.executed = true">';
    const circular = {};
    circular.self = circular;
    const sample = {...record(3, markup, circular, 42n, new Error("stored error"), {unserializable: true},
        new Map([["key", "value"]]), new Set(["value"])), category: "inventory,棚卸し"};
    const {default: recordDefinition} = await import("/resources/x-logs/pages/log-record.js");
    const RecordPage = await createPageClassFromJsDefinition(detailPath, context("x-logs", detailPath, detailPath), recordDefinition);
    const mountDetail = async record => {
        await until(stackHost, "Activating a row did not open the stack");
        const detail = stackHost();
        const url = new URL(detail.src, location.origin);
        check(detail.getAttribute("layout") === "stack" && url.pathname === detailPath
            && url.searchParams.size === 2 && url.searchParams.get("id") === String(record.id)
            && url.searchParams.get("timestamp") === String(record.timestamp), "Stack URL did not identify the selected log record");
        detail.instance = new RecordPage({src: detail.src, context: {}, bus});
        return {ready: detail.instance.load().then(() => detail.instance.mount({host: detail}))};
    };
    const closeDetail = async () => {
        stackHost().dispatchEvent(new Event("close"));
        await until(() => !stackHost() && navigation.stack.length === 1, "Log record stack did not close");
    };
    const verifyInspector = async () => {
        check(!list().querySelector("img") && !window.executed, "Stored text was interpreted as HTML");
        const item = items().find(item => item.value === sample.id);
        check(item.label.includes(".005") && item.querySelector("x-truncate").text.includes(sample.category), "Milliseconds or Unicode category missing");
        const preview = item.querySelector("x-truncate:last-child");
        await until(() => preview.shadowRoot.textContent.includes(markup) && !preview.shadowRoot.querySelector("img"),
            "The message preview did not render as text");
        await until(() => inspector()?.value === sample.args, "Original arguments were not passed to the inspector");
        const nested = () => [...inspector().shadowRoot.querySelectorAll("x-object")];
        await until(() => nested().length === 7 && nested()[2].shadowRoot.textContent.includes("42n")
            && nested()[3].shadowRoot.textContent.includes("stored error") && nested()[4].shadowRoot.textContent.includes("unserializable")
            && nested()[5].shadowRoot.textContent.includes("Map") && nested()[6].shadowRoot.textContent.includes("Set"),
            "Structured arguments did not render");
        nested()[1].expand();
        await until(() => nested()[1].shadowRoot.querySelector("x-object")?.shadowRoot.textContent.includes("[Circular]"), "Circular argument was lost");
        return inspector();
    };

    if (!live) {
        await until(list, "Historical Logs did not render the list directly");
        const pager = host.querySelector("x-pager");
        const match = (index, text, cursor = null) => reply(index, [record(index, text)], cursor);
        const requestPage = index => pager.dispatchEvent(new CustomEvent("change", {detail: {index, size: 100}}));
        const next = () => pagerButton(pager, "next");
        const prev = () => pagerButton(pager, "prev");
        const status = () => host.querySelector('[role="status"]')?.textContent;

        // Verify direct list composition and the initial bounded read.
        check(!host.querySelector("x-logview"), "Historical Logs wrapped the list in x-logview");
        check(["Level", "Category", "Message"].every(label => search(label)?.getAttribute("type") === "search"), "Search header fields are missing");
        await nextQuery(1);
        check(JSON.stringify(queries[0].options) === JSON.stringify({limit: 100, order: "desc"}),
            "Incorrect initial historical query: " + JSON.stringify(queries[0].options));
        check(status() === "Loading logs…", "Incorrect initial loading state: " + status());
        // Supply theme colors and check that each level colors all four cells, including shadow content.
        const rowColors = {
            trace: ["--x-color-text-gray", "rgb(102, 102, 102)"],
            debug: ["--x-color-text", "rgb(48, 48, 48)"],
            info: ["--x-color-primary-dark", "rgb(0, 92, 208)"],
            warn: ["--x-notice-color-warning", "rgb(185, 74, 9)"],
            error: ["--x-notice-color-error", "rgb(175, 14, 28)"]
        };
        for (const [token, color] of Object.values(rowColors)) host.style.setProperty(token, color);
        reply(0, [sample, {...record(2, "older"), level: "error", timestamp: NaN, category: "Uncategorized"},
            ...["trace", "debug", "info"].map((level, index) => ({...record(1 - index, level), level}))], "opaque:older");
        await until(() => rows()[0] === markup && next() && !next().disabled, "Historical order or pager is wrong");
        for (const item of items()) {
            const level = item.querySelector(".level");
            const timestamp = item.shadowRoot.querySelector(".label");
            const columns = [...item.querySelectorAll("x-truncate")].map(cell => cell.shadowRoot.querySelector(".truncate"));
            const severityColor = rowColors[level.textContent][1];
            check([item, timestamp].every(cell => getComputedStyle(cell).color === severityColor), "Severity color does not match " + level.textContent);
            check([level, ...columns].every(cell => getComputedStyle(cell).color === rowColors.trace[1]), "Slotted details should use muted text");
        }
        check(items()[0].icon === "x-warning" && items()[1].label === "Invalid timestamp"
            && items()[1].querySelector("x-truncate").text === "Uncategorized (named category)", "Row formatting is incorrect");
        const selected = items()[0].querySelector("span");
        selected.click();
        check(items()[0].selected && !stackHost() && !host.querySelector("x-object"), "Single click should select the row");
        selected.dispatchEvent(new MouseEvent("dblclick", {bubbles: true, composed: true}));
        const {ready} = await mountDetail(sample);
        check(detailQueries[0].options.from === sample.timestamp && detailQueries[0].options.to === sample.timestamp
            && !detailQueries[0].options.cursor, "Details query did not use the exact timestamp");
        detailQueries[0].resolve({items: [{...sample, id: sample.id + 1}], nextCursor: "same-time", hasMore: true});
        await until(() => detailQueries.length === 2, "Details did not follow the shared timestamp cursor");
        check(detailQueries[1].options.cursor === "same-time", "Details lost the shared timestamp cursor");
        detailQueries[1].resolve({items: [sample], nextCursor: null, hasMore: false});
        await ready;
        await verifyInspector();
        check(stackHost().querySelector("time").dateTime === new Date(sample.timestamp).toISOString()
            && stackHost().textContent.includes(sample.category) && stackHost().textContent.includes(sample.level), "Details metadata did not render");
        await closeDetail();

        // Refresh the same identifier before navigating to a subsequent results page.
        await press("Refresh");
        await nextQuery(2);
        const updated = {...sample, args: ["replacement"]};
        reply(1, [updated], "opaque:older");
        await until(() => rows()[0] === updated.args[0] && items()[0].selected, "Refresh lost the current row or its selection");
        next().click();
        requestPage(1);
        await nextQuery(3);
        check(queries[2].options.cursor === "opaque:older", "Next page lost its opaque cursor");
        await until(() => status() === "Loading page 2…" && pager.index === 0 && rows()[0] === "replacement",
            "The previous page was not retained with its metadata during pagination");

        // Edit the native controls through their bindings and replace an in-flight pagination request.
        await until(() => [search("Level"), search("Message"), date("From"), date("To")].every(field => field.shadowRoot.querySelector("input")),
            "The filter controls did not mount");
        check(date("From").shadowRoot.querySelector("input").step === "1", "The date control lost seconds");
        setField(search("Message"), "f", "input");
        setField(search("Message"), "fa", "input");
        setField(search("Message"), "Failure", "input");
        setField(search("Level"), "WaR", "input");
        setField(search("Category"), "INVEN", "input");
        setField(date("From"), from, "change");
        setField(date("To"), to, "change");
        await until(() => !rows().length && !inspector() && !empty(), "New search kept old records or showed a premature empty state");
        search("Message").shadowRoot.querySelector("input").dispatchEvent(new KeyboardEvent("keydown", {key: "Enter", bubbles: true, composed: true}));
        check(queries.length === 3, "Rapid input was not debounced");
        await nextQuery(4);
        const options = queries[3].options;
        check(!options.cursor && options.levels.join() === "warn" && options.categoryQuery === "INVEN" && options.message === "Failure"
            && options.from === new Date(from).getTime() && options.to === new Date(to).getTime(), "Search did not reset the cursor and combine reactive filters");
        match(3, "filtered result", "filtered:next");
        await until(() => rows()[0] === "filtered result" && !next().disabled, "Filtered first page did not render");
        match(2, "stale page");
        await wait(30);
        check(rows()[0] === "filtered result" && pager.index === 0, "Obsolete pagination replaced the latest search");

        requestPage(-1);
        requestPage(0);
        requestPage(2);
        next().click();
        await nextQuery(5);
        check(queries[4].options.cursor === "filtered:next", "Filtered pagination used the wrong cursor");
        const finalRecord = record(4, "filtered final page");
        reply(4, [finalRecord]);
        await until(() => rows()[0] === "filtered final page" && pager.index === 1 && next().disabled, "Final page did not disable Next");
        items()[0].querySelector("span").click();
        items()[0].dispatchEvent(new KeyboardEvent("keydown", {key: "Enter", bubbles: true, composed: true}));
        const expired = await mountDetail(finalRecord);
        detailQueries[2].resolve({items: [], nextCursor: null, hasMore: false});
        await expired.ready;
        await until(() => stackHost().querySelector('x-empty[label="Log record unavailable"]'), "An expired record did not show an unavailable state");
        await closeDetail();
        check(rows()[0] === "filtered final page" && pager.index === 1 && search("Message").value === "Failure"
            && items()[0].selected && queries.length === 5, "Closing the stack changed the historical list");
        requestPage(2);
        prev().click();
        await nextQuery(6);
        check(!queries[5].options.cursor && queries[5].options.message === options.message, "Previous lost the filter or its cursor");
        match(5, "first page again");
        await until(() => rows()[0] === "first page again" && pager.index === 0, "Previous did not return to the first page");

        // Remount using the same filters, then verify invalid dates and a level with no matches.
        await instance.unmount();
        await instance.mount({host});
        await nextQuery(7);
        check(JSON.stringify(queries[6].options) === JSON.stringify(options), "Filter state was lost on remount");
        match(6, "remounted results", "before-invalid-date");
        await until(() => rows()[0] === "remounted results" && search("Message").shadowRoot.querySelector("input")?.value === "Failure"
            && date("To").shadowRoot.querySelector("input")?.value === to, "Filter controls were not restored");
        setField(date("To"), "2024-12-01T00:00:09", "change");
        await until(() => alert()?.message === "From must be at or before To.", "Reversed dates were not validated");
        check(queries.length === 7 && !empty() && !rows().length, "Invalid dates reached the reader or displayed stale results");
        setField(date("To"), to, "change");
        setField(search("Level"), "fatal", "input");
        await nextQuery(8);
        check(queries[7].options.levels.length === 0 && !queries[7].options.cursor, "Unmatched levels did not request an empty selection");
        reply(7, []);
        await until(empty, "Empty result was not shown");

        await press("Refresh");
        await nextQuery(9);
        queries[8].reject(new Error("Reader unavailable"));
        await until(() => alert()?.message === "Reader unavailable" && !empty(), "Query error was shown as an empty result");
        setField(search("Message"), "pending debounce", "input");
        await instance.unmount();
        await instance.unload();
        await wait(280);
        check(subscriptions.length === 0 && discoveries === 0 && queries.length === 9 && !items().length,
            "Historical Page observed, discovered categories, or queried after disposal");
        return;
    }

    // Check the direct list and controls while the feed waits for its subscription.
    await until(() => subscriptions.length === 1 && list() && host.textContent.includes("Loading logs"), "Live registration or loading state missing");
    check(queries.length === 0, "Query started before subscription registration");
    check(!host.querySelector("x-logview") && ["Level", "Category", "Message"].every(label => search(label)?.getAttribute("type") === "search"),
        "Live Logs is missing the direct list or header searches");
    check(host.querySelector('x-toolbar[slot="header-actions"]') && date("From") && date("To"), "Live Logs is missing its header controls");
    const scrolled = [];
    Element.prototype.scrollIntoView = function () { scrolled.push(this.value); };
    subscriptions[0].resolve(unsubscribe(0));
    await nextQuery(1);
    check(JSON.stringify(queries[0].options) === JSON.stringify({limit: 200, order: "desc"}), "Live query is unbounded or ordered incorrectly");
    subscriptions[0].callback();
    subscriptions[0].callback();
    await wait(30);
    check(queries.length === 1, "Live reads overlapped");
    reply(0, [sample, record(2, "older")]);
    await nextQuery(2);
    reply(1, [sample, record(2, "older")]);
    await until(() => rows()[1] === markup && scrolled.includes(sample.id), "Live records did not render oldest first or follow the tail");
    const diagnosticsBefore = diagnostics.length;
    await wait(50);
    check(queries.length === 2 && discoveries === 0 && diagnostics.length === diagnosticsBefore, "Idle live viewer triggered work");

    // Inspect a stable record while the live list continues to reconcile.
    const row = items()[1].querySelector(".level");
    row.click();
    check(items()[1].selected && !stackHost() && !host.querySelector("x-object"), "Single click should select the live row");
    row.dispatchEvent(new MouseEvent("dblclick", {bubbles: true, composed: true}));
    const {ready} = await mountDetail(sample);
    detailQueries[0].resolve({items: [sample], nextCursor: null, hasMore: false});
    await ready;
    await verifyInspector();
    subscriptions[0].callback();
    await nextQuery(3);
    const nextTail = record(4, "new tail");
    reply(2, [nextTail, record(3, "replacement arguments")]);
    await until(() => rows()[1] === "new tail" && scrolled.includes(nextTail.id), "A moving tail at capacity did not scroll");
    check(inspector()?.value === sample.args, "A live update changed the open record details");
    await closeDetail();
    host.querySelector('input[type="checkbox"]').click();
    await until(() => !list().autoScroll, "Turning off Auto-scroll did not update the list");

    await press("Pause");
    await until(() => subscriptions[0].cleaned === 1, "Pause did not release observation");
    subscriptions[0].callback();
    await wait(30);
    check(queries.length === 3, "Paused callback queried");

    // Faster edits replace an in-flight manual read even while monitoring is paused.
    await press("Refresh");
    await nextQuery(4);
    setField(search("Level"), "WaR", "input");
    setField(search("Category"), "INVEN", "input");
    setField(search("Message"), "fail", "input");
    setField(search("Message"), "failure", "input");
    setField(date("From"), from, "change");
    setField(date("To"), to, "change");
    await until(() => !rows().length && !empty(), "The new filter displayed old rows or a premature empty state");
    reply(3, [record(5, "stale result")]);
    await wait(30);
    check(queries.length === 4 && !rows().length, "A stale read or rapid filter update changed the results");
    await nextQuery(5);
    const options = queries[4].options;
    check(options.limit === 200 && options.order === "desc" && options.levels.join() === "warn" && options.categoryQuery === "INVEN"
        && options.message === "failure" && options.from === new Date(from).getTime() && options.to === new Date(to).getTime(),
        "Live search did not combine the source filters");
    reply(4, [record(6, "failure")]);
    await until(() => rows()[0] === "failure", "Paused filter results did not render");
    check(!scrolled.includes(6), "A result moved the list while Auto-scroll was off");

    setField(date("To"), "2024-12-01T00:00:09", "change");
    await until(() => alert()?.message === "From must be at or before To.", "Reversed live dates were not validated");
    check(queries.length === 5 && !empty(), "Invalid dates reached the reader or showed an empty result");
    setField(date("To"), to, "change");
    setField(search("Level"), "fatal", "input");
    await nextQuery(6);
    check(queries[5].options.levels.length === 0, "An unmatched severity lost its empty selection");
    reply(5, []);
    await until(empty, "Live Logs did not show an empty result");
    await press("Refresh");
    await nextQuery(7);
    check(JSON.stringify(queries[6].options) === JSON.stringify(queries[5].options), "Paused refresh lost the filters");
    reply(6, []);
    host.hidden = true;
    await wait(50);
    host.hidden = false;
    await wait(50);
    check(subscriptions.length === 1, "Visibility changes resumed explicitly paused monitoring");

    // Resume and keep the query criteria across notifications and panel visibility changes.
    await press("Resume");
    await until(() => subscriptions.length === 2, "Resume did not subscribe");
    await press("Pause");
    await press("Resume");
    await until(() => subscriptions.length === 3, "Rapid resume did not subscribe");
    subscriptions[1].resolve(unsubscribe(1));
    subscriptions[2].resolve(unsubscribe(2));
    await until(() => subscriptions[1].cleaned === 1, "Late paused registration leaked");
    await nextQuery(8);
    check(JSON.stringify(queries[7].options) === JSON.stringify(queries[6].options), "Resume lost live filters");
    subscriptions[2].callback();
    reply(7, []);
    await nextQuery(9);
    check(JSON.stringify(queries[8].options) === JSON.stringify(queries[6].options) && discoveries === 0,
        "Notification lost filters or discovered categories");
    reply(8, []);
    host.hidden = true;
    await until(() => subscriptions[2].cleaned === 1, "Hidden Page kept its subscription");
    host.hidden = false;
    await until(() => subscriptions.length === 4, "Visible Page did not resume observation");
    await instance.unmount();
    await instance.unload();
    subscriptions[3].resolve(unsubscribe(3));
    await until(() => subscriptions[3].cleaned === 1, "Disposed Page leaked late registration");
    check(queries.length === 9, "Disposed Page queried after late registration");
}

test("Historical Logs queries, paginates and inspects persisted records through the Page lifecycle", chromiumOnly,
    () => runInChromium(verifyLogsPage, ["historical", "historical&disabled"], {realTime: true}));

test("Pager displays bounded ranges and emits page changes with known or unknown totals", chromiumOnly,
    () => runInChromium(verifyLogsPage, ["pager"], {realTime: true}));

test("Live Logs reconciles a bounded window and releases subscriptions through the Page lifecycle", chromiumOnly,
    () => runInChromium(verifyLogsPage, ["live", "live&disabled"], {realTime: true}));
