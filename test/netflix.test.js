import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, afterEach, before, beforeEach, describe, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import vm from "node:vm";
import { SITES } from "../src/shared/sites.js";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = file => fs.readFileSync(path.join(root, file), "utf8");
// Objects made inside a vm have another realm's prototypes, which strict deepEqual rejects.
const plain = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));

/* The content script, run against a stand-in page */

// A title bar like Netflix's: <div data-uia="video-title"><h4>Title</h4><span>S4:E1</span><span>Name</span></div>
function titleBar(title, ...spans) {
    const span = text => ({ textContent: text });
    return {
        textContent: [title, ...spans].join(""),
        querySelector: selector => selector === "h4" ? (title === null ? null : { textContent: title }) : spans.length ? span(spans[0]) : null,
        querySelectorAll: () => spans.map(span)
    };
}

// Loads extension/content/sites/netflix.js on a fake page. Timers don't run by themselves:
// `tick()` runs the script's report, and the page's messages come through `post()`.
function netflixPage({ pathname = "/watch/80057281", bar = null, video = true, ad = false, reloaded = false } = {}) {
    const page = { pathname, bar, video, ad, now: Date.parse("2026-12-17T10:00:00Z") };
    const reports = [];
    let onMessage = null;
    let timer = null;
    const window = {
        addEventListener: (type, handler) => { if (type === "message") onMessage = handler; }
    };
    const context = vm.createContext({
        window,
        document: {
            querySelector: selector => {
                if (selector === "video") return page.video ? {} : null;
                if (selector === '[data-uia="video-title"]') return page.bar;
                if (selector === '[data-uia="ads-info-container"]') return page.ad ? {} : null;
                return null;
            }
        },
        location: { get pathname() { return page.pathname; }, origin: "https://www.netflix.com", href: `https://www.netflix.com${pathname}?trackId=1` },
        chrome: { runtime: { sendMessage: message => { if (reloaded) throw new Error("Extension context invalidated."); reports.push(message); } } },
        Date: { now: () => page.now },
        setInterval: fn => { timer = fn; return 1; },
        clearInterval: () => { timer = null; },
        String, Number, Boolean, Math, Object
    });
    vm.runInContext(read("extension/content/sites/netflix.js"), context);
    return {
        page,
        reports,
        tick: () => { timer?.(); return plain(reports.at(-1)?.page); },
        // What netflix-player.js sends from the page's own world.
        post: data => onMessage({ source: window, data: { type: "rpc-manager-netflix", ...data } }),
        stopped: () => timer === null
    };
}

