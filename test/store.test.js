// Saving runs from a timer and while quitting, so it may fail but never throw.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, test } from "node:test";
import { newPreset } from "../src/shared/activity.js";
import { Store } from "../src/main/store.js";

const locked = code => Object.assign(new Error(`${code}: operation not permitted`), { code });

let dir, file, temp;

// An empty data folder, away from the real app's and from any client's own presence setup.
beforeEach(t => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "rpc-manager-store-"));
    file = path.join(dir, "presets.json");
    temp = `${file}.tmp`;
    const appData = process.env.APPDATA;
    process.env.APPDATA = dir;
    t.mock.method(console, "error", () => {});
    t.after(() => {
        process.env.APPDATA = appData;
        fs.rmSync(dir, { recursive: true, force: true });
    });
});

const saved = () => JSON.parse(fs.readFileSync(file, "utf8"));

// Fails the first `times` calls, then does the real thing.
function failing(t, method, times, code) {
    const real = fs[method];
    let calls = 0;
    return t.mock.method(fs, method, (...args) => {
        if (calls++ < times) throw locked(code);
        return real(...args);
    });
}

describe("Store.flush", () => {
    test("saves and leaves no temp file", () => {
        const store = new Store(dir);
        store.presets = [newPreset({ label: "One" })];
        assert.equal(store.flush(), true);
        assert.equal(saved().presets[0].label, "One");
        assert.equal(fs.existsSync(temp), false);
    });

    for (const code of ["EPERM", "EBUSY", "EACCES"]) {
        test(`a passing ${code} on the rename is retried`, t => {
            const store = new Store(dir);
            const rename = failing(t, "renameSync", 2, code);
            store.setPrefs({ minimizeToTray: true });
            assert.equal(rename.mock.callCount(), 3);
            assert.equal(saved().prefs.minimizeToTray, true);
            assert.equal(fs.existsSync(temp), false);
            assert.equal(console.error.mock.callCount(), 0);
        });

        test(`a lasting ${code} on the rename falls back to writing the file directly`, t => {
            const store = new Store(dir);
            failing(t, "renameSync", Infinity, code);
            store.presets = [newPreset({ label: "Two" })];
            assert.equal(store.flush(), true);
            assert.equal(saved().presets[0].label, "Two");
            assert.equal(fs.existsSync(temp), false);
            assert.equal(console.error.mock.callCount(), 1);
        });
    }

    test("when nothing can replace the file, the old one and the new copy both survive", t => {
        const store = new Store(dir);
        store.setPrefs({ n: 1 });
        failing(t, "renameSync", Infinity, "EPERM");
        const write = fs.writeFileSync;
        t.mock.method(fs, "writeFileSync", (target, ...rest) => {
            if (target === file) throw locked("EPERM");
            return write(target, ...rest);
        });
        assert.doesNotThrow(() => store.setPrefs({ n: 2 }));
        assert.equal(saved().prefs.n, 1);
        assert.equal(JSON.parse(fs.readFileSync(temp, "utf8")).prefs.n, 2);
        t.mock.restoreAll();
        assert.equal(store.flush(), true);
        assert.equal(saved().prefs.n, 2);
    });

    test("a full disk leaves the saved presets alone", t => {
        const store = new Store(dir);
        store.setPrefs({ n: 1 });
        const write = failing(t, "writeFileSync", Infinity, "ENOSPC");
        store.prefs.n = 2;
        assert.equal(store.flush(), false);
        assert.equal(write.mock.callCount(), 1);
        assert.equal(saved().prefs.n, 1);
    });

    test("an unwriteable path is logged, never thrown", () => {
        fs.writeFileSync(path.join(dir, "blocker"), "a file where a folder should be");
        const store = new Store(path.join(dir, "blocker", "data"));
        console.error.mock.resetCalls();
        assert.doesNotThrow(() => store.flush());
        assert.doesNotThrow(() => store.setPrefs({ n: 1 }));
        assert.equal(console.error.mock.callCount(), 2);
    });

    test("the delayed save doesn't throw from its timer either", async t => {
        const store = new Store(dir);
        t.mock.method(fs, "mkdirSync", () => { throw locked("EPERM"); });
        store.set([newPreset({ label: "Three" })]);
        await new Promise(resolve => setTimeout(resolve, 500));
        assert.equal(console.error.mock.callCount(), 1);
    });
});

describe("Store.load", () => {
    test("a file locked for a moment at startup is still read", t => {
        const store = new Store(dir);
        store.presets = [newPreset({ label: "Keep me" })];
        store.flush();
        failing(t, "readFileSync", 2, "EBUSY");
        assert.equal(new Store(dir).presets[0]?.label, "Keep me");
    });
});
