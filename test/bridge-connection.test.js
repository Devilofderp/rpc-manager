import assert from "node:assert/strict";
import net from "node:net";
import path from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { WebSocket as WsClient } from "ws";
import { createConnection } from "../extension/background/connection.js";
import { Bridge } from "../src/main/bridge.js";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const manifestPath = path.join(root, "extension", "manifest.json");

function getFreePort() {
    return new Promise((resolve, reject) => {
        const srv = net.createServer();
        srv.listen(0, "127.0.0.1", () => {
            const { port } = srv.address();
            srv.close(() => resolve(port));
        });
        srv.on("error", reject);
    });
}

async function waitUntil(predicate, timeoutMs = 3000, stepMs = 15) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
        if (predicate()) return;
        await new Promise(r => setTimeout(r, stepMs));
    }
    throw new Error("Timed out waiting for condition");
}

class FakeWebSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;

    constructor(url) {
        this.url = url;
        this.readyState = FakeWebSocket.CONNECTING;
        this.sent = [];
        this.closeCalls = [];
        this.listeners = new Map();
        FakeWebSocket.instances.push(this);
    }

    addEventListener(type, fn) {
        const list = this.listeners.get(type) ?? [];
        list.push(fn);
        this.listeners.set(type, list);
    }

    emit(type, event = {}) {
        for (const fn of this.listeners.get(type) ?? []) fn(event);
    }

    open() {
        this.readyState = FakeWebSocket.OPEN;
        this.emit("open");
    }

    receive(data) {
        this.emit("message", { data: typeof data === "string" ? data : JSON.stringify(data) });
    }

    send(data) {
        this.sent.push(JSON.parse(data));
    }

    close() {
        this.closeCalls.push(this.readyState);
        if (this.readyState === FakeWebSocket.CLOSED) return;
        this.readyState = FakeWebSocket.CLOSED;
        this.emit("close");
    }
}

describe("Extension connection probing", () => {
    test("never constructs a WebSocket while the app is unreachable", async () => {
        FakeWebSocket.instances = [];
        let probes = 0;
        const conn = createConnection({
            retryMs: 25,
            probeTimeoutMs: 50,
            getActivities: () => ({}),
            getVersion: () => "0.11.1",
            fetchImpl: async () => {
                probes++;
                throw new TypeError("Failed to fetch");
            },
            WebSocketImpl: FakeWebSocket
        });

        try {
            await conn.connect();
            await waitUntil(() => probes >= 3, 500);
            assert.equal(FakeWebSocket.instances.length, 0);
            assert.equal(conn.isConnected(), false);
        } finally {
            conn.close();
        }
    });

    test("probes with no-cors and no-store, then opens WebSocket once reachable", async () => {
        FakeWebSocket.instances = [];
        let reachable = false;
        const fetchCalls = [];
        const conn = createConnection({
            appUrl: "ws://127.0.0.1:47833",
            healthUrl: "http://127.0.0.1:47833/health",
            retryMs: 20,
            probeTimeoutMs: 50,
            getActivities: () => ({ youtube: { name: "YouTube" } }),
            getVersion: () => "0.11.1",
            fetchImpl: async (url, opts) => {
                fetchCalls.push({ url, mode: opts.mode, cache: opts.cache, hasSignal: Boolean(opts.signal) });
                if (!reachable) throw new TypeError("Failed to fetch");
                return { type: "opaque", status: 0 };
            },
            WebSocketImpl: FakeWebSocket
        });

        try {
            await conn.connect();
            assert.equal(FakeWebSocket.instances.length, 0);
            assert.deepEqual(fetchCalls[0], {
                url: "http://127.0.0.1:47833/health",
                mode: "no-cors",
                cache: "no-store",
                hasSignal: true
            });

            reachable = true;
            await waitUntil(() => FakeWebSocket.instances.length === 1, 500);
            const ws = FakeWebSocket.instances[0];
            ws.open();
            assert.equal(conn.isConnected(), true);
            assert.deepEqual(ws.sent, [
                { type: "hello", version: "0.11.1" },
                { type: "activities", activities: { youtube: { name: "YouTube" } } }
            ]);

            ws.receive({ type: "welcome", expectedVersion: "0.11.1" });
            assert.equal(conn.isOutdated("0.11.1"), false);
            assert.equal(conn.isOutdated("0.11.0"), true);
        } finally {
            conn.close();
        }
    });

    test("deduplicates concurrent connect calls while a probe is in flight", async () => {
        FakeWebSocket.instances = [];
        let resolveProbe;
        let probeCount = 0;
        const conn = createConnection({
            retryMs: 50,
            probeTimeoutMs: 500,
            getActivities: () => ({}),
            getVersion: () => "0.11.1",
            fetchImpl: () => {
                probeCount++;
                return new Promise(resolve => { resolveProbe = resolve; });
            },
            WebSocketImpl: FakeWebSocket
        });

        try {
            const p1 = conn.connect();
            const p2 = conn.connect();
            const p3 = conn.connect();
            assert.equal(probeCount, 1);
            resolveProbe({ type: "opaque", status: 0 });
            await Promise.all([p1, p2, p3]);
            assert.equal(FakeWebSocket.instances.length, 1);
        } finally {
            conn.close();
        }
    });

    test("reconnect aborts an in-flight probe and does not close a connecting socket early", async () => {
        FakeWebSocket.instances = [];
        const signals = [];
        let call = 0;
        const conn = createConnection({
            retryMs: 50,
            probeTimeoutMs: 500,
            getActivities: () => ({}),
            getVersion: () => "0.11.1",
            fetchImpl: (_url, opts) => {
                signals.push(opts.signal);
                call++;
                if (call === 1) return new Promise(() => {}); // hangs until aborted
                return Promise.resolve({ type: "opaque", status: 0 });
            },
            WebSocketImpl: FakeWebSocket
        });

        try {
            conn.connect();
            assert.equal(signals.length, 1);
            assert.equal(signals[0].aborted, false);

            conn.reconnect();
            assert.equal(signals[0].aborted, true);
            await waitUntil(() => FakeWebSocket.instances.length === 1, 500);
            const firstSocket = FakeWebSocket.instances[0];
            assert.equal(firstSocket.readyState, FakeWebSocket.CONNECTING);

            // Reconnect again while firstSocket is still CONNECTING: should not call close() before open.
            conn.reconnect();
            assert.deepEqual(firstSocket.closeCalls, []);
            await waitUntil(() => FakeWebSocket.instances.length === 2, 500);

            // When the superseded socket eventually opens, it is closed cleanly without becoming active.
            firstSocket.open();
            assert.deepEqual(firstSocket.closeCalls, [FakeWebSocket.OPEN]);
            assert.equal(conn.isConnected(), false);

            FakeWebSocket.instances[1].open();
            assert.equal(conn.isConnected(), true);
        } finally {
            conn.close();
        }
    });
});

