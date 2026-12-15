import assert from "node:assert/strict";
import { test } from "node:test";
import TempHttp from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-temp/providers/temp-http.js";

const mount = "https://example.test/host/temp";
const endpoint = mount + "/uploads";
const firstId = "a".repeat(64), secondId = "b".repeat(64);
const expiration = 2 ** 31;

function installTransport(t, control, sendPart) {
    t.mock.method(globalThis, "fetch", (url, request) =>
        url === mount + "/capabilities" && !control.capabilities ? capabilities() : control(url, request));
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

function capabilities(overrides = {}) {
    return Response.json({protocolVersion: "2.0.0", fileSizeLimit: 1024 * 1024 * 1024, partSizeLimit: 4 * 1024 * 1024,
        expirationTime: 3600, maxParts: 10000, ...overrides});
}

function initialized(id, partSize, size) {
    return Response.json({id, partSize, partCount: Math.ceil(size / partSize), expiration}, {status: 201});
}

function mockTimeouts(t) {
    // Record the timeout attached to each request without starting a browser timer.
    const timeouts = new WeakMap();
    t.mock.method(AbortSignal, "timeout", duration => {
        const {signal} = new AbortController();
        timeouts.set(signal, duration);
        return signal;
    });
    return timeouts;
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
    const temp = new TempHttp({}, {url: "temp/"});
    const result = await Promise.all(files.map(file => temp.upload(file, event => progress.push(event))));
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
    const timeouts = mockTimeouts(t), completions = [];
    let probes = 0, initializations = 0;
    installTransport(t, async (url, {method, headers, signal}) => {
        if (url === endpoint && method === "POST") {
            initializations++;
            return initialized(firstId, 3, 5);
        }
        assert.equal(headers["X-Upload-Id"], firstId);
        if (method === "GET") {
            assert.equal(url, endpoint);
            return Response.json({state: "pending", acceptedParts: ++probes === 1 ? [1] : []});
        }
        assert.equal(url, endpoint + "/complete");
        assert.equal(progress.some(event => event.percent === 100), false);
        completions.push([headers["X-Upload-Id"], timeouts.get(signal)]);
        if (completions.length === 1) throw new DOMException("Completion timed out", "TimeoutError");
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

    const temp = new TempHttp({}, {url: "/host/temp"});
    assert.equal(await temp.upload(new File(["abcde"], "retry.txt"), event => progress.push(event)), "temp:/unchanged");
    assert.deepEqual(attempts, [1, 2]);
    assert.equal(initializations, 1);
    assert.deepEqual(completions, [[firstId, 600_000], [firstId, 600_000]]);
    assert.deepEqual(progress.map(event => event.loaded), [3, 5, 5]);
    assert.equal(progress.at(-1).percent, 100);
});

test("Temp keeps operation timeouts separate and preserves a terminal completion error after cancellation", async t => {
    const timeouts = mockTimeouts(t), requests = [], partTimeouts = [], progress = [];
    const control = (url, {method, headers, signal}) => {
        requests.push([url, method, headers["X-Upload-Id"], timeouts.get(signal)]);
        if (url === mount + "/capabilities") return capabilities();
        if (url === endpoint && method === "POST") return initialized(firstId, 1, 1);
        if (url === endpoint && method === "GET") return Response.json({state: "pending", acceptedParts: [1]});
        if (method === "DELETE") return new Response(null, {status: 409, statusText: "Conflict"});
        return new Response(null, {status: 504, statusText: "Gateway Timeout"});
    };
    control.capabilities = true;
    installTransport(t, control, (xhr, body) => {
        partTimeouts.push(xhr.timeout);
        xhr.progress(body.size);
        xhr.dispatchEvent(new Event("timeout"));
    });

    const temp = new TempHttp({}, {url: mount});
    await assert.rejects(temp.upload(new File(["x"], "slow.txt"), event => progress.push(event)),
        {message: "HTTP 504: Gateway Timeout"});
    assert.deepEqual(requests, [
        [mount + "/capabilities", "GET", undefined, 60_000],
        [endpoint, "POST", undefined, 60_000],
        [endpoint, "GET", firstId, 60_000],
        ...Array.from({length: 3}, () => [endpoint + "/complete", "POST", firstId, 600_000]),
        [endpoint, "DELETE", firstId, 60_000]
    ]);
    assert.deepEqual(partTimeouts, [60_000]);
    assert.deepEqual(progress.map(event => event.percent), [99.99]);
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

    const temp = new TempHttp({}, {url: "/host/temp"});
    assert.deepEqual(await Promise.all(["exhausted", "lost", "forbidden", "malformed"].map(name =>
        temp.upload(new File(["x"], name)).catch(error => "error: " + error.message))), [
        "error: HTTP 503: Service Unavailable", "error: Upload failed", "error: HTTP 403: Forbidden", "error: Invalid temporary upload session."
    ]);
    assert.equal(initializations, 4);
    assert.equal(probes, 3);
    assert.deepEqual([...uploads.entries()].sort(), [[firstId, 1], [secondId, 3]]);
    assert.deepEqual(cancellations.sort(), [firstId, secondId, "c".repeat(64)]);
});

test("Temp HTTP discovers once for concurrent first uploads, refreshes expired limits, and uses the negotiated part size", async t => {
    let now = 100_000, discoveries = 0, initializations = 0;
    const slices = [];
    t.mock.method(Date, "now", () => now);
    const control = async (url, {method, headers, body}) => {
        if (url === mount + "/capabilities") {
            assert.equal(method, "GET");
            assert.equal(headers["X-Upload-Id"], undefined);
            await Promise.resolve();
            return capabilities({fileSizeLimit: ++discoveries === 1 ? 3 : 9, partSizeLimit: 3, maxParts: 3});
        }
        if (url === endpoint) {
            assert.equal(method, "POST");
            const {filename, size, partSize} = JSON.parse(body);
            assert.equal(partSize, 3);
            initializations++;
            return initialized(filename === "a" ? firstId : secondId, 2, size);
        }
        assert.equal(url, endpoint + "/complete");
        return new Response("temp:/download", {status: 201});
    };
    control.capabilities = true;
    installTransport(t, control, async (xhr, body) => {
        slices.push([xhr.headers["X-Upload-Id"], await body.text()]);
        xhr.respond(204);
    });

    const provider = new TempHttp({}, {url: "temp", preferredPartSize: 8 * 1024 * 1024});
    assert.equal(await provider.getAbsoluteUrl("temp:/file?q=a%20b"), mount + "/file?q=a%20b");
    assert.equal(discoveries, 0);
    const upload = (bytes, name) => provider.upload(new File([bytes], name));
    assert.deepEqual(await Promise.all([upload("abc", "a"), upload("de", "b")]), ["temp:/download", "temp:/download"]);
    assert.equal(discoveries, 1);
    assert.deepEqual(slices.filter(([id]) => id === firstId).map(([, bytes]) => bytes), ["ab", "c"]);
    await assert.rejects(upload("abcd", "a"), /file size limit/);
    assert.equal(initializations, 2);
    now += 60_001;
    assert.equal(await upload("abcd", "a"), "temp:/download");
    assert.equal(discoveries, 2);
    assert.equal(initializations, 3);
});

test("Temp HTTP retries discovery on a later upload and checks part counts before initialization", async t => {
    const endpointCalls = [];
    let discoveries = 0;
    const control = (url, {method}) => {
        endpointCalls.push([method, url]);
        if (++discoveries === 1) throw new TypeError("discovery unavailable");
        if (discoveries === 2) return capabilities({protocolVersion: "1.0.0"});
        if (discoveries === 3) return capabilities({fileSizeLimit: "8"});
        return capabilities({fileSizeLimit: 8, partSizeLimit: 4, maxParts: 2});
    };
    control.capabilities = true;
    installTransport(t, control, () => assert.fail("Sent a part for a rejected file"));
    const provider = new TempHttp({}, {url: mount, preferredPartSize: 2});
    const upload = () => provider.upload(new File(["12345"], "test.bin"));
    await assert.rejects(upload(), /Upload failed/);
    await assert.rejects(upload(), /unsupported Temp endpoint capabilities/);
    await assert.rejects(upload(), /unsupported Temp endpoint capabilities/);
    await assert.rejects(upload(), /part count limit/);
    await assert.rejects(upload(), /part count limit/);
    assert.deepEqual(endpointCalls, Array.from({length: 4}, () => ["GET", mount + "/capabilities"]));
});

test("Temp HTTP resolves origin-root endpoints and rejects URLs unsuitable for the multipart routes", async t => {
    installTransport(t, () => assert.fail("URL resolution made a request"), () => assert.fail("URL resolution sent a part"));
    const resource = "temp:/id/literal%2520name.txt?size=9";
    for (const [url, expected] of [["/", ""], ["temp/", "/host/temp"], ["/temp/", "/temp"], ["https://example.test/temp", "/temp"]]) {
        assert.equal(await new TempHttp({}, {url}).getAbsoluteUrl(resource), "https://example.test" + expected + "/id/literal%2520name.txt?size=9");
    }
    for (const url of ["ftp://host/temp", "https://user:pass@host/temp", "/temp#fragment", "/temp?query", "/temp#", "/temp?"])
        assert.throws(() => new TempHttp({}, {url}), /HTTP or HTTPS/);
});
