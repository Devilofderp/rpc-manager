// Sends to the window only while it can still hear: during quit the window and its page
// are torn down while sockets and readers are still reporting their last changes.
export function canSend(win) {
    return Boolean(win) && !win.isDestroyed() && !win.webContents.isDestroyed();
}

export function safeSend(win, channel, ...args) {
    if (!canSend(win)) return false;
    win.webContents.send(channel, ...args);
    return true;
}

// What to do when something the window shows changes: the app's own bookkeeping first,
// then a message to the window if it is still there.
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
