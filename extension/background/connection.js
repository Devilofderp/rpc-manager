import { currentActivities } from "./activities.js";

const APP_URL = "ws://127.0.0.1:47833";
const HEALTH_URL = "http://127.0.0.1:47833/health";
const RETRY_MS = 3000;
const PROBE_TIMEOUT_MS = 1000;

export function createConnection({
    appUrl = APP_URL,
    healthUrl = HEALTH_URL,
    retryMs = RETRY_MS,
    probeTimeoutMs = PROBE_TIMEOUT_MS,
    getActivities = () => currentActivities(),
    getVersion = () => chrome.runtime.getManifest().version,
    fetchImpl = (...args) => fetch(...args),
    WebSocketImpl = null
} = {}) {
    const getWebSocket = () => WebSocketImpl ?? globalThis.WebSocket;
    let socket = null;
    let connected = false;
    let expectedVersion = null;
    let probing = false;
    let probeController = null;
    let retryTimer = null;
    let generation = 0;

    function clearRetry() {
        if (retryTimer !== null) {
            clearTimeout(retryTimer);
            retryTimer = null;
        }
    }

    function scheduleRetry() {
        clearRetry();
        retryTimer = setTimeout(() => {
            retryTimer = null;
            connect();
        }, retryMs);
    }

    // Probe with no-cors fetch first: a refused WebSocket logs an error in Chromium's extension Errors panel.
    async function isAppReachable() {
        const controller = new AbortController();
        probeController = controller;
        const timer = setTimeout(() => controller.abort(), probeTimeoutMs);
        try {
            await fetchImpl(healthUrl, { mode: "no-cors", cache: "no-store", signal: controller.signal });
            return true;
        } catch {
            return false;
        } finally {
            clearTimeout(timer);
            if (probeController === controller) probeController = null;
        }
    }

    function send(message) {
        if (connected && socket?.readyState === getWebSocket().OPEN) {
            socket.send(JSON.stringify(message));
        }
    }

    async function connect() {
        const WS = getWebSocket();
        if (probing) return;
        if (socket && socket.readyState <= WS.OPEN) return;
        clearRetry();

        const myGen = ++generation;
        probing = true;
        const reachable = await isAppReachable();
        if (generation !== myGen) return;
        probing = false;

        if (!reachable) {
            scheduleRetry();
            return;
        }

        const ws = new WS(appUrl);
        socket = ws;
        ws.addEventListener("open", () => {
            if (socket !== ws) {
                ws.close();
                return;
            }
            connected = true;
            send({ type: "hello", version: getVersion() });
            send({ type: "activities", activities: getActivities() });
        });
        ws.addEventListener("message", event => {
            if (socket !== ws) return;
            try {
                const message = JSON.parse(event.data);
                if (message.type === "welcome") expectedVersion = message.expectedVersion ?? null;
            } catch {}
        });
        ws.addEventListener("close", () => {
            if (socket !== ws) return;
            socket = null;
            connected = false;
            scheduleRetry();
        });
        ws.addEventListener("error", () => {
            if (ws.readyState === WS.OPEN) ws.close();
        });
    }

    function reset() {
        generation++;
        probing = false;
        probeController?.abort();
        probeController = null;
        clearRetry();
        const old = socket;
        socket = null;
        connected = false;
        if (old && old.readyState === getWebSocket().OPEN) old.close();
    }

    function reconnect() {
        reset();
        connect();
    }

    return {
        isConnected: () => connected,
        isOutdated: version => Boolean(expectedVersion) && expectedVersion !== version,
        send,
        connect,
        reconnect,
        close: reset
    };
}

const defaultConnection = createConnection();

export const isConnected = defaultConnection.isConnected;
export const isOutdated = defaultConnection.isOutdated;
export const send = defaultConnection.send;
export const connect = defaultConnection.connect;
export const reconnect = defaultConnection.reconnect;
