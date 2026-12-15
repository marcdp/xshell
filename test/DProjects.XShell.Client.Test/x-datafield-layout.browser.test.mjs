import test from "node:test";
import {chromiumOnly, runInChromium} from "./helpers/chromium.mjs";

async function verifyDatafield() {
    const [{createComponentClassFromJsDefinition}, {default: renderer}, {default: proxy}, {default: Events}] = await Promise.all([
        "xshell/loaders/component-js.js", "xshell/render-engines/x-client.js", "xshell/state-engines/proxy.js", "xshell/services/events.js"
    ].map(path => import("/resources/" + path)));
    const check = (condition, message) => { if (!condition) throw new Error(message); };
    let renderError;
    window.addEventListener("error", event => { renderError ??= event.error; });
    window.addEventListener("unhandledrejection", event => { renderError ??= event.reason; });
    const until = async (condition, message) => {
        for (let attempt = 0; attempt < 100; attempt++) {
            if (renderError) throw renderError;
            if (condition()) return;
            await new Promise(resolve => setTimeout(resolve, 10));
        }
        throw new Error(message);
    };

    // Mount the actual definitions with the normal Component renderer and state engine.
    const fileScenario = location.search === "?files";
    const withoutTemp = location.search === "?without-temp";
    const uploads = [];
    const services = {
        config: {app: {basePath: "", baseUrl: location.origin + "/"}, xshell: {}, modules: {x: {defaults: {
            component: {renderEngine: "x-client", stateEngine: "proxy"}
        }}}},
        logger: console,
        bus: {emit() {}},
        modules: {},
        navigation: {},
        temp: {
            upload([file], progress) {
                const {promise, resolve} = Promise.withResolvers();
                const reference = `temp:/${uploads.length}/${file.name}?size=${file.size}`;
                uploads.push({file, progress, resolve, reference});
                return promise;
            },
            async getAbsoluteUrl(reference) { return location.origin + "/temp/" + reference.slice(6); }
        },
        loader: {async load(resource) {
            if (resource === "state-engine:proxy") return proxy;
            if (resource === "render-engine:x-client") return renderer;
            if (typeof resource !== "string" || resource.startsWith("schema:")) return {};
            throw new Error("Unexpected resource " + resource);
        }}
    };
    if (!fileScenario) delete services.temp;
    services.services = {beginScope({context}) {
        const events = new Events({scopeContext: context});
        return {
            has: name => Object.hasOwn(services, name),
            resolve(name) {
                if (name === "temp" && !fileScenario) throw new Error("Temp is not registered");
                return name === "events" ? events : services[name];
            },
            async dispose() { events.dispose(); }
        };
    }};
    for (const name of fileScenario || withoutTemp ? ["x-button", "x-datafield"] : ["x-datafield", "x-datafields", "x-details"]) {
        const file = "/components/" + name + ".js";
        const modulePath = "/_assets/x/current";
        const path = modulePath + file;
        const {default: definition} = await import("/resources/x" + file);
        const context = {resourceName: name, resourcePath: path, resourceDefinition: {moduleId: "x", modulePath}, appBasePath: "", services};
        await createComponentClassFromJsDefinition(path, context, {...definition, meta: {id: name}});
    }

    if (withoutTemp) {
        // Use the ordinary and file controls in the same scope without a registered Temp service.
        const fixture = document.createElement("section");
        fixture.innerHTML = '<x-datafield type="text"></x-datafield><x-datafield type="file" multiple></x-datafield>';
        document.body.append(fixture);
        const [text, file] = fixture.children;
        const reference = "temp:/id/saved%20file.txt?size=7&provider=large";
        text.value = "Ada";
        file.value = [reference];
        await until(() => text.shadowRoot.querySelector("input")?.value === "Ada", "Text field failed to render");
        await until(() => file.shadowRoot.querySelector("li")?.textContent.includes("saved file.txt"), "File metadata was hidden");
        check(!file.shadowRoot.querySelector("li x-anchor"), "Saved metadata had a download link without Temp");

        const input = file.shadowRoot.querySelector('input[type="file"]');
        const data = new DataTransfer();
        data.items.add(new File(["example"], "new.txt"));
        input.files = data.files;
        input.dispatchEvent(new Event("change", {bubbles: true}));
        await until(() => file.shadowRoot.querySelector(".file-rejection").textContent.includes("Enable the x-temp module"),
            "The unavailable upload did not show an actionable message");
        check(file.value.length === 1 && file.value[0] === reference && !input.hasAttribute("aria-disabled"),
            "The unavailable upload changed the selection or left it busy");
        return;
    }

    if (fileScenario) {
        const fixture = document.createElement("section");
        fixture.style.cssText = "width:360px; color-scheme:light; --x-datafield-label-display:block; --x-datafield-border:1px solid gray;"
            + "--x-datafield-border-radius:8px; --x-datafield-padding:.25em; --x-datafield-padding-left:1em;"
            + "--x-datafield-background:light-dark(white, black); --x-color-primary:light-dark(blue, aqua)";
        fixture.innerHTML = `
            <x-datafield type="file" id="standard" label="Standard" accept=".txt"></x-datafield>
            <x-datafield type="file" id="single" class="dropzone" label="Single file" accept=".TXT,application/pdf"></x-datafield>
            <x-datafield type="file" id="multiple" class="dropzone" label="Attachments" multiple accept="image/*,.txt,application/pdf"></x-datafield>
        `;
        document.body.append(fixture);
        const {standard, single, multiple} = Object.fromEntries([...fixture.children].map(element => [element.id, element]));
        multiple.value = [];
        const find = (field, selector) => field.shadowRoot?.querySelector(selector);
        const input = field => find(field, "input[type=file]");
        const zone = field => find(field, ".file-picker");
        const file = (name, type = "") => new File(["content"], name, {type});
        const transfer = files => {
            const data = new DataTransfer();
            for (const file of files) data.items.add(file);
            return data;
        };
        const drag = (target, type, data, relatedTarget = null) => {
            const event = new DragEvent(type, {bubbles:true, cancelable:true, dataTransfer:data, relatedTarget});
            target.dispatchEvent(event);
            return event;
        };
        const select = (field, files) => {
            input(field).files = transfer(files).files;
            input(field).dispatchEvent(new Event("change", {bubbles:true}));
        };
        const remove = (field, id) => [...field.shadowRoot.querySelectorAll("x-button[data-file]")].find(button => button.dataset.file === id);
        const changes = [];
        const fieldChanges = [];
        multiple.addEventListener("change", event => changes.push(event.detail.newValue));
        multiple.addEventListener("datafield:change", event => fieldChanges.push(event.detail.newValue));

        // Check the default control and the variant's themed rendering and keyboard focus.
        await until(() => input(standard) && input(single) && input(multiple), "The file controls did not render");
        check(getComputedStyle(zone(standard)).display === "contents" && getComputedStyle(input(standard)).opacity === "1"
            && getComputedStyle(find(standard, ".file-prompt")).display === "none", "The default picker appearance changed");
        const box = zone(single).getBoundingClientRect();
        const control = input(single).getBoundingClientRect();
        check(getComputedStyle(zone(single)).borderTopStyle === "dashed" && getComputedStyle(zone(single)).borderTopLeftRadius === "8px"
            && box.width - control.width <= 2 && box.height - control.height <= 2, "The native file picker does not cover the drop zone");
        check(find(single, ".file-prompt").textContent === "Drop files here or browse" && find(single, ".file-prompt x-icon").getAttribute("icon") === "x-arrow-up",
            "The variant prompt is missing its text or icon");
        for (const [scheme, color] of [["light", "rgb(0, 0, 255)"], ["dark", "rgb(0, 255, 255)"]]) {
            fixture.style.colorScheme = scheme;
            check(getComputedStyle(find(single, "strong")).color === color, "The browse cue did not follow the " + scheme + " theme");
        }
        single.focus();
        check(single.shadowRoot.activeElement === input(single) && input(single).tabIndex === 0 && input(single).labels[0]?.textContent.includes("Single file")
            && getComputedStyle(zone(single)).outlineStyle === "solid", "The keyboard focus target, label, or focus indicator is missing");

        // Browse with both presentations and preserve the native accept hint and temporary values.
        const text = file("first.TXT");
        check(input(standard).accept === ".txt" && input(single).accept === ".TXT,application/pdf" && input(multiple).multiple, "Native input attributes changed");
        select(standard, [text]);
        check(uploads.length === 1 && uploads[0].file === text && input(standard).files.length === 0, "The native selection was not uploaded and reset");
        uploads[0].resolve([uploads[0].reference]);
        await until(() => standard.value === uploads[0].reference && !input(standard), "The default picker did not retain the selected file");
        await until(() => remove(standard, standard.value)?.shadowRoot?.querySelector("button"), "The default remove button did not render");
        remove(standard, standard.value).shadowRoot.querySelector("button").click();
        await until(() => standard.value === null && input(standard), "The default picker did not return after removal");
        check(!drag(input(standard), "drop", transfer([text])).defaultPrevented, "The default field intercepted a native drop");
        select(single, [text]);
        check(uploads.length === 2, "Browsing from the drop zone did not upload the selected file");
        uploads[1].resolve([uploads[1].reference]);
        await until(() => single.value === uploads[1].reference && !zone(single), "A single selection did not hide the drop zone");
        remove(single, single.value).click();
        await until(() => single.value === null && zone(single), "Removing a single file did not restore the drop zone");

        // Exercise real DOM drag events, accept matching, and the single-selection limit.
        const pdf = file("report", "application/pdf");
        const png = file("photo", "image/png");
        const data = transfer([png, pdf, text]);
        check(drag(input(single), "dragover", data).defaultPrevented, "Dragging files did not enable a drop");
        await until(() => zone(single).classList.contains("drag-over"), "Drag-over feedback did not appear");
        drag(input(single), "dragleave", data, zone(single));
        check(zone(single).classList.contains("drag-over"), "The highlight cleared while still in the drop zone");
        drag(zone(single), "dragleave", data);
        await until(() => !zone(single).classList.contains("drag-over"), "Leaving the drop zone did not clear feedback");
        drag(input(single), "dragenter", data);
        await until(() => zone(single).classList.contains("drag-over"), "Reentering the drop zone did not restore feedback");
        drag(zone(single), "dragend", data);
        await until(() => !zone(single).classList.contains("drag-over"), "Ending the drag did not clear feedback");
        drag(input(single), "dragover", data);
        check(drag(input(single), "drop", data).defaultPrevented, "Dropping files did not suppress the browser's default action");
        await until(() => find(single, "[role=status]").textContent.includes("only one file"), "A mixed single drop did not explain rejected files");
        check(uploads.length === 3 && uploads[2].file === pdf && find(single, "[role=status]").textContent.includes("photo: file type not accepted")
            && !zone(single).classList.contains("drag-over"), "The single drop did not accept just the first matching file or clear feedback");
        uploads[2].resolve([uploads[2].reference]);
        await until(() => single.value === uploads[2].reference, "The single drop did not store its temporary reference");

        // Check concurrent file progress, errors, duplicate names, and removal during the batch.
        const duplicate = file("first.TXT", "text/plain");
        const rejected = file("bad.pdfx", "application/octet-stream");
        drag(input(multiple), "drop", transfer([rejected]));
        await until(() => find(multiple, "[role=status]").textContent.includes("bad.pdfx"), "An entirely rejected drop did not show feedback");
        check(uploads.length === 3 && changes.length === 0, "A rejected drop changed the value or uploaded a file");
        multiple.focus();
        drag(input(multiple), "drop", transfer([png, text, duplicate, pdf]));
        check(uploads.length === 7, "The multiple drop did not accept MIME wildcards, extensions, and exact MIME types");
        await until(() => input(multiple).getAttribute("aria-disabled") === "true", "The busy picker did not announce its unavailable state");
        const activation = new MouseEvent("click", {bubbles:true, cancelable:true});
        input(multiple).dispatchEvent(activation);
        check(activation.defaultPrevented && multiple.shadowRoot.activeElement === input(multiple), "A busy picker allowed activation or lost keyboard focus");
        drag(zone(multiple), "drop", transfer([png]));
        select(multiple, [text]);
        check(uploads.length === 7, "An overlapping drop or native selection started another upload");
        uploads[3].progress({percent:100});
        uploads[4].progress({percent:40});
        await until(() => find(multiple, ".input.file").textContent.includes("99") && find(multiple, ".input.file").textContent.includes("40"),
            "Independent upload progress was not displayed");
        const pending = [...multiple.shadowRoot.querySelectorAll("x-button[data-file]")];
        pending[3].click();
        uploads[5].resolve([uploads[5].reference]);
        uploads[6].resolve([uploads[6].reference]);
        uploads[4].resolve([uploads[4].reference]);
        uploads[3].resolve(["error: HTTP 500"]);
        await until(() => multiple.value.length === 2 && find(multiple, "li.error"), "The batch did not display the error and retain successful files");
        check(changes.length === 1 && fieldChanges.length === 1 && multiple.value[0] === uploads[4].reference && multiple.value[1] === uploads[5].reference
            && find(multiple, "li.error").textContent.includes("error: HTTP 500"), "The batch changed order, restored a removed file, or emitted extra changes");
        check(zone(multiple).getBoundingClientRect().top >= find(multiple, "li.error").getBoundingClientRect().bottom,
            "The multiple drop zone is not below the file list");

        // Both restricted states block browsing, dropping, and removing files.
        for (const attribute of ["disabled", "readonly"]) {
            multiple.setAttribute(attribute, "");
            const ref = multiple.value[0];
            await until(() => input(multiple).disabled && remove(multiple, ref).shadowRoot?.querySelector("button")?.disabled,
                attribute + " did not disable the native picker and removal button");
            drag(zone(multiple), "dragover", data);
            check(drag(zone(multiple), "drop", data).defaultPrevented, attribute + " allowed the browser to handle the drop");
            select(multiple, [text]);
            remove(multiple, ref).click();
            check(uploads.length === 7 && multiple.value.length === 2 && !zone(multiple).classList.contains("drag-over"),
                attribute + " allowed file selection, removal, or drag styling");
            multiple.removeAttribute(attribute);
            await until(() => !input(multiple).disabled, "The picker did not recover after " + attribute);
        }
        find(multiple, "li.error x-button").click();
        remove(multiple, multiple.value[0]).click();
        await until(() => multiple.value.length === 1 && !find(multiple, "li.error"), "Error and selected-file removal did not update the list");
        check(multiple.value[0] === uploads[5].reference && changes.length === 2 && fieldChanges.length === 2,
            "Removing one of two matching filenames removed the wrong reference or emitted extra changes");
        return;
    }

    // Exercise inherited error modes and the grid's slotted-field override.
    const fixture = document.createElement("section");
    fixture.style.cssText = "width:320px; font-size:16px; --x-datafield-label-display:block; --x-datafield-error-color:rgb(200, 0, 0);"
        + "--x-datafield-border:1px solid black; --x-font-size-small:12px; --x-transition-duration:.15s;"
        + "--x-color-text:rgb(10, 20, 30); --x-datafield-background:rgb(230, 240, 250); --x-datafield-border-radius:8px;"
        + "--x-datafield-padding:.25em; --x-datafield-padding-left:1em; --x-card-border:3px solid blue";
    fixture.innerHTML = `
        <x-datafield id="standard" type="text" label="Name" required></x-datafield>
        <x-datafields class="grid"><x-datafield id="grid" type="text" label="Name" required></x-datafield></x-datafields>
        <x-datafield id="collapsible" label="Progress" collapsed collapsible><p>Details</p></x-datafield>
        <x-datafield id="menu" class="menuitem" type="select" label="Status" required></x-datafield>
        <x-details id="details" class="datafield" label="Authentication" description="Manage authentication methods and session settings."><p>Details</p></x-details>
        <x-details id="card" class="card" label="Card" open><p>Details</p></x-details>
    `;
    document.body.append(fixture);

    const field = id => fixture.querySelector("#" + id);
    const find = (id, selector) => field(id).shadowRoot?.querySelector(selector);
    const visible = element => getComputedStyle(element).display !== "none";
    const pointsRight = icon => getComputedStyle(icon).transform === "matrix(0, -1, 1, 0, 0, 0)";
    const pointsDown = icon => getComputedStyle(icon).transform === "none";
    for (const id of ["standard", "grid", "menu"]) {
        await until(() => find(id, ".error-inline") && find(id, ".error-label"), id + " did not render validation errors");
    }
    check(find("grid", ".input").getBoundingClientRect().width > 0, "Slotted grid input is missing");
    check(field("grid").validate().some(error => error.message === "Required"), "Grid validation did not report the required error");

    // Verify the collapse toggle, indicator and transition on the slotted input.
    await until(() => find("collapsible", ".input.slot"), "Collapsible field did not render");
    const collapsibleInput = find("collapsible", ".input.slot");
    const collapsibleBody = collapsibleInput.closest(".input-body");
    const caption = find("collapsible", ".caption");
    const fieldChevron = find("collapsible", ".icon-collapsible");
    check(fieldChevron.getAttribute("icon") === "x-keyboard-arrow-down" && pointsRight(fieldChevron),
        "The collapsed field chevron does not point right");
    check(getComputedStyle(fieldChevron).transitionProperty === "transform" && getComputedStyle(fieldChevron).transitionDuration === "0.15s"
        && getComputedStyle(collapsibleBody).transitionProperty.includes("grid-template-rows"), "The field disclosure lost its transitions");
    check(collapsibleBody.offsetHeight === 0 && getComputedStyle(collapsibleBody).overflow === "hidden", "Initially collapsed field is visible");
    caption.click();
    await until(() => collapsibleBody.offsetHeight > 0 && pointsDown(fieldChevron),
        "Clicking the label did not expand the field and turn its chevron down");
    caption.click();
    await until(() => collapsibleBody.offsetHeight === 0 && pointsRight(fieldChevron),
        "Clicking the label again did not collapse the field and turn its chevron right");

    // Verify disclosure styling, the slotted body, and the disabled toggle in real layout.
    await until(() => find("details", ".content") && find("card", ".content"), "The details variants did not render");
    const header = find("details", ".header"), body = find("details", ".body"), chevron = find("details", ".chevron");
    const content = getComputedStyle(find("details", ".content"));
    check(getComputedStyle(header).color === "rgb(10, 20, 30)" && getComputedStyle(header).gap === "normal", "The details header has incorrect CSS");
    check(content.borderTopWidth === "1px" && content.borderTopColor === "rgb(0, 0, 0)" && content.borderTopLeftRadius === "8px"
        && content.backgroundColor === "rgb(230, 240, 250)" && content.paddingLeft === "16px", "The details datafield variant lost its theme");
    check(getComputedStyle(field("card")).borderTopWidth === "3px" && pointsDown(find("card", ".chevron")), "The card variant did not render open");
    check(getComputedStyle(chevron).transitionProperty === "transform" && getComputedStyle(chevron).transitionDuration === "0.15s"
        && getComputedStyle(body).transitionProperty === "grid-template-rows", "The details disclosure lost its transitions");
    check(chevron.getAttribute("icon") === "x-keyboard-arrow-down" && pointsRight(chevron) && body.offsetHeight === 0,
        "Details did not start collapsed with its chevron pointing right");
    const toggle = () => header.dispatchEvent(new MouseEvent("click", {bubbles:true, cancelable:true}));
    toggle();
    await until(() => body.hasAttribute("open") && body.offsetHeight > 0 && pointsDown(chevron),
        "Details did not reveal its body and turn its chevron down");
    field("details").setAttribute("disabled", "");
    check(toggle(), "The disabled disclosure handled its header event");
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    check(body.hasAttribute("open") && pointsDown(chevron), "The disabled disclosure collapsed");
    field("details").removeAttribute("disabled");
    toggle();
    await until(() => !body.hasAttribute("open") && body.offsetHeight === 0 && pointsRight(chevron),
        "Details did not hide its body and turn its chevron right");

    // Check layout independently of the selected error presentation.
    for (const mode of ["inline", "label"]) {
        fixture.style.setProperty("--x-datafield-error-display", mode);
        for (const id of ["standard", "grid", "menu"]) {
            for (const placement of ["inline", "label"]) {
                const error = find(id, ".error-" + placement);
                check(visible(error) === (id !== "grid" && placement === mode), id + " has incorrect " + mode + " error visibility");
            }
        }
        const gridInput = getComputedStyle(find("grid", ".input"));
        check(gridInput.borderTopColor === "rgb(200, 0, 0)" && gridInput.color === "rgb(200, 0, 0)", "Grid invalid styling was lost");
        check(find("standard", ".input").getBoundingClientRect().top >= find("standard", "label").getBoundingClientRect().bottom,
            "The standard field should stack its label and input");

        const label = find("menu", "label");
        const labelRect = label.getBoundingClientRect();
        const input = find("menu", ".input").getBoundingClientRect();
        const text = label.querySelector(".label");
        const error = find("menu", ".error-" + mode).getBoundingClientRect();
        check(labelRect.width === 96 && Math.abs(labelRect.left - field("menu").getBoundingClientRect().left - 9.6) < 0.1,
            "Menu label width or margin changed");
        check(Math.abs(parseFloat(getComputedStyle(label).paddingTop) - 6.4) < 0.1 && input.top === labelRect.top
            && input.left === labelRect.right && input.right === field("menu").getBoundingClientRect().right,
            "Menu label and input no longer share one row");
        check(getComputedStyle(text).fontWeight === "400" && getComputedStyle(text, "::after").content === '":"', "Menu label styling was lost");
        check(mode === "inline" ? error.top >= input.bottom : error.top >= labelRect.bottom && error.right <= input.left,
            "Menu error interferes with the label and input row");
    }

    field("grid").value = "Ada";
    await until(() => !find("grid", ".error-inline"), "Correcting the grid value did not clear the error");
    check(getComputedStyle(find("grid", ".input")).borderTopColor === "rgb(0, 0, 0)", "Correcting the value did not clear invalid styling");
}

test("x-datafield preserves grid and menu layout, and x-datafield and x-details disclose with themed, animated indicators", chromiumOnly, async () => {
    await runInChromium(verifyDatafield, [""], {realTime: true});
});

test("x-datafield browses and drops files with native controls, restrictions, and consistent upload state", chromiumOnly, async () => {
    await runInChromium(verifyDatafield, ["files"], {realTime: true});
});

test("x-datafield remains usable without Temp and explains why file uploads are unavailable", chromiumOnly, async () => {
    await runInChromium(verifyDatafield, ["without-temp"], {realTime: true});
});