describe("Netflix page script", () => {
    test("reads an episode: show, episode name, season and episode number", () => {
        const netflix = netflixPage({ bar: titleBar("Stranger Things", "S4:E1", "Chapter One: The Hellfire Club") });
        const page = netflix.tick();
        assert.equal(page.site, "netflix");
        assert.equal(page.name, "Stranger Things");
        assert.equal(page.details, "Chapter One: The Hellfire Club");
        assert.equal(page.state, "Season 4 · Episode 1");
        assert.deepEqual(page.posterLookup, { title: "Stranger Things", kind: "show" });
        assert.match(page.fallbackImage, /^https:\/\/.*nficon2016\.png$/);
    });

    test("reads a movie: no episode line, and a movie poster lookup", () => {
        const netflix = netflixPage({ pathname: "/watch/70131314", bar: titleBar("Roma") });
        const page = netflix.tick();
        assert.equal(page.name, "Roma");
        assert.equal(page.details, undefined);
        assert.equal(page.state, undefined);
        assert.deepEqual(page.posterLookup, { title: "Roma", kind: "movie" });
    });

    test("understands the other ways Netflix writes the episode", () => {
        const read = (...spans) => netflixPage({ bar: titleBar("Show", ...spans) }).tick();
        assert.equal(read("Season 2: Episode 10", "Finale").state, "Season 2 · Episode 10");
        assert.equal(read("Season 2: Episode 10", "Finale").details, "Finale");
        assert.equal(read("S12 E3", "Name").state, "Season 12 · Episode 3");
        assert.equal(read("Season 1, Ep. 4", "Name").state, "Season 1 · Episode 4");
        // A limited series has no season.
        assert.equal(read("E3", "Name").state, "Episode 3");
        assert.equal(read("Episode 3", "Name").details, "Name");
        // The name can follow the label in the same piece of text.
        assert.equal(read("S1:E2 Second Thing").details, "Second Thing");
        // A label in another language is shown as it is.
        const german = read("Staffel 1: Folge 3", "Name");
        assert.equal(german.state, "Staffel 1: Folge 3");
        assert.equal(german.details, "Name");
    });

    test("button goes to the watch page without the tracking query", () => {
        const netflix = netflixPage({ pathname: "/watch/80057281", bar: titleBar("Show", "S1:E1", "Name") });
        assert.deepEqual(netflix.tick().buttons, [{ label: "Watch on Netflix", url: "https://www.netflix.com/watch/80057281" }]);
    });

    test("any page but the player reports nothing, so browsing previews don't count", () => {
        for (const pathname of ["/browse", "/title/80057281", "/"]) {
            const netflix = netflixPage({ pathname, bar: titleBar("Show", "S1:E1", "Name") });
            assert.deepEqual(netflix.tick(), {}, pathname);
        }
        assert.deepEqual(netflixPage({ video: false, bar: titleBar("Show") }).tick(), {});
    });

    test("nothing is reported until the title bar has shown once", () => {
        const netflix = netflixPage({ bar: null });
        assert.deepEqual(netflix.tick(), {});
    });

    test("remembers the title while the controls are hidden, and forgets it for the next video", () => {
        const netflix = netflixPage({ bar: titleBar("Show", "S1:E1", "One") });
        assert.equal(netflix.tick().details, "One");
        netflix.page.bar = null; // controls hid
        assert.equal(netflix.tick().details, "One");
        netflix.page.pathname = "/watch/999"; // next episode autoplayed, bar not drawn yet
        assert.deepEqual(netflix.tick(), {});
        netflix.page.bar = titleBar("Show", "S1:E2", "Two");
        const next = netflix.tick();
        assert.equal(next.details, "Two");
        assert.equal(next.buttons[0].url, "https://www.netflix.com/watch/999");
    });

    test("progress comes from the player's own clock and moves on while it plays", () => {
        const netflix = netflixPage({ bar: titleBar("Show", "S1:E1", "One") });
        netflix.post({ movieId: 80057281, positionMs: 600_000, durationMs: 3_000_000, paused: false });
        netflix.page.now += 2000;
        assert.deepEqual(netflix.tick().position, { current: 602, duration: 3000 });
    });

    test("a paused clock stands still", () => {
        const netflix = netflixPage({ bar: titleBar("Show", "S1:E1", "One") });
        netflix.post({ movieId: 80057281, positionMs: 600_000, durationMs: 3_000_000, paused: true });
        netflix.page.now += 2000;
        assert.deepEqual(netflix.tick().position, { current: 600, duration: 3000 });
    });

    test("never runs past the end", () => {
        const netflix = netflixPage({ bar: titleBar("Show", "S1:E1", "One") });
        netflix.post({ movieId: 80057281, positionMs: 2_999_000, durationMs: 3_000_000, paused: false });
        netflix.page.now += 4000;
        assert.equal(netflix.tick().position.current, 3000);
    });

    test("ignores a stale clock, one for another video, or one without a length", () => {
        const stale = netflixPage({ bar: titleBar("Show", "S1:E1", "One") });
        stale.post({ movieId: 80057281, positionMs: 1000, durationMs: 3_000_000, paused: false });
        stale.page.now += 6000;
        assert.equal(stale.tick().position, undefined);

        const other = netflixPage({ bar: titleBar("Show", "S1:E1", "One") });
        other.post({ movieId: 12345, positionMs: 1000, durationMs: 3_000_000, paused: false });
        assert.equal(other.tick().position, undefined);

        const empty = netflixPage({ bar: titleBar("Show", "S1:E1", "One") });
        empty.post({ movieId: 80057281, positionMs: 1000, durationMs: 0, paused: false });
        assert.equal(empty.tick().position, undefined);
    });

    test("with no clock from the page, the position is left for the video element", () => {
        const netflix = netflixPage({ bar: titleBar("Show", "S1:E1", "One") });
        assert.equal(netflix.tick().position, undefined);
    });

    test("an ad is flagged and carries no position", () => {
        const netflix = netflixPage({ bar: titleBar("Show", "S1:E1", "One"), ad: true });
        netflix.post({ movieId: 80057281, positionMs: 5000, durationMs: 30_000, paused: false });
        const page = netflix.tick();
        assert.equal(page.ad, true);
        assert.equal(page.position, undefined);
    });

    test("stops reporting once the extension is reloaded", () => {
        const netflix = netflixPage({ bar: titleBar("Show") });
        netflix.tick();
        assert.equal(netflix.stopped(), false);
        const orphaned = netflixPage({ bar: titleBar("Show"), reloaded: true });
        assert.equal(orphaned.stopped(), true);
    });
});

