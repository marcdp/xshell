const normalize = value => String(value ?? "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

export default {
    contract: {
        label: "Search icons",
        description: "Returns selectable icons from the effective module inventories.",
        tags: ["icons", "search"],
        query: {
            parameters: [
                {name: "search", type: "string", default: ""},
                {name: "limit", type: "integer", default: 50, schema: {minimum: 0}}
            ],
            returns: {type: "array"}
        }
    },

    controller({config, resolver}) {
        return {
            query(search = "", limit = 50) {
                // Match inventory metadata and include only identifiers that resolve to the inventoried SVG.
                const term = normalize(search.trim());
                const items = new Map();
                for (const [moduleId, module] of [["xshell", config.xshell], ...Object.entries(config.modules)]) {
                    if (!module?.assets?.path) continue;
                    const prefix = module.assets.path + "/icons/";
                    const moduleText = [moduleId, module.label, module.description, ...(module.tags ?? [])];
                    for (const {path} of module.files ?? []) {
                        if (!path.startsWith(prefix) || !path.endsWith(".svg")) continue;
                        const name = path.slice(prefix.length, -4);
                        if (!name || name.includes("/")) continue;
                        const value = [name, `${moduleId}:${name}`].find(candidate => {
                            const resource = `icon:${candidate}`;
                            return resolver.has(resource) && resolver.resolve(resource)?.path === path;
                        });
                        if (value && !items.has(value) && [name, value, ...moduleText].some(text => normalize(text).includes(term))) {
                            items.set(value, {value, label: name, icon: value, category: moduleId, description: module.label || moduleId});
                        }
                    }
                }
                return [...items.values()].sort((a, b) => a.value < b.value ? -1 : a.value > b.value ? 1 : 0).slice(0, limit);
            }
        };
    }
};
