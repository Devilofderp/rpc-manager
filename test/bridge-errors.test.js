// Whatever a browser sends or however it drops off, the bridge keeps running.
import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import path from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { WebSocket as WsClient } from "ws";
import { Bridge } from "../src/main/bridge.js";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const manifestPath = path.join(root, "extension", "manifest.json");

async function waitUntil(predicate, timeoutMs = 3000) {
    const start = Date.now();
    while (!predicate()) {
        if (Date.now() - start > timeoutMs) throw new Error("timed out waiting for: " + predicate);
        await new Promise(resolve => setTimeout(resolve, 10));
    }
}

// A running bridge with one browser connected, counting the changes it reports from then on.
async function connected(t) {
    t.mock.method(console, "error", () => {});
    const bridge = new Bridge(manifestPath);
    bridge.port = 0;
    bridge.start();
    await once(bridge.httpServer, "listening");
    const client = new WsClient(`ws://127.0.0.1:${bridge.httpServer.address().port}`, { origin: "chrome-extension://test" });
    client.on("error", () => {});
    t.after(() => {
        client.terminate();
        bridge.stop();
    });
    await once(client, "open");
    await waitUntil(() => bridge.connections.size === 1);
    const changes = [];
    bridge.on("change", snapshot => changes.push(snapshot));
    return { bridge, client, changes, socket: [...bridge.connections.keys()][0] };
}

describe("Bridge socket errors", () => {
    test("an invalid frame drops that browser, with one change", async t => {
        const { bridge, client, changes } = await connected(t);
        const closed = once(client, "close");
        client._socket.write(Buffer.from([0xff, 0xff, 0xff, 0xff, 0xff, 0xff]));
        await closed;
        await waitUntil(() => bridge.connections.size === 0);
        await new Promise(resolve => setTimeout(resolve, 50));
        assert.equal(changes.length, 1);
        assert.equal(changes[0].browsers, 0);
        assert.equal(console.error.mock.callCount(), 1);
    });

    test("a connection reset drops that browser, with one change", async t => {
        const { bridge, client, changes } = await connected(t);
        client._socket.resetAndDestroy();
        await waitUntil(() => bridge.connections.size === 0);
        await new Promise(resolve => setTimeout(resolve, 50));
        assert.equal(changes.length, 1);
    });

    test("an error event on the socket is logged and closes it, with one change", async t => {
        const { bridge, client, changes, socket } = await connected(t);
        const closed = once(client, "close");
        socket.emit("error", Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }));
        await closed;
        await new Promise(resolve => setTimeout(resolve, 50));
        assert.equal(bridge.connections.size, 0);
        assert.equal(changes.length, 1);
        assert.equal(console.error.mock.callCount(), 1);
    });

    test("a socket that can't even be closed doesn't throw", t => {
        t.mock.method(console, "error", () => {});
        const bridge = new Bridge(manifestPath);
        bridge.port = 0;
        bridge.start();
        t.after(() => bridge.stop());
        const socket = Object.assign(new EventEmitter(), { terminate() { throw new Error("no"); }, close() {} });
        bridge.server.emit("connection", socket);
        assert.doesNotThrow(() => socket.emit("error", new Error("broken")));
        assert.equal(bridge.connections.size, 0);
    });
});

describe("Bridge messages", () => {
    test("messages that aren't an object are ignored, and the browser stays connected", async t => {
        const { bridge, client, changes } = await connected(t);
        for (const message of ["null", "5", "true", "\"hello\"", "[]", "{}", "not json", ""]) client.send(message);
        client.send(JSON.stringify({ type: "activities", activities: null }));
        client.send(JSON.stringify({ type: "hello", version: "1.2.3" }));
        const [data] = await once(client, "message");
        assert.equal(JSON.parse(data).type, "welcome");
        assert.equal(changes.length, 1);
        assert.equal([...bridge.connections.values()][0].version, "1.2.3");
    });

    test("a version that isn't text counts as unknown", async t => {
        const { bridge, client } = await connected(t);
        // String() throws on this one.
        client.send(JSON.stringify({ type: "hello", version: { toString: 1, valueOf: 1 } }));
        await once(client, "message");
        assert.equal([...bridge.connections.values()][0].version, "");
        assert.equal(bridge.snapshot().outdated, true);
    });

    test("a message from a socket that is already gone is ignored", () => {
        const bridge = new Bridge(manifestPath);
        let changes = 0;
        bridge.on("change", () => { changes++; });
        const socket = { readyState: 3, send() { throw new Error("closed"); } };
        assert.doesNotThrow(() => bridge.receive(socket, JSON.stringify({ type: "hello", version: "1" })));
        assert.equal(changes, 0);
    });

    test("the welcome is skipped on a closing socket, and a failed send doesn't throw", t => {
        t.mock.method(console, "error", () => {});
        const bridge = new Bridge(manifestPath);
        let sends = 0;
        const socket = { readyState: 2, send() { sends++; throw new Error("closed"); } };
        bridge.connections.set(socket, { version: null, activities: {}, updatedAt: {} });
        const hello = JSON.stringify({ type: "hello", version: "1" });
        bridge.receive(socket, hello);
        assert.equal(sends, 0);
        socket.readyState = 1;
        assert.doesNotThrow(() => bridge.receive(socket, hello));
        assert.equal(sends, 1);
        assert.equal(console.error.mock.callCount(), 1);
    });
});
