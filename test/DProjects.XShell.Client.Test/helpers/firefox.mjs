import {spawn} from "node:child_process";
import {once} from "node:events";
import {mkdir} from "node:fs/promises";
import {setTimeout as delay} from "node:timers/promises";

const browser = process.env.XSHELL_TEST_FIREFOX;
export const firefoxOnly = {skip: !browser && "Set XSHELL_TEST_FIREFOX to a Firefox executable"};

export async function withFirefoxPage(profile, url, run, capabilities = {}) {
    // Use Firefox's native WebDriver BiDi endpoint; no browser-specific test package is required.
    await mkdir(profile, { recursive: true });
    const child = spawn(browser, ["--headless", "--no-remote", "--profile", profile, "--remote-debugging-port", "0", "about:blank"],
        {windowsHide:true, stdio:["ignore", "pipe", "pipe"]});
    const closed = once(child, "close");
    const endpoint = Promise.withResolvers();
    let socket, output = "";
    for (const stream of [child.stderr, child.stdout]) stream.on("data", bytes => {
        output += bytes;
        const match = output.match(/WebDriver BiDi listening on (ws:\/\/[^\s]+)/);
        if (match) endpoint.resolve(match[1]);
    });
    try {
        const address = await Promise.race([endpoint.promise, closed.then(([code]) => { throw new Error("Firefox exited: " + code); }),
            delay(10_000, null, {ref:false}).then(() => { throw new Error("Firefox did not expose a WebDriver endpoint: " + output); })]);
        socket = new WebSocket(address + "/session");
        await Promise.race([once(socket, "open"),
            delay(10_000, null, {ref:false}).then(() => { throw new Error("Firefox WebDriver connection timed out."); })]);
        const pending = new Map();
        let sequence = 0;
        socket.addEventListener("message", event => {
            const response = JSON.parse(event.data);
            pending.get(response.id)?.(response);
        });
        const send = async (method, params = {}) => {
            const id = ++sequence, command = Promise.withResolvers();
            pending.set(id, command.resolve);
            try {
                socket.send(JSON.stringify({id, method, params}));
                const response = await Promise.race([command.promise,
                    delay(15_000, null, {ref:false}).then(() => { throw new Error("Firefox timed out: " + method); })]);
                if (response.type !== "success") throw new Error(response.message);
                return response.result;
            } finally { pending.delete(id); }
        };
        await send("session.new", {capabilities:{alwaysMatch:capabilities}});
        const {contexts:[{context}]} = await send("browsingContext.getTree");
        const navigate = url => send("browsingContext.navigate", {context, url, wait:"complete"});
        await navigate(url);
        const evaluateIn = context => async expression => {
            const result = await send("script.evaluate", {target:{context}, awaitPromise:true,
                expression:"(async () => JSON.stringify(await (" + expression + ")))()"});
            if (result.type !== "success") throw new Error(result.exceptionDetails?.text ?? "Firefox evaluation failed");
            return result.result.type === "undefined" ? undefined : JSON.parse(result.result.value);
        };
        const createPage = async url => {
            const {context} = await send("browsingContext.create", {type:"tab"});
            await send("browsingContext.navigate", {context, url, wait:"complete"});
            return {evaluate:evaluateIn(context), close:() => send("browsingContext.close", {context})};
        };
        await run({evaluate:evaluateIn(context), navigate, createPage});
    } finally {
        socket?.close();
        child.kill();
        await closed;
    }
}
