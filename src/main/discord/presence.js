import { EventEmitter } from "node:events";
import { ARRPC_USER_ID, runningClient } from "./clients.js";
import { RpcClient } from "./rpc-client.js";
import { appIdOf, blockingErrors, buildActivity, BUILT_IN_APP_ID, profileOrder, sanitizeBrowserActivity, validate } from "../../shared/activity.js";

const RETRY_MS = 5000;
const REFUSED_RETRY_MS = 60_000;
const SEND_RETRY_MS = 10_000;
// Discord allows ~5 SET_ACTIVITY updates per 20s per app and stalls replies if exceeded.
const RATE = { count: 5, windowMs: 20_000 };

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

const debugLog = message => process.env.RPC_MANAGER_DEBUG && console.log(`${new Date().toISOString().slice(11, 23)} ${message}`);

function friendlyError(err) {
    const message = err?.message ?? String(err);
    if (/Invalid Client ID|4000.*client/i.test(message)) return "Discord doesn't recognize this Application ID.";
    if (/pipe closed|ENOENT|ECONNRESET/i.test(message)) return "Lost the connection to Discord.";
    return message.replace(/^\d+: /, "");
}

export class Presence extends EventEmitter {
    status = { state: "connecting", user: null };
    live = {};
    clients = new Map();
    sends = new Map();
    applied = [];
    since = new Map();
    timing = new Map();
    failed = new Map();
    connecting = new Set();
    session = 0;
    presets = [];
    siteActivities = {};
    queue = Promise.resolve();
    queued = false;

    constructor({ clientFactory = appId => new RpcClient(appId), retryMs = RETRY_MS, refusedRetryMs = REFUSED_RETRY_MS, sendRetryMs = SEND_RETRY_MS } = {}) {
        super();
        this.clientFactory = clientFactory;
        this.retryMs = retryMs;
        this.refusedRetryMs = refusedRetryMs;
        this.sendRetryMs = sendRetryMs;
    }

    start(presets) {
        this.presets = presets;
        this.trackSince();
        this.connectStatus();
    }

    // Drop disabled/re-ID'd presets immediately, but debounce edits so typing doesn't burn Discord's rate limit.
    update(presets) {
        this.presets = presets;
        for (const [id, entry] of [...this.clients]) {
            const preset = presets.find(p => p.id === id);
            if (!preset?.active || appIdOf(preset) !== entry.appId) this.drop(id);
        }
        for (const id of [...this.since.keys()]) if (!presets.some(p => p.id === id && p.active)) this.since.delete(id);
        this.trackSince({ forget: false });
        clearTimeout(this.updateTimer);
        this.updateTimer = setTimeout(() => this.schedule(), 500);
    }

    setSiteActivities(activities) {
        const next = {};
        for (const [site, activity] of Object.entries(activities ?? {})) {
            const clean = sanitizeBrowserActivity(activity);
            if (clean) next[site] = clean;
        }
        if (JSON.stringify(next) === JSON.stringify(this.siteActivities)) return;
        for (const site of new Set([...Object.keys(next), ...Object.keys(this.siteActivities)]))
            if (Boolean(next[site]) !== Boolean(this.siteActivities[site])) debugLog(`site: ${site} ${next[site] ? "started" : "stopped"}`);
        for (const preset of this.presets)
            if (preset.kind === "site" && this.siteActivities[preset.site] && !next[preset.site]) this.drop(preset.id, { state: "idle" });
        this.siteActivities = next;
        this.trackSince();
        this.schedule();
    }

    showable(preset) {
        if (!preset.active || blockingErrors(validate(preset)).length) return false;
        return preset.kind !== "site" || Boolean(this.siteActivities[preset.site]);
    }

    // Keep existing start times while edits are still debouncing (forget: false) so transient invalid input doesn't reset order.
    trackSince({ forget = true } = {}) {
        const now = Date.now();
        const showing = this.presets.filter(p => this.showable(p)).map(p => p.id);
        if (forget) for (const id of [...this.since.keys()]) if (!showing.includes(id)) this.since.delete(id);
        for (const id of showing) if (!this.since.has(id)) this.since.set(id, now);
    }

    // Closing the connection clears the activity on Discord, and isn't rate limited.
    drop(id, live) {
        const entry = this.clients.get(id);
        if (!entry) return;
        debugLog(`drop ${id}`);
        entry.client.close();
        this.clients.delete(id);
        this.applied = this.applied.filter(appliedId => appliedId !== id);
        if (live) this.live[id] = live;
        else delete this.live[id];
        this.emitChange();
    }

    activityFor(preset, now) {
        if (preset.kind !== "site") return buildActivity(preset, this.timing.get(preset.id), now);
        return { ...this.siteActivities[preset.site] };
    }