describe("Netflix page script in the manifest", () => {
    const manifest = JSON.parse(read("extension/manifest.json"));
    const scripts = file => manifest.content_scripts.filter(script => script.js.includes(file));

    test("reads netflix.com", () => {
        assert.ok(manifest.host_permissions.includes("https://www.netflix.com/*"));
        assert.deepEqual(scripts("content/sites/netflix.js")[0].matches, ["https://www.netflix.com/*"]);
    });

    test("the player helper runs in the page's own world, the reader in the extension's", () => {
        assert.equal(scripts("content/sites/netflix-player.js")[0].world, "MAIN");
        assert.equal(scripts("content/sites/netflix.js")[0].world, undefined);
    });

    test("the video element is reported on Netflix too", () => {
        assert.ok(scripts("content/player.js")[0].matches.includes("https://www.netflix.com/*"));
    });

    test("every file it names exists", () => {
        for (const script of manifest.content_scripts.flatMap(entry => entry.js)) assert.ok(fs.existsSync(path.join(root, "extension", script)), script);
    });
});

describe("Netflix player helper", () => {
    // Runs netflix-player.js against a stand-in `netflix` object, and returns what it posts.
    function run(netflix) {
        const posted = [];
        let timer = null;
        const context = vm.createContext({
            window: { netflix, postMessage: (message, origin) => posted.push({ message: plain(message), origin }) },
            location: { origin: "https://www.netflix.com" },
            setInterval: fn => { timer = fn; return 1; }
        });
        vm.runInContext(read("extension/content/sites/netflix-player.js"), context);
        timer();
        return posted;
    }
    const playerApi = (sessions) => ({
        appContext: { state: { playerApp: { getAPI: () => ({ videoPlayer: {
            getAllPlayerSessionIds: () => Object.keys(sessions),
            getVideoPlayerBySessionId: id => sessions[id]
        } }) } } }
    });
    const player = (movieId, positionMs) => ({ getMovieId: () => movieId, getCurrentTime: () => positionMs, getDuration: () => 3_000_000, isPaused: () => false });

    test("posts the clock of the watch session", () => {
        const posted = run(playerApi({ "preview-1": player(1, 10), "watch-2": player(80057281, 61_000) }));
        assert.equal(posted.length, 1);
        assert.deepEqual(posted[0].message, { type: "rpc-manager-netflix", movieId: 80057281, positionMs: 61_000, durationMs: 3_000_000, paused: false });
        assert.equal(posted[0].origin, "https://www.netflix.com");
    });

    test("says nothing when there is no player, or Netflix changed it", () => {
        assert.deepEqual(run(undefined), []);
        assert.deepEqual(run({ appContext: { state: {} } }), []);
        assert.deepEqual(run(playerApi({})), []);
        assert.deepEqual(run({ appContext: { get state() { throw new Error("changed"); } } }), []);
    });
});

/* The site entry in the app */

