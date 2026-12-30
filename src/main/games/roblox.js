import { execFile } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";

const POLL_MS = 3000;
const INFO_MS = 6 * 60 * 60_000;
const RETRY_MS = 30_000;
// Grace window so a server hop keeps the current game and timer on Discord.
export const HOP_MS = 15_000;

const LOGS_DIR = path.join(process.env.LOCALAPPDATA ?? "", "Roblox", "logs");
const PLAYER_EXE = "RobloxPlayerBeta.exe";
export const ROBLOX_ICON = "https://cdn.discordapp.com/app-icons/363445589247131668/f2b60e350a2097289b3b0b877495e55f.png?size=256";

const PLAYER_LOG = /_Player_[0-9A-F]+_last\.log$/i;
const STAMP = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z),/;
const JOIN = /\[FLog::Output\] ! Joining game '([0-9a-f-]+)' place (\d+) at /;
const UNIVERSE = /\[FLog::GameJoinLoadTime\] Report game_join_loadtime: placeid:(\d+),.*?universeid:(\d+)/;
const LEAVE = /\[FLog::SingleSurfaceApp\] leaveUGCGameInternal/;
const HOME = /\[FLog::SingleSurfaceApp\] returnToLuaApp: \(stage:InitializedLuaApp\)/;
const SHUTDOWN = /\[FLog::SingleSurfaceApp\] shutDown:/;

export function parseLine(line) {
    const stamp = STAMP.exec(line);
    if (!stamp) return null;
    const at = Date.parse(stamp[1]);
    let match;
    if ((match = JOIN.exec(line))) return { type: "join", at, jobId: match[1], placeId: match[2] };
    if ((match = UNIVERSE.exec(line))) return { type: "universe", at, placeId: match[1], universeId: match[2] };
    if (LEAVE.test(line)) return { type: "leave", at };
    if (HOME.test(line)) return { type: "home", at };
    if (SHUTDOWN.test(line)) return { type: "shutdown", at };
    return null;
}

export class Session {
    seen = false;
    game = null;
    left = null;
    homeSince = null;

    apply(event) {
        if (!event) return;
        if (event.type === "home") {
            this.seen = true;
            this.game = null;
            this.left = null;
            this.homeSince = event.at;
        } else if (event.type === "join") {
            this.seen = true;
            this.game = { placeId: event.placeId, jobId: event.jobId, universeId: null, joinedAt: event.at, carry: this.carryFrom(event.at) };
            this.left = null;
        } else if (event.type === "universe") {
            if (this.game?.placeId === event.placeId && !this.game.universeId) this.game.universeId = event.universeId;
        } else if (event.type === "leave" && this.game) {
            this.left = { universeId: this.game.universeId, placeId: this.game.placeId, start: this.gameStart(), at: event.at };
            this.game = null;
            this.homeSince = event.at;
        } else if (event.type === "shutdown") {
            this.seen = false;
            this.game = null;
            this.left = null;
            this.homeSince = null;
        }
    }

    carryFrom(at) {
        if (this.game?.universeId) return { universeId: this.game.universeId, start: this.gameStart() };
        if (this.left?.universeId && at - this.left.at <= HOP_MS) return { universeId: this.left.universeId, start: this.left.start };
        return null;
    }

    gameStart() {
        const { game } = this;
        if (!game) return null;
        return game.universeId && game.carry?.universeId === game.universeId ? game.carry.start : game.joinedAt;
    }

    view(now) {
        if (this.game) return { kind: "game", placeId: this.game.placeId, universeId: this.game.universeId, start: this.gameStart() };
        // Mid-hop, keep the old game up instead of flashing the home screen.
        if (this.left && now - this.left.at < HOP_MS)
            return { kind: "game", placeId: this.left.placeId, universeId: this.left.universeId, start: this.left.start };
        if (this.seen) return { kind: "browsing", start: this.homeSince };
        return null;
    }
}

