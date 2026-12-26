// Adding, copying and removing presets.
import { refs } from "../editor/editor.js";
import { inListOrder } from "./groups.js";
import { select } from "./list.js";
import { timing } from "../preview/timers.js";
import { save, state } from "../state.js";
import { newPreset, newSitePreset } from "../../shared/activity.js";
import { SITES } from "../../shared/sites.js";

export function addSite(site) {
    const preset = newSitePreset(site, SITES[site].name);
    state.presets.push(preset);
    save(true);
    select(preset.id);
}

export function createPreset() {
    // New presets use the built-in app; nothing is copied from another preset.
    const preset = newPreset();
    state.presets.push(preset);
    save(true);
    select(preset.id);
    refs.title.focus();
    refs.title.select();
}

export function duplicatePreset(preset) {
    const copy = newPreset({
        ...structuredClone(preset),
        id: crypto.randomUUID(),
        label: `${preset.label} copy`,
        active: false
    });
    state.presets.splice(state.presets.indexOf(preset) + 1, 0, copy);
    save(true);
    select(copy.id);
}

export function deletePreset(preset) {
    const index = inListOrder(state.presets).indexOf(preset);
    state.presets.splice(state.presets.indexOf(preset), 1);
    timing.delete(preset.id);
    save(true);
    // Then open what takes its place in the list.
    const left = inListOrder(state.presets);
    select(left[Math.min(index, left.length - 1)]?.id ?? null);
}
