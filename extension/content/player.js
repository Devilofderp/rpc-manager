(() => {
    let found = null;
    let lastDeepScan = 0;
    let startedAt = 0;

    function deepFind(root, out) {
        for (const el of root.querySelectorAll("*")) {
            if (!el.shadowRoot) continue;
            out.push(...el.shadowRoot.querySelectorAll("video, audio"));
            deepFind(el.shadowRoot, out);
        }
        return out;
    }

    // Reject live camera MediaStreams, but allow worker MediaSourceHandle (used by Twitch) on srcObject.
    const usable = media => media.srcObject ? !(media.srcObject instanceof MediaStream) : media.currentSrc || media.src;

    const lengthOf = media => Number.isFinite(media.duration) && media.duration > 0 ? media.duration : 0;

    function mainMedia() {
        let media = [...document.querySelectorAll("video, audio")].filter(usable);
        // Shadow DOM scans are expensive, so rate-limit them.
        if (!media.length && Date.now() - lastDeepScan > 15000) {
            lastDeepScan = Date.now();
            media = deepFind(document, []).filter(usable);
        }
        if (!media.length) return found?.isConnected && usable(found) ? found : null;
        media.sort((a, b) => (b.paused ? 0 : 1) - (a.paused ? 0 : 1) || lengthOf(b) - lengthOf(a));
        return media[0];
    }

    function send(message) {
        lastReport = Date.now();
        try {
            chrome.runtime.sendMessage({ type: "player", ...message });
        } catch {
            // The extension was reloaded; this copy of the script is orphaned.
            clearInterval(timer);
        }
    }

    let lastReport = 0;
    function report() {
        const media = mainMedia();
        if (!media) {
            if (found) send({ playing: false, duration: 0 });
            found = null;
            startedAt = 0;
            return;
        }
        found = media;
        // Treat mid-playback buffering stalls (currentTime > 0) as still playing.
        const playing = !media.paused && !media.ended && (media.readyState > 2 || media.currentTime > 0);
        if (playing && !startedAt) startedAt = Date.now();
        if (!playing) startedAt = 0;
        send({
            playing,
            currentTime: media.currentTime,
            duration: lengthOf(media),
            live: media.duration === Infinity,
            muted: media.muted || media.volume === 0,
            kind: media.tagName === "AUDIO" || (media.readyState > 0 && !media.videoWidth) ? "audio" : "video",
            startedAt
        });
    }

    for (const event of ["play", "playing", "pause", "seeked", "ended", "emptied", "loadedmetadata", "durationchange", "volumechange"])
        document.addEventListener(event, report, true);
    document.addEventListener("timeupdate", () => Date.now() - lastReport > 2000 && report(), true);
    window.addEventListener("pagehide", () => found && send({ playing: false, duration: 0 }));
    const timer = setInterval(report, 2000);
    report();
})();
