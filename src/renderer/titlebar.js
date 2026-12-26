// The title bar: the app icon, the extension and Discord pills, and the update button.
import { h } from "./dom.js";
import { groupOf } from "./presets/groups.js";
import { state } from "./state.js";

export function avatarUrl(user) {
    if (!user) return null;
    if (user.avatar) return `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.png?size=64`;
    return `https://cdn.discordapp.com/embed/avatars/${Number((BigInt(user.id) >> 22n) % 6n)}.png`;
}

function connectionText({ state: connection, blocked, modded, via }) {
    if (connection === "connected") return `Connected through ${via}`;
    if (connection !== "offline") return "Looking for Discord…";
    if (blocked) return "Discord is running as admin: reopen it normally";
    return modded ? `${modded.name} is open: ${modded.fix}` : "Discord isn't running";
}

export function renderConnection() {
    const { status } = state.presence;
    const el = document.getElementById("connection");
    el.className = `pill ${status.state}`;
    if (status.user) {
        el.replaceChildren(
            h("img", { class: "avatar", src: avatarUrl(status.user), alt: "" }),
            h("span", { text: `Connected as ${status.user.global_name || status.user.username}` })
        );
    } else {
        el.replaceChildren(h("span", { class: "dot" }), h("span", { text: connectionText(status) }));
    }
    // A long message can run out of room in a small window.
    el.title = el.textContent;
}

// Only shown when there's a site that needs the extension.
export function renderExtension() {
    const el = document.getElementById("extension");
    el.hidden = !state.presets.some(p => groupOf(p) === "media");
    const [cls, text, title] = !state.bridge.browsers ? ["offline", "Not connected", "A site's page shows how to connect your browser"]
        : state.bridge.outdated ? ["connecting", "Reload needed", "Your browser runs an older copy of the extension. A site's page shows how to reload it"]
        : ["connected", "Ready", "Your browser's RPC Manager extension is connected"];
    el.className = `pill ${cls}`;
    el.title = title;
    if (el.textContent !== `Extension · ${text}`) el.replaceChildren(h("span", { class: "dot" }), h("span", { text: `Extension · ${text}` }));
}

// The title-bar icon follows the accent color too.
export function setUpBrandMark(titleIcon) {
    const brandMark = document.querySelector(".brand-mark");
    brandMark.src = titleIcon;
    window.rpc.onIcon(url => { brandMark.src = url; });
}

export function setUpUpdateButton(version) {
    const button = document.getElementById("update-button");
    const show = version => {
        button.hidden = !version;
        button.title = `Installs version ${version} and opens RPC Manager again`;
    };
    button.addEventListener("click", () => window.rpc.installUpdate());
    show(version);
    window.rpc.onUpdateReady(show);
}