export class LogFollower {
    offset = 0;
    rest = Buffer.alloc(0);
    session = new Session();

    constructor(file) {
        this.file = file;
    }

    read() {
        let fd;
        try {
            fd = fs.openSync(this.file, "r");
            const size = fs.fstatSync(fd).size;
            if (size < this.offset) {
                this.offset = 0;
                this.rest = Buffer.alloc(0);
                this.session = new Session();
            }
            if (size === this.offset) return;
            const chunk = Buffer.alloc(size - this.offset);
            const read = fs.readSync(fd, chunk, 0, chunk.length, this.offset);
            this.offset += read;
            const data = Buffer.concat([this.rest, chunk.subarray(0, read)]);
            const end = data.lastIndexOf(0x0a);
            this.rest = end < 0 ? data : data.subarray(end + 1);
            if (end < 0) return;
            for (const line of data.subarray(0, end).toString("utf8").split("\n")) this.session.apply(parseLine(line.replace(/\r$/, "")));
        } catch {} finally {
            if (fd !== undefined) fs.closeSync(fd);
        }
    }
}

// Opening a game link spawns a short-lived helper whose log never reaches home/game; pick the newest log that has.
export class LogWatcher {
    followers = new Map();

    constructor(dir) {
        this.dir = dir;
    }

    candidates(since) {
        let names;
        try {
            names = fs.readdirSync(this.dir).filter(name => PLAYER_LOG.test(name));
        } catch {
            return [];
        }
        const logs = [];
        for (const name of names) {
            const file = path.join(this.dir, name);
            try {
                const { mtimeMs } = fs.statSync(file);
                if (mtimeMs >= since) logs.push({ file, mtimeMs });
            } catch {}
        }
        return logs.sort((a, b) => b.mtimeMs - a.mtimeMs);
    }

    view(since, now) {
        const logs = this.candidates(since);
        for (const file of this.followers.keys()) if (!logs.some(log => log.file === file)) this.followers.delete(file);
        for (const { file } of logs) {
            let follower = this.followers.get(file);
            if (!follower) this.followers.set(file, follower = new LogFollower(file));
            follower.read();
            if (follower.session.seen) return follower.session.view(now);
        }
        return null;
    }

    clear() {
        this.followers.clear();
    }
}

function run(file, args) {
    return new Promise(resolve => execFile(file, args, { windowsHide: true, timeout: 5000 }, (err, stdout) => resolve(err ? "" : stdout)));
}

// Background tray copies (--launch-to-tray) have no window ("N/A" in tasklist).
export function parsePlayerRows(out) {
    const rows = [];
    for (const raw of out.split(/\r?\n/)) {
        const line = raw.trim();
        if (!line.startsWith('"') || !line.endsWith('"')) continue;
        const cols = line.slice(1, -1).split('","');
        if (cols.length < 9 || cols[0].toLowerCase() !== PLAYER_EXE.toLowerCase()) continue;
        const pid = Number(cols[1]);
        const title = cols.slice(8).join('","').trim();
        if (!pid || !title || title === "N/A") continue;
        rows.push({ pid, title });
    }
    return rows;
}

const processCache = new Map();
export async function findPlayer(exec = run, cache = processCache) {
    const out = await exec("tasklist", ["/V", "/FI", `IMAGENAME eq ${PLAYER_EXE}`, "/FO", "CSV", "/NH"]);
    const candidates = parsePlayerRows(out);
    const livePids = new Set(candidates.map(row => row.pid));
    for (const pid of cache.keys()) if (!livePids.has(pid)) cache.delete(pid);

    let oldest = null;
    for (const { pid, title } of candidates) {
        let info = cache.get(pid);
        if (!info || info.title !== title) {
            const raw = (await exec("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
                `$p = Get-Process -Id ${pid} -ErrorAction SilentlyContinue; if ($p) { $p.MainWindowHandle.ToString() + ' ' + $p.StartTime.ToUniversalTime().ToString('o') }`
            ])).trim();
            const [hwnd, iso] = raw.split(/\s+/);
            const startedAt = Date.parse(iso);
            if (!hwnd || !Number.isFinite(startedAt)) continue;
            info = { title, hasWindow: hwnd !== "0", startedAt };
            cache.set(pid, info);
        }
        if (info.hasWindow && (!oldest || info.startedAt < oldest.startedAt)) oldest = { pid, startedAt: info.startedAt };
    }
    return oldest;
}

