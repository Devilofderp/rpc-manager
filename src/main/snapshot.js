import { app } from "electron";
import fs from "node:fs";
import { ctx } from "./context.js";

export function maybeSnapshot() {
    const arg = process.argv.find(a => a.startsWith("--snapshot="));
    if (!arg) return;
    const script = process.argv.find(a => a.startsWith("--snapshot-js="));
    const { win } = ctx;
    // Hidden windows stop repainting in Electron, so show it invisible/off-taskbar instead.
    win.setSkipTaskbar(true);
    win.setFocusable(false);
    win.setIgnoreMouseEvents(true);
    win.setOpacity(0);
    win.showInactive();
    win.webContents.once("did-finish-load", async () => {
        await new Promise(resolve => setTimeout(resolve, 2500));
        if (script) {
            await win.webContents.executeJavaScript(fs.readFileSync(script.slice("--snapshot-js=".length), "utf8"));
            await new Promise(resolve => setTimeout(resolve, 600));
        }
        try {
            const image = await win.webContents.capturePage();
            fs.writeFileSync(arg.slice("--snapshot=".length), image.toPNG());
        } finally {
            ctx.quitting = true;
            app.quit();
        }
    });
}