    snapshot() {
        return { status: this.status, live: this.live, since: Object.fromEntries(this.since) };
    }

    emitChange() {
        this.emit("change", this.snapshot());
    }

    setLive(id, state, error) {
        this.live[id] = error ? { state, error } : { state };
        this.emitChange();
    }

    async connectStatus() {
        clearTimeout(this.retryTimer);
        const appId = BUILT_IN_APP_ID;
        let blocked = false;
        for (let pipe = 0; pipe < 10; pipe++) {
            const client = this.clientFactory(appId);
            try {
                const { user } = await client.connect(pipe);
                const standIn = user.id === ARRPC_USER_ID;
                const via = standIn ? (await runningClient())?.name ?? "your Discord app" : null;
                if (client.closed) continue;
                this.pipe = pipe;
                this.statusClient = client;
                this.failed.clear();
                client.onClose = () => this.lost();
                this.status = { state: "connected", user: standIn ? null : user, via };
                this.emitChange();
                this.schedule();
                return;
            } catch (err) {
                blocked ||= err.code === "EPERM" || err.code === "EACCES";
                client.close();
            }
        }
        // Windows refuses the pipe of a Discord that's running as administrator.
        const modded = blocked ? null : await runningClient();
        this.status = { state: "offline", user: null, blocked, modded };
        this.markWaiting();
        this.retryTimer = setTimeout(() => this.connectStatus(), this.retryMs);
    }

    lost() {
        this.session++;
        for (const { client } of this.clients.values()) client.close();
        this.clients.clear();
        // Abort in-flight handshakes from the dead session so the sync queue doesn't stall behind them.
        for (const client of this.connecting) client.close();
        this.connecting.clear();
        this.failed.clear();
        clearTimeout(this.sendRetryTimer);
        this.sendRetryTimer = null;
        this.applied = [];
        this.status = { state: "offline", user: null };
        this.markWaiting();
        clearTimeout(this.retryTimer);
        this.retryTimer = setTimeout(() => this.connectStatus(), this.retryMs);
    }

    markWaiting() {
        this.live = {};
        for (const preset of this.presets) if (preset.active) this.live[preset.id] = { state: "waiting" };
        this.emitChange();
    }

    schedule() {
        if (this.queued) return;
        this.queued = true;
        this.queue = this.queue.then(() => {
            this.queued = false;
            return this.sync();
        }).catch(err => console.error("sync failed", err));
    }

    updateTiming(desired, now) {
        for (const id of this.timing.keys()) if (!desired.some(p => p.id === id)) this.timing.delete(id);
        let nextWake = Infinity;
        for (const preset of desired) {
            const timing = this.timing.get(preset.id) ?? { activatedAt: now, loopStart: now };
            if (preset.timer === "progress") {
                const length = preset.progressSeconds * 1000;
                if (now >= timing.loopStart + length) timing.loopStart = now;
                nextWake = Math.min(nextWake, timing.loopStart + length);
            }
            if (preset.timer === "midnight") {
                const midnight = new Date(now);
                midnight.setHours(24, 0, 0, 0);
                nextWake = Math.min(nextWake, midnight.getTime());
            }
            this.timing.set(preset.id, timing);
        }
        clearTimeout(this.wakeTimer);
        if (nextWake !== Infinity) this.wakeTimer = setTimeout(() => this.schedule(), Math.max(nextWake - now, 0) + 250);
    }

    async sync() {
        this.trackSince();
        const activePresets = profileOrder(this.presets.filter(p => p.active), Object.fromEntries(this.since));
        const desired = [];
        for (const [id, refused] of this.failed) if (Date.now() - refused.at >= this.refusedRetryMs) this.failed.delete(id);
        for (const preset of activePresets) {
            const refused = this.failed.get(preset.id);
            if (blockingErrors(validate(preset)).length) this.live[preset.id] = { state: "error", error: "Fix the highlighted fields to go live." };
            else if (refused?.appId === appIdOf(preset)) {
                this.live[preset.id] = { state: "error", error: refused.error };
                this.scheduleRetry(refused.at + this.refusedRetryMs - Date.now() + 100);
            }
            else if (preset.kind === "site" && !this.siteActivities[preset.site]) this.live[preset.id] = { state: "idle" };
            else desired.push(preset);
        }
        for (const id of Object.keys(this.live)) if (!activePresets.some(p => p.id === id)) delete this.live[id];

        for (const [id, entry] of this.clients) {
            const preset = desired.find(p => p.id === id);
            if (preset && appIdOf(preset) === entry.appId) continue;
            debugLog(`close ${id}`);
            entry.client.close();
            this.clients.delete(id);
            this.applied = this.applied.filter(appliedId => appliedId !== id);
        }
        for (const id of this.failed.keys()) if (!activePresets.some(p => p.id === id)) this.failed.delete(id);

        if (this.status.state !== "connected") return this.markWaiting();

        const now = Date.now();
        this.updateTiming(desired.filter(p => p.kind !== "site"), now);

        const desiredIds = desired.map(p => p.id);
        const kept = this.applied.filter(id => desiredIds.includes(id));
        const reorder = desiredIds.filter(id => kept.includes(id)).join() !== kept.join();

        // Send bottom to top: Discord puts the newest/updated activity first, so bump or refresh everything above it.
        let bumpAbove = reorder;
        let refreshAbove = false;
        const applied = [];
        for (const preset of [...desired].reverse()) {
            const activity = this.activityFor(preset, now);
            const key = JSON.stringify(activity);
            const entry = this.clients.get(preset.id);
            let action = null;
            if (!entry) action = "create";
            else if (bumpAbove) action = "bump";
            else if (entry.sentKey !== key) action = "update";
            else if (refreshAbove) action = "update";

            const ok = action ? await this.send(preset, action) : true;
            if (!ok) continue;
            applied.unshift(preset.id);
            if (action === "create") bumpAbove = true;
            if (action === "update") refreshAbove = true;
        }
        this.applied = applied;
        this.emitChange();
    }

