import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import net from "node:net";
import path from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { WebSocket as WsClient } from "ws";
import { Bridge } from "../src/main/bridge.js";
import { canSend, forwardChanges, safeSend } from "../src/main/send.js";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const manifestPath = path.join(root, "extension", "manifest.json");

// A window that behaves like Electron's after teardown: any send throws.
function fakeWindow() {
    const win = {
        destroyed: false,
        pageDestroyed: false,
        sent: [],
        isDestroyed() { return this.destroyed; },
        webContents: {
            isDestroyed: () => win.pageDestroyed,
            send(channel, payload) {
                if (win.destroyed || win.pageDestroyed) throw new TypeError("Object has been destroyed");
                win.sent.push([channel, payload]);
            }
        }
    };
    return win;
}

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

async function waitUntil(predicate, timeoutMs = 3000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
        if (predicate()) return;
        await new Promise(r => setTimeout(r, 15));
    }
    throw new Error("Timed out waiting for condition");
}

describe("safeSend", () => {
    test("sends while the window is alive", () => {
        const win = fakeWindow();
        assert.equal(safeSend(win, "x", 1), true);
        assert.deepEqual(win.sent, [["x", 1]]);
    });

    test("does nothing without a window, or after the window or its page is destroyed", () => {
        assert.equal(safeSend(null, "x"), false);
        assert.equal(safeSend(undefined, "x"), false);
        const gone = fakeWindow();
        gone.destroyed = true;
        assert.equal(safeSend(gone, "x"), false);
        assert.equal(canSend(gone), false);
        const pageGone = fakeWindow();
        pageGone.pageDestroyed = true;
        assert.equal(safeSend(pageGone, "x"), false);
        assert.equal(gone.sent.length + pageGone.sent.length, 0);
    });
});

describe("forwardChanges", () => {
    function setup(win) {
        const bridge = new EventEmitter();
        const game = new EventEmitter();
        const presence = new EventEmitter();
        const seen = [];
        forwardChanges({ bridge, games: [game], presence }, () => win, {
            sitesSnapshot: () => ({ activities: { site: 1 } }),
            onSites: snapshot => seen.push(snapshot)
        });
        return { bridge, game, presence, seen };
    }

    test("a change reaches the window and the app's own bookkeeping", () => {
        const win = fakeWindow();
        const { bridge, presence, seen } = setup(win);
        bridge.emit("change");
        presence.emit("change", { state: "live" });
        assert.equal(seen.length, 1);
        assert.deepEqual(win.sent.map(([channel]) => channel), ["bridge:change", "presence:change"]);
    });

    test("changes after the window is destroyed neither throw nor send", () => {
        const win = fakeWindow();
        const { bridge, game, presence, seen } = setup(win);
        win.destroyed = true;
        assert.doesNotThrow(() => {
            bridge.emit("change");
            game.emit("change");
            presence.emit("change", {});
        });
        assert.equal(seen.length, 2);
        assert.equal(win.sent.length, 0);
    });

    test("changes while only the page is destroyed neither throw nor send", () => {
        const win = fakeWindow();
        const { bridge, presence } = setup(win);
        win.pageDestroyed = true;
        assert.doesNotThrow(() => {
            bridge.emit("change");
            presence.emit("change", {});
        });
        assert.equal(win.sent.length, 0);
    });

    test("no window at all is fine", () => {
        const { bridge } = setup(null);
        assert.doesNotThrow(() => bridge.emit("change"));
    });
});

describe("Bridge shutdown", () => {
    test("closing connected sockets on stop emits no change, even into a destroyed window", async () => {
        const port = await getFreePort();
        const bridge = new Bridge(manifestPath, port);
        const win = fakeWindow();
        let changes = 0;
        bridge.on("change", () => { changes++; });
        // The pre-fix wiring: forward straight to the window, no guard of its own.
        bridge.on("change", () => win.webContents.send("bridge:change", {}));
        bridge.start();
        await new Promise(r => setTimeout(r, 50));

        const client = new WsClient(`ws://127.0.0.1:${port}`, { origin: "chrome-extension://test" });
        await new Promise((resolve, reject) => { client.on("open", resolve); client.on("error", reject); });
        await waitUntil(() => bridge.connections.size === 1);

        const closed = new Promise(resolve => client.on("close", resolve));
        const before = changes;
        win.destroyed = true;
        const errors = [];
        const onError = err => errors.push(err);
        process.on("uncaughtException", onError);
        try {
            bridge.stop();
            await closed;
            await new Promise(r => setTimeout(r, 100));
        } finally {
            process.off("uncaughtException", onError);
        }
        assert.deepEqual(errors, []);
        assert.equal(changes, before);
        assert.equal(bridge.connections.size, 0);
    });

    test("a stopped bridge stays quiet", () => {
        const bridge = new Bridge(manifestPath, 0);
        let changes = 0;
        bridge.on("change", () => { changes++; });
        bridge.stop();
        bridge.emitChange();
        assert.equal(changes, 0);
    });
});
