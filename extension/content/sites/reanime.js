// Page selectors follow PreMiD's ReAnime activity (MPL-2.0).
(() => {
    const clean = text => (text ?? "").replace(/\s+/g, " ").trim();
    const meta = selector => clean(document.querySelector(selector)?.content);
    const params = () => new URLSearchParams(location.search);

    const isWatchPage = () => location.pathname.replace(/^\/[a-z]{2}(?=\/)/, "").startsWith("/watch/");

    function animeTitle() {
        return clean(document.querySelector("h2[title]")?.getAttribute("title"))
            || meta('meta[property="og:title"]').replace(/^Watch\s+/i, "").replace(/\s+Episode\s+\d+.*$/i, "").replace(/\s+Online Free.*$/i, "")
            || clean(document.title).replace(/\s*-\s*Episode\s+\d+.*$/i, "").replace(/\s*\|\s*Re:ANIME$/i, "");
    }

    function poster() {
        const image = meta('meta[property="og:image"]') || meta('meta[name="twitter:image"]');
        return /^https:\/\/.+\.(png|jpe?g|webp|gif)(\?.*)?$/i.test(image) ? image : null;
    }

    function episode() {
        const card = clean(document.querySelector("a.episode-playing .line-clamp-1")?.textContent);
        const match = card.match(/^(\d+)\.\s*(.*)$/);
        const ep = params().get("ep");
        const number = match?.[1] ?? (/^\d+$/.test(ep ?? "") ? ep : "");
        const name = match?.[2] && !/^Episode\s+\d+$/i.test(match[2]) ? match[2] : "";
        return { number, name };
    }

    function describe() {
        const title = animeTitle();
        if (!title) return null;
        const { number, name } = episode();
        const lang = (params().get("lang") ?? "").toUpperCase();
        const image = poster();
        const anilistId = image?.match(/\/cover\/\w+\/b?x?(\d+)-/)?.[1];
        // Omit site links intentionally; background adds the AniList button from anilistId.
        return {
            site: "reanime",
            name: title,
            details: name,
            state: [number && `Episode ${number}`, lang].filter(Boolean).join(" · "),
            largeImage: image,
            anilistId: anilistId ? Number(anilistId) : undefined,
            episode: number ? Number(number) : undefined
        };
    }

    function report() {
        const page = isWatchPage() ? describe() : null;
        if (!page) return;
        try {
            chrome.runtime.sendMessage({ type: "page", page });
        } catch {
            clearInterval(timer);
        }
    }

    const timer = setInterval(report, 2000);
    report();
})();
