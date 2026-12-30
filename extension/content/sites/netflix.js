(() => {
    const LOGO = "https://assets.nflxext.com/us/ffe/siteui/common/icons/nficon2016.png";
    const FRESH_MS = 5000;
    const clean = text => (text ?? "").replace(/\s+/g, " ").trim();

    const SEASON_EPISODE = /^S(?:eason)?\s*(\d+)\s*[:,.\s-]*\s*E(?:p(?:isode)?\.?)?\s*(\d+)\s*[:.\s-]*(.*)$/i;
    const EPISODE_ONLY = /^E(?:p(?:isode)?\.?)?\s*(\d+)\s*[:.\s-]*(.*)$/i;

    function parseTitleBar(title, spans) {
        const name = clean(title);
        const parts = spans.map(clean).filter(Boolean);
        const label = parts[0] ?? "";
        const both = label.match(SEASON_EPISODE);
        if (both) return { name, details: parts[1] || clean(both[3]) || undefined, state: `Season ${both[1]} · Episode ${both[2]}`, show: true };
        const only = label.match(EPISODE_ONLY);
        if (only) return { name, details: parts[1] || clean(only[2]) || undefined, state: `Episode ${only[1]}`, show: true };
        if (parts.length > 1) return { name, details: parts[1], state: label, show: true };
        return { name, details: label || undefined, state: undefined, show: false };
    }

    function position(clock, watchId, now) {
        if (!clock || now - clock.at > FRESH_MS) return null;
        if (clock.movieId !== undefined && String(clock.movieId) !== watchId) return null;
        const duration = clock.durationMs / 1000;
        if (!(duration > 0) || !(clock.positionMs >= 0)) return null;
        const elapsed = clock.paused ? 0 : (now - clock.at) / 1000;
        return { current: Math.min(clock.positionMs / 1000 + elapsed, duration), duration };
    }

    let clock = null;
    window.addEventListener("message", event => {
        if (event.source !== window || event.data?.type !== "rpc-manager-netflix") return;
        clock = { ...event.data, at: Date.now() };
    });

    // The title bar hides with the player controls, so cache the last reading per watchId.
    let remembered = { watchId: null, bar: null };

    function describe() {
        const watchId = location.pathname.match(/\/watch\/(\d+)/)?.[1];
        if (!watchId) return null;
        if (!document.querySelector("video")) return null;
        if (remembered.watchId !== watchId) remembered = { watchId, bar: null };

        const bar = document.querySelector('[data-uia="video-title"]');
        const title = clean(bar?.querySelector("h4")?.textContent) || (bar && !bar.querySelector("span") ? clean(bar.textContent) : "");
        if (title) {
            remembered.bar = parseTitleBar(title, [...bar.querySelectorAll("span")].map(span => span.textContent));
        }
        const known = remembered.bar;
        if (!known?.name) return null;

        const ad = Boolean(document.querySelector('[data-uia="ads-info-container"]'));
        return {
            site: "netflix",
            name: known.name,
            details: known.details,
            state: known.state,
            posterLookup: { title: known.name, kind: known.show ? "show" : "movie" },
            fallbackImage: LOGO,
            buttons: [{ label: "Watch on Netflix", url: `${location.origin}/watch/${watchId}` }],
            ad,
            position: ad ? undefined : position(clock, watchId, Date.now()) ?? undefined
        };
    }

    // Send {} off watch pages so SPA navigation clears the previous title before browse previews play.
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
