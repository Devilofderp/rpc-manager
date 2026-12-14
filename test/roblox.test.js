import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { findPlayer, HOP_MS, LogFollower, LogWatcher, parseLine, parsePlayerRows, Roblox, ROBLOX_ICON, Session } from "../src/main/games/roblox.js";

const T0 = Date.parse("2026-12-14T07:38:00.000Z");
const iso = ms => new Date(ms).toISOString();

// Log lines as Roblox Player writes them.
const lines = {
    home: at => `${iso(at)},0.781147,15d00,6 [FLog::SingleSurfaceApp] returnToLuaApp: (stage:InitializedLuaApp).`,
    join: (at, place, job = "e7494706-e980-42d1-8a5e-e4a9228b81ac") =>
        `${iso(at)},8.752900,14b98,6 [FLog::Output] ! Joining game '${job}' place ${place} at 10.39.8.138`,
    universe: (at, place, universe) =>
        `${iso(at)},8.752900,14b98,6 [FLog::GameJoinLoadTime] Report game_join_loadtime: placeid:${place}, join_time:0.52243072913261201506, universeid:${universe}, referral_page:, sid:eb1c1929-398d-4958-af69-9abc5d779039, clienttime:1797233889.`,
    leaveStage: at => `${iso(at)},108.702103,15d00,6 [FLog::SingleSurfaceApp] returnToLuaApp: (stage:UGCGame).`,
    leave: at => `${iso(at)},108.703094,15d00,6 [FLog::SingleSurfaceApp] leaveUGCGameInternal`,
    shutdown: (at, stage = "LuaApp") => `${iso(at)},26939.414062,15d00,6 [FLog::SingleSurfaceApp] shutDown: (stage:${stage}).`,
    noise: at => `${iso(at)},108.789253,14da8,6,Info [DFLog::NetworkClient] Client:Disconnect`
};
const joinGame = (at, place, universe, job) => [lines.join(at, place, job), lines.universe(at, place, universe)];

function sessionOf(...logLines) {
    const session = new Session();
    for (const line of logLines.flat()) session.apply(parseLine(line));
    return session;
}

describe("parseLine", () => {
    test("reads a join", () => {
        assert.deepEqual(parseLine(lines.join(T0, "119048529960596")),
            { type: "join", at: T0, jobId: "e7494706-e980-42d1-8a5e-e4a9228b81ac", placeId: "119048529960596" });
    });
    test("reads the universe", () => {
        assert.deepEqual(parseLine(lines.universe(T0, "119048529960596", "7094518649")),
            { type: "universe", at: T0, placeId: "119048529960596", universeId: "7094518649" });
    });
    test("reads leaving, the home screen, and shutdown", () => {
        assert.deepEqual(parseLine(lines.leave(T0)), { type: "leave", at: T0 });
        assert.deepEqual(parseLine(lines.home(T0)), { type: "home", at: T0 });
        assert.deepEqual(parseLine(lines.shutdown(T0)), { type: "shutdown", at: T0 });
        assert.deepEqual(parseLine(lines.shutdown(T0, "UGCGame")), { type: "shutdown", at: T0 });
    });
    test("ignores everything else", () => {
        assert.equal(parseLine(lines.noise(T0)), null);
        assert.equal(parseLine(lines.leaveStage(T0)), null);
        assert.equal(parseLine("[FLog::Output] All use of Roblox services must comply with Roblox's Terms of Use"), null);
        assert.equal(parseLine(""), null);
    });
});

