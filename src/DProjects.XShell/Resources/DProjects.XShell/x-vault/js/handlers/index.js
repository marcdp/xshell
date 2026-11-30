import HandlerEnv from "./env.js";
import HandlerJson from "./json.js";
import HandlerJsonc from "./jsonc.js";
import HandlerYaml from "./yaml.js";
import HandlerMarkdown from "./markdown.js";
import HandlerOvpn from "./ovpn.js";

const handlers = {env: HandlerEnv, json: HandlerJson, jsonc: HandlerJsonc, yaml: HandlerYaml, markdown: HandlerMarkdown, ovpn: HandlerOvpn};

export function getHandler(format) {
    // Resolve the same format names and extension aliases for the Service and filter.
    if (format === "yml") format = "yaml";
    if (format === "md") format = "markdown";
    return Object.hasOwn(handlers, format) ? {format, Handler: handlers[format]} : undefined;
}