describe("Bridge server health probe and reconnect integration", () => {
    test("serves 204 on /health, 426 on other HTTP routes, and enforces extension origin on WebSocket", async () => {
        const port = await getFreePort();
        const bridge = new Bridge(manifestPath, port);
        bridge.start();
        await new Promise(resolve => bridge.httpServer.once("listening", resolve));

        try {
            const getRes = await fetch(`http://127.0.0.1:${port}/health`);
            assert.equal(getRes.status, 204);
            assert.equal(getRes.headers.get("cache-control"), "no-store");

            const headRes = await fetch(`http://127.0.0.1:${port}/health`, { method: "HEAD" });
            assert.equal(headRes.status, 204);

            const otherRes = await fetch(`http://127.0.0.1:${port}/other`);
            assert.equal(otherRes.status, 426);

            // Non-extension WebSocket origin is rejected.
            const rejected = await new Promise(resolve => {
                const ws = new WsClient(`ws://127.0.0.1:${port}`, { origin: "https://example.com" });
                ws.once("unexpected-response", (_req, res) => resolve(res.statusCode));
                ws.once("open", () => { ws.close(); resolve(200); });
                ws.once("error", () => {});
            });
            assert.equal(rejected, 401);
        } finally {
            bridge.stop();
        }
    });

    test("connects when Bridge starts, avoids WebSocket errors while stopped, and reconnects on restart", async () => {
        const port = await getFreePort();
        let wsConstructed = 0;

        class OriginWebSocket extends WsClient {
            constructor(url) {
                wsConstructed++;
                super(url, { origin: "chrome-extension://test-extension-id" });
            }
        }

        const conn = createConnection({
            appUrl: `ws://127.0.0.1:${port}`,
            healthUrl: `http://127.0.0.1:${port}/health`,
            retryMs: 30,
            probeTimeoutMs: 250,
            getActivities: () => ({}),
            getVersion: () => "0.11.1",
            WebSocketImpl: OriginWebSocket
        });

        let bridge = null;
        try {
            // 1. Bridge is stopped: connection retries probes without opening any WebSocket.
            await conn.connect();
            await new Promise(r => setTimeout(r, 120));
            assert.equal(wsConstructed, 0);
            assert.equal(conn.isConnected(), false);

            // 2. Bridge starts: extension detects /health and connects cleanly.
            bridge = new Bridge(manifestPath, port);
            bridge.start();
            await new Promise(resolve => bridge.httpServer.once("listening", resolve));

            await waitUntil(() => conn.isConnected() && bridge.snapshot().browsers === 1, 2000);
            assert.equal(wsConstructed, 1);
            assert.equal(bridge.snapshot().outdated, false);

            // 3. Bridge stops (quit / update restart): connection drops cleanly and does not construct new WebSockets.
            bridge.stop();
            await waitUntil(() => !conn.isConnected(), 2000);
            await new Promise(r => setTimeout(r, 120));
            assert.equal(wsConstructed, 1);

            // 4. Bridge restarts: extension reconnects cleanly.
            bridge = new Bridge(manifestPath, port);
            bridge.start();
            await new Promise(resolve => bridge.httpServer.once("listening", resolve));

            await waitUntil(() => conn.isConnected() && bridge.snapshot().browsers === 1, 2000);
            assert.equal(wsConstructed, 2);
        } finally {
            conn.close();
            bridge?.stop();
        }
    });
});
