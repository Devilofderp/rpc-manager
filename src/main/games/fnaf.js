// Reads the Five Nights at Freddy's games. They have no API, so this checks whether the game
// is running and reads its memory (only reads it, never changes it) for the screen it's on,
// the night, the hour and the power. The save file, a small text file the game keeps in
// AppData, gives the stars, and the night if the memory can't be read.
import { execFile } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { Clickteam } from "./clickteam.js";

const POLL_MS = 5000;
const SAVES = path.join(process.env.APPDATA ?? "", "MMFApplications");
const ART = name => `https://raw.githubusercontent.com/Devilofderp/rpc-manager/dev/src/assets/games/${name}`;

// Each game: its program, its save file and what the save says (`level` is the night Continue
// plays; each star flag is one of the title screen's stars), where each build keeps its runtime,
// which frames (screens) are which, and its counters' names.
const GAMES = {
    fnaf1: {
        name: "Five Nights at Freddy's",
        exe: "FiveNightsatFreddys.exe",
        save: "freddy",
        stars: ["beatgame", "beat6", "beat7"],
        image: ART("fnaf1.jpg"),
        pointers: [0xAC9AC, 0xA6B4C],   // v1.132, then v1.0 to v1.131
        // v1.132 added a warning screen first, so older builds (16 frames) count one lower.
        frameShift: frame => frame.count === 16 ? 1 : 0,
        frames: { 1: "title", 2: "intro", 3: "office", 4: "caught", 5: "caught", 6: "morning", 7: "intro", 8: "caught", 10: "newspaper" },
        counters: { night: "night number", hour: "time of day", power: "power left 2" },
        nightName: night => night === 7 ? "Custom Night" : `Night ${night}`
    }
};

function run(file, args) {
    return new Promise(resolve => execFile(file, args, { windowsHide: true, timeout: 5000 }, (err, stdout) => resolve(err ? "" : stdout)));
}

// The process ID of each game that's running, from one tasklist call.
async function runningGames() {
    const out = await run("tasklist", ["/FO", "CSV", "/NH"]);
    const pids = {};
    for (const line of out.split(/\r?\n/)) {
        const [image, pid] = line.split('","').map(part => part.replace(/"/g, ""));
        for (const [id, game] of Object.entries(GAMES))
            if (image?.toLowerCase() === game.exe.toLowerCase()) pids[id] = Number(pid);
    }
    return pids;
}

// When a program started, so the timer counts from when the game was opened.
async function startTime(pid) {
    const out = await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
        `(Get-Process -Id ${pid}).StartTime.ToUniversalTime().ToString('o')`]);
    const time = Date.parse(out.trim());
    return Number.isFinite(time) ? time : Date.now();
}

// The save file is an ini file: "[freddy]" then lines like "level=3".
function readSave(name) {
    try {
        const values = {};
        for (const match of fs.readFileSync(path.join(SAVES, name), "utf8").matchAll(/^(\w+)=(.*)$/gm))
            values[match[1].toLowerCase()] = match[2].trim();
        return values;
    } catch {
        return {};
    }
}

const hourName = hour => `${hour === 0 ? 12 : hour} AM`;

export class Fnaf extends EventEmitter {
    current = {};           // game id -> its activity
    sessions = new Map();   // game id -> { pid, at, memory, night } for the copy that's running

    start() {
        this.tick();
    }

    stop() {
        clearTimeout(this.timer);
        this.stopped = true;
        for (const session of this.sessions.values()) session.memory?.close();
    }

    activities() {
        return this.current;
    }

    async tick() {
        let next = this.current;
        try {
            next = await this.read();
        } catch (err) {
            console.error("fnaf read failed", err);
        }
        if (this.stopped) return;
        if (JSON.stringify(next) !== JSON.stringify(this.current)) {
            this.current = next;
            this.emit("change");
        }
        this.timer = setTimeout(() => this.tick(), POLL_MS);
    }

    async read() {
        const pids = await runningGames();
        for (const [id, session] of this.sessions) {
            if (pids[id] === session.pid) continue;
            session.memory?.close();
            this.sessions.delete(id);
        }
        const next = {};
        for (const [id, pid] of Object.entries(pids)) {
            if (!this.sessions.has(id)) this.sessions.set(id, { pid, at: await startTime(pid), memory: null, night: null });
            next[id] = this.activity(GAMES[id], this.sessions.get(id));
        }
        return next;
    }

    // What the game's memory says: the screen it's on and, during a night, the night, hour and power.
    readMemory(game, session) {
        // Right after the game opens its runtime isn't set up yet, so keep trying.
        session.memory ??= Clickteam.attach(session.pid, game.pointers);
        if (!session.memory) return null;
        try {
            const frame = session.memory.frame();
            // Frame -1 is the moment between two screens: keep showing the last one.
            const screen = frame.index < 0 && session.screen ? session.screen : game.frames[frame.index + game.frameShift(frame)] ?? "menu";
            session.screen = screen;
            const counters = session.memory.counters();
            const value = key => counters.get(game.counters[key]);
            if (value("night") >= 1) session.night = value("night");
            else if (screen === "newspaper") session.night = 1;
            return { screen, hour: value("hour"), power: value("power") };
        } catch {
            return null;
        }
    }

    activity(game, session) {
        const save = readSave(game.save);
        const stars = game.stars.filter(key => save[key] === "1").length;
        const activity = {
            type: 0,
            name: game.name,
            assets: {
                large_image: game.image,
                large_text: stars ? `${game.name} ${"★".repeat(stars)}${"☆".repeat(game.stars.length - stars)}` : game.name
            },
            timestamps: { start: session.at }
        };

        const live = this.readMemory(game, session);
        // The night the save is on, when the game's memory doesn't say (none yet means a first-time player).
        const night = session.night ?? (Number(save.level) >= 1 ? Number(save.level) : null);
        if (!live) {
            if (night) activity.details = game.nightName(night);
            return activity;
        }
        if (live.screen === "title" || live.screen === "menu") {
            activity.details = live.screen === "title" ? "On the title screen" : "In the menus";
            return activity;
        }
        if (live.screen === "newspaper") {
            activity.details = "Starting a new game";
            return activity;
        }
        if (night) activity.details = game.nightName(night);
        if (live.screen === "office") {
            const parts = [];
            if (Number.isInteger(live.hour)) parts.push(hourName(live.hour));
            if (Number.isInteger(live.power)) parts.push(`${live.power}% power`);
            if (parts.length) activity.state = parts.join(" · ");
        } else {
            activity.state = { intro: "Starting the night", caught: "Caught!", morning: "Made it to 6 AM" }[live.screen];
        }
        return activity;
    }
}
