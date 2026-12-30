import { app } from "electron";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const srcDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

// Windows reads icon files directly outside app.asar, so assets stay unpacked.
export const assetsDir = path.join(srcDir, "assets").replace(/app\.asar(?=[\\/])/, "app.asar.unpacked");
export const extensionDir = app.isPackaged ? path.join(process.resourcesPath, "extension") : path.join(srcDir, "..", "extension");

// Must match build.appId in package.json and tools/install-shortcut.mjs for Windows taskbar grouping.
export const APP_ID = "RPCManager.Desktop";
export const APP_DETAILS = {
    appId: APP_ID,
    relaunchCommand: app.isPackaged ? `"${process.execPath}"` : `"${process.execPath}" "${path.join(srcDir, "..")}"`,
    relaunchDisplayName: "RPC Manager"
};

export const isTestCopy = Boolean(process.env.RPC_MANAGER_BRIDGE_PORT);
