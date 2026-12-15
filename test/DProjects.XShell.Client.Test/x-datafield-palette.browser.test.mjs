import assert from "node:assert/strict";
import {mkdtemp, readFile, rm} from "node:fs/promises";
import {createServer} from "node:http";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {setTimeout as delay} from "node:timers/promises";
import test from "node:test";
import {chromiumOnly, withChromiumPage} from "./helpers/chromium.mjs";

async function mountFixture() {
    // Load the actual component and its parent binding through the client renderer.
    const [{createComponentClassFromJsDefinition}, {default: renderer, parseTemplate}, {default: proxy}, {default: Events}, {default: datafield}, {default: forms}] = await Promise.all([
        "xshell/loaders/component-js.js", "xshell/render-engines/x-client.js", "xshell/state-engines/proxy.js", "xshell/services/events.js",
        "x/components/x-datafield.js", "x-demo/pages/01-components/03-forms.js"
    ].map(path => import("/resources/" + path)));
    parseTemplate(forms.template);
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
        state: {color:"#ffffff", colors:[
            {value:"#ffffff", label:"White"},
            {value:"red", label:"Red", disabled:true},
            {value:"rgb(37, 99, 235)", label:"Blue", icon:"x-add"},
            {value:"url(/not-a-color)", label:"Invalid color"}
        ]},
        template: `
            <x-datafield type="radios" class="palette" id="palette" label="Color" required x-prop:domain="state.colors" x-model="state.color"></x-datafield>
            <x-datafield type="radios" class="palette" id="disabled" domain="#ffffff=White|blue=Blue" disabled x-prop:value="state.color"></x-datafield>
            <x-datafield type="radios" class="palette" id="readonly" domain="#ffffff=White|blue=Blue" readonly x-prop:value="state.color"></x-datafield>
            <x-datafield type="text" id="editor" x-model="state.color"></x-datafield>
            <x-datafield type="radios" id="ordinary" domain="a=Alpha|b=Beta" value="a"></x-datafield>
            <x-datafield type="radios" class="segmented" id="segmented" domain="a=Alpha|b=Beta" value="a"></x-datafield>
            <output x-text="state.color"></output>`
    };
    const modulePath = "/_assets/x/current";
    for (const [name, definition] of [["x-datafield", datafield], ["x-test-palette", fixture]]) {
        const path = modulePath + "/components/" + name + ".js";
        const context = {resourceName:name, resourcePath:path, resourceDefinition:{moduleId:"x", modulePath}, appBasePath:"", services};
        await createComponentClassFromJsDefinition(path, context, {...definition, meta:{id:name}});
    }

    // Make the shadow controls available for native keyboard and pointer checks.
    const host = document.body.appendChild(document.createElement("x-test-palette"));
    host.style.cssText = "--x-color-primary:blue; --x-color-white:white; --x-color-black:black; --x-datafield-background:white;"
        + "--x-datafield-border:1px solid gray; --x-datafield-color-placeholder:#656f88; --x-datafield-border-focus:black";
    globalThis.field = id => host.shadowRoot.getElementById(id);
    globalThis.input = (id, index = 0) => field(id)?.shadowRoot?.querySelectorAll("input")[index];
    globalThis.label = (id, index = 0) => input(id, index).labels[0];
    globalThis.model = () => host.shadowRoot.querySelector("output").textContent;
}

