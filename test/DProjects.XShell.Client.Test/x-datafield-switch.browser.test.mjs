import assert from "node:assert/strict";
import {mkdtemp, readFile, rm} from "node:fs/promises";
import {createServer} from "node:http";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {setTimeout as delay} from "node:timers/promises";
import test from "node:test";
import {chromiumOnly, withChromiumPage} from "./helpers/chromium.mjs";

async function mountFixture() {
    const [{createComponentClassFromJsDefinition}, {default: renderer}, {default: proxy}, {default: Events}] = await Promise.all([
        "xshell/loaders/component-js.js", "xshell/render-engines/x-client.js", "xshell/state-engines/proxy.js", "xshell/services/events.js"
    ].map(path => import("/resources/" + path)));
    const services = {
        config: {app:{basePath:"", baseUrl:location.origin + "/"}, xshell:{}, modules:{x:{defaults:{component:{renderEngine:"x-client", stateEngine:"proxy"}}}}},
        logger: console,
        bus: {emit() {}},
        modules: {},
        navigation: {},
        timer: window,
        loader: {async load(resource) {
            if (resource === "state-engine:proxy") return proxy;
            if (resource === "render-engine:x-client") return renderer;
            return {};
        }}
    };
    services.services = {beginScope({context}) {
        const events = new Events({scopeContext:context});
        return {resolve: name => name === "events" ? events : services[name], async dispose() { events.dispose(); }};
    }};
    const fixture = {
        state: {enabled:false, notifications:false},
        template: `
            <x-datafield type="checkbox" class="switch" id="enabled" label="Enabled" required x-model="state.enabled"></x-datafield>
            <x-datafield type="checkbox" class="switch" id="secondary" label="Notifications" label-secondary="Enable notifications"></x-datafield>
            <x-datafield type="checkbox" class="switch" id="disabled" label="Disabled" disabled></x-datafield>
            <x-datafield type="checkbox" class="switch" id="readonly" label="Readonly" readonly x-prop:value="true"></x-datafield>
            <x-datafield type="checkbox" id="standard" label-secondary="Standard checkbox"></x-datafield>
            <x-datafield type="checkboxes" class="switch" id="group" domain="a=Group choice"></x-datafield>
            <output x-text="state.enabled"></output>
            <x-listview view="list" id="list">
                <x-listview-body>
                    <x-listview-item id="row" label="Notifications">
                        <x-switch id="standalone" slot="right" label="Enable notifications in list" x-model="state.notifications"></x-switch>
                    </x-listview-item>
                </x-listview-body>
            </x-listview>
            <output id="notifications" x-text="state.notifications"></output>`
    };
    const modulePath = "/_assets/x/current";
    for (const name of ["x-datafield", "x-switch", "x-listview-item", "x-listview-body", "x-listview", "x-test-switch"]) {
        const file = "/components/" + name + ".js";
        const path = modulePath + file;
        const definition = name === "x-test-switch" ? fixture : (await import("/resources/x" + file)).default;
        const context = {resourceName:name, resourcePath:path, resourceDefinition:{moduleId:"x", modulePath}, appBasePath:"", services};
        await createComponentClassFromJsDefinition(path, context, {...definition, meta:{id:name}});
    }

    // Expose the fixture controls to DevTools so Space uses Chromium's native activation path.
    const host = document.body.appendChild(document.createElement("x-test-switch"));
    host.style.cssText = "color-scheme:light; --x-color-primary:light-dark(blue, aqua); --x-color-text-gray:light-dark(gray, silver);"
        + "--x-color-text-inverse:light-dark(white, black); --x-transition-duration:150ms; --x-datafield-label-display:block";
    globalThis.field = id => host.shadowRoot.getElementById(id);
    globalThis.input = id => field(id)?.shadowRoot?.querySelector("input");
    globalThis.model = () => host.shadowRoot.querySelector("output").textContent;
    globalThis.themedHost = host;
}