describe("Session", () => {
    test("nothing to show before the home screen", () => {
        assert.equal(new Session().view(T0), null);
    });

    test("home screen shows browsing since it opened", () => {
        assert.deepEqual(sessionOf(lines.home(T0)).view(T0 + 5000), { kind: "browsing", start: T0 });
    });

    test("joining a game times it from the join", () => {
        const session = sessionOf(lines.home(T0), joinGame(T0 + 8000, "111", "900"));
        assert.deepEqual(session.view(T0 + 60_000), { kind: "game", placeId: "111", universeId: "900", start: T0 + 8000 });
    });

    test("a server hop in the same game keeps the timer", () => {
        const session = sessionOf(
            lines.home(T0),
            joinGame(T0 + 8000, "111", "900", "aaaaaaaa-0000-4000-8000-000000000001"),
            lines.leaveStage(T0 + 100_000), lines.leave(T0 + 100_000), lines.noise(T0 + 100_100),
            joinGame(T0 + 104_000, "111", "900", "bbbbbbbb-0000-4000-8000-000000000002")
        );
        assert.equal(session.view(T0 + 200_000).start, T0 + 8000);
    });

    test("a teleport to another place of the same game keeps the timer", () => {
        const session = sessionOf(joinGame(T0, "111", "900"), joinGame(T0 + 300_000, "222", "900"));
        assert.deepEqual(session.view(T0 + 400_000), { kind: "game", placeId: "222", universeId: "900", start: T0 });
    });

    test("switching to another game restarts the timer", () => {
        const session = sessionOf(
            joinGame(T0, "111", "900"),
            lines.leave(T0 + 100_000),
            joinGame(T0 + 104_000, "333", "901")
        );
        assert.deepEqual(session.view(T0 + 200_000), { kind: "game", placeId: "333", universeId: "901", start: T0 + 104_000 });
    });

    test("a teleport straight into another game restarts the timer", () => {
        const session = sessionOf(joinGame(T0, "111", "900"), joinGame(T0 + 300_000, "333", "901"));
        assert.equal(session.view(T0 + 400_000).start, T0 + 300_000);
    });

    test("leaving keeps the game up during a hop, then shows browsing", () => {
        const session = sessionOf(lines.home(T0), joinGame(T0 + 8000, "111", "900"), lines.leave(T0 + 100_000));
        assert.equal(session.view(T0 + 100_000 + HOP_MS - 1).kind, "game");
        assert.deepEqual(session.view(T0 + 100_000 + HOP_MS), { kind: "browsing", start: T0 + 100_000 });
    });

    test("coming back to the same game after a real break restarts the timer", () => {
        const session = sessionOf(
            joinGame(T0, "111", "900"),
            lines.leave(T0 + 100_000),
            joinGame(T0 + 100_000 + HOP_MS + 1, "111", "900")
        );
        assert.equal(session.view(T0 + 500_000).start, T0 + 100_000 + HOP_MS + 1);
    });

    test("a join whose universe isn't known yet doesn't carry the old timer", () => {
        const session = sessionOf(joinGame(T0, "111", "900"), lines.leave(T0 + 100_000), lines.join(T0 + 104_000, "111"));
        assert.deepEqual(session.view(T0 + 200_000), { kind: "game", placeId: "111", universeId: null, start: T0 + 104_000 });
    });

    test("shutdown clears a session from browsing, mid-hop, or in-game back to null", () => {
        const fromHome = sessionOf(lines.home(T0), lines.shutdown(T0 + 5000));
        assert.equal(fromHome.view(T0 + 6000), null);
        assert.equal(fromHome.seen, false);

        const fromGame = sessionOf(lines.home(T0), joinGame(T0 + 8000, "111", "900"), lines.shutdown(T0 + 20_000, "UGCGame"));
        assert.equal(fromGame.view(T0 + 21_000), null);

        const midHop = sessionOf(lines.home(T0), joinGame(T0 + 8000, "111", "900"), lines.leave(T0 + 20_000), lines.shutdown(T0 + 23_000));
        assert.equal(midHop.view(T0 + 24_000), null);
    });
});

