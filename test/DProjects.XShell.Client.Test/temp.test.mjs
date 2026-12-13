import assert from "node:assert/strict";
import { test } from "node:test";
import Temp from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/temp.js";

const endpoint = "https://example.test/host/temp/uploads";
const firstId = "a".repeat(64), secondId = "b".repeat(64);
const expiration = 2 ** 31;

function installTransport(t, control, sendPart) {
    t.mock.method(globalThis, "fetch", control);
    globalThis.document = {baseURI: "https://example.test/host/"};

    // Simulate only the browser transport so tests exercise the real Temp service.
    globalThis.XMLHttpRequest = class extends EventTarget {
        upload = new EventTarget();
        headers = {};

        open(method, url) {
            Object.assign(this, {method, url});
        }
        setRequestHeader(name, value) {
            this.headers[name] = value;
        }
        send(body) {
            Promise.resolve().then(() => sendPart(this, body)).catch(error => {
                // Surface fixture assertions to the test even if the service handles the transport failure.
                this.dispatchEvent(new Event("error"));
                queueMicrotask(() => { throw error; });
            });
        }
        progress(loaded) {
            this.upload.dispatchEvent(Object.assign(new Event("progress"), {loaded, lengthComputable: true}));
        }
        respond(status, statusText = "") {
            Object.assign(this, {status, statusText});
            this.dispatchEvent(new Event("load"));
        }
    };
    t.after(() => {
        delete globalThis.document;
        delete globalThis.XMLHttpRequest;
    });
}

function initialized(id, partSize, size) {
    return Response.json({id, partSize, partCount: Math.ceil(size / partSize), expiration}, {status: 201});
}

test("Temp applies one protocol to concurrent empty, single-part and multi-part files with ordered results", async t => {
    const ids = { "large.bin": firstId, "small.txt": secondId, "empty.txt": "c".repeat(64) };
    const seen = new Map(), progress = [], finished = [];
    let releaseFirst;
    const holdFirst = new Promise(resolve => { releaseFirst = resolve; });
    installTransport(t, async (url, {method, headers, body}) => {
        if (url === endpoint && method === "POST") {
            const {filename, size, partSize} = JSON.parse(body);
            assert.equal(partSize, 4 * 1024 * 1024);
            assert.equal(headers["Content-Type"], "application/json");
            assert.equal(headers["X-Upload-Id"], undefined);
            return initialized(ids[filename], 3, size);
        }
        assert.equal(method, "POST");
        assert.equal(url, endpoint + "/complete");
        const id = headers["X-Upload-Id"];
        if (id === firstId) assert.deepEqual(seen.get(id), ["abc", "def", "g"]);
        if (id === secondId) {
            assert.deepEqual(seen.get(id), ["xy"]);
            releaseFirst();
        }
        if (id === ids["empty.txt"]) assert.equal(seen.has(id), false);
        assert.equal(progress.some(event => ids[event.name] === id && event.percent === 100), false);
        finished.push(id);
        return new Response(" unchanged " + id + "\n", {status: 201});
    }, async (xhr, body) => {
        assert.equal(xhr.method, "PUT");
        assert.equal(xhr.headers["Content-Type"], "application/octet-stream");
        const id = xhr.headers["X-Upload-Id"];
        const parts = seen.get(id) ?? [];
        assert.equal(xhr.url, endpoint + "/parts/" + (parts.length + 1));
        if (id === firstId && parts.length === 0) await holdFirst;
        parts.push(await body.text());
        seen.set(id, parts);
        xhr.progress(body.size);
        xhr.respond(204);
    });
    const files = [new File(["abcdefg"], "large.bin"), new File(["xy"], "small.txt"), new File([], "empty.txt")];
    const temp = new Temp({}, {url: "temp/"});
    const result = await temp.upload(new Set(files), event => progress.push(event));
    assert.deepEqual(result, files.map(file => " unchanged " + ids[file.name] + "\n"));
    assert.notEqual(finished[0], firstId);
    for (const file of files) {
        const events = progress.filter(event => event.name === file.name);
        assert.deepEqual(events.at(-1), {name: file.name, total: file.size, loaded: file.size, percent: 100});
        assert.equal(events.filter(event => event.percent === 100).length, 1);
        assert.ok(events.every(({loaded, total, percent}, index) =>
            loaded >= (events[index - 1]?.loaded ?? 0) && loaded <= total && percent >= 0 && percent <= 100 && total === file.size));
    }
});

