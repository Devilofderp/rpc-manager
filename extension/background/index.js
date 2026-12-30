import { currentActivities, update } from "./activities.js";
import { connect, isConnected, isOutdated, reconnect, send } from "./connection.js";
import { forgetTab, recordReport, setActiveTab, tabs } from "./tabs.js";

chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (message.type === "status") {
        const version = chrome.runtime.getManifest().version;
        reply({ connected: isConnected(), activities: currentActivities(), version, outdated: isOutdated(version) });
        return;
    }
    if (message.type === "refresh") {
        reconnect();
        reply({});
        return;
    }
    if (recordReport(message, sender)) update();
});

// Re-inject into already-open tabs on install/update (browser_update reloads tabs on its own).
chrome.runtime.onInstalled.addListener(async ({ reason }) => {
    if (reason !== "install" && reason !== "update") return;
    for (const script of chrome.runtime.getManifest().content_scripts ?? []) {
        const open = await chrome.tabs.query({ url: script.matches }).catch(() => []);
        for (const tab of open) {
            chrome.scripting.executeScript({
                target: { tabId: tab.id, allFrames: Boolean(script.all_frames) },
                files: script.js,
                world: script.world ?? "ISOLATED"
            }).catch(() => {});
        }
    }
});

chrome.tabs.onRemoved.addListener(tabId => {
    forgetTab(tabId);
    update();
});

chrome.tabs.onUpdated.addListener((tabId, change) => {
    if (change.status !== "loading" || !tabs.has(tabId)) return;
    forgetTab(tabId);
    update();
});

chrome.tabs.onActivated.addListener(({ tabId }) => {
    setActiveTab(tabId);
    update();
});

// Wake the MV3 service worker periodically to reconnect even when idle.
chrome.alarms.create("reconnect", { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener(() => {
    connect();
    update();
});

// Regular traffic keeps the worker awake while connected and drops tabs that went quiet.
setInterval(() => {
    update();
    send({ type: "ping" });
}, 5000);

connect();
