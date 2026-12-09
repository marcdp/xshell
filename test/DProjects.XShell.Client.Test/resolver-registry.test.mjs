import assert from "node:assert/strict";
import test from "node:test";

import Resolver from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/resolver.js";
import Loader from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/loader.js";
import Navigation from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/navigation.js";
import Areas from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/areas.js";

function createResolver(resolver = {}, baseUrl = "https://example.test/apps/demo/") {
    return new Resolver({config: {app: {baseUrl}, xshell: {resolver}}});
}

test("resolver expands captured text literally, once per authored occurrence", () => {
    const resolver = createResolver({
        icon: {"{name}": {src: "/icons/{name}.svg"}},
        asset: {"{first}|{second}": {src: "/{first}/{second}/{first}/%7Bsecond%7d/{missing}?value={second}#preview"}}
    });

    for (const [name, serialized] of [["$&", "$&"], ["$$", "$$"], ["$1", "$1"], ["$`", "$%60"], ["$'", "$'"], ["two words", "two%20words"]]) {
        const {path, url} = resolver.resolve("icon:" + name);
        assert.equal(path, `/icons/${name}.svg`);
        assert.equal(url, `https://example.test/apps/demo/icons/${serialized}.svg`);
    }

    const {path, url} = resolver.resolve("asset:{second}|end?ignored=yes#ignored");
    assert.equal(path, "/{second}/end/{second}/%7Bsecond%7d/{missing}?value=end#preview");
    assert.equal(url, "https://example.test/apps/demo/%7Bsecond%7D/end/%7Bsecond%7D/%7Bsecond%7d/%7Bmissing%7D?value=end#preview");
});

for (const mount of ["/", "/apps/demo/"]) {
    test(`resolver serializes locations under application mount ${mount}`, () => {
        const baseUrl = "https://example.test" + mount;
        const resolver = createResolver({
            page: {"demo:/{path}": {src: "/_assets/demo/1.0.hash/{path}?view=%2Ffull#details"}},
            resource: {
                "{value}": {src: "{value}"},
                "prefixed:{value}": {src: "/{value}"},
                "web:{name}": {src: "http://cdn.example.test/{name}?q=%20#top"},
                "secure:{name}": {src: "https://cdn.example.test/{name}"},
                "file:{name}": {src: "file:///D:/external/{name}.js"},
                "inline:{value}": {src: "static:{value}"},
                "module": {src: "data:text/javascript,export%20default%2042"}
            }
        }, baseUrl);

        assert.deepEqual(locations("page:demo:/pages/Order Details.js?ignored=true#logical"), [
            "/_assets/demo/1.0.hash/pages/Order Details.js?view=%2Ffull#details",
            baseUrl + "_assets/demo/1.0.hash/pages/Order%20Details.js?view=%2Ffull#details"
        ]);
        assert.deepEqual(locations("resource:web:two words"), [null, "http://cdn.example.test/two%20words?q=%20#top"]);
        assert.deepEqual(locations("resource:secure:two words"), [null, "https://cdn.example.test/two%20words"]);
        assert.deepEqual(locations("resource:file:two words"), [null, "file:///D:/external/two%20words.js"]);
        assert.deepEqual(locations("resource:inline:item=two words "), [null, "static:item=two words "]);
        assert.deepEqual(locations("resource:module"), [null, "data:text/javascript,export%20default%2042"]);

        for (const [value, serialized] of [
            ["/api/customers", "/api/customers"], ["//other.test/api", "//other.test/api"],
            ["https://other.test/api", "https://other.test/api"], ["data:text/plain,value", "data:text/plain,value"],
            ["\\\\other.test/api", "//other.test/api"], ["../outside", "outside"], ["%2e%2e/outside", "outside"],
            ["already%20encoded/end ", "already%20encoded/end%20"], ["encoded%2Fseparator", "encoded%2Fseparator"]
        ]) {
            assert.deepEqual(locations("resource:" + value), [value, baseUrl + serialized], value);
            assert.deepEqual(locations("resource:prefixed:" + value), ["/" + value, baseUrl + serialized], value);
        }

        function locations(resource) {
            const {path, url} = resolver.resolve(resource);
            return [path, url];
        }
    });
}

