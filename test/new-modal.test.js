import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { SITES } from "../src/shared/sites.js";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = file => fs.readFileSync(path.join(root, file), "utf8");
const names = games => Object.values(SITES).filter(site => Boolean(site.game) === games).map(site => site.name);

// What the New pop-out's tabs list is decided by `game: true` in SITES.
describe("New preset pop-out", () => {
    test("Entertainment lists the streaming and video sites", () => {
        assert.deepEqual(names(false), ["YouTube", "Twitch", "Hulu", "Prime Video", "Disney+", "Netflix", "ReANIME"]);
    });

    test("Games lists the game readers", () => {
        assert.deepEqual(names(true), ["League of Legends", "Five Nights at Freddy's", "Roblox"]);
    });

    test("has the three tabs and nothing else", () => {
        const source = read("src/renderer/presets/new-modal.js");
        const labels = [...source.matchAll(/label: "([^"]+)"/g)].map(match => match[1]);
        assert.deepEqual(labels, ["Entertainment", "Games", "Other"]);
    });

    test("replaces the old menu rather than sitting beside it", () => {
        assert.ok(!fs.existsSync(path.join(root, "src/renderer/presets/new-menu.js")));
        assert.ok(!fs.existsSync(path.join(root, "src/renderer/styles/new-menu.css")));
        assert.ok(!read("src/renderer/app.js").includes("new-menu"));
        assert.ok(read("src/renderer/app.js").includes("openNewModal"));
        assert.ok(read("src/renderer/styles/index.css").includes("new-modal.css"));
    });

    test("closes on Escape and on a click outside it", () => {
        const source = read("src/renderer/presets/new-modal.js");
        assert.match(source, /event\.key === "Escape"/);
        assert.match(source, /event\.target === backdrop/);
    });
});
