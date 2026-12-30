import fs from "node:fs";
import path from "node:path";
import { newPreset } from "../shared/activity.js";

const CUSTOM_RPC_SOURCES = ["Equicord", "Vencord"];
const VERSION = 3;

// Windows AV and search indexing briefly lock newly written files, rejecting atomic renames.
const LOCKED = ["EPERM", "EBUSY", "EACCES"];
const RETRY_DELAYS_MS = [10, 30, 60];

const pause = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function retryWhileLocked(action) {
    for (const delay of RETRY_DELAYS_MS) {
        try {
            return action();
        } catch (err) {
            if (!LOCKED.includes(err.code)) throw err;
            pause(delay);
        }
    }
    return action();
}

// Migrate v1/v2 manual list order: pin custom presets that sat below the last site/game as "lowest".
export function pinLowest(presets) {
    const lastSite = presets.findLastIndex(p => p.kind === "site");
    return presets.map((preset, i) => lastSite !== -1 && i > lastSite ? { ...preset, slot: "lowest" } : preset);
}

export class Store {
    constructor(dataDir) {
        this.file = path.join(dataDir, "presets.json");
        this.prefs = {};
        this.presets = this.load();
    }

    load() {
        try {
            const data = JSON.parse(retryWhileLocked(() => fs.readFileSync(this.file, "utf8")));
            this.prefs = data.prefs ?? {};
            const presets = data.presets.map(p => newPreset(p));
            return (data.version ?? 1) < 3 ? pinLowest(presets) : presets;
        } catch (err) {
            if (err.code !== "ENOENT") console.error("could not read presets", err);
            return importCustomRpc();
        }
    }

    set(presets) {
        this.presets = presets;
        clearTimeout(this.saveTimer);
        this.saveTimer = setTimeout(() => this.flush(), 400);
    }

    setPrefs(prefs) {
        Object.assign(this.prefs, prefs);
        this.flush();
    }

    // Never throw: called from debounce timers and before-quit where rejections go uncaught.
    flush() {
        clearTimeout(this.saveTimer);
        const temp = `${this.file}.tmp`;
        try {
            const payload = JSON.stringify({ version: VERSION, presets: this.presets, prefs: this.prefs }, null, 2);
            fs.mkdirSync(path.dirname(this.file), { recursive: true });
            retryWhileLocked(() => fs.writeFileSync(temp, payload));
            try {
                retryWhileLocked(() => fs.renameSync(temp, this.file));
            } catch (err) {
                console.error("could not replace presets, writing them directly", err);
                // The temp file is only removed once this has worked: until then it's the good copy.
                fs.writeFileSync(this.file, payload);
                try { fs.unlinkSync(temp); } catch {}
            }
            return true;
        } catch (err) {
            console.error("could not save presets", err);
            return false;
        }
    }
}

function importCustomRpc() {
    for (const source of CUSTOM_RPC_SOURCES) {
        const file = path.join(process.env.APPDATA ?? "", source, "settings", "settings.json");
        let settings;
        try {
            settings = JSON.parse(fs.readFileSync(file, "utf8")).plugins?.CustomRPC;
        } catch {
            continue;
        }
        if (!settings?.appID) continue;

        const progress = settings.timestampMode === 3 && settings.startTime && settings.endTime > settings.startTime;
        return [newPreset({
            label: settings.appName || `${source} CustomRPC`,
            appId: settings.appID,
            type: [0, 2, 3, 5].includes(settings.type) ? settings.type : 0,
            name: settings.appName ?? "",
            details: settings.details ?? "",
            detailsUrl: settings.detailsURL ?? "",
            state: settings.state ?? "",
            stateUrl: settings.stateURL ?? "",
            largeImage: settings.imageBig ?? "",
            largeText: settings.imageBigTooltip ?? "",
            largeUrl: settings.imageBigURL ?? "",
            smallImage: settings.imageSmall ?? "",
            smallText: settings.imageSmallTooltip ?? "",
            smallUrl: settings.imageSmallURL ?? "",
            buttons: [
                { label: settings.buttonOneText ?? "", url: settings.buttonOneURL ?? "" },
                { label: settings.buttonTwoText ?? "", url: settings.buttonTwoURL ?? "" }
            ],
            timer: progress ? "progress" : ({ 1: "activated", 2: "midnight" }[settings.timestampMode] ?? "none"),
            progressSeconds: progress ? Math.round((settings.endTime - settings.startTime) / 1000) : 1440,
            partySize: settings.partySize ?? 0,
            partyMax: settings.partyMaxSize ?? 0
        })];
    }
    return [];
}
