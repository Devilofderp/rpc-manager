// The right side of the window: your profile as others see it.
import { activityCard, viewFor } from "./card.js";
import { showing, slotBadge } from "./profile.js";
import { renderTimers } from "./timers.js";
import { h, icon } from "../dom.js";
import { isLive, select } from "../presets/list.js";
import { labelOf, selected, state } from "../state.js";
import { avatarUrl } from "../titlebar.js";

export function renderLiveCount() {
    const live = state.presets.filter(isLive).length;
    const el = document.getElementById("live-count");
    el.className = `badge${live ? " top" : ""}`;
    el.textContent = live ? `${live} live` : "None live";
}

// How the order is decided, always in sight under the cards.
function renderDisplayRule() {
    const pinned = state.presets.filter(p => p.slot === "lowest").map(labelOf);
    const names = pinned.length > 3 ? `${pinned.slice(0, 2).join(", ")} and ${pinned.length - 2} more` : pinned.join(", ");
    document.getElementById("display-rule").replaceChildren(...[
        h("div", { class: "rule-line" }, icon("lowest"), h("span", { text: "Display rule" }), h("b", { text: "Newest on top" })),
        pinned.length > 0 && h("div", { class: "rule-pinned" }, "Always lowest: ", h("b", { text: names })),
        h("p", { text: "Games and Spotify that Discord adds by itself also appear on your real profile, newest on top." })
    ].filter(Boolean));
}

// The whole profile as others see it: every active activity, top one first.
export function renderPreview() {
    const container = document.getElementById("preview");
    const user = state.presence.status.user;
    const profile = showing();
    const top = profile[0]?.view;
    const current = selected();

    const children = [];
    // Editing a custom preset that isn't on the profile: show how it would look, on top so
    // it's always in sight. (A site that isn't playing simply isn't there, just like on Discord.)
    if (current?.kind === "preset" && !profile.some(s => s.preset === current)) {
        children.push(h("div", { class: "preview-label", text: current.active ? "Not showing yet: fix the highlighted fields" : "Off · how it would look" }),
            activityCard(viewFor(current), { selected: true, dim: true }));
    }

    children.push(h("div", { class: "preview-label", text: "Profile" }));
    if (profile.length) {
        children.push(...profile.map(({ preset, view }) => activityCard(view, {
            selected: preset.id === state.selectedId,
            badge: slotBadge(preset, profile),
            onClick: () => select(preset.id)
        })));
    } else {
        children.push(h("p", { class: "preview-empty", text: "No activities on your profile right now." }));
    }

    children.push(
        h("div", { class: "preview-label", text: "Member list" }),
        h("div", { class: "member" },
            h("div", { class: "avatar-wrap" },
                user ? h("img", { class: "avatar", src: avatarUrl(user), alt: "" }) : h("div", { class: "avatar" }),
                h("span", { class: "presence-dot" })
            ),
            h("div", { class: "who" },
                h("div", { class: "username", text: user ? (user.global_name || user.username) : "You" }),
                top ? h("div", { class: "activity" }, `${top.verb} `, h("b", { text: top.summary })) : h("div", { class: "activity", text: "No activity" })
            )
        )
    );

    const scroll = container.scrollTop;
    container.replaceChildren(...children);
    container.scrollTop = scroll;
    renderLiveCount();
    renderDisplayRule();
    renderTimers();
}