async function fetchJson(url) {
    try {
        const response = await fetch(url, { signal: AbortSignal.timeout(8000) });
        return response.ok ? await response.json() : null;
    } catch {
        return null;
    }
}

export class Roblox extends EventEmitter {
    activity = null;
    info = new Map();
    universes = new Map();

    constructor({ logsDir = LOGS_DIR, findPlayer: find = findPlayer, fetchJson: get = fetchJson, now = Date.now } = {}) {
        super();
        this.watcher = new LogWatcher(logsDir);
        this.findPlayer = find;
        this.fetchJson = get;
        this.now = now;
    }

    start() {
        this.tick();
    }

    stop() {
        clearTimeout(this.timer);
        this.stopped = true;
    }

    activities() {
        return this.activity ? { roblox: this.activity } : {};
    }

    async tick() {
        let next = null;
        try {
            next = await this.read();
        } catch (err) {
            console.error("roblox read failed", err);
        }
        if (this.stopped) return;
        if (JSON.stringify(next) !== JSON.stringify(this.activity)) {
            this.activity = next;
            this.emit("change");
        }
        this.timer = setTimeout(() => this.tick(), POLL_MS);
    }

    async read() {
        const player = await this.findPlayer();
        if (!player) {
            this.watcher.clear();
            return null;
        }
        // A little slack: the log can be created a moment before Windows' start time rounds to.
        const view = this.watcher.view(player.startedAt - 5000, this.now());
        if (!view) return null;
        if (view.kind === "browsing")
            return { type: 0, name: "Roblox", details: "Browsing", assets: { large_image: ROBLOX_ICON, large_text: "Roblox" }, timestamps: { start: view.start } };

        const universeId = view.universeId ?? await this.universeOf(view.placeId);
        const info = universeId ? await this.gameInfo(universeId) : null;
        const name = info?.name?.trim().length >= 2 ? info.name.trim() : "Roblox";
        const assets = info?.icon
            ? { large_image: info.icon, large_text: name, small_image: ROBLOX_ICON, small_text: "Roblox" }
            : { large_image: ROBLOX_ICON, large_text: name };
        return { type: 0, name, assets, timestamps: { start: view.start } };
    }

    async universeOf(placeId) {
        if (!this.universes.has(placeId)) {
            const data = await this.fetchJson(`https://apis.roblox.com/universes/v1/places/${placeId}/universe`);
            if (!data?.universeId) return null;
            this.universes.set(placeId, String(data.universeId));
        }
        return this.universes.get(placeId);
    }

    async gameInfo(universeId) {
        const now = this.now();
        const hit = this.info.get(universeId);
        if (hit?.name && now - hit.at < INFO_MS) return hit;
        if (hit?.failedAt && now - hit.failedAt < RETRY_MS) return null;
        const [games, icons] = await Promise.all([
            this.fetchJson(`https://games.roblox.com/v1/games?universeIds=${universeId}`),
            this.fetchJson(`https://thumbnails.roblox.com/v1/games/icons?universeIds=${universeId}&size=512x512&format=Png&isCircular=false`)
        ]);
        const name = games?.data?.[0]?.name;
        const icon = icons?.data?.[0];
        if (!name) {
            this.info.set(universeId, { failedAt: now });
            return null;
        }
        const info = { name, icon: icon?.state === "Completed" && /^https:\/\//.test(icon.imageUrl ?? "") ? icon.imageUrl : null, at: now };
        this.info.set(universeId, info);
        return info;
    }
}
