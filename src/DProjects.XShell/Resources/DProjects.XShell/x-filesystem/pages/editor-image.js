import EditorSession from "../js/editor-session.js";

export default {
    contract: {
        description: "Image viewer",
        properties: {
            src: { type: "string", default: null, state: true, query: true, description: "Raw provider URL or named:<name> filesystem reference." },
            path: { type: "string", default: null, state: true, query: true }
        }
    },

    meta: {
        title: "Image viewer",
        classes: ["layout-fill"]
    },

    style: `
        .viewer {display:flex; flex-direction:column; height:100%; min-height:0; overflow:hidden;}
        .toolbar {display:flex; align-items:center; gap:.3em; flex:1;}
        .toolbar span {padding-left:.5em;}
        .viewport {display:flex; flex:1; min-width:0; min-height:0; overflow:auto; overscroll-behavior:contain;}
        .image-stage {position:relative; flex:none; margin:auto;}
        .image-stage img {position:absolute; top:50%; left:50%; display:block; max-width:none; max-height:none; transform-origin:center; cursor:grab; user-select:none; -webkit-user-drag:none;}
        .image-stage img.dragging {cursor:grabbing;}
        x-notice {margin: var(--x-layout-stack-page-padding-vertical) var(--x-layout-stack-page-padding-horizontal) var(--x-layout-stack-page-padding-vertical) var(--x-layout-stack-page-padding-horizontal);}
    `,

    template: `
        <x-toolbar class="toolbar" slot="header-actions" x-if="!state.error">
            <x-button icon="x-substract" command="zoomOut" class="round light"></x-button>
            <span>{{ state.label }}</span>
            <x-button icon="x-add" command="zoomIn" class="round light"></x-button>
            <x-button label="100%" command="actualSize" class="light"></x-button>
            <x-button label="Fit" command="fit" class="light"></x-button>
            <x-button icon="x-rotate" command="rotate" class="round light"></x-button>
            <span x-if="state.naturalWidth">
                {{ state.naturalWidth }} × {{ state.naturalHeight }} px            
            </span>
            <span style="flex:1"></span>
            <x-button tooltip="Print" icon="x-print" command="print" class="round light" x-if="state.canPrint"></x-button>
        </x-toolbar>

        <x-notice x-if="state.error" type="error" x-attr:message="state.error"></x-notice>
        <div class="viewer" x-else>
            
            <div class="viewport">
                <div class="image-stage"
                     x-if="state.url && !state.error"
                     x-style:width="state.stageWidth + 'px'"
                     x-style:height="state.stageHeight + 'px'">

                    <img x-attr:src="state.url"
                         x-style:width="state.width + 'px'"
                         x-style:height="state.height + 'px'"
                         x-style:transform="'translate(-50%, -50%) rotate(' + state.rotation + 'deg)'"
                         x-on:load="onImageLoaded"
                         x-on:error="onImageError"
                         x-on:wheel.prevent="onImageWheel"
                         x-on:pointerdown="onPointerDown"
                         x-on:pointermove="onPointerMove"
                         x-on:pointerup="onPointerUp"
                         x-on:pointercancel="onPointerUp"
                         x-on:lostpointercapture="onPointerUp"
                         draggable="false">
                </div>
            </div>
        </div>
    `,

    state: {
        src: null,
        path: null,
        url: null,
        error: "",
        fit: true,
        zoom: 1,
        label: "Fit",
        rotation: 0,
        naturalWidth: 0,
        naturalHeight: 0,
        fileSize: 0,
        width: 0,
        height: 0,
        stageWidth: 0,
        stageHeight: 0,
        canPrint: false
    },

    controller({state, page, services, postRender}) {
        let session = null;
        let opening = null;
        let readUrl = null;
        let viewport = null;
        let resizeObserver = null;
        let revision = 0;
        let disposed = false;
        let drag = null;

        let zoomFrame = 0;
        let zoomAnchor = null;

        const updateSize = () => {
            if (!state.naturalWidth || !state.naturalHeight) return;

            const rotated = state.rotation % 180 !== 0;
            const w = rotated ? state.naturalHeight : state.naturalWidth;
            const h = rotated ? state.naturalWidth : state.naturalHeight;

            if (state.fit && viewport?.clientWidth && viewport?.clientHeight) {
                state.zoom = Math.min(
                    1,
                    viewport.clientWidth / w,
                    viewport.clientHeight / h
                );
            }

            state.width = Math.round(state.naturalWidth * state.zoom);
            state.height = Math.round(state.naturalHeight * state.zoom);
            state.stageWidth = rotated ? state.height : state.width;
            state.stageHeight = rotated ? state.width : state.height;
            state.label = state.fit ? "Fit" : Math.round(state.zoom * 100) + "%";
        };

        const stopDrag = () => {
            if (!drag) return;

            const { element, pointerId } = drag;
            drag = null;
            element.classList.remove("dragging");

            if (element.hasPointerCapture(pointerId)) {
                element.releasePointerCapture(pointerId);
            }
        };

        const cancelZoomAnchor = () => {
            if (zoomFrame) cancelAnimationFrame(zoomFrame);
            zoomFrame = 0;
            zoomAnchor = null;
        };

        const applyZoomAnchor = () => {
            zoomFrame = 0;

            const anchor = zoomAnchor;
            zoomAnchor = null;

            if (!anchor || disposed || anchor.revision !== revision || !viewport) return;

            const stage = viewport.querySelector(".image-stage");
            if (!stage) return;

            const rect = stage.getBoundingClientRect();

            // Keep the same image point beneath the cursor.
            viewport.scrollLeft += rect.left + anchor.x * rect.width - anchor.clientX;
            viewport.scrollTop += rect.top + anchor.y * rect.height - anchor.clientY;
        };

        return {
            load() {
                // Let the viewer mount while a filter may be waiting for input.
                page.label = state.path?.split("/").pop() ?? "Image viewer";
                page.description = state.path;
                void this.refresh();
            },
            async refresh() {
                // Invalidate previous opens and reset the view while replacing its session.
                if (disposed) return;
                opening?.abort();
                const request = new AbortController();
                opening = request;
                const id = ++revision;
                const {src, path} = state;

                stopDrag();
                cancelZoomAnchor();
                resizeObserver?.disconnect();
                viewport = null;

                state.url = null;
                state.error = "";
                state.naturalWidth = 0;
                state.naturalHeight = 0;
                state.rotation = 0;
                state.zoom = 1;
                state.canPrint = false;
                state.fit = true;
                state.label = "Fit";

                try {
                    await this.releaseSession();
                    if (id !== revision) return;
                    const opened = await EditorSession.open(services, {src, path, editor: "image", signal: request.signal});
                    if (id !== revision) {
                        await opened.dispose();
                        return;
                    }
                    session = opened;

                    // Obtain a display URL and retain its handle until the viewer closes or refreshes.
                    const result = await opened.getReadUrl({signal: request.signal});
                    if (id !== revision) {
                        result.dispose?.();
                        return;
                    }
                    readUrl = result;
                    state.fileSize = opened.entry.length ?? 0;
                    state.canPrint = !opened.transformed;
                    state.url = result.url;

                } catch (error) {
                    if (id !== revision) return;
                    await this.releaseSession().catch(() => {});
                    if (id !== revision) return;
                    state.error = error?.message || "Unable to open image.";
                    if (error?.name === "AbortError") postRender("close");
                } finally {
                    if (opening === request) opening = null;
                }
            },
            async releaseSession() {
                // Release the display URL even if disposing the filter session fails.
                const current = session;
                const url = readUrl;
                session = null;
                readUrl = null;
                try {
                    url?.dispose?.();
                } finally {
                    await current?.dispose();
                }
            },
            close() {
                page.close();
            },

            // image events
            onImageLoaded({ event }) {
                // Ignore image events from a view that is being replaced.
                if (!state.url || event.target.getAttribute("src") !== state.url) return;
                state.naturalWidth = event.target.naturalWidth;
                state.naturalHeight = event.target.naturalHeight;

                viewport = event.target.closest(".viewport");

                resizeObserver?.disconnect();
                resizeObserver = new ResizeObserver(() => {
                    if (state.fit) updateSize();
                });

                if (viewport) resizeObserver.observe(viewport);
                this.fit();
            },

            onImageError({event}) {
                if (state.url && event.target.getAttribute("src") === state.url) state.error = "Unable to display image.";
            },

            // mouse wheel: zoom around the pointer position
            onImageWheel({ event }) {
                if (!state.naturalWidth || !event.deltaY || !viewport) return;

                const stage = event.currentTarget.parentElement;
                const rect = stage.getBoundingClientRect();

                if (!rect.width || !rect.height) return;

                // Position of the cursor within the current image.
                // Normalized coordinates also work with 90-degree rotation.
                zoomAnchor = {
                    x: (event.clientX - rect.left) / rect.width,
                    y: (event.clientY - rect.top) / rect.height,
                    clientX: event.clientX,
                    clientY: event.clientY,
                    revision
                };

                const delta = event.deltaY *
                    (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 800 : 1);

                stopDrag();
                this.zoom(Math.exp(-delta * 0.002));

                // XShell renders state changes on the next animation frame.
                // Adjust scrolling after the new image dimensions are rendered.
                if (!zoomFrame) {
                    zoomFrame = requestAnimationFrame(applyZoomAnchor);
                }
            },

            // drag-to-pan
            onPointerDown({ event }) {
                if (event.pointerType !== "mouse" || event.button !== 0 || !viewport) return;

                if (viewport.scrollWidth <= viewport.clientWidth &&
                    viewport.scrollHeight <= viewport.clientHeight) return;

                event.preventDefault();
                stopDrag();

                drag = {
                    pointerId: event.pointerId,
                    element: event.currentTarget,
                    x: event.clientX,
                    y: event.clientY,
                    scrollLeft: viewport.scrollLeft,
                    scrollTop: viewport.scrollTop
                };

                event.currentTarget.setPointerCapture(event.pointerId);
                event.currentTarget.classList.add("dragging");
            },

            onPointerMove({ event }) {
                if (!drag || drag.pointerId !== event.pointerId || !viewport) return;

                viewport.scrollLeft = drag.scrollLeft - (event.clientX - drag.x);
                viewport.scrollTop = drag.scrollTop - (event.clientY - drag.y);
            },

            onPointerUp({ event }) {
                if (drag?.pointerId === event.pointerId) stopDrag();
            },

            // zoom
            fit() {
                cancelZoomAnchor();
                state.fit = true;
                updateSize();
            },

            actualSize() {
                cancelZoomAnchor();
                state.fit = false;
                state.zoom = 1;
                updateSize();
            },

            zoom(factor) {
                if (!state.naturalWidth) return;

                state.zoom = Math.max(.05, Math.min(16, state.zoom * factor));
                state.fit = false;
                updateSize();
            },

            zoomIn() {
                cancelZoomAnchor();
                this.zoom(1.25);
            },

            zoomOut() {
                cancelZoomAnchor();
                this.zoom(.8);
            },

            // rotation
            rotate() {
                cancelZoomAnchor();
                state.rotation = (state.rotation + 90) % 360;
                updateSize();
            },

            // printing
            async print() {
                const current = session;
                if (!current || !state.url || !state.canPrint) return;

                const win = window.open("", "_blank");
                if (!win) {
                    state.error = "Pop-up blocked.";
                    return;
                }

                let printUrl = null;
                const cleanup = () => {
                    printUrl?.dispose?.();
                    printUrl = null;
                };

                win.addEventListener("pagehide", cleanup, { once: true });
                win.addEventListener("afterprint", () => {
                    cleanup();
                    win.close();
                }, { once: true });

                try {
                    const img = win.document.createElement("img");
                    const sheet = new win.CSSStyleSheet();

                    sheet.replaceSync(`
                        @page {margin:12mm;}
                        body {margin:0; display:flex; justify-content:center;}
                        img {max-width:100%; max-height:100vh; object-fit:contain;}
                    `);

                    win.document.adoptedStyleSheets = [sheet];
                    win.document.body.appendChild(img);

                    printUrl = await current.getReadUrl();

                    if (win.closed) {
                        cleanup();
                        return;
                    }

                    await new Promise((resolve, reject) => {
                        img.onload = resolve;
                        img.onerror = () => reject(new Error("Image load failed"));
                        img.src = printUrl.url;
                    });

                    if (!win.closed) {
                        win.focus();
                        win.print();
                    }
                } catch (error) {
                    cleanup();
                    if (!win.closed) win.close();
                    if (session === current) state.error = error.message;
                }
            },

            unmount() {
                stopDrag();
                cancelZoomAnchor();
                resizeObserver?.disconnect();
                resizeObserver = null;
                viewport = null;
            },

            async unload() {
                // Invalidate pending opens before releasing URLs and filter credentials.
                disposed = true;
                revision++;
                opening?.abort();
                opening = null;
                stopDrag();
                cancelZoomAnchor();
                resizeObserver?.disconnect();
                state.url = null;
                await this.releaseSession();
            }
        };
    }
};