    // Build the activity after rate-limit waits so queued sends always use current state.
    async send(preset, action) {
        let entry = this.clients.get(preset.id);
        const session = this.session;
        try {
            this.setLive(preset.id, "sending");
            if (!entry) {
                const client = this.clientFactory(appIdOf(preset));
                this.connecting.add(client);
                await client.connect(this.pipe).catch(err => {
                    if (/Discord closed the connection/.test(err.message) && session === this.session)
                        this.failed.set(preset.id, { appId: appIdOf(preset), at: Date.now(), error: friendlyError(err) });
                    client.close();
                    throw err;
                }).finally(() => this.connecting.delete(client));
                if (session !== this.session) {
                    client.close();
                    return false;
                }
                entry = { client, appId: appIdOf(preset), sentKey: null };
                client.onClose = () => {
                    if (this.clients.get(preset.id) !== entry) return;
                    this.clients.delete(preset.id);
                    this.applied = this.applied.filter(id => id !== preset.id);
                    this.schedule();
                };
                this.clients.set(preset.id, entry);
            }
            if (action === "bump") {
                await this.throttle(entry, preset.id);
                await entry.client.setActivity(null);
            }
            await this.throttle(entry, preset.id);
            if (this.clients.get(preset.id) !== entry) return false;
            if (preset.kind === "site" && !this.siteActivities[preset.site]) return false;
            const activity = this.activityFor(preset, Date.now());
            debugLog(`send ${preset.label} (${action}): ${JSON.stringify(activity)}`);
            // Discord stalls SET_ACTIVITY replies under its global status rate limit; surface that after 2s.
            const slow = setTimeout(() => {
                if (this.clients.get(preset.id) !== entry) return;
                this.live[preset.id] = { state: "sending", limited: true };
                this.emitChange();
            }, 2000);
            await entry.client.setActivity(activity).finally(() => clearTimeout(slow));
            if (this.clients.get(preset.id) !== entry) return false;
            entry.sentKey = JSON.stringify(activity);
            this.setLive(preset.id, "live");
            return true;
        } catch (err) {
            if (session !== this.session) return false;
            if (entry && this.clients.get(preset.id) !== entry) return false;
            if (entry) entry.sentKey = null;
            this.setLive(preset.id, "error", friendlyError(err));
            this.scheduleRetry(this.sendRetryMs);
            return false;
        }
    }

    scheduleRetry(ms) {
        const at = Date.now() + Math.max(ms, 0);
        if (this.sendRetryTimer && this.sendRetryAt <= at) return;
        clearTimeout(this.sendRetryTimer);
        this.sendRetryAt = at;
        this.sendRetryTimer = setTimeout(() => {
            this.sendRetryTimer = null;
            this.schedule();
        }, at - Date.now());
    }

    async throttle(entry, id) {
        const now = Date.now();
        const sends = (this.sends.get(entry.appId) ?? []).filter(t => now - t < RATE.windowMs);
        this.sends.set(entry.appId, sends);
        if (sends.length >= RATE.count) {
            this.live[id] = { state: "sending", limited: true };
            this.emitChange();
            await wait(sends[0] + RATE.windowMs - now);
        }
        sends.push(Date.now());
    }

    stop() {
        clearTimeout(this.retryTimer);
        clearTimeout(this.wakeTimer);
        clearTimeout(this.updateTimer);
        clearTimeout(this.sendRetryTimer);
        for (const { client } of this.clients.values()) client.close();
        for (const client of this.connecting) client.close();
        this.statusClient?.close();
    }
}