describe("Netflix site entry", () => {
    const site = SITES.netflix;

    test("is a site with its icon, domain and an example like the other shows", () => {
        assert.equal(site.name, "Netflix");
        assert.deepEqual(site.domains, ["netflix.com"]);
        assert.ok(fs.existsSync(path.join(root, "src", "assets", "sites", path.basename(site.icon))));
        assert.equal(site.example.type, 3);
        assert.equal(site.example.state, "Season 4 · Episode 1");
        assert.deepEqual(site.example.buttons, [{ label: "Watch on Netflix" }]);
        assert.ok(site.example.timestamps.end > site.example.timestamps.start);
    });

    test("the icon is a 180 by 180 PNG like Hulu's, Prime Video's and Disney+'s", () => {
        const size = name => {
            const png = fs.readFileSync(path.join(root, "src", "assets", "sites", name));
            return [png.readUInt32BE(16), png.readUInt32BE(20)];
        };
        assert.deepEqual(size("netflix.png"), size("hulu.png"));
        assert.deepEqual(size("netflix.png"), [180, 180]);
    });

    test("sits beside Disney+, and every site the app lists is one the extension builds", () => {
        const ids = Object.keys(SITES);
        assert.equal(ids.indexOf("netflix"), ids.indexOf("disneyplus") + 1);
        const builder = read("extension/background/activities.js");
        const listed = builder.match(/const SITE_IDS = \[(.*?)\]/)[1].match(/"(\w+)"/g).map(id => id.slice(1, -1));
        for (const id of ids.filter(id => !SITES[id].game)) assert.ok(listed.includes(id), id);
    });
});

/* The background worker turning a Netflix tab's reports into the activity the app gets */