test("Temp resolves ambiguous parts through status, retries safely and withholds 100% until completion succeeds", async t => {
    const attempts = [0, 0], progress = [];
    let probes = 0, completed = 0;
    installTransport(t, async (url, {method, headers}) => {
        if (url === endpoint && method === "POST") return initialized(firstId, 3, 5);
        assert.equal(headers["X-Upload-Id"], firstId);
        if (method === "GET") {
            assert.equal(url, endpoint);
            return Response.json({state: "pending", acceptedParts: ++probes === 1 ? [1] : []});
        }
        assert.equal(url, endpoint + "/complete");
        assert.equal(progress.some(event => event.percent === 100), false);
        if (++completed === 1) throw new TypeError("response lost");
        return new Response("temp:/unchanged", {status: 201});
    }, (xhr, body) => {
        const index = Number(xhr.url.at(-1)) - 1;
        if (++attempts[index] === 1) {
            xhr.progress(body.size);
            if (index === 0) xhr.dispatchEvent(new Event("error"));
            else xhr.respond(503, "Service Unavailable");
        } else {
            xhr.progress(1);
            xhr.respond(204);
        }
    });

    const temp = new Temp({}, {url: "/host/temp"});
    assert.deepEqual(await temp.upload(new File(["abcde"], "retry.txt"), event => progress.push(event)), ["temp:/unchanged"]);
    assert.deepEqual(attempts, [1, 2]);
    assert.equal(completed, 2);
    assert.deepEqual(progress.map(event => event.loaded), [3, 5, 5]);
    assert.equal(progress.at(-1).percent, 100);
});

test("Temp bounds retries, keeps individual errors and attempts cancellation only when it has a capability", async t => {
    const uploads = new Map(), cancellations = [];
    let initializations = 0, probes = 0;
    installTransport(t, async (url, {method, headers, body}) => {
        assert.equal(url, endpoint);
        if (method === "POST") {
            initializations++;
            const {filename} = JSON.parse(body);
            if (filename === "lost") throw new TypeError("response lost");
            if (filename === "malformed") return Response.json({id: "c".repeat(64), partSize: 0, partCount: 1, expiration});
            return initialized(filename === "forbidden" ? firstId : secondId, 2, 1);
        }
        if (method === "GET") {
            assert.equal(headers["X-Upload-Id"], secondId);
            probes++;
            return new Response(null, {status: 503});
        }
        assert.equal(method, "DELETE");
        cancellations.push(headers["X-Upload-Id"]);
        return new Response(null, {status: 500});
    }, xhr => {
        const id = xhr.headers["X-Upload-Id"];
        uploads.set(id, (uploads.get(id) ?? 0) + 1);
        if (id === firstId) xhr.respond(403, "Forbidden");
        else xhr.respond(503, "Service Unavailable");
    });

    const temp = new Temp({}, {url: "/host/temp"});
    assert.deepEqual(await temp.upload(["exhausted", "lost", "forbidden", "malformed"].map(name => new File(["x"], name))), [
        "error: HTTP 503: Service Unavailable", "error: Upload failed", "error: HTTP 403: Forbidden", "error: Invalid temporary upload session."
    ]);
    assert.equal(initializations, 4);
    assert.equal(probes, 3);
    assert.deepEqual([...uploads.entries()].sort(), [[firstId, 1], [secondId, 3]]);
    assert.deepEqual(cancellations.sort(), [firstId, secondId, "c".repeat(64)]);
});

test("Temp preserves unconfigured behavior, URL resolution and the service instance API", async t => {
    installTransport(t, () => assert.fail("Unconfigured storage used fetch"), () => assert.fail("Unconfigured storage sent a part"));
    const disabled = new Temp({}, {url: null});
    assert.deepEqual(await disabled.upload([new File([], "a"), new File([], "b")]), [
        "error: Temporary storage has no configured endpoint.", "error: Temporary storage has no configured endpoint."
    ]);
    assert.throws(() => disabled.getAbsoluteUrl("temp:/x"), /no configured endpoint/);

    const reference = "temp:/id/literal%2520name.txt?size=9";
    for (const [url, expected] of [["/", ""], ["temp/", "/host/temp"], ["/temp/", "/temp"], ["https://example.test/temp", "/temp"]]) {
        assert.equal(new Temp({}, {url}).getAbsoluteUrl(reference), "https://example.test" + expected + "/id/literal%2520name.txt?size=9");
    }
    assert.deepEqual(Object.getOwnPropertyNames(Temp.prototype).sort(), ["constructor", "getAbsoluteUrl", "upload"]);
});
