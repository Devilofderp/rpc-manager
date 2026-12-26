// The list on the left: every source and preset as a compact row, in collapsible groups.
import { appFor, imageFor } from "../app-info.js";
import { setSwitch, switchButton } from "../controls.js";
import { h, icon } from "../dom.js";
import { renderEditor, renderStatusLine } from "../editor/editor.js";
import { groupOf, groupPresets, inListOrder } from "./groups.js";
import { clearSearch } from "./search.js";
import { statusFor } from "./status.js";
import { renderPreview } from "../preview/preview.js";
import { timing } from "../preview/timers.js";
import { labelOf, save, state } from "../state.js";
import { renderExtension } from "../titlebar.js";
import { appIdOf } from "../../shared/activity.js";
import { SITES } from "../../shared/sites.js";

const FILTERS = [
    { value: "all", label: "All" },
    { value: "live", label: "Live" },
    { value: "off", label: "Off" }
];

export const siteTile = site => h("div", { class: "site-tile" },
    SITES[site]?.icon ? h("img", { src: SITES[site].icon, alt: "", draggable: false }) : icon("globe"));

// A source's little picture. Callers rebuild it only when `key` changes, so it never flashes.
export function thumbFor(preset) {
    if (preset.kind === "site") return { key: `tile:${preset.site}`, build: () => siteTile(preset.site) };
    const src = imageFor(preset, "large") ?? appFor(appIdOf(preset))?.icon;
    return { key: src ?? "icon", build: () => src ? h("img", { src, alt: "", draggable: false }) : icon("activity") };
}

export const isLive = preset => statusFor(preset).cls === "live";

export const listOptions = () => ({ query: state.query, filter: state.filter, isLive });

const heads = new Map();    // group id -> its header
const rows = new Map();     // preset id -> its row

function groupHead(group, open, locked) {
    let head = heads.get(group.id);
    if (!head) {
        head = h("li", { class: "group-head", "data-group": group.id },
            h("button", { class: "group-toggle", type: "button", onClick: () => setCollapsed(group.id, !state.collapsed.has(group.id)) },
                icon("chevron"),
                h("span", { class: "group-name", text: group.label }),
                h("span", { class: "group-live" }),
                h("span", { class: "group-count" })));
        heads.set(group.id, head);
    }
    const button = head.firstChild;
    const live = group.presets.filter(isLive).length;
    button.setAttribute("aria-expanded", String(open));
    // A search or a filter shows everything it finds, so there's nothing to close.
    button.disabled = locked;
    // A closed group still says when something in it is live.
    button.querySelector(".group-live").textContent = !open && live ? `${live} live` : "";
    button.querySelector(".group-count").textContent = group.presets.length;
    return head;
}

function sourceRow(preset) {
    const { id } = preset;
    let row = rows.get(id);
    if (!row) {
        row = h("li", { "data-id": id },
            h("button", { class: "source-main", type: "button", onClick: () => select(id) },
                h("span", { class: "source-thumb" }),
                h("span", { class: "source-name" }),
                h("span", { class: "source-pin", title: "Always lowest on your profile" }, icon("lowest")),
                h("span", { role: "img" })),
            switchButton(preset.active, () => toggle(state.presets.find(p => p.id === id))));
        rows.set(id, row);
    }
    const [main, toggleButton] = row.children;
    const [thumbSlot, name, pin, dot] = main.children;
    const status = statusFor(preset);
    const label = labelOf(preset);
    const isSelected = id === state.selectedId;

    row.className = ["source-row", isSelected && "selected", id === state.hitId && "hit", !preset.active && "off"].filter(Boolean).join(" ");
    main.setAttribute("aria-current", String(isSelected));
    const thumb = thumbFor(preset);
    if (row.thumbKey !== thumb.key) {
        row.thumbKey = thumb.key;
        thumbSlot.replaceChildren(thumb.build());
    }
    name.textContent = name.title = label;
    pin.hidden = preset.slot !== "lowest";
    // On but with nothing to show is a filled gray dot; turned off is an empty ring.
    dot.className = `source-dot ${preset.active && status.cls === "off" ? "idle" : status.cls}`;
    dot.title = status.text;
    dot.setAttribute("aria-label", status.text);
    setSwitch(toggleButton, preset.active, `${preset.active ? "Turn off" : "Turn on"} ${label}`);
    return row;
}

function setFilter(value) {
    state.filter = value;
    clearSearch();
    renderList();
}

function renderFilters() {
    const el = document.getElementById("filters");
    if (!el.children.length) el.append(...FILTERS.map(({ value }) => h("button", { type: "button", "data-filter": value, onClick: () => setFilter(value) })));
    const counts = {
        all: state.presets.length,
        live: state.presets.filter(isLive).length,
        off: state.presets.filter(p => !p.active).length
    };
    const current = state.query.trim() ? "all" : state.filter;
    FILTERS.forEach(({ value, label }, i) => {
        const button = el.children[i];
        button.textContent = `${label} ${counts[value]}`;
        button.classList.toggle("active", value === current);
        button.setAttribute("aria-pressed", String(value === current));
    });
}

function emptyText() {
    if (!state.presets.length) return "Nothing here yet. Hit New to add a site, a game or a preset.";
    if (state.query.trim()) return `Nothing matches "${state.query.trim()}".`;
    return state.filter === "live" ? "Nothing is live right now." : "Nothing is turned off.";
}

// Rows are kept and updated in place (not rebuilt), so a live update can't make the
// list jump, lose the keyboard focus or flash its pictures.
export function renderList() {
    renderFilters();
    renderExtension();
    const list = document.getElementById("source-list");
    const narrowed = Boolean(state.query.trim()) || state.filter !== "all";
    const items = groupPresets(state.presets, listOptions()).flatMap(group => {
        const open = narrowed || !state.collapsed.has(group.id);
        return [groupHead(group, open, narrowed), ...(open ? group.presets.map(sourceRow) : [])];
    });
    if (!items.length) items.push(h("li", { class: "empty", text: emptyText() }));
    for (const id of rows.keys()) if (!state.presets.some(p => p.id === id)) rows.delete(id);

    if (items.length === list.children.length && items.every((item, i) => item === list.children[i])) return;
    const focused = document.activeElement;
    const scroll = list.scrollTop;
    list.replaceChildren(...items);
    list.scrollTop = scroll;
    if (list.contains(focused)) focused.focus({ preventScroll: true });
}

export const rowOf = id => rows.get(id);

function setCollapsed(group, collapsed) {
    if (collapsed) state.collapsed.add(group);
    else state.collapsed.delete(group);
    window.rpc.setCollapsedGroups([...state.collapsed]);
    renderList();
}

export function toggle(preset) {
    preset.active = !preset.active;
    if (preset.active) timing.delete(preset.id);
    // Turning it on again makes it the newest.
    delete state.presence.since[preset.id];
    save(true);
    renderList();
    renderPreview();
    renderStatusLine();
}

// Opens a source, and makes sure its row can be seen.
export function select(id) {
    const changed = id !== state.selectedId;
    const preset = state.presets.find(p => p.id === id);
    state.selectedId = id;
    clearSearch();
    if (preset) {
        if (!inListOrder([preset], listOptions()).length) state.filter = "all";
        if (state.filter === "all" && state.collapsed.has(groupOf(preset))) setCollapsed(groupOf(preset), false);
    }
    renderList();
    rowOf(id)?.scrollIntoView({ block: "nearest" });
    if (!changed) return;
    renderEditor(true);
    renderPreview();
}
