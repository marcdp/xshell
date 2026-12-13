import assert from "node:assert/strict";
import test from "node:test";
import { normalizeConfiguration } from "./helpers/module-index-composition.mjs";

test("configuration URL expressions distinguish manifest, virtual asset, and application URLs", () => {
    const module = { name: "app", indexUrl: "https://cdn.test/config/app/index.json", assetsPath: "/_assets/app/1.0.0.dev" };
    const normalized = normalizeConfiguration({
        physical: "url:./theme.css",
        shared: "url:../shared.css",
        moduleRelative: "./theme.css",
        moduleRoot: "/styles/theme.css",
        appRelative: "app:/images/logo.png",
        placeholder: "/styles/{name}.css",
        absolute: "https://static.test/styles.css"
    }, module, "https://example.test/console/");

    assert.deepEqual({ ...normalized }, {
        physical: "https://cdn.test/config/app/theme.css",
        shared: "https://cdn.test/config/shared.css",
        moduleRelative: "/_assets/app/1.0.0.dev/theme.css",
        moduleRoot: "/_assets/app/1.0.0.dev/styles/theme.css",
        appRelative: "https://example.test/console/images/logo.png",
        placeholder: "/_assets/app/1.0.0.dev/styles/{name}.css",
        absolute: "https://static.test/styles.css"
    });
});
