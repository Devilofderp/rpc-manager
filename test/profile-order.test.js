// The order on the profile: newest on top, with presets pinned lowest under everything.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, test } from "node:test";
import { Presence } from "../src/main/discord/presence.js";
import { pinLowest, Store } from "../src/main/store.js";
import { newPreset, newSitePreset, profileOrder } from "../src/shared/activity.js";

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const waitUntil = async (predicate, timeoutMs = 4000) => {
    const start = Date.now();
    while (!predicate()) {
        if (Date.now() - start > timeoutMs) throw new Error("timed out waiting for: " + predicate);
        await wait(10);
    }
};
const ids = presets => presets.map(p => p.id);

describe("profileOrder", () => {
    const a = newPreset({ id: "a" });
    const b = newPreset({ id: "b" });
    const low = newPreset({ id: "low", slot: "lowest" });
    const low2 = newPreset({ id: "low2", slot: "lowest" });

    test("the one that started last is on top", () => {
        assert.deepEqual(ids(profileOrder([a, b], { a: 1, b: 2 })), ["b", "a"]);
        assert.deepEqual(ids(profileOrder([a, b], { a: 3, b: 2 })), ["a", "b"]);
    });

    test("pinned lowest stays under everything, however new it is", () => {
        assert.deepEqual(ids(profileOrder([low, a, b], { a: 1, b: 2, low: 99 })), ["b", "a", "low"]);
        assert.deepEqual(ids(profileOrder([low, low2, a], { a: 1, low: 5, low2: 6 })), ["a", "low2", "low"]);
    });

    test("one that isn't known yet counts as just started, and ties keep their order", () => {
        assert.deepEqual(ids(profileOrder([a, b], { a: 1 })), ["b", "a"]);
        assert.deepEqual(ids(profileOrder([a, b], { a: 1, b: 1 })), ["a", "b"]);
        assert.deepEqual(ids(profileOrder([a, b])), ["a", "b"]);
    });
});

// A stand-in Discord that lists activities the way the real one does: newest first.
function setup(presets) {
    const profile = [];
    const clientFactory = () => {
        const client = {
            connect: () => Promise.resolve({ user: { id: "1", username: "tester" } }),
            setActivity(activity) {
                const index = profile.findIndex(entry => entry.client === client);
                if (!activity) profile.splice(index, index === -1 ? 0 : 1);
                else if (index === -1) profile.unshift({ client, name: activity.name });
                else profile[index].name = activity.name;
                return Promise.resolve({});
            },
            close() {
                const index = profile.findIndex(entry => entry.client === client);
                if (index !== -1) profile.splice(index, 1);
            }
        };
        return client;
    };
    const presence = new Presence({ clientFactory });
    presence.start(presets);
    return { presence, listed: () => profile.map(entry => entry.name).join() };
}

const custom = (name, fields) => newPreset({ id: name, name, active: true, ...fields });
const playing = name => ({ type: 3, name });

describe("what Discord ends up listing", () => {
    test("a site that starts goes on top, and the pinned one stays at the bottom", async () => {
        const { presence, listed } = setup([custom("Bot", { slot: "lowest" }), newSitePreset("youtube", "YouTube"), newSitePreset("twitch", "Twitch")]);
        await waitUntil(() => listed() === "Bot");
        presence.setSiteActivities({ youtube: playing("Video") });
        await waitUntil(() => listed() === "Video,Bot");
        await wait(5);
        presence.setSiteActivities({ youtube: playing("Video"), twitch: playing("Stream") });
        await waitUntil(() => listed() === "Stream,Video,Bot");
        presence.stop();
    });

    test("stopping and starting again makes it the newest", async () => {
        const { presence, listed } = setup([newSitePreset("youtube", "YouTube"), newSitePreset("twitch", "Twitch")]);
        presence.setSiteActivities({ youtube: playing("Video") });
        await wait(5);
        presence.setSiteActivities({ youtube: playing("Video"), twitch: playing("Stream") });
        await waitUntil(() => listed() === "Stream,Video");
        presence.setSiteActivities({ twitch: playing("Stream") });
        await waitUntil(() => listed() === "Stream");
        await wait(5);
        presence.setSiteActivities({ youtube: playing("Video"), twitch: playing("Stream") });
        await waitUntil(() => listed() === "Video,Stream");
        presence.stop();
    });

    test("turning the pinned one on last still puts it at the bottom", async () => {
        const bot = custom("Bot", { slot: "lowest", active: false });
        const { presence, listed } = setup([bot, custom("Game")]);
        await waitUntil(() => listed() === "Game");
        presence.update([{ ...bot, active: true }, custom("Game")]);
        await waitUntil(() => listed() === "Game,Bot");
        presence.stop();
    });

    test("changing the slot moves it, and an edit doesn't", async () => {
        // Each has its own app, so Discord's limit on updates per app doesn't slow the test down.
        const older = fields => custom("Old", { appId: "11111111111111111", ...fields });
        const newer = fields => custom("New", { appId: "22222222222222222", ...fields });
        const { presence, listed } = setup([older()]);
        await waitUntil(() => listed() === "Old");
        presence.update([older(), newer()]);
        await waitUntil(() => listed() === "New,Old");
        presence.update([older({ details: "Edited" }), newer()]);
        await wait(700);
        assert.equal(listed(), "New,Old");
        presence.update([older({ details: "Edited" }), newer({ slot: "lowest" })]);
        await waitUntil(() => listed() === "Old,New");
        presence.stop();
    });

    test("the window is told when each one started, so its preview matches", async () => {
        const { presence, listed } = setup([custom("Bot"), newSitePreset("youtube", "YouTube")]);
        await waitUntil(() => listed() === "Bot");
        assert.deepEqual(Object.keys(presence.snapshot().since), ["Bot"]);
        presence.setSiteActivities({ youtube: playing("Video") });
        assert.deepEqual(Object.keys(presence.snapshot().since), ["Bot", "site:youtube"]);
        presence.setSiteActivities({});
        assert.deepEqual(Object.keys(presence.snapshot().since), ["Bot"]);
        presence.stop();
    });
});

describe("presets saved by an older version", () => {
    const old = [newSitePreset("youtube", "YouTube"), newPreset({ id: "mid" }), newSitePreset("league", "League"), newPreset({ id: "bot" }), newPreset({ id: "bot2" })];

    test("custom presets kept under every site stay lowest; the rest are automatic", () => {
        assert.deepEqual(pinLowest(old).map(p => p.slot), ["auto", "auto", "auto", "lowest", "lowest"]);
        assert.deepEqual(pinLowest([newPreset(), newPreset()]).map(p => p.slot), ["auto", "auto"]);
        assert.deepEqual(pinLowest([]), []);
    });

    test("that happens once, and everything else is kept", t => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rpc-manager-test-"));
        t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
        const file = path.join(dir, "presets.json");
        const saved = old.map(({ slot, ...preset }) => preset);
        fs.writeFileSync(file, JSON.stringify({ version: 2, presets: saved, prefs: { minimizeToTray: true } }));

        const store = new Store(dir);
        assert.deepEqual(store.presets.map(({ slot, ...preset }) => preset), saved);
        assert.equal(store.presets.at(-1).slot, "lowest");
        store.set(store.presets.map(p => ({ ...p, slot: "auto" })));
        store.flush();

        const again = new Store(dir);
        assert.ok(again.presets.every(p => p.slot === "auto"));
        assert.deepEqual(again.prefs, { minimizeToTray: true });
    });
});
