(() => {
    const FALLBACK_PICTURE = "https://static-cdn.jtvnw.net/ttv-static-metadata/twitch_logo3.jpg";

    const clean = text => (text ?? "").replace(/\s+/g, " ").trim();
    const textOf = (root, selector) => clean(root.querySelector(selector)?.textContent);
    const meta = property => document.querySelector(`meta[property="${property}"]`)?.content ?? "";

    function picture(box, login) {
        const src = box.querySelector(`a[href="/${login}" i] img`)?.src ?? "";
        return /^https:\/\/static-cdn\.jtvnw\.net\//.test(src) ? src.replace(/-\d+x\d+(\.\w+)$/, "-300x300$1") : FALLBACK_PICTURE;
    }

    // Background tab timers lag, so keep the initial start time unless it jumps >5 min.
    let began = { login: null, at: 0 };

    function streamStart(box, login) {
        const uptime = textOf(box, '.live-time [aria-hidden="true"]').match(/^(?:(\d+):)?(\d+):(\d\d)$/);
        if (!uptime) return undefined;
        const at = Date.now() - (Number(uptime[1] ?? 0) * 3600 + Number(uptime[2]) * 60 + Number(uptime[3])) * 1000;
        if (began.login !== login || Math.abs(at - began.at) > 300_000) began = { login, at };
        return began.at;
    }

    function taggedStart() {
        const tags = [...document.querySelectorAll('script[type="application/ld+json"]')].map(el => el.textContent).join();
        return Date.parse(tags.match(/"startDate":"([^"]+)"/)?.[1]) || undefined;
    }

    function liveStream(login) {
        const box = document.querySelector("#live-channel-stream-information");
        const name = box && textOf(box, `a[href="/${login}" i] h1`);
        // Offline channels autoplay VODs, so require a live indicator.
        if (name && box.querySelector('.live-time, [data-a-target="animated-channel-viewers-count"]')) {
            return {
                name,
                details: textOf(box, '[data-a-target="stream-title"]') || undefined,
                state: textOf(box, '[data-a-target="stream-game-link"]') || undefined,
                largeImage: picture(box, login),
                streamStart: streamStart(box, login)
            };
        }
        // Fallback to og: meta before the stream header renders (Twitch doesn't update og: on SPA navigation).
        if (meta("og:profile:username").toLowerCase() === login && meta("og:title").endsWith(" - Live on Twitch")) {
            return {
                name: meta("og:title").replace(/ - Live on Twitch$/, ""),
                details: clean(meta("og:description")).replace(/\s*\|\s*Streaming [^|]*$/, "") || undefined,
                largeImage: meta("og:image") || FALLBACK_PICTURE,
                streamStart: taggedStart()
            };
        }
        return null;
    }

    function pastBroadcast(id) {
        const box = document.querySelector("#live-channel-stream-information");
        const channelUrl = box?.querySelector("h1")?.closest("a")?.href;
        const login = channelUrl && new URL(channelUrl).pathname.slice(1);
        const title = clean(document.title).replace(/\s*-\s*Twitch$/, "");
        if (!login || !title) return null;
        return {
            name: textOf(box, "h1"),
            details: title,
            state: textOf(box, '[data-a-target="video-info-game-boxart-link"]') || undefined,
            largeImage: picture(box, login),
            buttons: [
                { label: "Watch on Twitch", url: `https://www.twitch.tv/videos/${id}` },
                { label: "View Channel", url: channelUrl }
            ]
        };
    }

    function describe() {
        const [first, second, ...rest] = location.pathname.split("/").filter(Boolean);
        const ad = Boolean(document.querySelector('[data-a-target="video-ad-label"], [data-a-target="video-ad-countdown"]'));
        if (first === "videos" && /^\d+$/.test(second ?? "") && !rest.length) {
            const page = pastBroadcast(second);
            return page && { site: "twitch", ad, ...page };
        }
        if (!/^\w+$/.test(first ?? "") || second) return null;
        const login = first.toLowerCase();
        const page = liveStream(login);
        return page && { site: "twitch", live: true, ad, buttons: [{ label: "Watch on Twitch", url: `https://www.twitch.tv/${login}` }], ...page };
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
