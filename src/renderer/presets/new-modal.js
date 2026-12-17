// The New button's pop-out: pick what to add, on one of three tabs.
import { segmented } from "../controls.js";
import { h, icon } from "../dom.js";
import { addSite, createPreset } from "./actions.js";
import { siteTile } from "./list.js";
import { state } from "../state.js";
import { SITES } from "../../shared/sites.js";

const TABS = [
    { value: "entertainment", label: "Entertainment" },
    { value: "games", label: "Games" },
    { value: "other", label: "Other" }
];

export function closeNewModal() {
    document.querySelector(".modal-backdrop")?.remove();
    document.removeEventListener("keydown", onModalKey, true);
}

function onModalKey(event) {
    if (event.key === "Escape") {
        event.stopPropagation();
        closeNewModal();
        document.getElementById("new-preset").focus();
    }
}

// A site, a game or a custom preset to pick.
function choice({ tile, name, note, onPick, disabled }) {
    return h("button", {
        class: "choice",
        type: "button",
        disabled,
        onClick: () => {
            closeNewModal();
            onPick();
        }
    }, tile, h("span", { class: "choice-name", text: name }), note && h("span", { class: "choice-note", text: note }));
}

function tabContent(tab) {
    const added = new Set(state.presets.filter(p => p.kind === "site").map(p => p.site));
    const sites = games => Object.entries(SITES)
        .filter(([, site]) => Boolean(site.game) === games)
        .map(([id, site]) => choice({
            tile: siteTile(id),
            name: site.name,
            note: added.has(id) ? "Added" : null,
            disabled: added.has(id),
            onPick: () => addSite(id)
        }));
    if (tab === "games") return sites(true);
    if (tab === "other") return [choice({
        tile: h("span", { class: "choice-icon" }, icon("plus")),
        name: "Custom preset",
        onPick: createPreset
    })];
    return sites(false);
}

export function openNewModal() {
    if (document.querySelector(".modal-backdrop")) return;
    const list = h("div", { class: "choices", role: "tabpanel" });
    const show = tab => {
        list.replaceChildren(...tabContent(tab));
    };
    const tabs = segmented(TABS, TABS[0].value, show);
    tabs.setAttribute("role", "tablist");
    tabs.querySelectorAll("button").forEach(button => button.setAttribute("role", "tab"));
    show(TABS[0].value);

    const backdrop = h("div", {
        class: "modal-backdrop",
        onPointerdown: event => {
            if (event.target === backdrop) closeNewModal();
        }
    }, h("div", { class: "modal", role: "dialog", "aria-modal": "true", "aria-label": "New preset" },
        h("div", { class: "modal-head" },
            h("h3", { text: "New preset" }),
            h("button", { class: "icon-button", type: "button", title: "Close", "aria-label": "Close", onClick: closeNewModal },
                h("span", { class: "modal-x", text: "\u00d7" }))),
        tabs,
        list));
    document.body.append(backdrop);
    document.addEventListener("keydown", onModalKey, true);
    tabs.querySelector("button.active")?.focus();
}
