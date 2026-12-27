// A damaged message from Discord ends that connection cleanly instead of crashing the app.
import assert from "node:assert/strict";
import net from "node:net";
import { describe, test } from "node:test";
import { Presence } from "../src/main/discord/presence.js";
import { RpcClient } from "../src/main/discord/rpc-client.js";

const FRAME = 1, CLOSE = 2, PING = 3;

const header = (op, length) => {
    const bytes = Buffer.alloc(8);
    bytes.writeInt32LE(op, 0);
    bytes.writeInt32LE(length, 4);
    return bytes;
};
const raw = (op, text) => Buffer.concat([header(op, Buffer.byteLength(text)), Buffer.from(text)]);
const frame = (op, payload) => raw(op, JSON.stringify(payload));

const DAMAGED = {
    "a negative length": header(FRAME, -1),
    "the lowest possible length": header(FRAME, -(2 ** 31)),
    "an oversized length": header(FRAME, 16 * 1024 * 1024 + 1),
    "malformed JSON": raw(FRAME, "{\"evt\":"),
    "an empty message": raw(FRAME, ""),
    "null": raw(FRAME, "null"),
    "a number": raw(FRAME, "5"),
    "a string": raw(FRAME, "\"READY\"")
};

class FakeSocket {
    destroyed = false;
    writable = true;
    written = [];
    write(data) { this.written.push(data); }
    destroy() { this.destroyed = true; }
}

function withSocket() {
    const client = new RpcClient("1");
    client.socket = new FakeSocket();
    return client;
}

let pipes = 0;
// A pipe server that hands each connection to `onConnection`, and the client options to reach it.
async function pipeServer(t, onConnection) {
    const name = `\\\\?\\pipe\\rpc-manager-test-${process.pid}-frames-${pipes++}`;
    const sockets = [];
    const server = net.createServer(socket => {
        sockets.push(socket);
        socket.on("error", () => {});
        onConnection(socket);
    });
    await new Promise(resolve => server.listen(name, resolve));
    t.after(() => {
        sockets.forEach(socket => socket.destroy());
        server.close();
    });
    return { pipePath: () => name };
}

const READY = frame(FRAME, { evt: "READY", data: { user: { id: "1", username: "tester" } } });

describe("RpcClient.receive", () => {
    for (const [what, bytes] of Object.entries(DAMAGED)) {
        test(`${what} fails the handshake and closes the pipe`, () => {
            const client = withSocket();
            let failure;
            client.onFail = err => { failure = err; };
            assert.doesNotThrow(() => client.receive(bytes));
            assert.match(failure.message, /damaged message/);
            assert.equal(client.socket.destroyed, true);
            assert.equal(client.buffer.length, 0);
        });
    }

    test("damage without a socket doesn't throw", () => {
        for (const bytes of Object.values(DAMAGED)) assert.doesNotThrow(() => new RpcClient("1").receive(bytes));
    });

    test("messages split or joined across chunks still arrive", () => {
        const client = withSocket();
        const replies = [];
        client.pending.set("a", { resolve: data => replies.push(data) });
        client.pending.set("b", { resolve: data => replies.push(data) });
        const bytes = Buffer.concat([frame(FRAME, { nonce: "a", data: 1 }), frame(FRAME, { nonce: "b", data: 2 })]);
        client.receive(bytes.subarray(0, 5));
        client.receive(bytes.subarray(5, 20));
        client.receive(bytes.subarray(20));
        assert.deepEqual(replies, [1, 2]);
        assert.equal(client.socket.destroyed, false);
    });

    test("an error reply or a close without details doesn't throw", () => {
        const client = withSocket();
        let failure;
        client.pending.set("a", { reject: err => { failure = err; } });
        client.receive(frame(FRAME, { evt: "ERROR", nonce: "a" }));
        assert.ok(failure instanceof Error);
        client.receive(frame(CLOSE, {}));
        assert.equal(client.socket.destroyed, true);
    });
});

describe("RpcClient.send", () => {
    test("does nothing on a missing, destroyed or ended socket", () => {
        const client = new RpcClient("1");
        assert.equal(client.send(FRAME, {}), false);
        client.socket = new FakeSocket();
        client.socket.writable = false;
        assert.equal(client.send(FRAME, {}), false);
        client.socket.writable = true;
        client.socket.destroy();
        assert.equal(client.send(FRAME, {}), false);
        assert.doesNotThrow(() => client.receive(frame(PING, {})));
        assert.equal(client.socket.written.length, 0);
    });

    test("a request on a destroyed socket fails at once", async () => {
        const client = withSocket();
        client.socket.destroy();
        await assert.rejects(client.setActivity({ name: "x" }), /pipe closed/);
        assert.equal(client.pending.size, 0);
    });
});

describe("damaged messages over a real pipe", () => {
    test("a damaged reply fails the waiting request and closes the connection", async t => {
        const options = await pipeServer(t, socket => {
            socket.once("data", () => {
                socket.write(READY);
                socket.once("data", () => socket.write(DAMAGED["malformed JSON"]));
            });
        });
        const client = new RpcClient("1", options);
        await client.connect(0);
        let closes = 0;
        client.onClose = () => { closes++; };
        await assert.rejects(client.setActivity({ name: "x" }), /pipe closed/);
        assert.equal(client.closed, true);
        assert.equal(closes, 1);
    });

    test("Presence reconnects after Discord sends a damaged message", async t => {
        let connections = 0;
        const options = await pipeServer(t, socket => {
            const first = connections++ === 0;
            socket.once("data", () => {
                socket.write(READY);
                if (first) setTimeout(() => socket.write(DAMAGED["a negative length"]), 30);
            });
        });
        const presence = new Presence({ clientFactory: appId => new RpcClient(appId, options), retryMs: 20 });
        t.after(() => presence.stop());
        const states = [];
        const back = new Promise(resolve => presence.on("change", ({ status }) => {
            if (states.at(-1) !== status.state) states.push(status.state);
            if (states.length === 3) resolve();
        }));
        presence.start([]);
        await back;
        assert.deepEqual(states, ["connected", "offline", "connected"]);
        assert.equal(connections, 2);
    });
});
