// A site's page in the editor.
import { editorHead, makeDeleteButton, mountEditor, refs } from "./editor.js";
import { panel } from "../controls.js";
import { h, icon } from "../dom.js";
import { chip } from "../presets/status.js";
import { activityCard, activityView } from "../preview/card.js";
import { renderTimers } from "../preview/timers.js";
import { siteName, state } from "../state.js";
import { SITES } from "../../shared/sites.js";

// Only shown when the browser side isn't working: not installed or not connected, or an old copy.
function extensionProblemPanel() {
    if (state.bridge.browsers && !state.bridge.outdated) return null;
    if (state.bridge.outdated) {
        return panel("globe", "Reload the browser extension",
            h("p", { class: "lead", text: "Your browser is still running an older copy of the RPC Manager extension, so it may show the wrong things." }),
            h("ol", { class: "steps" },
                h("li", {}, "Open ", h("code", { text: "chrome://extensions" }), " (or edge://, brave://, vivaldi://extensions)."),
                h("li", {}, "Click the reload arrow on ", h("b", { text: "RPC Manager Bridge" }), "."),
                h("li", {}, "That's it: tabs you already have open pick it up on their own and keep playing.")
            )
        );
    }
    return panel("globe", "Browser extension isn't connected",
        h("p", { class: "lead", text: "Sites only show up while the RPC Manager extension is running in your browser. If it's already installed, it reconnects by itself within about 30 seconds. To install it:" }),
        h("ol", { class: "steps" },
            h("li", {}, "Open ", h("code", { text: "chrome://extensions" }), " (or edge://, brave://, vivaldi://extensions)."),
            h("li", {}, "Turn on ", h("b", { text: "Developer mode" }), " (top right)."),
            h("li", {}, "Click ", h("b", { text: "Load unpacked" }), " and choose this folder:")
        ),
        h("div", { class: "path-row" },
            h("code", { class: "path", text: state.extensionDir }),
            h("button", { class: "button small", type: "button", onClick: () => window.rpc.openExtensionFolder() }, icon("folder"), "Open folder")
        )
    );
}

// Shown at the foot of a site's page while the browser side works.
const extensionReady = () => h("div", { class: "editor-foot ready" },
    h("div", { class: "foot-text" },
        chip({ cls: "live", text: "Browser extension connected" }),
        h("span", { text: "It reconnects by itself if your browser restarts." })),
    h("button", { class: "button small", type: "button", onClick: () => window.rpc.openExtensionFolder() }, icon("folder"), "Open extension folder"));

// "Watching <show>": the parts that change stand out.
const showsLine = line => h("li", {}, ...line.split(/(<[^>]+>)/).filter(Boolean).map(part => part.startsWith("<") ? h("b", { text: part }) : part));

const facts = pairs => h("dl", { class: "facts" }, ...pairs.map(([name, value]) => h("div", {}, h("dt", { text: name }), h("dd", { text: value }))));

// A site preset: what it shows is fixed by the site, so this is a description, an
// example (or what's playing right now), and a fix-it panel if the browser side is down.
export function renderSiteEditor(preset, entering) {
    const site = SITES[preset.site];
    refs.statusLine = h("div", { class: "status-line" });
    const liveActivity = state.bridge.activities[preset.site];
    const now = Date.now();
    const example = site && {
        ...site.example,
        timestamps: { start: now + site.example.timestamps.start, end: site.example.timestamps.end && now + site.example.timestamps.end }
    };
    // An unknown site (an old or removed preset) has neither, so there is nothing to preview.
    const shown = liveActivity ?? example;
    const problem = !site?.game && extensionProblemPanel();

    const inner = h("div", { class: "editor-inner" },
        editorHead(preset, {
            kind: site?.game ? "Game" : "Browser extension source",
            title: h("div", { class: "title-static", text: siteName(preset) }),
            buttons: [makeDeleteButton(preset, "Remove")]
        }),
        refs.statusLine,
        problem,
        shown && panel("activity", liveActivity ? "Showing right now" : "Example",
            h("div", { class: "now-showing" },
                activityCard(activityView(shown)),
                facts(site?.game ? [
                    ["Shows", "While the game is open"],
                    ["Clears", "Right away when you close it"],
                    ["Slot on your profile", "Auto: newest on top"]
                ] : [
                    ["Shows", "Only while a video is actually playing"],
                    ["Clears", "Right away when you pause, stop or leave the page"],
                    ["Slot on your profile", "Auto: newest on top"]
                ])
            )
        ),
        h("div", { class: `panels${site?.game ? "" : " two"}` },
            panel("text", "What it shows",
                h("ul", { class: "shows" }, ...(site?.shows ?? []).map(showsLine)),
                h("p", {
                    class: "panel-note",
                    text: site?.game
                        ? "RPC Manager only reads from the game, and never changes anything in it."
                        : "Nothing shows while you browse."
                })
            ),
            !site?.game && panel("globe", "Reads these sites",
                h("ul", { class: "domains" }, ...(site?.domains ?? []).map(domain => h("li", { text: domain })))
            )
        ),
        !site?.game && !problem && extensionReady()
    );
    mountEditor(inner, entering);
    renderTimers();
}
