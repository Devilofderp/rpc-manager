// Reads League of Legends from the two local APIs it runs on your PC: the League client's
// own API (its address and password are in the lockfile in the install folder, which exists
// only while the client is open), and Riot's Live Client Data API on port 2999 during a match.
// Both are read-only here and are what overlay apps use; nothing touches the game itself.
import { EventEmitter } from "node:events";
import fs from "node:fs";
import https from "node:https";
import path from "node:path";

const POLL_MS = 3000;
const CACHE_MS = 30_000;
// The live API's port is fixed by Riot; RPC_MANAGER_LEAGUE_LIVE_PORT points a test at a stand-in.
const LIVE_PORT = Number(process.env.RPC_MANAGER_LEAGUE_LIVE_PORT) || 2999;
const SETTINGS_FILE = path.join(process.env.PROGRAMDATA ?? "C:\\ProgramData", "Riot Games", "Metadata",
    "league_of_legends.live", "league_of_legends.live.product_settings.yaml");
const DEFAULT_INSTALL = "C:\\Riot Games\\League of Legends";

const CDRAGON = "https://raw.communitydragon.org/latest/plugins";
const DDRAGON = "https://ddragon.leagueoflegends.com";
const PROFILE_ICON = id => `${CDRAGON}/rcp-be-lol-game-data/global/default/v1/profile-icons/${id}.jpg`;
const RANK_EMBLEM = tier => `${CDRAGON}/rcp-fe-lol-shared-components/global/default/${tier.toLowerCase()}.png`;
const SPLASH = (key, num) => `${DDRAGON}/cdn/img/champion/centered/${key}_${num}.jpg`;

const RANKED_QUEUES = ["RANKED_SOLO_5x5", "RANKED_FLEX_SR"];
const APEX_TIERS = ["MASTER", "GRANDMASTER", "CHALLENGER"];

const PHASES = {
    Lobby: "In Lobby",
    Matchmaking: "In Queue",
    ReadyCheck: "Match Found",
    ChampSelect: "Champ Select",
    GameStart: "Loading In",
    InProgress: "Loading In",
    Reconnect: "Reconnecting",
    WaitingForStats: "Post-Game",
    PreEndOfGame: "Post-Game",
    EndOfGame: "Post-Game"
};
const IN_GAME = ["GameStart", "InProgress", "Reconnect"];

// What the live API calls a mode, for games the client didn't name a queue for.
const MODES = {
    CLASSIC: "Summoner's Rift",
    ARAM: "ARAM",
    CHERRY: "Arena",
    URF: "URF",
    ARURF: "ARURF",
    ONEFORALL: "One for All",
    NEXUSBLITZ: "Nexus Blitz",
    STRAWBERRY: "Swarm",
    SWIFTPLAY: "Swiftplay",
    PRACTICETOOL: "Practice Tool",
    TUTORIAL: "Tutorial"
};

const title = word => word.charAt(0) + word.slice(1).toLowerCase();

const insecure = new https.Agent({ rejectUnauthorized: false });

// Both APIs use their own self-signed certificate and only listen on this PC.
function getJson(port, urlPath, auth) {
    return new Promise(resolve => {
        const request = https.get({
            host: "127.0.0.1",
            port,
            path: urlPath,
            agent: insecure,
            timeout: 2000,
            headers: auth ? { Authorization: `Basic ${Buffer.from(`riot:${auth}`).toString("base64")}` } : {}
        }, response => {
            let body = "";
            response.setEncoding("utf8");
            response.on("data", chunk => body += chunk);
            response.on("end", () => {
                if (response.statusCode !== 200) return resolve(null);
                try {
                    resolve(JSON.parse(body));
                } catch {
                    resolve(null);
                }
            });
        });
        request.on("timeout", () => request.destroy());
        request.on("error", () => resolve(null));
    });
}

function installDir() {
    try {
        const match = fs.readFileSync(SETTINGS_FILE, "utf8").match(/^product_install_full_path:\s*"?([^"\r\n]+)"?/m);
        if (match) return match[1];
    } catch {}
    return DEFAULT_INSTALL;
}

// The lockfile reads "LeagueClient:<pid>:<port>:<password>:https".
function readLockfile() {
    try {
        const [, , port, password] = fs.readFileSync(path.join(installDir(), "lockfile"), "utf8").split(":");
        return port && password ? { port: Number(port), password } : null;
    } catch {
        return null;
    }
}

export class League extends EventEmitter {
    activity = null;
    cache = new Map();      // what changes rarely (your summoner, rank, queue names), with when it was read
    champions = new Map();  // champion key -> its skins, from Data Dragon
    timerStart = null;      // keeps the timer steady between reads

    start() {
        this.tick();
    }

    stop() {
        clearTimeout(this.timer);
        this.stopped = true;
    }

    activities() {
        return this.activity ? { league: this.activity } : {};
    }

    async tick() {
        let next = null;
        try {
            next = await this.read();
        } catch (err) {
            console.error("league read failed", err);
        }
        if (this.stopped) return;
        if (JSON.stringify(next) !== JSON.stringify(this.activity)) {
            this.activity = next;
            this.emit("change");
        }
        this.timer = setTimeout(() => this.tick(), POLL_MS);
    }

    async cached(key, load) {
        const hit = this.cache.get(key);
        if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
        const value = await load();
        if (value) this.cache.set(key, { value, at: Date.now() });
        return value;
    }

