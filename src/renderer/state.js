import { SITES } from "../shared/sites.js";

export const state = {
    presets: [],
    selectedId: null,
    presence: { status: { state: "connecting" }, live: {}, since: {} },
    bridge: { browsers: 0, outdated: false, activities: {} },
    extensionDir: "",
    query: "",
    hitId: null,
    filter: "all",
    collapsed: new Set()
};

export const selected = () => state.presets.find(p => p.id === state.selectedId);

export const siteName = preset => SITES[preset.site]?.name ?? preset.label;

export const labelOf = preset => (preset.kind === "site" ? siteName(preset) : preset.label.trim()) || "Untitled preset";

let saveTimer;
export function save(now = false) {
    clearTimeout(saveTimer);
    if (now) window.rpc.setPresets(state.presets);
    else saveTimer = setTimeout(() => window.rpc.setPresets(state.presets), 350);
}
