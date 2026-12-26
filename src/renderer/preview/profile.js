// Your profile as others see it: what's on it, in which order, and each one's slot.
import { viewFor } from "./card.js";
import { h, icon } from "../dom.js";
import { state } from "../state.js";
import { blockingErrors, profileOrder, validate } from "../../shared/activity.js";

export function showing() {
    return profileOrder(state.presets.filter(p => p.active && !blockingErrors(validate(p)).length), state.presence.since)
        .map(preset => ({ preset, view: viewFor(preset) }))
        .filter(s => s.view);
}

export function slotBadge(preset, profile = showing()) {
    if (preset.slot === "lowest") return h("span", { class: "badge lowest", title: "Stays under everything else on your profile" }, icon("lowest"), "Always lowest");
    const index = profile.findIndex(s => s.preset === preset);
    if (index === -1) return h("span", { class: "badge", text: "Auto slot", title: "Goes on top when it starts" });
    return index === 0
        ? h("span", { class: "badge top", text: "Top slot", title: "What people see first" })
        : h("span", { class: "badge", text: `Slot ${index + 1}` });
}
