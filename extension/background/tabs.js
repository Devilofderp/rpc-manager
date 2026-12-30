const STALE_MS = 8000;

export const tabs = new Map();
let activeTabId = null;

export const setActiveTab = tabId => { activeTabId = tabId; };
export const forgetTab = tabId => tabs.delete(tabId);

export function recordReport(message, sender) {
    const tabId = sender.tab?.id;
    if (tabId === undefined) return false;
    const tab = tabs.get(tabId) ?? { players: new Map() };
    tabs.set(tabId, tab);
    const now = Date.now();
    if (message.type === "page") {
        tab.page = message.page;
        tab.pageAt = now;
    }
    if (message.type === "player") tab.players.set(sender.frameId, { ...message, at: now });
    return true;
}

function playerFor(tab, now) {
    let best = null;
    for (const state of tab.players.values()) {
        if (now - state.at > STALE_MS) continue;
        if (!best || (state.playing && !best.playing) || (state.playing === best.playing && state.duration > best.duration)) best = state;
    }
    return best;
}

// Background tabs throttle page timers to ~1/min while playing video keeps reporting, so check both.
const lastSeen = tab => Math.max(tab.pageAt ?? 0, ...[...tab.players.values()].map(p => p.at));

export function dropQuietTabs(now) {
    for (const [tabId, tab] of tabs) if (now - lastSeen(tab) > STALE_MS * 4) tabs.delete(tabId);
}

export function pick(site, now) {
    let best = null;
    for (const [tabId, tab] of tabs) {
        if (tab.page?.site !== site || now - lastSeen(tab) > STALE_MS) continue;
        const player = playerFor(tab, now);
        if (!player?.playing) continue;
        const score = (tabId === activeTabId ? 1 : 0) + tab.pageAt / 1e13;
        if (!best || score > best.score) best = { tab, player, score };
    }
    return best;
}
