// Local WebSocket server the browser extension connects to.
// Only browser extensions are accepted (web pages can't pretend to be one).
import { EventEmitter } from "node:events";
import fs from "node:fs";
import http from "node:http";
import { WebSocketServer } from "ws";

// RPC_MANAGER_BRIDGE_PORT lets a test copy run beside the real one.
const BRIDGE_PORT = Number(process.env.RPC_MANAGER_BRIDGE_PORT) || 47833;
const EXTENSION_ORIGIN = /^(chrome|moz)-extension:\/\//;

export class Bridge extends EventEmitter {
    connections = new Map(); // socket -> { version, activities: { site: activity }, updatedAt: { site: time } }

    // The extension version in the folder; a browser running anything else needs a reload.
    constructor(manifestFile, port = BRIDGE_PORT) {
        super();
        this.port = port;
        try {
            this.expectedVersion = JSON.parse(fs.readFileSync(manifestFile, "utf8")).version;
        } catch {
            this.expectedVersion = null;
        }
    }

    start() {
        this.httpServer = http.createServer((req, res) => {
            if (req.url === "/health" && (req.method === "GET" || req.method === "HEAD")) {
                res.writeHead(204, { "Cache-Control": "no-store", Connection: "close" });
                res.end();
                return;
            }
            res.writeHead(426, { "Cache-Control": "no-store", Connection: "close" });
            res.end();
        });
        this.server = new WebSocketServer({
            server: this.httpServer,
            verifyClient: ({ origin }) => EXTENSION_ORIGIN.test(origin ?? "")
        });
        this.server.on("error", err => console.error("bridge server error", err));
        this.server.on("connection", socket => {
            // A browser closing mid-message or sending a broken frame must not take the app down.
            socket.on("error", err => {
                console.error("bridge socket error", err);
                if (this.connections.delete(socket)) this.emitChange();
                try { socket.terminate(); } catch {}
            });
            this.connections.set(socket, { version: null, activities: {}, updatedAt: {} });
            this.emitChange();
            socket.on("message", data => this.receive(socket, data));
            socket.on("close", () => {
                if (this.connections.delete(socket)) this.emitChange();
            });
        });
        this.httpServer.listen(this.port, "127.0.0.1");
    }

    receive(socket, data) {
        let message;
        try {
            message = JSON.parse(data);
        } catch {
            return;
        }
        if (!message || typeof message !== "object") return;
        const entry = this.connections.get(socket);
        if (!entry) return;
        if (message.type === "hello") {
            entry.version = typeof message.version === "string" ? message.version : "";
            // Tell the extension which version is on disk, so its popup can say when it needs a reload.
            if (socket.readyState === 1) {
                try {
                    socket.send(JSON.stringify({ type: "welcome", expectedVersion: this.expectedVersion }));
                } catch (err) {
                    console.error("bridge send failed", err);
                }
            }
        } else if (message.type === "activities" && message.activities && typeof message.activities === "object") {
            const now = Date.now();
            for (const [site, activity] of Object.entries(message.activities)) {
                const next = activity && typeof activity === "object" ? activity : null;
                if (JSON.stringify(next) !== JSON.stringify(entry.activities[site] ?? null)) entry.updatedAt[site] = now;
                entry.activities[site] = next;
            }
        } else {
            return;
        }
        this.emitChange();
    }

    // Per site, the browser that most recently started showing something wins.
    activities() {
        const best = {};
        for (const entry of this.connections.values()) {
            for (const [site, activity] of Object.entries(entry.activities)) {
                if (!activity) continue;
                if (!best[site] || entry.updatedAt[site] > best[site].at) best[site] = { activity, at: entry.updatedAt[site] };
            }
        }
        return Object.fromEntries(Object.entries(best).map(([site, { activity }]) => [site, activity]));
    }

    snapshot() {
        const versions = [...this.connections.values()].map(c => c.version);
        return {
            browsers: this.connections.size,
            // An old copy of the extension never says hello, so it shows up as outdated too.
            outdated: Boolean(this.expectedVersion) && versions.some(v => v !== this.expectedVersion),
            activities: this.activities()
        };
    }

    emitChange() {
        if (this.stopped) return;
        this.emit("change", this.snapshot());
    }

    // Quitting closes every socket, and each close would report back as a change. By then
    // nobody is listening: the window is going away and so is what it would be told.
    stop() {
        this.stopped = true;
        this.removeAllListeners("change");
        for (const socket of this.connections.keys()) {
            socket.removeAllListeners();
            socket.on("error", () => {});
            try { socket.close(1001); } catch {}
        }
        this.connections.clear();
        this.server?.close();
        this.httpServer?.closeIdleConnections?.();
        this.httpServer?.close();
    }
}
