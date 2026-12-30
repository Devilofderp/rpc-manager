// Runs in MAIN world to read <disney-web-player>.mediaPlayer; selectors follow PreMiD's Disney+ activity (MPL-2.0).
(() => {
    if (window.rpcManagerDisneyPlus) return;
    window.rpcManagerDisneyPlus = true;

    setInterval(() => {
        const player = document.querySelector("disney-web-player")?.mediaPlayer;
        const metadata = player?.mediaPlaybackCriteria?.metadata;
        if (!metadata) return;
        const tiles = metadata.images_experience?.standard?.tile ?? {};
        const timeline = player.timeline?.info;
        window.postMessage({
            type: "rpc-manager-disneyplus",
            title: metadata.title?.text,
            subtitle: metadata.subtitle?.text,
            tiles: Object.fromEntries(Object.entries(tiles).map(([ratio, image]) => [ratio, image?.imageId])),
            positionMs: timeline?.playheadPositionMs,
            durationMs: timeline?.programDurationMs
        }, location.origin);
    }, 1000);
})();
