// A preset must never sit on "Starting" for good: Discord restarting, refusing a
// connection once, or going silent mid-handshake all have to recover on their own.
import assert from "node:assert/strict";
import net from "node:net";
import { describe, test } from "node:test";
import { Presence } from "../src/main/discord/presence.js";
import { RpcClient } from "../src/main/discord/rpc-client.js";
import { newSitePreset } from "../src/shared/activity.js";

const waitUntil = async (predicate, timeoutMs = 3000) => {
    const start = Date.now();
    while (!predicate()) {
        if (Date.now() - start > timeoutMs) throw new Error("timed out waiting for: " + predicate);
        await new Promise(resolve => setTimeout(resolve, 10));
    }
};

const REANIME = { type: 3, name: "Assassination Classroom: Meeting Time", details: "Meeting Time", state: "Episode 1 · SUB", timestamps: { start: 1_700_000_000_000 } };

// A stand-in Discord. `script` decides what each new connection does.
class FakeDiscord {
    up = true;
    clients = [];
    handshakes = [];       // what to do with the next handshakes: "ok" (default), "refuse", "silent"
    sets = [];

    factory = () => {
        const discord = this;
        const client = {
            closed: false,
            onClose: null,
            connect() {
                if (!discord.up) return Promise.reject(new Error("connect ENOENT"));
                const mode = discord.handshakes.shift() ?? "ok";
                discord.clients.push(client);
                if (mode === "refuse") return Promise.reject(new Error("Discord closed the connection: 4000 Invalid Client ID"));
                if (mode === "silent") return new Promise((_resolve, reject) => { client.failConnect = reject; });
                return Promise.resolve({ user: { id: "1", username: "tester" } });
            },
            setActivity(activity) {
                discord.sets.push(activity);
                return Promise.resolve({});
            },
            close() {
                if (client.closed) return;
                client.closed = true;
                client.onClose = null;
                client.failConnect?.(new Error("pipe closed before READY"));
            }
        };
        return client;
    };

    // Discord quits: every open connection drops.
    crash() {
        this.up = false;
        for (const client of this.clients) {
            if (client.closed) continue;
            client.closed = true;
            const onClose = client.onClose;
            client.failConnect?.(new Error("pipe closed before READY"));
            onClose?.();
        }
        this.clients = [];
    }
}

function setup(options = {}) {
    const discord = new FakeDiscord();
    const presence = new Presence({ clientFactory: discord.factory, retryMs: 30, refusedRetryMs: 150, sendRetryMs: 40, ...options });
    const preset = newSitePreset("reanime", "Re:ANIME");
    return { discord, presence, preset };
}

const stateOf = (presence, preset) => presence.live[preset.id]?.state;

describe("presence recovery", () => {
    test("goes live once the extension reports an episode", async () => {
        const { presence, preset } = setup();
        presence.start([preset]);
        presence.setSiteActivities({ reanime: REANIME });
        await waitUntil(() => stateOf(presence, preset) === "live");
        presence.stop();
    });

    test("recovers after Discord restarts during a refused connection", async () => {
        const { discord, presence, preset } = setup({ refusedRetryMs: 60_000 });
        discord.handshakes = ["ok", "refuse"];            // status connection ok, the preset's one refused
        presence.start([preset]);
        presence.setSiteActivities({ reanime: REANIME });
        await waitUntil(() => stateOf(presence, preset) === "error");

        discord.crash();                                  // Discord closes and reopens
        await waitUntil(() => presence.status.state === "offline");
        discord.up = true;
        await waitUntil(() => stateOf(presence, preset) === "live");
        presence.stop();
    });

    test("a refusal is retried after a while, not held forever", async () => {
        const { discord, presence, preset } = setup();    // refusals held for 150 ms
        discord.handshakes = ["ok", "refuse"];
        presence.start([preset]);
        presence.setSiteActivities({ reanime: REANIME });
        await waitUntil(() => stateOf(presence, preset) === "error");
        await waitUntil(() => stateOf(presence, preset) === "live");
        presence.stop();
    });

    test("a refused preset says why instead of showing nothing after a restart", async () => {
        const { discord, presence, preset } = setup({ refusedRetryMs: 60_000 });
        discord.handshakes = ["ok", "refuse"];
        presence.start([preset]);
        presence.setSiteActivities({ reanime: REANIME });
        await waitUntil(() => stateOf(presence, preset) === "error");
        assert.match(presence.live[preset.id].error, /recognize this Application/);
        // Discord keeps refusing: still an error with a reason, never a blank state.
        discord.handshakes = ["ok", "refuse"];
        discord.crash();
        discord.up = true;
        await waitUntil(() => presence.status.state === "connected");
        await waitUntil(() => ["error", "live"].includes(stateOf(presence, preset)));
        presence.stop();
    });

    test("a handshake left hanging by a Discord restart does not stall the queue", async () => {
        const { discord, presence, preset } = setup();
        discord.handshakes = ["ok", "silent"];            // the preset's connection never gets READY
        presence.start([preset]);
        presence.setSiteActivities({ reanime: REANIME });
        await waitUntil(() => stateOf(presence, preset) === "sending");

        discord.crash();
        await waitUntil(() => presence.status.state === "offline");
        discord.up = true;
        await waitUntil(() => stateOf(presence, preset) === "live");
        presence.stop();
    });

    test("a failed send is retried on its own", async () => {
        const { discord, presence, preset } = setup();
        presence.start([preset]);
        await waitUntil(() => presence.status.state === "connected");
        let fail = true;
        const factory = discord.factory;
        presence.clientFactory = appId => {
            const client = factory(appId);
            const connect = client.connect;
            client.connect = () => fail ? (fail = false, Promise.reject(new Error("Discord did not answer the handshake"))) : connect();
            return client;
        };
        presence.setSiteActivities({ reanime: REANIME });
        await waitUntil(() => stateOf(presence, preset) === "live");
        presence.stop();
    });
});

// The real client, against a pipe that behaves badly.
describe("RpcClient timeouts", () => {
    const pipeName = tag => `\\\\?\\pipe\\rpc-manager-test-${process.pid}-${tag}`;
    const listen = (tag, onConnection) => new Promise(resolve => {
        const server = net.createServer(onConnection);
        server.listen(pipeName(tag), () => resolve(server));
    });
    const frame = (op, payload) => {
        const json = Buffer.from(JSON.stringify(payload));
        const header = Buffer.alloc(8);
        header.writeInt32LE(op, 0);
        header.writeInt32LE(json.length, 4);
        return Buffer.concat([header, json]);
    };

    test("a silent pipe fails the handshake instead of hanging", async () => {
        const sockets = [];
        const server = await listen("silent", socket => sockets.push(socket));
        const client = new RpcClient("1", { pipePath: () => pipeName("silent"), connectTimeoutMs: 150 });
        await assert.rejects(client.connect(0), /did not answer the handshake/);
        await waitUntil(() => client.closed);
        sockets.forEach(socket => socket.destroy());
        server.close();
    });

    test("a reply that never comes fails the request instead of hanging", async () => {
        const server = await listen("mute", socket => socket.on("data", () => socket.write(frame(1, { evt: "READY", data: { user: { id: "1" } } }))));
        const client = new RpcClient("1", { pipePath: () => pipeName("mute"), requestTimeoutMs: 150 });
        await client.connect(0);
        await assert.rejects(client.setActivity({ name: "x" }), /did not reply/);
        assert.equal(client.pending.size, 0);
        client.close();
        server.close();
    });
});
