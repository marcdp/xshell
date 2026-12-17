import {accountsError, wireError} from "../protocol.js";
import {INTERACTION_TIMEOUT, validInteraction} from "./protocol.js";

export function workerAuthentication(peer, request, signal, send) {
    // Bind each authentication round trip to the initiating port, request and one-time interaction ID.
    const interact = (operation, options) => {
        signal.throwIfAborted();
        const id = crypto.randomUUID();
        return new Promise((resolve, reject) => {
            const finish = (error, value) => {
                if (!peer.interactions.delete(id)) return;
                clearTimeout(timer);
                signal.removeEventListener("abort", cancel);
                if (error) {
                    send({type:"vault-interaction-cancel", id, request});
                    reject(error);
                } else resolve(value);
            };
            const cancel = () => finish(signal.reason);
            const timer = setTimeout(() => finish(accountsError("vault-interaction-timeout", "Vault authentication interaction timed out.")),
                INTERACTION_TIMEOUT);
            peer.interactions.set(id, {request, finish, operation});
            signal.addEventListener("abort", cancel, {once:true});
            send({type:"vault-interaction", id, request, operation, options});
        });
    };
    return {create:options => interact("create", options), get:options => interact("get", options), unlock:() => interact("unlock")};
}

export function completeInteraction(peer, {id, request, value, error}) {
    // Only the original request can consume its response. Wipe PRF output from invalid or late responses.
    const interaction = peer.interactions.get(id);
    if (interaction?.request === request && interaction.operation === "unlock") {
        if (value === true && !error) interaction.finish(undefined, true);
        else interaction.finish(accountsError("authentication-required", "Vault authentication did not complete."));
        return;
    }
    if (!interaction || interaction.request !== request || error || !validInteraction(value)) {
        if (value?.prfOutput instanceof Uint8Array) value.prfOutput.fill(0);
        if (interaction?.request === request) {
            interaction.finish(error?.code === "vault-webauthn-unavailable"
                ? accountsError(error.code, "WebAuthn passkeys require a secure context and browser credential support.")
                : accountsError("vault-webauthn-failed", "Vault WebAuthn failed or returned an invalid result."));
        }
        return;
    }
    interaction.finish(undefined, value);
}

export async function documentInteraction(connection, message, authentication, unlock) {
    // Keep browser credential objects in the document and return only the protocol's binary fields.
    const {id, request, operation, options} = message;
    if (!connection.pending.has(request) || connection.interactions.has(id) || !["create", "get", "unlock"].includes(operation) ||
        typeof id !== "string" || connection.lifetime.signal.aborted) return;
    const controller = new AbortController();
    connection.interactions.set(id, {request, controller});
    const reply = detail => {
        if (!controller.signal.aborted && connection.pending.has(request)) {
            connection.port.postMessage({type:"vault-interaction-result", id, request, ...detail});
        }
    };
    let value;
    try {
        if (operation === "unlock") {
            await unlock(controller.signal);
            value = true;
        } else {
            authentication.requireSupport(operation === "create");
            value = await authentication[operation]({...options, signal:controller.signal});
        }
        reply({value});
    } catch (error) {
        try { reply({error:wireError(error)}); } catch { /* The owning request has ended. */ }
    } finally {
        if (value?.prfOutput instanceof Uint8Array) value.prfOutput.fill(0);
        connection.interactions.delete(id);
    }
}
