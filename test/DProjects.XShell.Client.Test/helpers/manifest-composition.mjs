import { readFileSync } from "node:fs";
import vm from "node:vm";

import { moduleSelectionKey, withModuleSelectionLock } from "../../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/utils/module.js";

export const hostScript = source => source.replace(/^import .+;\r?\n/m, "");
const bootstrap = hostScript( readFileSync(new URL("../../../src/DProjects.XShell/Resources/DProjects.XShell/bootstrap/index.js", import.meta.url), "utf8"));
// Evaluate the host's internal functions without starting the browser application.
const host = vm.compileFunction(
    bootstrap.replace(/\/\/ main\s+main\(\);\s*$/, "return { createModuleSelection, loadRepositories, loadModuleManifest, moduleSelectionKey, resolveModuleGraph, orderModuleGraph, mergeManifests, fillModuleDefaults };"),
    ["document", "moduleSelectionKey", "withModuleSelectionLock"]
)({ querySelectorAll: () => [] }, moduleSelectionKey, withModuleSelectionLock);
export const { createModuleSelection, loadRepositories, loadModuleManifest, resolveModuleGraph, orderModuleGraph, fillModuleDefaults } = host;
export { moduleSelectionKey };

const normalize = bootstrap.match(/^        function normalizeUrl\([\s\S]*?^        \}\r?\n        function normalizeManifest\([\s\S]*?^        \}/m)[0];
const resolverRules = bootstrap.slice(
    bootstrap.indexOf("function fillXShellResolverRules(config)"),
    bootstrap.indexOf("config = fillXShell(config);")
).trim();

export const fillResolverRules = vm.runInNewContext("(" + resolverRules + ")");

export function mergeManifests(modules, app) {
    const graph = { root: app, selectedModules: new Map(modules.map(module => [module.name, module])), installed: [] };
    return host.mergeManifests(orderModuleGraph(graph).order);
}

export function normalizeManifest(manifest, module, appBaseUrl = "https://example.test/") {
    return vm.runInNewContext(normalize + "\nnormalizeManifest(manifest, module)", { URL, manifest, module, appBaseUrl });
}