describe("log files", () => {
    let dir;
    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), "roblox-logs-"));
    });
    afterEach(() => {
        fs.rmSync(dir, { recursive: true, force: true });
    });

    const logName = (stamp, id) => `0.750.0.7502041_${stamp}_Player_${id}_last.log`;
    function writeLog(name, logLines, mtime) {
        const file = path.join(dir, name);
        fs.writeFileSync(file, logLines.flat().map(line => `${line}\r\n`).join(""));
        if (mtime) fs.utimesSync(file, mtime / 1000, mtime / 1000);
        return file;
    }
    function appendLog(file, logLines, mtime) {
        fs.appendFileSync(file, logLines.flat().map(line => `${line}\r\n`).join(""));
        if (mtime) fs.utimesSync(file, mtime / 1000, mtime / 1000);
    }

    test("a follower reads only what was added, including a line finished later", () => {
        const file = writeLog(logName("20261214T073801Z", "1D6CD"), [lines.home(T0)]);
        const follower = new LogFollower(file);
        follower.read();
        assert.equal(follower.session.view(T0).kind, "browsing");

        const [join, universe] = joinGame(T0 + 8000, "111", "900");
        fs.appendFileSync(file, `${join}\r\n${universe.slice(0, 40)}`);
        follower.read();
        assert.equal(follower.session.view(T0 + 9000).universeId, null);
        fs.appendFileSync(file, `${universe.slice(40)}\r\n`);
        follower.read();
        assert.equal(follower.session.view(T0 + 9000).universeId, "900");
    });

    test("logs from before Roblox started, and crash handler logs, are ignored", () => {
        const started = Date.now() - 60_000;
        writeLog(logName("20261213T010000Z", "AAAAA"), [joinGame(T0, "111", "900")], started - 3_600_000);
        writeLog("0.750.0.7502041_20261214T073801Z_Player_34954_CrashHandler_last.log", [joinGame(T0, "222", "901")]);
        const watcher = new LogWatcher(dir);
        assert.equal(watcher.view(started, Date.now()), null);
    });

    test("relaunching from a link keeps following the log that's still being written", () => {
        const started = Date.now() - 3_600_000;
        const main = writeLog(logName("20261214T073801Z", "1D6CD"), [lines.home(T0), joinGame(T0 + 8000, "111", "900")], started + 10_000);
        const watcher = new LogWatcher(dir);
        assert.equal(watcher.view(started, T0 + 20_000).placeId, "111");

        // The second copy's tiny log is now the newest file, but it never gets anywhere.
        writeLog(logName("20261214T110426Z", "A9292"), [
            `${iso(T0 + 12_000_000)},0.196397,10fd4,6,Warning [FLog::RobloxStarter] Starting module: Logging`,
            `${iso(T0 + 12_000_000)},0.200397,10fd4,6,Warning [FLog::Output] NoReload Detector: App NoReload!`
        ], started + 20_000);
        assert.equal(watcher.view(started, T0 + 12_000_100).placeId, "111");

        // The running copy then hops to the linked server in another game, in its own log.
        appendLog(main, [lines.leave(T0 + 12_013_000), joinGame(T0 + 12_018_000, "333", "901")], started + 30_000);
        assert.deepEqual(watcher.view(started, T0 + 12_020_000), { kind: "game", placeId: "333", universeId: "901", start: T0 + 12_018_000 });
    });

    test("a fresh launch switches to its new log once it reaches the home screen", () => {
        const started = Date.now() - 3_600_000;
        writeLog(logName("20261214T073801Z", "1D6CD"), [joinGame(T0, "111", "900")], started + 10_000);
        const watcher = new LogWatcher(dir);
        assert.equal(watcher.view(started, T0 + 1000).kind, "game");

        const fresh = writeLog(logName("20261214T120000Z", "B0B0B"), [], started + 20_000);
        assert.equal(watcher.view(started, T0 + 2000).kind, "game");
        appendLog(fresh, [lines.home(T0 + 3000)], started + 30_000);
        assert.deepEqual(watcher.view(started, T0 + 4000), { kind: "browsing", start: T0 + 3000 });
    });

    test("a shut-down log no longer reports browsing or a game", () => {
        const started = Date.now() - 60_000;
        const main = writeLog(logName("20261214T073801Z", "1D6CD"), [lines.home(T0), joinGame(T0 + 8000, "111", "900")], started + 10_000);
        const watcher = new LogWatcher(dir);
        assert.equal(watcher.view(started, T0 + 20_000).kind, "game");
        appendLog(main, [lines.leave(T0 + 30_000), lines.shutdown(T0 + 33_000)], started + 20_000);
        assert.equal(watcher.view(started, T0 + 34_000), null);
    });
});

