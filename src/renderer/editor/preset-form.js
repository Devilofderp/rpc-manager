// The form for a custom preset.
import { edited, editorHead, makeDeleteButton, mountEditor, refs } from "./editor.js";
import { field, panel, segmented } from "../controls.js";
import { h, icon } from "../dom.js";
import { duplicatePreset } from "../presets/actions.js";
import { timing } from "../preview/timers.js";
import { SLOTS, TIMERS, TYPES } from "../../shared/activity.js";

const SLOT_HINTS = {
    auto: "Goes on top when it starts, until something newer does.",
    lowest: "Stays under everything else on your profile."
};

const TIMER_HINTS = {
    none: "",
    activated: "Counts up from when you turned this preset on.",
    midnight: "Counts up from midnight, so it matches your clock.",
    progress: "A progress bar, like a video or song."
};

export function renderPresetForm(preset, entering) {
    const title = h("input", {
        class: "title-input",
        value: preset.label,
        placeholder: "Untitled preset",
        "aria-label": "Preset name",
        spellcheck: false,
        onInput: () => {
            preset.label = title.value;
            edited();
        }
    });
    refs.title = title;

    refs.appHint = h("div", { class: "hint" });
    refs.nameField = field(preset, { key: "name", label: "Name shown", hint: "What shows after \"Playing\" or \"Watching\"." });

    const slotHint = h("div", { class: "hint", text: SLOT_HINTS[preset.slot] });

    const partyRow = h("div", { class: "row" },
        field(preset, { key: "party", label: "Party size", hint: "Like \"2 of 5\". Only for Playing.", number: true, get: () => preset.partySize || "", set: v => { preset.partySize = v; } }),
        field(preset, { key: "partyMax", label: "Out of", number: true, get: () => preset.partyMax || "", set: v => { preset.partyMax = v; } })
    );
    partyRow.hidden = preset.type !== 0;

    const durationField = h("div", { class: "field", "data-key": "progressSeconds" },
        h("label", { text: "Length (the bar starts over when it ends)" }),
        h("div", { class: "duration" },
            durationInput(preset, "minutes"), h("span", { text: "min" }),
            durationInput(preset, "seconds"), h("span", { text: "sec" })
        ),
        h("div", { class: "error" })
    );
    durationField.hidden = preset.timer !== "progress";
    const timerHint = h("div", { class: "hint", text: TIMER_HINTS[preset.timer] });

    refs.statusLine = h("div", { class: "status-line" });
    refs.footer = h("div", { class: "editor-foot" });

    const inner = h("div", { class: "editor-inner" },
        editorHead(preset, {
            kind: "Custom preset",
            title,
            buttons: [
                h("button", { class: "button ghost small", type: "button", onClick: () => duplicatePreset(preset) }, icon("copy"), "Duplicate"),
                makeDeleteButton(preset, "Delete")
            ]
        }),
        refs.statusLine,

        panel("app", "Application & slot",
            h("div", { class: "row" },
                field(preset, { key: "appId", label: "Application ID (optional)", placeholder: "Built-in", hint: refs.appHint }),
                refs.nameField
            ),
            h("div", { class: "row" },
                h("div", { class: "field" },
                    h("label", { text: "Activity type" }),
                    segmented(TYPES, preset.type, value => {
                        preset.type = value;
                        partyRow.hidden = value !== 0;
                        edited();
                    })
                ),
                h("div", { class: "field" },
                    h("label", { text: "Slot on your profile" }),
                    segmented(SLOTS, preset.slot, value => {
                        preset.slot = value;
                        slotHint.textContent = SLOT_HINTS[value];
                        edited();
                    }),
                    slotHint
                )
            )
        ),

        panel("text", "Text & links",
            h("div", { class: "row" },
                field(preset, { key: "details", label: "Details (first line)", placeholder: "What you're doing" }),
                field(preset, { key: "detailsUrl", label: "Details link", placeholder: "https://… (optional)" })
            ),
            h("div", { class: "row" },
                field(preset, { key: "state", label: "State (second line)", placeholder: "More info" }),
                field(preset, { key: "stateUrl", label: "State link", placeholder: "https://… (optional)" })
            ),
            h("div", { class: "row" },
                h("div", { class: "field", "data-key": "statusDisplay" },
                    h("label", { text: "Member list shows" }),
                    segmented([
                        { value: "name", label: "Name" },
                        { value: "details", label: "Details" },
                        { value: "state", label: "State" }
                    ], preset.statusDisplay, value => {
                        preset.statusDisplay = value;
                        edited();
                    }),
                    h("div", { class: "hint", text: "The one line under your name in member lists and DMs." }),
                    h("div", { class: "error" })
                ),
                h("div", { class: "field" },
                    h("label", { text: "Timer" }),
                    segmented(TIMERS, preset.timer, value => {
                        preset.timer = value;
                        durationField.hidden = value !== "progress";
                        timing.delete(preset.id);
                        timerHint.textContent = TIMER_HINTS[value];
                        edited();
                    }),
                    timerHint
                )
            ),
            durationField,
            partyRow
        ),

        panel("image", h("span", { class: "panel-heading" }, "Images & buttons", h("small", { text: "Discord hides your own buttons from you. Everyone else sees them." })),
            h("div", { class: "row three" },
                field(preset, { key: "largeImage", label: "Large image", placeholder: "https://… or asset name" }),
                field(preset, { key: "largeText", label: "Hover text" }),
                field(preset, { key: "largeUrl", label: "Click link", placeholder: "https://…" })
            ),
            h("div", { class: "row three" },
                field(preset, { key: "smallImage", label: "Small image", placeholder: "https://… or asset name" }),
                field(preset, { key: "smallText", label: "Hover text" }),
                field(preset, { key: "smallUrl", label: "Click link", placeholder: "https://…" })
            ),
            h("div", { class: "row" },
                ...preset.buttons.map((button, i) => h("div", { class: "row button-row" },
                    field(preset, { key: `button${i}Label`, label: `Button ${i + 1}`, placeholder: "Label", get: () => button.label, set: v => { button.label = v; } }),
                    field(preset, { key: `button${i}Url`, label: "Link", placeholder: "https://…", get: () => button.url, set: v => { button.url = v; } })
                ))
            ),
        ),
        refs.footer
    );

    mountEditor(inner, entering);
}

function durationInput(preset, part) {
    const input = h("input", {
        type: "number",
        min: 0,
        value: part === "minutes" ? Math.floor(preset.progressSeconds / 60) : preset.progressSeconds % 60,
        onInput: () => {
            const [minutes, seconds] = [...input.parentElement.querySelectorAll("input")].map(i => Math.max(0, Math.floor(Number(i.value) || 0)));
            preset.progressSeconds = minutes * 60 + seconds;
            timing.delete(preset.id);
            edited();
        }
    });
    return input;
}
