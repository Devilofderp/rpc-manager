// Presets live in presets.json in the app's data folder (%APPDATA%\RPC Manager).
import fs from "node:fs";
import path from "node:path";
import { newPreset } from "../shared/activity.js";

const CUSTOM_RPC_SOURCES = ["Equicord", "Vencord"];
const VERSION = 3;

// Antivirus and the search indexer hold a file for a moment after it changes, and Windows
// refuses to replace it until they let go.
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

// Up to version 2 the list's order was the order on the profile, arranged by hand. Custom
// presets kept under every site or game stay under them now that the newest goes on top.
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
            // Fill in fields added in later versions.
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

    // Never throws: this runs from a timer and while quitting, where nothing could catch it.
    // What couldn't be saved stays in memory and goes out with the next save, or on quit.
    flush() {
        clearTimeout(this.saveTimer);
        const temp = `${this.file}.tmp`;
        try {
            const payload = JSON.stringify({ version: VERSION, presets: this.presets, prefs: this.prefs }, null, 2);
            fs.mkdirSync(path.dirname(this.file), { recursive: true });
            // If this fails (a full disk, say) the presets.json already there is left alone.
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

// First run: copy the Vencord/Equicord CustomRPC setup in as a preset, if there is one.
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