describe("findPlayer", () => {
    const csvRow = (pid, title, status = "Running") =>
        `"RobloxPlayerBeta.exe","${pid}","Console","1","194,672 K","${status}","PC\\user","0:00:03","${title}"`;

    test("ignores tray-only processes with N/A window title without calling PowerShell", async () => {
        const calls = [];
        const exec = async (file, args) => {
            calls.push([file, args]);
            return csvRow(87056, "N/A", "Unknown");
        };
        assert.equal(await findPlayer(exec, new Map()), null);
        assert.equal(calls.length, 1);
        assert.equal(calls[0][0], "tasklist");
    });

    test("picks the windowed Roblox copy when both a tray copy and a visible window exist", async () => {
        const started = "2026-12-14T07:38:00.0000000Z";
        const exec = async file => {
            if (file === "tasklist") return [csvRow(87056, "N/A", "Unknown"), csvRow(42000, "Roblox")].join("\r\n");
            return `196844 ${started}`;
        };
        assert.deepEqual(await findPlayer(exec, new Map()), { pid: 42000, startedAt: Date.parse(started) });
    });

    test("ignores a tray process with a localized non-N/A title when MainWindowHandle is 0, and caches it", async () => {
        let psCalls = 0;
        const exec = async file => {
            if (file === "tasklist") return csvRow(87056, "Není k dispozici", "Unknown");
            psCalls++;
            return "0 2026-12-14T15:07:00.2768814Z";
        };
        const cache = new Map();
        assert.equal(await findPlayer(exec, cache), null);
        assert.equal(await findPlayer(exec, cache), null);
        assert.equal(psCalls, 1);
    });

    test("parsePlayerRows handles commas inside memory usage and skips non-windowed rows", () => {
        const out = [
            csvRow(87056, "N/A", "Unknown"),
            csvRow(42000, "Roblox"),
            "INFO: No tasks are running which match the specified criteria."
        ].join("\r\n");
        assert.deepEqual(parsePlayerRows(out), [{ pid: 42000, title: "Roblox" }]);
    });
});

describe("Roblox reader", () => {
    let dir;
    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), "roblox-reader-"));
    });
    afterEach(() => {
        fs.rmSync(dir, { recursive: true, force: true });
    });

    const ICON = "https://tr.rbxcdn.com/180DAY-f5c359c175567f1dfcbf75bfe402ba43/512/512/Image/Png/noFilter";
    const web = {
        "https://apis.roblox.com/universes/v1/places/111/universe": { universeId: 900 },
        "https://games.roblox.com/v1/games?universeIds=900": { data: [{ id: 900, name: "Restaurant Tycoon 3" }] },
        "https://thumbnails.roblox.com/v1/games/icons?universeIds=900&size=512x512&format=Png&isCircular=false":
            { data: [{ targetId: 900, state: "Completed", imageUrl: ICON }] }
    };

    function reader({ running = true, online = true, now = T0 + 60_000 } = {}) {
        const fetched = [];
        const roblox = new Roblox({
            logsDir: dir,
            findPlayer: async () => running ? { pid: 84436, startedAt: Date.now() - 3_600_000 } : null,
            fetchJson: async url => {
                fetched.push(url);
                return online ? web[url] ?? null : null;
            },
            now: () => now
        });
        return { roblox, fetched };
    }
    const log = logLines => fs.writeFileSync(path.join(dir, "0.750.0.7502041_20261214T073801Z_Player_1D6CD_last.log"),
        logLines.flat().map(line => `${line}\r\n`).join(""));

    test("in a game: its name, its icon with the Roblox logo in the corner, and the play timer", async () => {
        log([lines.home(T0), joinGame(T0 + 8000, "111", "900")]);
        assert.deepEqual(await reader().roblox.read(), {
            type: 0,
            name: "Restaurant Tycoon 3",
            assets: { large_image: ICON, large_text: "Restaurant Tycoon 3", small_image: ROBLOX_ICON, small_text: "Roblox" },
            timestamps: { start: T0 + 8000 }
        });
    });

    test("on the home screen: Browsing", async () => {
        log([lines.home(T0)]);
        assert.deepEqual(await reader().roblox.read(), {
            type: 0,
            name: "Roblox",
            details: "Browsing",
            assets: { large_image: ROBLOX_ICON, large_text: "Roblox" },
            timestamps: { start: T0 }
        });
    });

    test("nothing while Roblox isn't running", async () => {
        log([lines.home(T0), joinGame(T0 + 8000, "111", "900")]);
        assert.equal(await reader({ running: false }).roblox.read(), null);
    });

    test("looks up the universe when the log doesn't name it, and keeps lookups cached", async () => {
        log([lines.home(T0), lines.join(T0 + 8000, "111")]);
        const { roblox, fetched } = reader();
        assert.equal((await roblox.read()).name, "Restaurant Tycoon 3");
        const count = fetched.length;
        await roblox.read();
        assert.equal(fetched.length, count);
    });

    test("falls back to Roblox's own name and logo when the lookup fails", async () => {
        log([lines.home(T0), joinGame(T0 + 8000, "111", "900")]);
        assert.deepEqual(await reader({ online: false }).roblox.read(), {
            type: 0,
            name: "Roblox",
            assets: { large_image: ROBLOX_ICON, large_text: "Roblox" },
            timestamps: { start: T0 + 8000 }
        });
    });
});