test("datafield and list-item switches keep native checkbox activation and binding", chromiumOnly, async () => {
    const root = new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/", import.meta.url);
    const html = `<!doctype html><script type="module">await (${mountFixture})();</script>`;
    const server = createServer(async (request, response) => {
        const path = new URL(request.url, "http://localhost").pathname;
        if (path === "/") return response.writeHead(200, {"Content-Type":"text/html"}).end(html);
        if (path === "/favicon.ico") return response.writeHead(204).end();
        if (/^\/resources\/[\w./-]+\.js$/.test(path)) {
            try {
                const content = await readFile(new URL(path.slice("/resources/".length), root));
                return response.writeHead(200, {"Content-Type":"text/javascript"}).end(content);
            } catch {}
        }
        response.writeHead(404).end();
    });
    const profile = await mkdtemp(join(tmpdir(), "xshell-switch-"));
    try {
        await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
        await withChromiumPage(profile, async page => {
            const until = async expression => {
                for (let attempt = 0; attempt < 100; attempt++) {
                    if (await page.evaluate(expression)) return;
                    await delay(20);
                }
                assert.fail("Timed out waiting for " + expression);
            };
            const press = async (key, code, windowsVirtualKeyCode) => {
                for (const type of ["keyDown", "keyUp"]) {
                    await page.send("Input.dispatchKeyEvent", {type, key, code, windowsVirtualKeyCode});
                }
            };
            await page.send("Page.navigate", {url:`http://127.0.0.1:${server.address().port}/`});
            await until("globalThis.input && input('group') && input('readonly') && input('enabled').role === 'switch'");

            // Compare the switch with native checkboxes and verify the checked state in the accessibility tree.
            assert.deepEqual(await page.evaluate(`['enabled','standard','group'].map(id => [input(id).type, input(id).role, getComputedStyle(input(id)).appearance])`),
                [["checkbox", "switch", "none"], ["checkbox", null, "auto"], ["checkbox", null, "auto"]]);
            assert.deepEqual(await page.evaluate(`[getComputedStyle(input('enabled')).backgroundColor,
                getComputedStyle(input('enabled'), '::before').transform, getComputedStyle(input('enabled')).transitionDuration]`),
                ["rgb(128, 128, 128)", "none", "0.15s"]);
            const accessibleSwitch = async name => (await page.send("Accessibility.getFullAXTree")).nodes
                .find(node => node.role?.value === "switch" && node.name?.value === name);
            const checked = node => node?.properties?.find(property => property.name === "checked")?.value.value;
            assert.equal(checked(await accessibleSwitch("Enabled")), "false");
            assert.ok(await accessibleSwitch("Enable notifications"));
            assert.equal(await page.evaluate("field('enabled').validate()[0]?.message"), "Required");
            await page.evaluate(`globalThis.changes = []; field('enabled').addEventListener('change', event => changes.push(event.detail))`);
            await press("Tab", "Tab", 9);
            assert.equal(await page.evaluate("field('enabled').shadowRoot.activeElement === input('enabled')"), true);
            assert.equal(await page.evaluate(`getComputedStyle(input('enabled')).outlineStyle`), "solid");
            await press(" ", "Space", 32);
            await until("model() === 'true' && getComputedStyle(input('enabled')).backgroundColor === 'rgb(0, 0, 255)'");
            assert.equal(checked(await accessibleSwitch("Enabled")), "true");
            assert.match(await page.evaluate(`getComputedStyle(input('enabled'), '::before').transform`), /^matrix\(1, 0, 0, 1, [1-9]/);
            assert.equal(await page.evaluate("field('enabled').validate().length"), 0);

            // Check theme and motion preferences, then clear by keyboard and verify event details.
            await page.evaluate("themedHost.style.colorScheme = 'dark'");
            await until("getComputedStyle(input('enabled')).backgroundColor === 'rgb(0, 255, 255)'");
            await page.send("Emulation.setEmulatedMedia", {features:[{name:"prefers-reduced-motion", value:"reduce"}]});
            await until("getComputedStyle(input('enabled'), '::before').transitionDuration === '0s'");
            assert.equal(await page.evaluate("getComputedStyle(input('enabled')).transitionDuration"), "0s");
            await press(" ", "Space", 32);
            await until("model() === 'false'");
            assert.deepEqual(await page.evaluate("changes"), [{oldValue:false, newValue:true}, {oldValue:true, newValue:false}]);
            assert.equal(await page.evaluate("field('enabled').validate()[0]?.message"), "Required");

            // Preserve secondary-label activation and restrictions, and update semantics when the class changes.
            assert.deepEqual(await page.evaluate(`['disabled','readonly'].map(id => {
                input(id).focus(); input(id).click();
                return [input(id).disabled, input(id).checked, field(id).shadowRoot.activeElement === input(id)];
            })`), [[true, false, false], [true, true, false]]);
            assert.equal(await page.evaluate("input('secondary').labels[0].click(); field('secondary').value"), true);
            await page.evaluate("field('enabled').classList.remove('switch')");
            await until("input('enabled').role === null && getComputedStyle(input('enabled')).appearance === 'auto'");
            await page.evaluate("field('enabled').classList.add('switch')");
            await until("input('enabled').role === 'switch'");

            // A standalone switch occupies its track and toggles without activating its containing list item.
            await until("input('standalone') && field('standalone').assignedSlot?.name === 'right'");
            assert.deepEqual(await page.evaluate(`(() => {
                const toggle = field('standalone'), track = input('standalone');
                const css = getComputedStyle(track);
                return [css.margin, css.padding, css.borderTopWidth, toggle.offsetWidth === track.offsetWidth];
            })()`), ["0px", "0px", "0px", true]);
            assert.equal(checked(await accessibleSwitch("Enable notifications in list")), "false");
            await page.evaluate(`
                globalThis.rowEvents = [];
                globalThis.switchChanges = [];
                for (const type of ['select', 'activate']) field('list').addEventListener(type, () => rowEvents.push(type));
                field('standalone').addEventListener('change', event => switchChanges.push(event.detail));
                field('standalone').focus();
                input('standalone').click();
            `);
            await until("field('notifications').textContent === 'true'");
            assert.equal(await page.evaluate("field('standalone').shadowRoot.activeElement === input('standalone')"), true);
            await press("Enter", "Enter", 13);
            await press(" ", "Space", 32);
            await until("field('notifications').textContent === 'false'");
            assert.deepEqual(await page.evaluate("switchChanges"), [{oldValue:false, newValue:true}, {oldValue:true, newValue:false}]);
            assert.deepEqual(await page.evaluate("[field('row').selected, rowEvents]"), [false, []]);
        });
    } finally {
        server.close();
        await rm(profile, {recursive:true, force:true, maxRetries:3});
    }
});