test("resolver keeps the drive and directory of a Windows file base URL", () => {
    const resolver = createResolver({item: {"{name}": {src: "/files/{name}?#"}}}, "file:///D:/mount/nested/");
    assert.equal(resolver.resolve("item:entry name").url, "file:///D:/mount/nested/files/entry%20name?#");
});

test("resolver preserves startup, dynamic and exact rule precedence", () => {
    const resolver = createResolver({item: {
        "start-{right}": {src: "/startup/{right}"},
        "{left}-end": {src: "/fallback/{left}"},
        "start-fixed": {src: "/exact"}
    }});

    assert.equal(resolver.resolve("item:start-end").path, "/startup/end");
    resolver.addDefinition("item:start-{word}", {src: "/dynamic/{word}"});
    resolver.addDefinition("item:start-fixed", {src: "/duplicate"});
    assert.equal(resolver.resolve("item:start-end?query#fragment").path, "/dynamic/end");
    assert.equal(resolver.resolve("item:start-fixed").path, "/exact");
    assert.equal(resolver.has("item:start-fixed?query#fragment"), true);
});

test("resolved definitions are independent immutable snapshots and remain available to custom loaders", async t => {
    const fetch = t.mock.method(globalThis, "fetch", () => assert.fail("Resolving metadata must not fetch the resource"));
    const key = Symbol("custom key");
    const details = Object.assign(Object.create(null), {enabled: true, extra: undefined, count: 7n, [key]: key});
    const options = {items: [details]};
    const loaderSource = "export default class { load(url, context) { return {url, context}; } }";
    const configured = {src: "/items/{name}", moduleId: "demo", modulePath: "/items",
        loader: "data:text/javascript," + encodeURIComponent(loaderSource), options, custom: {label: "Item"}};
    const resolver = createResolver({item: {"{name}": configured}});
    const registration = {src: "/registered/{name}", options};
    resolver.addDefinition("dynamic:{name}", registration);
    const original = resolver.resolve("item:entry");

    configured.src = "/changed";
    registration.src = "/also-changed";
    options.items.push("new");
    details.enabled = false;
    configured.custom.label = "Changed";
    assert.equal(Object.isFrozen(configured), false);
    assert.equal(Object.isFrozen(details), false);

    const {definition} = original;
    assert.equal(Object.hasOwn(definition, "regexp"), false);
    assert.equal(Object.isFrozen(definition), true);
    assert.throws(() => { definition.src = "/changed"; }, TypeError);
    assert.throws(() => { definition.options.items.push("new"); }, TypeError);
    assert.throws(() => { definition.options.items[0].enabled = false; }, TypeError);
    assert.equal(Object.getPrototypeOf(definition.options.items[0]), null);
    assert.deepEqual({...definition.options.items[0]}, {enabled: true, extra: undefined, count: 7n, [key]: key});
    assert.equal(definition.custom.label, "Item");
    assert.equal(resolver.resolve("dynamic:entry").path, "/registered/entry");
    assert.equal(resolver.resolve("dynamic:entry").definition.options.items.length, 1);
    assert.strictEqual(resolver.resolve("item:entry").definition, definition);
    assert.deepEqual(resolver.resolve("item:entry"), original);

    const loader = new Loader({resolver, bus: {emit() {}}}, {appBasePath: "/apps/demo", xshellAssetsPath: ""});
    assert.deepEqual(loader.registry, []);
    assert.equal(fetch.mock.callCount(), 0);
    const loaded = await loader.load("item:entry?option=yes");
    assert.equal(loaded.url, original.url);
    assert.equal(loaded.context.resource, "item:entry?option=yes");
    assert.strictEqual(loaded.context.resourceDefinition, definition);
});

test("programmatic rules reject metadata without an immutable data representation", () => {
    const resolver = createResolver();
    for (const options of [new Map(), new Date(), {callback() {}}, {get value() { throw new Error("evaluated"); }}]) {
        assert.throws(() => resolver.addDefinition("item:{name}", {src: "/{name}", options}), /Resolver metadata/);
    }
    assert.deepEqual(resolver.registry, []);
});

