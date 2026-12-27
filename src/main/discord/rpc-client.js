// Minimal Discord RPC client over the local named pipe (no dependencies).
// Frame format: int32 LE opcode, int32 LE payload length, JSON payload.
import net from "node:net";
import { randomUUID } from "node:crypto";

const OP = { HANDSHAKE: 0, FRAME: 1, CLOSE: 2, PING: 3, PONG: 4 };

const defaultPipePath = index => `\\\\?\\pipe\\discord-ipc-${index}`;

// Discord normally answers the handshake in well under a second. A pipe that stays silent
// (Discord still starting, or another program holding the name) must never hang the app.
const CONNECT_TIMEOUT_MS = 10_000;
// Discord holds back its replies while a rate limit applies (up to about 30 seconds).
const REQUEST_TIMEOUT_MS = 90_000;
// Discord's frames are a few KB. A length beyond this means the stream is damaged.
const MAX_FRAME_BYTES = 16 * 1024 * 1024;

export class RpcClient {
    constructor(clientId, { pipePath = defaultPipePath, connectTimeoutMs = CONNECT_TIMEOUT_MS, requestTimeoutMs = REQUEST_TIMEOUT_MS } = {}) {
        this.clientId = clientId;
        this.pipePath = pipePath;
        this.connectTimeoutMs = connectTimeoutMs;
        this.requestTimeoutMs = requestTimeoutMs;
        this.pending = new Map();
        this.buffer = Buffer.alloc(0);
    }

    // Resolves with the READY data ({ user, config, v }).
    connect(index) {
        return new Promise((resolve, reject) => {
            const socket = net.createConnection(this.pipePath(index));
            this.socket = socket;
            this.onReady = resolve;
            this.onFail = reject;
            const timer = setTimeout(() => {
                this.fail(new Error("Discord did not answer the handshake"));
                socket.destroy();
            }, this.connectTimeoutMs);
            socket.once("connect", () => this.send(OP.HANDSHAKE, { v: 1, client_id: this.clientId }));
            // Kept for the whole connection: a late error must not go unhandled.
            socket.on("error", err => this.fail(err));
            socket.on("data", chunk => this.receive(chunk));
            socket.on("close", () => {
                clearTimeout(timer);
                this.closed = true;
                this.fail(new Error("pipe closed before READY"));
                for (const { reject } of this.pending.values()) reject(new Error("pipe closed"));
                this.pending.clear();
                this.onClose?.();
            });
            this.readyTimer = timer;
        });
    }

    fail(err) {
        this.onFail?.(err);
        this.onReady = this.onFail = null;
    }

    // False when the pipe is already gone, so nothing was sent.
    send(op, payload) {
        if (!this.socket || this.socket.destroyed || !this.socket.writable) return false;
        const json = Buffer.from(JSON.stringify(payload));
        const header = Buffer.alloc(8);
        header.writeInt32LE(op, 0);
        header.writeInt32LE(json.length, 4);
        this.socket.write(Buffer.concat([header, json]));
        return true;
    }

    // Where the next frame starts can't be known after a damaged one, so give up on this
    // connection. Closing it fails whatever is waiting and lets Presence reconnect.
    corrupt(reason) {
        this.buffer = Buffer.alloc(0);
        this.fail(new Error(`Discord sent a damaged message (${reason})`));
        this.socket?.destroy();
    }

    receive(chunk) {
        this.buffer = Buffer.concat([this.buffer, chunk]);
        while (this.buffer.length >= 8) {
            const op = this.buffer.readInt32LE(0);
            const length = this.buffer.readInt32LE(4);
            if (length < 0 || length > MAX_FRAME_BYTES) return this.corrupt(`length ${length}`);
            if (this.buffer.length < 8 + length) return;
            let payload;
            try {
                payload = JSON.parse(this.buffer.subarray(8, 8 + length).toString());
            } catch {
                return this.corrupt("not JSON");
            }
            if (!payload || typeof payload !== "object") return this.corrupt("not an object");
            this.buffer = this.buffer.subarray(8 + length);
            this.handle(op, payload);
        }
    }

    handle(op, payload) {
        if (op === OP.PING) {
            this.send(OP.PONG, payload);
            return;
        }
        if (op === OP.CLOSE) {
            this.fail(new Error(`Discord closed the connection: ${payload.code} ${payload.message}`));
            this.socket?.destroy();
            return;
        }
        if (payload.evt === "READY" && this.onReady) {
            clearTimeout(this.readyTimer);
            this.onReady(payload.data);
            this.onReady = this.onFail = null;
            return;
        }
        const request = this.pending.get(payload.nonce);
        if (!request) return;
        this.pending.delete(payload.nonce);
        if (payload.evt === "ERROR") request.reject(new Error(`${payload.data?.code}: ${payload.data?.message}`));
        else request.resolve(payload.data);
    }

    request(cmd, args) {
        if (this.closed) return Promise.reject(new Error("pipe closed"));
        const nonce = randomUUID();
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pending.delete(nonce);
                reject(new Error("Discord did not reply"));
            }, this.requestTimeoutMs);
            this.pending.set(nonce, {
                resolve: data => { clearTimeout(timer); resolve(data); },
                reject: err => { clearTimeout(timer); reject(err); }
            });
            if (this.send(OP.FRAME, { cmd, args, nonce })) return;
            this.pending.get(nonce).reject(new Error("pipe closed"));
            this.pending.delete(nonce);
        });
    }

    // Omitting activity clears it.
    setActivity(activity, pid = process.pid) {
        return this.request("SET_ACTIVITY", activity ? { pid, activity } : { pid });
    }

    close() {
        this.onClose = null;
        clearTimeout(this.readyTimer);
        this.socket?.destroy();
    }
}
