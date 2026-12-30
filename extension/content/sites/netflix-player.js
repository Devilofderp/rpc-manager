// Runs in MAIN world to read window.netflix's internal player clock.
(() => {
    if (window.rpcManagerNetflix) return;
    window.rpcManagerNetflix = true;

    setInterval(() => {
        try {
            const videoPlayer = window.netflix?.appContext?.state?.playerApp?.getAPI?.()?.videoPlayer;
            const ids = videoPlayer?.getAllPlayerSessionIds?.() ?? [];
            // Prefer the "watch" session over hover/browse preview sessions.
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
        } catch {}
    }, 1000);
})();
