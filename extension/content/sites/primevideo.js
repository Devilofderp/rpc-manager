(() => {
    const PRIME_LOGO = "https://m.media-amazon.com/images/G/01/digital/video/DVUI/favicons/apple-touch-icon-152x152.png";

    const clean = text => (text ?? "").replace(/\s+/g, " ").trim();
    const textOf = selector => clean(document.querySelector(selector)?.textContent);

    // The title bar hides with player controls, so cache the last episode line per video source.
    let remembered = { source: null, subtitle: "" };

    // Previous episodes can remain mounted and paused in the DOM; pick the active player.
    function playerVideo() {
        const videos = [...document.querySelectorAll('div[id^="dv-web-player"] video')];
        return videos.find(video => !video.paused) ?? videos.find(video => video.clientWidth > 0) ?? null;
    }

    function episode(subtitle) {
        const parts = subtitle.match(/^(?:Season\s*(\d+),?\s*Ep(?:isode)?\.?\s*(\d+)|S(\d+)\s*E(\d+))[\s:.,-]*(.*)$/i);
        if (!parts) return { details: subtitle || undefined };
        return { details: parts[5] || undefined, state: `Season ${parts[1] ?? parts[3]} · Episode ${parts[2] ?? parts[4]}` };
    }

    function describe() {
        const video = playerVideo();
        if (!video) return null;
        const source = video.currentSrc || video.src;
        if (remembered.source !== source) remembered = { source, subtitle: "" };
        const subtitle = textOf(".atvwebplayersdk-episode-info") || textOf(".atvwebplayersdk-subtitle-text");
        if (subtitle) remembered.subtitle = subtitle;

        const heroImage = document.querySelector(".DVWebNode-detail-atf-wrapper picture img");
        const title = textOf(".atvwebplayersdk-title-text")
            || clean(heroImage?.alt)
            || textOf('h1[data-automation-id="title"]')
            || clean(document.title).replace(/^Watch\s+/i, "").replace(/(\s*-\s*Season\s*\d+)?\s*\|\s*Prime Video$/i, "");
        if (!title) return null;
        const { details, state } = episode(remembered.subtitle === title ? "" : remembered.subtitle);
        const length = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
        return {
            site: "primevideo",
            name: title,
            details,
            state,
            position: length ? { current: video.currentTime, duration: length } : undefined,
            live: video.duration === Infinity,
            posterLookup: { title, kind: state ? "show" : "movie" },
            fallbackImage: /^https:\/\//.test(heroImage?.src ?? "") ? heroImage.src : PRIME_LOGO,
            buttons: [{ label: "Watch on Prime Video", url: location.href.replace(/[?#].*$/, "").replace(/\/ref=.*$/, "") }]
        };
    }

    function report() {
        try {
            chrome.runtime.sendMessage({ type: "page", page: describe() ?? {} });
        } catch {
            clearInterval(timer);
        }
    }

    const timer = setInterval(report, 2000);
    report();
})();