test("resolver registry snapshots expose rule metadata without mutable definitions", () => {
    const resolver = new Resolver({ config: { app: { basePath: "/app", baseUrl: "https://example.test/app/" }, xshell: { resolver: {} } } });
    const before = resolver.registry;
    assert.deepEqual(before, []);

    resolver.addDefinition("icon:{name}", { src: "/icons/{name}.svg", loader: "icon-svg", cache: true });
    const after = resolver.registry;
    assert.equal(Object.isFrozen(after), true);
    assert.equal(Object.isFrozen(after[0]), true);
    assert.equal(after[0].loader, "icon-svg");
    assert.equal(after[0].src, "/icons/{name}.svg");
    assert.equal(Object.hasOwn(after[0], "url"), false);
    assert.equal(Object.hasOwn(after[0], "regexp"), false);
    assert.throws(() => { after[0].src = "/changed"; }, TypeError);
    assert.deepEqual(before, []);
    const result = resolver.resolve("icon:check");
    assert.equal(result.path, "/icons/check.svg");
    assert.equal(result.url, "https://example.test/app/icons/check.svg");
});

test("resolver resolves absolute URL rules without a logical application path", () => {
    const resolver = new Resolver({ config: { app: { basePath: "/app", baseUrl: "https://example.test/app/" }, xshell: { resolver: {} } } });

    resolver.addDefinition("icon:{name}", { src: "https://cdn.example.test/icons/{name}.svg", loader: "icon-svg", cache: true });

    const result = resolver.resolve("icon:check");
    assert.equal(result.path, null);
    assert.equal(result.url, "https://cdn.example.test/icons/check.svg");
});

test("resolver patterns preserve literal text and capture named placeholders", () => {
    const resolver = new Resolver({ config: { app: { basePath: "/app", baseUrl: "https://example.test/app/" }, xshell: { resolver: {} } } });

    resolver.addDefinition("icon:x-{name}", { src: "/icons/x-{name}.svg" });
    resolver.addDefinition("page:/_assets/demo/{path}.js", { src: "/_assets/demo/{path}.js" });
    resolver.addDefinition("resource:{group}-{name}", { src: "/resources/{group}/{name}.js" });
    resolver.addDefinition("literal:x+([*|{name}.js", { src: "/literal/{name}.js" });

    assert.equal(resolver.resolve("icon:x-check").path, "/icons/x-check.svg");
    const page = resolver.resolve("page:/_assets/demo/orders/details.js");
    assert.equal(page.definition.src, "/_assets/demo/{path}.js");
    assert.equal(page.path, "/_assets/demo/orders/details.js");
    assert.equal(page.url, "https://example.test/app/_assets/demo/orders/details.js");
    const grouped = resolver.resolve("resource:admin-dashboard-panel");
    assert.equal(grouped.path, "/resources/admin/dashboard-panel.js");
    assert.equal(grouped.url, "https://example.test/app/resources/admin/dashboard-panel.js");
    assert.equal(resolver.has("literal:x+([*|demo.js"), true);
    assert.equal(resolver.has("literal:xxxdemo.js"), false);
    assert.equal(resolver.registry.find(definition => definition.resource === "page:/_assets/demo/{path}.js").resource, "page:/_assets/demo/{path}.js");
});

