import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, test } from "node:test";
import { createErrorLog } from "../src/main/error-log.js";

let dir, file;

beforeEach(t => {
    const made = dir = fs.mkdtempSync(path.join(os.tmpdir(), "rpc-manager-log-"));
    file = path.join(dir, "error.log");
    t.after(() => fs.rmSync(made, { recursive: true, force: true }));
});

const read = () => fs.readFileSync(file, "utf8");

describe("error log", () => {
    test("writes the time, app version, event and stack", () => {
        const log = createErrorLog(dir, "1.2.3");
        assert.equal(log("uncaughtException", new Error("boom")), true);
        assert.match(read(), /^\[\d{4}-\d\d-\d\dT[\d:.]+Z\] RPC Manager 1\.2\.3 uncaughtException\nError: boom\n {4}at .+/);
        assert.ok(read().endsWith("\n\n"));
    });

    test("keeps adding, and makes the folder if it isn't there", () => {
        dir = path.join(dir, "new");
        file = path.join(dir, "error.log");
        const log = createErrorLog(dir, "1");
        log("uncaughtException", new Error("first"));
        log("unhandledRejection", new Error("second"));
        assert.ok(read().indexOf("first") < read().indexOf("second"));
    });

    test("takes anything that can be thrown", () => {
        const log = createErrorLog(dir, "1");
        const noStack = new Error("only a message");
        noStack.stack = undefined;
        for (const reason of [undefined, null, "just text", 42, { code: "EPERM" }, Object.create(null), Symbol("s"), noStack])
            assert.equal(log("unhandledRejection", reason), true);
        for (const text of ["undefined", "just text", "EPERM", "only a message"]) assert.ok(read().includes(text));
    });

    test("stays under its size, keeping whole entries and the newest ones", () => {
        const max = 4096;
        const log = createErrorLog(dir, "1", max);
        for (let i = 0; i < 300; i++) {
            log("uncaughtException", `error number ${i}`);
            assert.ok(fs.statSync(file).size <= max);
        }
        const entries = read().trimEnd().split("\n\n");
        assert.ok(entries.length > 10);
        for (const entry of entries) assert.match(entry, /^\[.+\] RPC Manager 1 uncaughtException\n'error number \d+'$/);
        assert.match(entries.at(-1), /number 299/);
    });

    test("the default size is about 256 KB, even if the file is already far bigger", () => {
        fs.writeFileSync(file, "x".repeat(1024 * 1024));
        createErrorLog(dir, "1")("uncaughtException", new Error("after"));
        assert.ok(fs.statSync(file).size <= 256 * 1024);
        assert.match(read(), /after/);
    });

    test("one huge error is cut short instead of pushing out the rest", () => {
        const log = createErrorLog(dir, "1", 4096);
        log("uncaughtException", "small");
        log("uncaughtException", "y".repeat(100_000));
        assert.match(read(), /small/);
        assert.ok(fs.statSync(file).size <= 4096);
    });

    test("never throws when it can't write", () => {
        fs.mkdirSync(file);
        assert.equal(createErrorLog(dir, "1")("uncaughtException", new Error("x")), false);
        fs.writeFileSync(path.join(dir, "blocker"), "");
        assert.equal(createErrorLog(path.join(dir, "blocker", "in"), "1")("uncaughtException", new Error("x")), false);
    });
});
