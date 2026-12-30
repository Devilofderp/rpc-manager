import { BrowserWindow, Notification, screen, shell } from "electron";
import path from "node:path";
import { setBlur } from "./appearance/blur.js";
import { ctx } from "./context.js";
import { APP_DETAILS, assetsDir, srcDir } from "./paths.js";
import { normalizeTheme, windowColorFor } from "../shared/theme.js";

export const glassSupported = process.platform === "win32";

export const currentTheme = () => {
    const theme = normalizeTheme(ctx.store.prefs.theme);
    if (theme.background === "glass" && !glassSupported) theme.background = "dark";
    return theme;
};

// Must match --titlebar in base.css; overlay height scales with zoomFactor.
const TITLE_BAR = 52;

export function applyWindowTheme(theme) {
    const { win } = ctx;
    win.setBackgroundColor(windowColorFor(theme));
    setBlur(win, theme.background === "glass");
    win.webContents.setZoomFactor(theme.scale);
    if (process.platform === "win32") win.setTitleBarOverlay({ height: Math.round(TITLE_BAR * theme.scale) });
}

export function openLink(url) {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
}

export function createWindow() {
    const theme = currentTheme();
    const { width, height } = screen.getPrimaryDisplay().workAreaSize;
    const win = new BrowserWindow({
        width: Math.min(1440, width),
        height: Math.min(900, height),
        minWidth: 980,
        minHeight: 620,
        show: false,
        title: "RPC Manager",
        icon: path.join(assetsDir, process.platform === "win32" ? "atom.ico" : "icon.png"),
        backgroundColor: windowColorFor(theme),
        titleBarStyle: "hidden",
        titleBarOverlay: { color: "#00000000", symbolColor: "#d9d9e3", height: Math.round(TITLE_BAR * theme.scale) },
        webPreferences: {
            preload: path.join(srcDir, "preload.cjs"),
            sandbox: true,
            contextIsolation: true,
            zoomFactor: theme.scale
        }
    });
    ctx.win = win;
    win.setMenu(null);
    // Without this the taskbar shows the stock Electron icon, since that's the program it runs.
    if (process.platform === "win32") win.setAppDetails({ ...APP_DETAILS, appIconPath: path.join(assetsDir, "atom.ico"), appIconIndex: 0 });
    setBlur(win, theme.background === "glass");
    win.loadURL("app://rpc/renderer/index.html");
    win.once("ready-to-show", () => {
        if (!process.argv.includes("--hidden")) win.show();
    });
    win.webContents.setWindowOpenHandler(({ url }) => {
        openLink(url);
        return { action: "deny" };
    });
    win.webContents.on("will-navigate", event => event.preventDefault());

    win.on("close", event => {
        if (ctx.quitting) return;
        event.preventDefault();
        hideToTray();
    });
    win.on("minimize", () => {
        if (ctx.tray && ctx.store.prefs.minimizeToTray) hideToTray();
    });
}

function hideToTray() {
    if (ctx.win.isDestroyed()) return;
    ctx.win.hide();
    if (!ctx.store.prefs.trayHintShown && Notification.isSupported()) {
        new Notification({
            title: "RPC Manager is still running",
            body: "It's in the tray by the clock, and your presets stay live. Quit from there to clear them.",
            icon: path.join(assetsDir, "icon.png")
        }).show();
        ctx.store.setPrefs({ trayHintShown: true });
    }
}

export function showWindow() {
    const { win } = ctx;
    if (!win || win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
}
