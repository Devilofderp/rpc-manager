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

export function matches(preset, query) {
    const group = GROUPS.find(g => g.id === groupOf(preset)).label;
    const text = [labelOf(preset), preset.name, ...(SITES[preset.site]?.domains ?? []), group].join(" ").toLowerCase();
    return words(query).every(word => text.includes(word));
}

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

export function bestMatch(results, query) {
    const typed = words(query).join(" ");
    const starts = preset => labelOf(preset).toLowerCase().startsWith(typed);
    const wordStarts = preset => words(labelOf(preset)).some(word => word.startsWith(typed));
    return results.find(starts) ?? results.find(wordStarts) ?? results[0] ?? null;
}
