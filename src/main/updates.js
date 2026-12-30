import electronUpdater from "electron-updater";
import { EventEmitter } from "node:events";

const CHECK_EVERY = 4 * 60 * 60 * 1000;

export class Updates extends EventEmitter {
    ready = null;

    start() {
        const { autoUpdater } = electronUpdater;
        autoUpdater.on("update-downloaded", ({ version }) => {
            this.ready = version;
            this.emit("ready", version);
        });
        autoUpdater.on("error", err => console.error("update check failed", err.message));
        const check = () => autoUpdater.checkForUpdates().catch(() => {});
        check();
        setInterval(check, CHECK_EVERY);
    }

    install() {
        electronUpdater.autoUpdater.quitAndInstall(true, true);
    }
}
