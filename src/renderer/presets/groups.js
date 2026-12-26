// How the list on the left is arranged: groups in a fixed order, a fixed order inside
// each, and what's left of them after a search or a filter. Nothing here moves by itself.
import { labelOf } from "../state.js";
import { SITES } from "../../shared/sites.js";

export const GROUPS = [
    { id: "games", label: "Games" },
    { id: "media", label: "Browser & Media" },
    { id: "custom", label: "Custom Presets" }
];

export function groupOf(preset) {
    if (preset.kind !== "site") return "custom";
    return SITES[preset.site]?.game ? "games" : "media";
}

const words = text => text.toLowerCase().split(/\s+/).filter(Boolean);

// Every word typed has to be in the source's name, the name it shows, its site or its group.
export function matches(preset, query) {
    const group = GROUPS.find(g => g.id === groupOf(preset)).label;
    const text = [labelOf(preset), preset.name, ...(SITES[preset.site]?.domains ?? []), group].join(" ").toLowerCase();
    return words(query).every(word => text.includes(word));
}

// Sites and games go by name; custom presets stay in the order they were made.
// A search looks through everything, whatever the filter is on.
export function groupPresets(presets, { query = "", filter = "all", isLive = () => false } = {}) {
    const searching = words(query).length > 0;
    const keep = preset => {
        if (searching) return matches(preset, query);
        if (filter === "live") return isLive(preset);
        if (filter === "off") return !preset.active;
        return true;
    };
    return GROUPS.map(group => {
        const found = presets.filter(p => groupOf(p) === group.id && keep(p));
        if (group.id !== "custom") found.sort((a, b) => labelOf(a).localeCompare(labelOf(b), "en"));
        return { ...group, presets: found };
    }).filter(group => group.presets.length);
}

export const inListOrder = (presets, options) => groupPresets(presets, options).flatMap(group => group.presets);

// What Enter jumps to: a name that starts with what's typed, then one with a word that does, then the first.
export function bestMatch(results, query) {
    const typed = words(query).join(" ");
    const starts = preset => labelOf(preset).toLowerCase().startsWith(typed);
    const wordStarts = preset => words(labelOf(preset)).some(word => word.startsWith(typed));
    return results.find(starts) ?? results.find(wordStarts) ?? results[0] ?? null;
}
