import {accountsError} from "../protocol.js";
import {readBody} from "./transport.js";

export function connectionOperation(request) {
    // Keep an abortable operation alive until Fetch's response stream settles.
    const retired = new AbortController();
    const signal = AbortSignal.any([request.signal, retired.signal]);
    const cleanup = new Set();
    return {...request, signal, abort:() => retired.abort(), onFinish:callback => cleanup.add(callback),
        finish() {
            for (const callback of cleanup) callback();
            cleanup.clear();
        }
    };
}

export async function awaitUpload(peer, id, operation, send) {
    // A one-shot upload stays in the document until the worker admits its destination.
    const {promise, resolve, reject} = Promise.withResolvers();
    const signal = AbortSignal.any([operation.signal, AbortSignal.timeout(15000)]);
    signal.throwIfAborted();
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, {once:true});
    peer.uploads.set(id, resolve);
    send({type:"resource-body-required", id});
    try {
        const {body, failed} = await promise;
        signal.throwIfAborted();
        if (failed) throw accountsError("connection-upload-failed", "Unable to transfer the Connection request body.");
        return readBody(body);
    } finally {
        peer.uploads.delete(id);
        signal.removeEventListener("abort", abort);
    }
}
