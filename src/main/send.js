// Guard IPC sends against main-process events firing while the window tears down during quit.
export function canSend(win) {
    return Boolean(win) && !win.isDestroyed() && !win.webContents.isDestroyed();
}

export function safeSend(win, channel, ...args) {
    if (!canSend(win)) return false;
    win.webContents.send(channel, ...args);
    return true;
}

export function forwardChanges({ bridge, games, presence }, getWin, { sitesSnapshot, onSites }) {
    const sitesChanged = () => {
        const snapshot = sitesSnapshot();
        onSites(snapshot);
        safeSend(getWin(), "bridge:change", snapshot);
    };
    const presenceChanged = snapshot => safeSend(getWin(), "presence:change", snapshot);
    bridge.on("change", sitesChanged);
    for (const game of games) game.on("change", sitesChanged);
    presence.on("change", presenceChanged);
    return { sitesChanged, presenceChanged };
}
