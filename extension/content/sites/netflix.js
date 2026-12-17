// Netflix (netflix.com): describes what's playing in the player.
// Watching <show or movie> / <episode name> / Season 1 · Episode 3. The title comes from the
// player's title bar, which hides with its controls, so the last one it showed is kept for as long
// as the same video plays. netflix-player.js reads the player's own clock from the page's world and
// passes it here, so Netflix's own timeline is the progress bar; without it the video element's is used.
// Each content script gets its own scope: they share one global space per page.
(() => {
    const LOGO = "https://assets.nflxext.com/us/ffe/siteui/common/icons/nficon2016.png";
    const FRESH_MS = 5000;      // a clock reading older than this is ignored
    const clean = text => (text ?? "").replace(/\s+/g, " ").trim();

    // "S4:E1", "Season 4: Episode 1", "S4 E1", "Season 4, Ep. 1", with the episode name maybe after it.
    const SEASON_EPISODE = /^S(?:eason)?\s*(\d+)\s*[:,.\s-]*\s*E(?:p(?:isode)?\.?)?\s*(\d+)\s*[:.\s-]*(.*)$/i;
    // Limited series have no season: "E3", "Episode 3".
    const EPISODE_ONLY = /^E(?:p(?:isode)?\.?)?\s*(\d+)\s*[:.\s-]*(.*)$/i;

    // The title bar's text in order: the title, then the episode label, then the episode name.
    // Movies have only the title.
    function parseTitleBar(title, spans) {
        const name = clean(title);
        const parts = spans.map(clean).filter(Boolean);
        const label = parts[0] ?? "";
        const both = label.match(SEASON_EPISODE);
        if (both) return { name, details: parts[1] || clean(both[3]) || undefined, state: `Season ${both[1]} · Episode ${both[2]}`, show: true };
        const only = label.match(EPISODE_ONLY);
        if (only) return { name, details: parts[1] || clean(only[2]) || undefined, state: `Episode ${only[1]}`, show: true };
        // A label in another language: show it as it is, with the name after it.
        if (parts.length > 1) return { name, details: parts[1], state: label, show: true };
        return { name, details: label || undefined, state: undefined, show: false };
    }

    // The clock's reading, carried forward to now while it plays. Null if it isn't usable.
    function position(clock, watchId, now) {
        if (!clock || now - clock.at > FRESH_MS) return null;
        if (clock.movieId !== undefined && String(clock.movieId) !== watchId) return null;
        const duration = clock.durationMs / 1000;
        if (!(duration > 0) || !(clock.positionMs >= 0)) return null;
        const elapsed = clock.paused ? 0 : (now - clock.at) / 1000;
        return { current: Math.min(clock.positionMs / 1000 + elapsed, duration), duration };
    }

    let clock = null;           // what the player last said, and when
    window.addEventListener("message", event => {
        if (event.source !== window || event.data?.type !== "rpc-manager-netflix") return;
        clock = { ...event.data, at: Date.now() };
    });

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

        // An ad's clock isn't the show's: say so, so the show keeps showing as it was.
        const ad = Boolean(document.querySelector('[data-uia="ads-info-container"]'));
        return {
            site: "netflix",
            name: known.name,
            details: known.details,
            state: known.state,
            // Netflix's pictures are wide, so a poster is looked up by title, with its logo as a fallback.
            posterLookup: { title: known.name, kind: known.show ? "show" : "movie" },
            fallbackImage: LOGO,
            buttons: [{ label: "Watch on Netflix", url: `${location.origin}/watch/${watchId}` }],
            ad,
            position: ad ? undefined : position(clock, watchId, Date.now()) ?? undefined
        };
    }

    // Any other page reports nothing, so the previews that play while you browse don't count.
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