test("radio palettes preserve native selection, reactive models and input restrictions", chromiumOnly, async () => {
    // Serve unbundled XShell modules to an isolated real browser.
    const root = new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/", import.meta.url);
    const server = createServer(async (request, response) => {
        const path = new URL(request.url, "http://localhost").pathname;
        if (path === "/") return response.writeHead(200, {"Content-Type":"text/html"}).end(`<!doctype html><script type="module">await (${mountFixture})();</script>`);
        if (path === "/favicon.ico") return response.writeHead(204).end();
        if (/^\/resources\/[\w./-]+\.js$/.test(path)) {
            try {
                const content = await readFile(new URL(path.slice("/resources/".length), root));
                return response.writeHead(200, {"Content-Type":"text/javascript"}).end(content);
            } catch {}
        }
        response.writeHead(404).end();
    });
    const profile = await mkdtemp(join(tmpdir(), "xshell-palette-"));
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
            const press = async (key, windowsVirtualKeyCode) => {
                for (const type of ["keyDown", "keyUp"]) await page.send("Input.dispatchKeyEvent", {type, key, code:key, windowsVirtualKeyCode});
            };
            const click = async (id, index) => {
                const {x, y} = await page.evaluate(`(() => {
                    const rect = label('${id}', ${index}).getBoundingClientRect();
                    return {x:rect.x + rect.width / 2, y:rect.y + rect.height / 2};
                })()`);
                for (const type of ["mousePressed", "mouseReleased"]) {
                    await page.send("Input.dispatchMouseEvent", {type, x, y, button:"left", clickCount:1});
                }
            };
            await page.send("Page.navigate", {url:`http://127.0.0.1:${server.address().port}/`});
            await until("globalThis.input && input('palette', 3) && input('readonly', 1) && input('disabled', 1) && input('segmented', 1) && input('editor')");

            // Verify swatch presentation, the invalid-color fallback, tooltips and native accessible names.
            assert.deepEqual(await page.evaluate(`[0, 2, 3].map(index => {
                const swatch = label('palette', index), style = getComputedStyle(swatch);
                return [style.backgroundColor, style.borderRadius, swatch.parentElement.title, swatch.style.getPropertyValue('--swatch-color')];
            })`), [
                ["rgb(255, 255, 255)", "50%", "White", "#ffffff"],
                ["rgb(37, 99, 235)", "50%", "Blue", "rgb(37, 99, 235)"],
                ["rgb(255, 255, 255)", "50%", "Invalid color", ""]
            ]);
            assert.equal(await page.evaluate("getComputedStyle(label('palette')).borderTopWidth"), "1px");
            assert.equal(await page.evaluate("getComputedStyle(label('palette'), '::after').content"), '""');
            assert.deepEqual(await page.evaluate(`(() => {
                const container = getComputedStyle(input('palette').closest('.radios'));
                return [container.display, container.flexWrap, container.borderTopWidth, container.backgroundColor];
            })()`), ["flex", "wrap", "1px", "rgb(255, 255, 255)"]);
            assert.ok((await page.send("Accessibility.getFullAXTree")).nodes.some(node => node.role?.value === "radio" && node.name?.value === "Blue"));

            // Tab enters the checked radio; ArrowRight skips the disabled option and updates the parent model.
            await page.evaluate(`globalThis.changes = []; field('palette').addEventListener('change', event => changes.push(event.detail))`);
            await press("Tab", 9);
            assert.equal(await page.evaluate("field('palette').shadowRoot.activeElement === input('palette')"), true);
            assert.equal(await page.evaluate("getComputedStyle(label('palette')).outlineWidth"), "2px");
            await press("ArrowRight", 39);
            await until("model() === 'rgb(37, 99, 235)' && input('palette', 2).checked");
            assert.equal(await page.evaluate("field('palette').shadowRoot.activeElement === input('palette', 2)"), true);
            await click("palette", 0);
            await until("model() === '#ffffff' && input('palette').checked");
            assert.deepEqual(await page.evaluate("changes"), [
                {oldValue:"#ffffff", newValue:"rgb(37, 99, 235)"}, {oldValue:"rgb(37, 99, 235)", newValue:"#ffffff"}
            ]);

            // Neither disabled nor readonly static-domain swatches accept pointer/keyboard activation.
            for (const id of ["disabled", "readonly"]) {
                await click(id, 1);
                assert.deepEqual(await page.evaluate(`(() => {
                    input('${id}', 1).focus();
                    return [field('${id}').value, input('${id}').checked, input('${id}', 1).disabled, field('${id}').shadowRoot.activeElement];
                })()`), ["#ffffff", true, true, null]);
            }
            await page.evaluate("field('readonly').value = 'blue'");
            await until("input('readonly', 1).checked && input('readonly', 1).disabled");
            await page.evaluate("field('editor').value = ''");
            await until("model() === '' && !input('palette').checked");
            assert.equal(await page.evaluate("field('palette').validate()[0]?.message"), "Required");
            await page.evaluate("field('editor').value = 'rgb(37, 99, 235)'");
            await until("input('palette', 2).checked && model() === 'rgb(37, 99, 235)'");
            assert.equal(await page.evaluate("field('palette').validate().length"), 0);

            // Ordinary and segmented radios retain their distinct visuals and both remain selectable.
            assert.deepEqual(await page.evaluate(`['ordinary','segmented'].map(id => [
                getComputedStyle(input(id)).opacity, getComputedStyle(label(id)).backgroundColor,
                getComputedStyle(label(id).querySelector('.label')).clipPath, label(id, 1).parentElement.title
            ])`), [["1", "rgba(0, 0, 0, 0)", "none", ""], ["0", "rgb(0, 0, 255)", "none", ""]]);
            for (const id of ["ordinary", "segmented"]) {
                await click(id, 1);
                await until(`field('${id}').value === 'b' && input('${id}', 1).checked`);
            }
        });
    } finally {
        server.close();
        await rm(profile, {recursive:true, force:true, maxRetries:3});
    }
});