    // A timer start from "N seconds in" moves a little each read; only follow it when it jumps.
    steadyStart(start) {
        if (this.timerStart === null || Math.abs(this.timerStart - start) > 3000) this.timerStart = Math.round(start);
        return this.timerStart;
    }

    async read() {
        const lock = readLockfile();
        if (!lock) {
            this.cache.clear();
            return null;
        }
        const client = urlPath => getJson(lock.port, urlPath, lock.password);
        const phase = await client("/lol-gameflow/v1/gameflow-phase");
        if (typeof phase !== "string") return null;

        if (IN_GAME.includes(phase)) {
            const game = await this.readGame(client);
            if (game) return game;
        }
        return this.readClient(client, phase);
    }

    queueName(client, queueId) {
        if (!(queueId > 0)) return null;
        return this.cached(`queue:${queueId}`, async () => (await client(`/lol-game-queues/v1/queues/${queueId}`))?.description || null);
    }

    // In the client: your summoner icon and rank, the mode, where you are, and your party.
    async readClient(client, phase) {
        const summoner = await this.cached("summoner", () => client("/lol-summoner/v1/current-summoner"));
        if (!summoner) return null;
        const ranked = await this.cached("ranked", () => client("/lol-ranked/v1/current-ranked-stats"));
        const lobby = await client("/lol-lobby/v2/lobby");

        const activity = { type: 0, name: "League of Legends", assets: {} };
        if (summoner.profileIconId >= 0) {
            activity.assets.large_image = PROFILE_ICON(summoner.profileIconId);
            activity.assets.large_text = summoner.tagLine ? `${summoner.gameName}#${summoner.tagLine}` : summoner.gameName;
        }
        const rank = RANKED_QUEUES.map(queue => ranked?.queueMap?.[queue]).find(entry => entry?.tier && entry.tier !== "NONE");
        if (rank) {
            activity.assets.small_image = RANK_EMBLEM(rank.tier);
            const division = APEX_TIERS.includes(rank.tier) || rank.division === "NA" ? "" : ` ${rank.division}`;
            activity.assets.small_text = `${title(rank.tier)}${division} · ${rank.leaguePoints} LP`;
        }

        const label = PHASES[phase];
        if (!lobby || !label) {
            activity.details = "In the client";
            this.timerStart = null;
            return activity;
        }
        const config = lobby.gameConfig ?? {};
        activity.details = config.isCustom ? "Custom Game" : await this.queueName(client, config.queueId) ?? MODES[config.gameMode] ?? "League of Legends";
        activity.state = label;
        const members = lobby.members?.length ?? 0;
        if (members > 0 && config.maxLobbySize >= members) activity.party = { size: [members, config.maxLobbySize] };

        // In queue, the timer counts the time spent queuing.
        const search = phase === "Matchmaking" && await client("/lol-matchmaking/v1/search");
        if (Number.isFinite(search?.timeInQueue)) activity.timestamps = { start: this.steadyStart(Date.now() - search.timeInQueue * 1000) };
        else this.timerStart = null;
        return activity;
    }

    // In a match: your champion and its skin's splash art, the mode, your level and K/D/A, and the game clock.
    async readGame(client) {
        const data = await getJson(LIVE_PORT, "/liveclientdata/allgamedata");
        const you = data?.activePlayer;
        if (!you || !Array.isArray(data.allPlayers)) return null;
        const id = you.riotId || you.summonerName;
        const me = data.allPlayers.find(p => (p.riotId || p.summonerName) === id);
        if (!me) return null;

        const session = await this.cached("session", () => client("/lol-gameflow/v1/session"));
        const queue = session?.gameData?.queue;
        const mode = session?.gameData?.isCustomGame && data.gameData?.gameMode !== "PRACTICETOOL" ? "Custom Game"
            : queue?.description || MODES[data.gameData?.gameMode] || "League of Legends";

        const scores = me.scores ?? {};
        const activity = {
            type: 0,
            name: "League of Legends",
            details: mode,
            state: `${me.championName} · Level ${you.level} · ${scores.kills ?? 0}/${scores.deaths ?? 0}/${scores.assists ?? 0}`
        };
        const key = /game_character_displayname_(\w+)/.exec(me.rawChampionName ?? "")?.[1];
        if (key) {
            const skin = await this.skin(key, me.skinID ?? 0);
            activity.assets = {
                large_image: SPLASH(key, skin.num),
                large_text: skin.name && skin.name !== "default" ? skin.name : me.championName
            };
        }
        if (Number.isFinite(data.gameData?.gameTime)) activity.timestamps = { start: this.steadyStart(Date.now() - data.gameData.gameTime * 1000) };
        return activity;
    }

    // A chroma has no splash art of its own, so it uses the skin it recolors.
    async skin(key, skinId) {
        let skins = this.champions.get(key);
        if (!skins) {
            try {
                this.version ??= (await (await fetch(`${DDRAGON}/api/versions.json`)).json())[0];
                const json = await (await fetch(`${DDRAGON}/cdn/${this.version}/data/en_US/champion/${key}.json`)).json();
                skins = json.data[key].skins;
                this.champions.set(key, skins);
            } catch {
                return { num: 0, name: null };
            }
        }
        const skin = skins.find(s => s.num === skinId);
        if (!skin) return { num: 0, name: null };
        const base = skin.parentSkin !== undefined ? skins.find(s => s.num === skin.parentSkin) ?? skin : skin;
        return { num: base.num, name: base.name };
    }
}