test("resolver gives name and path placeholders safe unambiguous semantics", () => {
    const resolver = new Resolver({ config: { app: { basePath: "/app", baseUrl: "https://example.test/app/" }, xshell: { resolver: {
        dataset: {
            "x-demo:{name}": { src: "/_assets/x-demo/datasets/{name}.json", loader: "dataset-url" },
            "x-demo:/{path}": { src: "/_assets/x-demo/{path}", loader: "dataset-url" }
        },
        page: { "x-demo:/{path}": { src: "/_assets/x-demo/{path}", loader: "page-js" } },
        component: { "x:{name}": { src: "/_assets/x/components/{name}.js", loader: "component-js" } },
        icon: { "x-file": { src: "/icons/x-file.svg", loader: "icon-svg" } },
        esm: {
            "{name}": { src: "/modules/{name}.js", loader: "esm-js" },
            "x-demo:/{path}": { src: "/_assets/x-demo/{path}", loader: "esm-js" }
        }
    } } } });

    const cases = [
        ["dataset:x-demo:countries", "/_assets/x-demo/datasets/countries.json", "dataset-url"],
        ["dataset:x-demo:/datasets/countries.json", "/_assets/x-demo/datasets/countries.json", "dataset-url"],
        ["page:x-demo:/pages/index.js", "/_assets/x-demo/pages/index.js", "page-js"],
        ["component:x:x-button", "/_assets/x/components/x-button.js", "component-js"],
        ["dataset:x-demo:/crm/customers.json", "/_assets/x-demo/crm/customers.json", "dataset-url"],
        ["icon:x-file", "/icons/x-file.svg", "icon-svg"],
        ["esm:xshell", "/modules/xshell.js", "esm-js"]
    ];
    for (const [resource, path, loader] of cases) {
        assert.equal(resolver.has(resource), true, resource);
        const result = resolver.resolve(resource);
        assert.equal(result.path, path, resource);
        assert.equal(result.url, "https://example.test/app" + path, resource);
        assert.equal(result.definition.loader, loader, resource);
    }

    const invalid = [
        "dataset:x-demo:crm/customers",
        "dataset:x-demo:../config",
        "dataset:x-demo:.",
        "dataset:x-demo:..",
        "dataset:x-demo:crm\\customers",
        "dataset:x-demo:%2e%2e",
        "dataset:x-demo:/crm/../config.json",
        "dataset:x-demo:/crm//customers.json",
        "dataset:x-demo:/crm\\customers.json",
        "dataset:x-demo:/%2e%2e/config.json",
        "dataset:x-demo:/crm/%2f/config.json",
        "dataset:x-demo:/crm/./customers.json",
        "dataset:x-demo:/.",
        "dataset:x-demo:/..",
        "dataset:x-demo:",
        "dataset:x-demo:/",
        "dataset:x-demo://crm/customers.json",
        "dataset:x-demo:/crm/customers.json/"
    ];
    const originalError = console.error;
    console.error = () => {};
    try {
        for (const resource of invalid) {
            assert.equal(resolver.has(resource), false, resource);
            assert.equal(resolver.resolve(resource), null, resource);
        }
    } finally {
        console.error = originalError;
    }

    const suffixedCases = [
        ["dataset:x-demo:countries", "/_assets/x-demo/datasets/countries.json"],
        ["dataset:x-demo:countries?page=2", "/_assets/x-demo/datasets/countries.json"],
        ["dataset:x-demo:countries#section", "/_assets/x-demo/datasets/countries.json"],
        ["dataset:x-demo:countries?page=2#section", "/_assets/x-demo/datasets/countries.json"],
        ["page:x-demo:/pages/home.js?mode=edit", "/_assets/x-demo/pages/home.js"],
        ["esm:x-demo:/utils/formatter.js#export", "/_assets/x-demo/utils/formatter.js"],
        ["icon:x-file?theme=dark#preview", "/icons/x-file.svg"]
    ];
    for (const [resource, path] of suffixedCases) {
        assert.equal(resolver.has(resource), true, resource);
        const result = resolver.resolve(resource);
        assert.equal(result.path, path, resource);
        assert.equal(result.url, "https://example.test/app" + path, resource);
    }

    const invalidSuffixedCases = [
        "dataset:x-demo:missing/invalid",
        "dataset:x-demo:../config?page=2",
        "dataset:x-demo:/crm/../config.json#section"
    ];
    const originalSuffixedError = console.error;
    console.error = () => {};
    try {
        for (const resource of invalidSuffixedCases) {
            assert.equal(resolver.has(resource), false, resource);
            assert.equal(resolver.resolve(resource), null, resource);
        }
    } finally {
        console.error = originalSuffixedError;
    }
});

test("resolver rejects invalid placeholder grammar", () => {
    const resolver = new Resolver({ config: { app: { basePath: "/app", baseUrl: "https://example.test/app/" }, xshell: { resolver: {} } } });
    const invalidPatterns = [
        ["icon:{}", "empty placeholder name"],
        ["icon:{bad-name}", "invalid placeholder name 'bad-name'"],
        ["icon:{name", "unmatched '{'"],
        ["icon:name}", "unmatched '}'"],
        ["icon:{a}{b}", "adjacent placeholders"],
        ["icon:{name}-{name}", "duplicate placeholder 'name'"]
    ];

    for (const [pattern, reason] of invalidPatterns) {
        assert.throws(() => resolver.addDefinition(pattern, { src: "/resource.js" }), new RegExp(reason));
    }
});

test("navigation and areas keep their domain-specific inspection APIs", () => {
    assert.equal("registry" in Navigation.prototype, false);
    assert.equal("registry" in Areas.prototype, false);
});
