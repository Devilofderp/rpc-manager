// The search in the title bar: Ctrl+K, type, Enter.
import { bestMatch, inListOrder } from "./groups.js";
import { listOptions, renderList, rowOf, select } from "./list.js";
import { state } from "../state.js";

const input = () => document.getElementById("search");

export function clearSearch() {
    state.query = "";
    state.hitId = null;
    input().value = "";
}

function highlight(preset) {
    state.hitId = preset?.id ?? null;
    renderList();
    rowOf(state.hitId)?.scrollIntoView({ block: "nearest" });
}

function search() {
    state.query = input().value;
    highlight(state.query.trim() ? bestMatch(inListOrder(state.presets, listOptions()), state.query) : null);
}

function move(step) {
    const results = inListOrder(state.presets, listOptions());
    if (!state.query.trim() || !results.length) return;
    const index = results.findIndex(p => p.id === state.hitId);
    highlight(results[(index + step + results.length) % results.length]);
}

function onSearchKey(event) {
    if (event.key === "ArrowDown") move(1);
    else if (event.key === "ArrowUp") move(-1);
    else if (event.key === "Enter") {
        if (!state.hitId) return;
        select(state.hitId);
        input().blur();
    } else if (event.key === "Escape") {
        clearSearch();
        renderList();
        input().blur();
    } else return;
    event.preventDefault();
}

export function setUpSearch() {
    input().addEventListener("input", search);
    input().addEventListener("keydown", onSearchKey);
    document.addEventListener("keydown", event => {
        if (!event.ctrlKey || event.shiftKey || event.altKey || event.key.toLowerCase() !== "k") return;
        event.preventDefault();
        // The New pop-out covers the list, so there would be nothing to see.
        if (document.querySelector(".modal-backdrop")) return;
        input().focus();
        input().select();
    });
}