describe("Netflix activity", () => {
    const BASE = Date.parse("2026-12-17T10:00:00Z");
    let sent;
    let sockets;
    let realNow;
    let realTimeout;
    let fetches;
    let title;
    let counter = 0;
    let modules;

    class FakeSocket {
        static OPEN = 1;
        readyState = 0;
        listeners = {};
        constructor() { sockets.push(this); }
        addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
        send(data) { sent.push(JSON.parse(data)); }
        close() { this.readyState = 3; }
        open() { this.readyState = 1; (this.listeners.open ?? []).forEach(fn => fn()); }
    }

    before(async () => {
        sent = [];
        sockets = [];
        const realFetch = globalThis.fetch;
        globalThis.fetch = async () => ({ type: "opaque", status: 0 });
        globalThis.WebSocket = FakeSocket;
        globalThis.chrome = { runtime: { getManifest: () => ({ version: "test" }) } };
        const url = file => pathToFileURL(path.join(root, "extension", "background", file)).href;
        modules = {
            activities: await import(url("activities.js")),
            connection: await import(url("connection.js")),
            tabs: await import(url("tabs.js"))
        };
        await modules.connection.connect();
        globalThis.fetch = realFetch;
        sockets[0].open();
    });

    after(() => {
        delete globalThis.WebSocket;
        delete globalThis.chrome;
    });

    beforeEach(() => {
        sent.length = 0;
        fetches = [];
        // Each test looks up its own show: the worker remembers what it has looked up.
        title = `Stranger Things ${++counter}`;
        realNow = Date.now;
        // The worker re-checks a lookup in a few seconds; that mustn't keep the test run waiting.
        realTimeout = globalThis.setTimeout;
        globalThis.setTimeout = (fn, ms) => realTimeout(fn, ms).unref();
        globalThis.fetch = async url => {
            fetches.push(String(url));
            const body = String(url).startsWith("https://api.tvmaze.com/")
                ? { image: { original: "https://static.tvmaze.com/poster.jpg" } }
                : { d: [{ qid: "movie", i: { imageUrl: "https://m.media-amazon.com/images/M/abc._V1_.jpg" } }] };
            return { ok: true, json: async () => body };
        };
    });

    afterEach(() => {
        // Close the tab, so the next test starts with nothing playing.
        modules.tabs.tabs.clear();
        modules.activities.update();
        Date.now = realNow;
        globalThis.setTimeout = realTimeout;
        delete globalThis.fetch;
    });
    const at = ms => { Date.now = () => BASE + ms; };
    const sender = { tab: { id: 7 }, frameId: 0 };
    const report = (message, ms) => { at(ms); modules.tabs.recordReport(message, sender); };
    const playing = (extra = {}) => ({ type: "player", playing: true, currentTime: 600, duration: 3000, live: false, startedAt: BASE, ...extra });
    const page = (extra = {}) => ({
        type: "page",
        page: {
            site: "netflix", name: title, details: "Chapter One", state: "Season 4 · Episode 1",
            posterLookup: { title, kind: "show" },
            fallbackImage: "https://assets.nflxext.com/us/ffe/siteui/common/icons/nficon2016.png",
            buttons: [{ label: "Watch on Netflix", url: "https://www.netflix.com/watch/80057281" }],
            ...extra
        }
    });
    const activity = () => sent.filter(message => message.type === "activities").at(-1)?.activities.netflix;
    // A lookup finishes on its own schedule: let the promises settle, then update again.
    const settle = () => new Promise(resolve => setImmediate(resolve));

    test("shows the title, episode, poster and button, with a progress bar from the video", async () => {
        report(page(), 0);
        report(playing(), 0);
        modules.activities.update();
        await settle();
        const shown = activity();
        assert.equal(shown.type, 3);
        assert.equal(shown.name, title);
        assert.equal(shown.details, "Chapter One");
        assert.equal(shown.state, "Season 4 · Episode 1");
        assert.deepEqual(shown.buttons, [{ label: "Watch on Netflix", url: "https://www.netflix.com/watch/80057281" }]);
        assert.deepEqual(shown.assets, { large_image: "https://static.tvmaze.com/poster.jpg" });
        assert.equal(shown.timestamps.start, BASE - 600_000);
        assert.equal(shown.timestamps.end, BASE - 600_000 + 3_000_000);
        assert.ok(fetches[0].startsWith(`https://api.tvmaze.com/singlesearch/shows?q=${encodeURIComponent(title)}`));
    });

    test("the player's own position wins over the video's", async () => {
        report(page({ position: { current: 120, duration: 2700 } }), 0);
        report(playing(), 0);
        modules.activities.update();
        await settle();
        const { timestamps } = activity();
        assert.equal(timestamps.start, BASE - 120_000);
        assert.equal(timestamps.end, BASE - 120_000 + 2_700_000);
    });

    test("a movie's poster comes from IMDb, sized down", async () => {
        report(page({ name: `Roma ${counter}`, details: undefined, state: undefined, posterLookup: { title: `Roma ${counter}`, kind: "movie" } }), 0);
        report(playing(), 0);
        modules.activities.update();
        await settle();
        assert.equal(activity().assets.large_image, "https://m.media-amazon.com/images/M/abc._V1_SX600.jpg");
        assert.ok(fetches[0].startsWith(`https://v3.sg.media-imdb.com/suggestion/r/roma_${counter}.json`));
    });

    test("falls back to the Netflix logo when no poster is found", async () => {
        globalThis.fetch = async () => ({ ok: true, json: async () => ({}) });
        report(page(), 0);
        report(playing(), 0);
        modules.activities.update();
        await settle();
        assert.equal(activity().assets.large_image, "https://assets.nflxext.com/us/ffe/siteui/common/icons/nficon2016.png");
    });

    test("nothing shows while it's paused, and it clears when the video goes", async () => {
        report(page(), 0);
        report(playing({ playing: false }), 0);
        modules.activities.update();
        await settle();
        assert.equal(activity(), undefined);

        report(playing(), 1000);
        modules.activities.update();
        await settle();
        assert.equal(activity().name, title);

        report(playing({ playing: false }), 2000);
        modules.activities.update();
        assert.equal(activity(), null);
    });

    test("an empty report (browsing, a trailer) shows nothing", async () => {
        report({ type: "page", page: {} }, 0);
        report(playing(), 0);
        modules.activities.update();
        await settle();
        assert.equal(activity(), undefined);
    });

    test("an ad keeps the show as it was, and shows nothing if none was showing", async () => {
        report(page({ ad: true }), 0);
        report(playing({ duration: 30 }), 0);
        modules.activities.update();
        await settle();
        assert.equal(activity(), undefined);

        report(page(), 1000);
        report(playing(), 1000);
        modules.activities.update();
        await settle();
        const before = activity();
        assert.equal(before.name, title);

        report(page({ ad: true }), 2000);
        report(playing({ duration: 30, currentTime: 5 }), 2000);
        modules.activities.update();
        assert.deepEqual(activity(), before);
    });

    test("does not mix up with another site's tab", async () => {
        report(page({ site: "hulu" }), 0);
        report(playing(), 0);
        modules.activities.update();
        await settle();
        assert.ok(!activity());
        assert.equal(sent.findLast(message => message.type === "activities").activities.hulu.name, title);
    });
});
