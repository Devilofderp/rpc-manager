// Netflix (netflix.com): runs in the page's own world, because the player keeps its clock on
// the page's `netflix` object, which the extension's own scripts can't see. Hands the position,
// length and paused state to netflix.js through a window message.
(() => {
    if (window.rpcManagerNetflix) return;
    window.rpcManagerNetflix = true;

    setInterval(() => {
        try {
            const videoPlayer = window.netflix?.appContext?.state?.playerApp?.getAPI?.()?.videoPlayer;
            const ids = videoPlayer?.getAllPlayerSessionIds?.() ?? [];
            // The watch session is the one playing the title; others can be previews.
            const id = ids.find(session => String(session).startsWith("watch")) ?? ids[0];
            const player = id ? videoPlayer.getVideoPlayerBySessionId(id) : null;
            if (!player) return;
            window.postMessage({
                type: "rpc-manager-netflix",
                movieId: player.getMovieId?.(),
                positionMs: player.getCurrentTime?.(),
                durationMs: player.getDuration?.(),
                paused: player.isPaused?.()
            }, location.origin);
        } catch {
            // The player isn't ready, or Netflix changed it: netflix.js falls back to the video element.
        }
    }, 1000);
})();
