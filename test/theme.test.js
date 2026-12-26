import assert from "node:assert/strict";
import { test } from "node:test";
import { ACCENTS, onAccent } from "../src/shared/theme.js";

test("text on the accent color stays readable on the light ones", () => {
    const dark = ACCENTS.filter(({ color }) => onAccent(color) !== "#ffffff").map(({ name }) => name);
    assert.deepEqual(dark, ["Gold", "Lime", "White"]);
    assert.equal(onAccent("#ff0019"), "#ffffff");
});
