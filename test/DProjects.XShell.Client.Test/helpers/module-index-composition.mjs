import { readFileSync } from "node:fs";
import vm from "node:vm";

export { moduleSelectionKey } from "../../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/utils/module.js";

export const frameworkPath = new URL("../../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/bootstrap/index.js", import.meta.url);
export const frameworkScript = readFileSync(frameworkPath, "utf8").replace(/^export /gm, "");

// Evaluate the selected framework's internals without starting an application.
const framework = vm.compileFunction(frameworkScript +
    "\nreturn { createModuleSelection, loadRepositories, loadModuleIndex, extendModuleGraph, splitModuleIndex, composeConfiguration, fillModuleDefaults, isConfigurationObject };"
)();
export const { createModuleSelection, loadRepositories, loadModuleIndex, extendModuleGraph, fillModuleDefaults } = framework;

// Exercise the normalizer with the application base and logical declaring path supplied by the test.
const normalize = vm.compileFunction(
    frameworkScript.match(/^        function normalizeUrl\([\s\S]*?^        \}\r?\n        function normalizeConfiguration\([\s\S]*?^        \}/m)[0] +
        "\nreturn normalizeConfiguration(manifest, module, declaringPath);",
    ["manifest", "module", "appBaseUrl", "declaringPath"]
);
const resolverRules = frameworkScript.slice(
    frameworkScript.indexOf("function fillXShellResolverRules(config)"),
    frameworkScript.indexOf("config = fillXShell(config);")
).trim();

export const fillResolverRules = vm.runInNewContext("(" + resolverRules + ")", { isConfigurationObject: framework.isConfigurationObject });

export function composeModuleIndexes(modules, app, applicationXShell) {
    const selected = new Map(modules.map(module => [module.name, module]));
    const order = [selected.get("xshell")], visited = new Set(["xshell"]);
    function visit(module) {
        if (visited.has(module.name)) return;
        visited.add(module.name);
        for (const id of Object.keys(module.dependencies ?? {})) visit(selected.get(id));
        order.push(module);
    }
    visit(app);
    return framework.composeConfiguration(order.map(module => {
        const { definition, shared } = framework.splitModuleIndex({ id: module.name, ...module.manifest }, module.indexUrl);
        if (module.assetsPath !== undefined) {
            definition.assets = { ...definition.assets, path: module.assetsPath };
            if (module.assetsUrl !== undefined) definition.assets.url = module.assetsUrl;
        }
        if (module.indexUrl !== undefined) definition.configUrl = module.indexUrl;
        return { ...module, shared, definition };
    }), applicationXShell);
}

export function normalizeConfiguration(manifest, module, appBaseUrl = "https://example.test/", declaringPath) {
    return normalize(manifest, module, appBaseUrl, declaringPath);
}
