import test from "node:test";
import {chromiumOnly, runInChromium} from "./helpers/chromium.mjs";

test("Chromium ignores transition and model events from a Component's obsolete render", chromiumOnly, async () => {
    await runInChromium(async () => {
        const {createComponentClassFromJsDefinition} = await import("/resources/xshell/loaders/component-js.js");
        const {default: createRenderEngine} = await import("/resources/xshell/render-engines/x-client.js");
        const {default: createStateEngine} = await import("/resources/xshell/state-engines/proxy.js");
        const {default: Services} = await import("/resources/xshell/services.js");
        const {default: Logger} = await import("/resources/xshell/services/logger.js");
        const config = {modules: {test: {defaults: {component: {stateEngine: "proxy", renderEngine: "x-client"}}}}};
        const loader = {async load(resource) {
            if (resource === "render-engine:x-client") return createRenderEngine;
            if (resource === "state-engine:proxy") return createStateEngine;
            return {};
        }};
        const bus = {emit() {}};
        const services = new Services({config, loader, contracts: {}, resolver: {}, bus});
        const context = {resourceDefinition: {moduleId: "test"}, services: {config, loader, modules: {}, services, logger: new Logger({})}};
        const transitions = [];
        const errors = [];
        const frames = [];
        window.requestAnimationFrame = callback => frames.push(callback);
        const render = () => frames.splice(0).forEach(callback => callback());
        window.addEventListener("error", event => errors.push(event.message));
        const tag = "x-late-render-test";
        await createComponentClassFromJsDefinition("late-render.js", context, {
            meta: {id: tag},
            template: '<div x-on:transitionend="onTransitionEnd"><input x-model="state.value"></div>',
            state: {value: "initial"},
            controller() {
                return {onTransitionEnd({event}) { transitions.push(event.target.isConnected); }};
            }
        }, {});
        const component = document.body.appendChild(document.createElement(tag));
        render();
        const oldPanel = component.shadowRoot.querySelector("div");
        oldPanel.dispatchEvent(new TransitionEvent("transitionend", {propertyName: "transform"}));

        // Dispatch the same events on nodes retained across a real DOM disconnect and reconnect.
        component.remove();
        oldPanel.dispatchEvent(new TransitionEvent("transitionend", {propertyName: "transform"}));
        document.body.appendChild(component);
        render();
        const panel = component.shadowRoot.querySelector("div");
        const input = panel.querySelector("input");
        const oldInput = oldPanel.querySelector("input");
        oldInput.value = "stale";
        oldInput.dispatchEvent(new Event("change"));
        oldPanel.dispatchEvent(new TransitionEvent("transitionend", {propertyName: "transform"}));
        render();
        const valueAfterStaleEvent = input.value;

        // Exercise the current listeners and deliver a delayed transition after final disposal.
        input.value = "current";
        input.dispatchEvent(new Event("change"));
        panel.dispatchEvent(new TransitionEvent("transitionend", {propertyName: "transform"}));
        render();
        const activeValue = component._state.value;
        await component.unload();
        panel.dispatchEvent(new TransitionEvent("transitionend", {propertyName: "transform"}));
        if (errors.length || String(transitions) !== "true,true" || valueAfterStaleEvent !== "initial" || activeValue !== "current") {
            throw new Error(JSON.stringify({errors, transitions, valueAfterStaleEvent, activeValue}));
        }
    }, ["late-render-events"]);
});
