// The list on the left: fixed groups, a fixed order, search, filters, and no dragging.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { bestMatch, groupOf, groupPresets, inListOrder } from "../src/renderer/presets/groups.js";
import { labelOf } from "../src/renderer/state.js";
import { newPreset, newSitePreset } from "../src/shared/activity.js";
import { SITES } from "../src/shared/sites.js";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = file => fs.readFileSync(path.join(root, file), "utf8");
const files = dir => fs.readdirSync(path.join(root, dir), { recursive: true })
    .filter(file => /\.(js|css|html)$/.test(file)).map(file => path.join(dir, file));

const site = (id, fields) => newSitePreset(id, SITES[id].name, fields);
const custom = (label, fields) => newPreset({ label, ...fields });
const names = presets => presets.map(labelOf);

const presets = [
    site("youtube"), custom("Dev Session"), site("roblox"), site("netflix", { active: false }),
    custom("Aegis - My All-in-One Bot", { name: "Aegis", active: true, slot: "lowest" }), site("league"), site("reanime")
];

describe("groups", () => {
    test("games, browser sources and custom presets each have their own group, in that order", () => {
        assert.deepEqual(groupPresets(presets).map(g => [g.label, names(g.presets)]), [
            ["Games", ["League of Legends", "Roblox"]],
            ["Browser & Media", ["Netflix", "ReANIME", "YouTube"]],
            ["Custom Presets", ["Dev Session", "Aegis - My All-in-One Bot"]]
        ]);
    });

    test("every site and game the app knows lands in a group", () => {
        for (const [id, { game }] of Object.entries(SITES)) assert.equal(groupOf(site(id)), game ? "games" : "media");
        assert.equal(groupOf(newSitePreset("gone", "A site that was removed")), "media");
    });

    test("the order doesn't follow how the presets are stored", () => {
        const stored = [...presets].filter(p => p.kind === "site").reverse();
        assert.deepEqual(names(inListOrder(stored)), names(inListOrder(presets.filter(p => p.kind === "site"))));
    });

    test("an empty group isn't shown", () => {
        assert.deepEqual(groupPresets([custom("One")]).map(g => g.id), ["custom"]);
        assert.deepEqual(groupPresets([]), []);
    });
});

describe("filters", () => {
    test("Live keeps what is live", () => {
        const isLive = p => ["site:league"].includes(p.id) || p.slot === "lowest";
        assert.deepEqual(names(inListOrder(presets, { filter: "live", isLive })), ["League of Legends", "Aegis - My All-in-One Bot"]);
    });

    test("Off keeps what is turned off", () => {
        assert.deepEqual(names(inListOrder(presets, { filter: "off" })), ["Netflix", "Dev Session"]);
    });
});

describe("search", () => {
    const find = query => names(inListOrder(presets, { query }));

    test("finds by name, in any case, wherever it is in the name", () => {
        assert.deepEqual(find("LEAGUE"), ["League of Legends"]);
        assert.deepEqual(find("bot"), ["Aegis - My All-in-One Bot"]);
    });

    test("needs every word, in any order", () => {
        assert.deepEqual(find("bot aegis"), ["Aegis - My All-in-One Bot"]);
        assert.deepEqual(find("bot league"), []);
    });

    test("finds a site by its address and a group by its name", () => {
        assert.deepEqual(find("reanime.cz"), ["ReANIME"]);
        assert.deepEqual(find("games"), ["League of Legends", "Roblox"]);
    });

    test("looks through everything, whatever the filter is on", () => {
        assert.deepEqual(names(inListOrder(presets, { query: "netflix", filter: "live" })), ["Netflix"]);
    });

    test("only spaces is no search at all", () => {
        assert.equal(find("   ").length, presets.length);
    });

    test("Enter goes to the name that starts with what's typed", () => {
        const many = [site("league"), ...Array.from({ length: 50 }, (_, i) => custom(`Bot number ${i + 1}`)), custom("Number crunching")];
        const best = query => labelOf(bestMatch(inListOrder(many, { query }), query));
        assert.equal(best("number"), "Number crunching");
        assert.equal(best("legends"), "League of Legends");
        assert.equal(best("number 50"), "Bot number 50");
        assert.equal(bestMatch([], "x"), null);
    });
});

describe("the window", () => {
    test("Ctrl+K opens the search, and the title bar says so", () => {
        const source = read("src/renderer/presets/search.js");
        assert.match(source, /event\.ctrlKey/);
        assert.match(source, /!== "k"/);
        assert.match(read("src/renderer/index.html"), /id="search"[\s\S]*Ctrl K/);
        assert.match(read("src/renderer/app.js"), /setUpSearch\(\)/);
    });

    test("closed groups are kept for the next start", () => {
        assert.match(read("src/renderer/presets/list.js"), /setCollapsedGroups\(\[\.\.\.state\.collapsed\]\)/);
        assert.match(read("src/preload.cjs"), /"groups:collapse"/);
        assert.match(read("src/main/ipc.js"), /"groups:collapse"/);
        assert.match(read("src/renderer/app.js"), /state\.collapsed = new Set\(initial\.collapsedGroups\)/);
    });

    test("rows are compact", () => {
        assert.match(read("src/renderer/styles/preset-list.css"), /\.source-row \{[^}]*height: 35px/);
    });

    test("dragging is gone, handles, hints and all", () => {
        assert.ok(!fs.existsSync(path.join(root, "src/renderer/presets/drag.js")));
        for (const file of files("src/renderer")) {
            const source = read(file);
            assert.doesNotMatch(source, /startDrag|drag\.js|\bdragging\b(?!; save)|reorder|cursor: grab|setPointerCapture/i, file);
        }
        assert.doesNotMatch(read("README.md"), /\bdrag\b/i);
    });

    test("the list has no strip of what's live on top: the preview already shows it", () => {
        assert.doesNotMatch(read("src/renderer/index.html"), /live right now/i);
        assert.match(read("src/renderer/index.html"), /class="sidebar-head">[\s\S]*?<\/div>\s*<ul class="source-list"/);
    });
});
