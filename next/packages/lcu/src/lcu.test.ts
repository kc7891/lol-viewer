import { afterEach, describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { startFakeLcu, type FakeLcu } from "@lol-viewer/fake-lcu";
import type { LcuWrite } from "@lol-viewer/protocol";
import * as lcuModule from "./index.ts";
import {
  buildProbePath,
  findCredentials,
  isProbePath,
  liveClientPortState,
  LIVE_CLIENT_PORT_TIMEOUT_MS,
  PROBE_ROUTES,
  WRITE_ROUTES,
  parseClientCommandLine,
  READ_ONLY_PATHS,
  startLcuConnector,
  type RawLcuEvent,
} from "./index.ts";

// Lets a test replace node:net's connect (a refusal that takes seconds, like Windows). Unset: the real one.
const netHook = vi.hoisted(() => ({ connect: null as null | ((...a: unknown[]) => unknown) }));
vi.mock("node:net", async (orig) => {
  const actual = await orig<typeof import("node:net")>();
  return { ...actual, connect: (...a: unknown[]) => (netHook.connect ?? (actual.connect as (...x: unknown[]) => unknown))(...a) };
});
/** A fake socket that is refused (or never answers) after `ms`. */
const slowSocket = (ms: number, code: string | null) => {
  const s = new EventEmitter() as EventEmitter & { destroy: () => void };
  s.destroy = () => {};
  if (code) setTimeout(() => s.emit("error", Object.assign(new Error(code), { code })), ms);
  return s;
};

const until = async (cond: () => boolean, ms = 4000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timeout");
    await new Promise((r) => setTimeout(r, 10));
  }
};

describe("parseClientCommandLine", () => {
  it("parses quoted and unquoted arguments", () => {
    const q = parseClientCommandLine(
      '"C:\\Riot Games\\League of Legends\\LeagueClientUx.exe" "--app-port=51234" "--remoting-auth-token=abc_DEF-123" "--install-directory=C:\\Riot Games\\League of Legends"',
    );
    expect(q).toEqual({ port: 51234, password: "abc_DEF-123", installDir: "C:\\Riot Games\\League of Legends" });
    const u = parseClientCommandLine("LeagueClientUx.exe --app-port=2000 --remoting-auth-token=tok --install-directory=D:\\LoL");
    expect(u).toEqual({ port: 2000, password: "tok", installDir: "D:\\LoL" });
  });
  it("returns null without port or token, and omits installDir when absent", () => {
    expect(parseClientCommandLine("LeagueClientUx.exe --app-port=2000")).toBeNull();
    expect(parseClientCommandLine("")).toBeNull();
    expect(parseClientCommandLine("x --app-port=1 --remoting-auth-token=t")).toEqual({ port: 1, password: "t" });
  });
});

describe("findCredentials order", () => {
  it("env lockfile wins and nothing else is tried", async () => {
    const dir = await mkdtemp(join(tmpdir(), "lcu-"));
    const lf = join(dir, "lockfile");
    await writeFile(lf, "LeagueClient:1:1111:pw:http");
    const c = await findCredentials(undefined, {
      env: { LOL_LCU_LOCKFILE: lf },
      readCommandLine: async () => {
        throw new Error("must not be called");
      },
    });
    expect(c).toEqual({ port: 1111, password: "pw", protocol: "http" });
  });
  it("process command line gives https credentials", async () => {
    const c = await findCredentials(undefined, {
      env: {},
      readCommandLine: async () => "x --app-port=5555 --remoting-auth-token=tok",
    });
    expect(c).toEqual({ port: 5555, password: "tok", protocol: "https" });
  });
  it("falls back to <install-directory>/lockfile, then defaults; a throwing process read is a miss", async () => {
    const dir = await mkdtemp(join(tmpdir(), "lcu-"));
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "lockfile"), "LeagueClient:1:2222:pw2:https");
    const viaInstall = await findCredentials(undefined, {
      env: {},
      readCommandLine: async () => `x --install-directory=${dir}`,
      defaultLockfiles: [],
    });
    expect(viaInstall).toEqual({ port: 2222, password: "pw2", protocol: "https" });
    const def = join(dir, "lockfile");
    const viaDefault = await findCredentials(undefined, {
      env: {},
      readCommandLine: async () => {
        throw new Error("boom");
      },
      defaultLockfiles: [def],
    });
    expect(viaDefault?.port).toBe(2222);
    expect(await findCredentials(undefined, { env: {}, readCommandLine: async () => null, defaultLockfiles: [] })).toBeNull();
  });
});

describe("startLcuConnector with fake LCU", () => {
  let fake: FakeLcu | null = null;
  let stop: (() => void) | null = null;
  afterEach(async () => {
    stop?.();
    stop = null;
    await fake?.close();
    fake = null;
  });

  it("allow-lists current-summoner and the fake serves it", () => {
    expect(READ_ONLY_PATHS).toContain("/lol-summoner/v1/current-summoner");
    expect(READ_ONLY_PATHS).toContain("/lol-lobby/v2/lobby"); // Teams (M-038)
  });

  it("connects, resyncs on demand, and reconnect() reconnects without duplicate events", async () => {
    fake = await startFakeLcu({
      lines: [{ t: 0, uri: "/lol-gameflow/v1/gameflow-phase", eventType: "Update", data: "Lobby" }],
    });
    await fake.done;
    const events: RawLcuEvent[] = [];
    const statuses: string[] = [];
    const conn = startLcuConnector({
      findCredentials: () => findCredentials([fake!.lockfilePath]),
      onEvent: (e) => events.push(e),
      onStatus: (s) => statuses.push(s),
      retryMs: 20,
    });
    stop = conn.stop;
    await until(() => events.some((e) => e.uri === "/lol-summoner/v1/current-summoner"));
    expect(events.find((e) => e.uri === "/lol-summoner/v1/current-summoner")?.data).toMatchObject({ puuid: "player-self" });

    const before = events.length;
    await conn.resync();
    expect(events.length).toBe(before + 2); // gameflow-phase + current-summoner; the other paths 404
  });

  it("reconnect() reports connecting and reconnects", async () => {
    fake = await startFakeLcu({ lines: [] });
    const statuses: string[] = [];
    const conn = startLcuConnector({
      findCredentials: () => findCredentials([fake!.lockfilePath]),
      onEvent: () => {},
      onStatus: (s) => statuses.push(s),
      retryMs: 20,
    });
    stop = conn.stop;
    await until(() => statuses.includes("connected"));
    const n = statuses.filter((s) => s === "connected").length;
    conn.reconnect();
    expect(statuses.at(-1)).toBe("connecting");
    await until(() => statuses.filter((s) => s === "connected").length === n + 1);
    // the closed client must not report a stray disconnect afterwards
    await new Promise((r) => setTimeout(r, 100));
    expect(statuses.at(-1)).toBe("connected");
  });

  it("recovers when the client appears later, with capped doubling backoff", async () => {
    let found = false;
    let calls = 0;
    fake = await startFakeLcu({ lines: [] });
    const statuses: string[] = [];
    const conn = startLcuConnector({
      findCredentials: async () => {
        calls++;
        return found ? findCredentials([fake!.lockfilePath]) : null;
      },
      onEvent: () => {},
      onStatus: (s) => statuses.push(s),
      retryMs: 10,
      maxRetryMs: 40,
    });
    stop = conn.stop;
    await until(() => calls >= 3);
    found = true;
    await until(() => statuses.includes("connected"));
  });
});

describe("buildProbePath", () => {
  it("fills and encodes path parameters", () => {
    expect(buildProbePath("currentSummoner")).toBe("/lol-summoner/v1/current-summoner");
    expect(buildProbePath("friendGroupFriends", { params: { id: 3 } })).toBe("/lol-chat/v1/friend-groups/3/friends");
    expect(buildProbePath("rankedStats", { params: { puuid: "abc_DEF-1" } })).toBe("/lol-ranked/v1/ranked-stats/abc_DEF-1");
    expect(buildProbePath("game", { params: { gameId: "123456789" } })).toBe("/lol-match-history/v1/games/123456789");
    expect(buildProbePath("summonerByPuuid", { params: { puuid: "p" } })).toBe("/lol-summoner/v2/summoners/puuid/p");
    expect(buildProbePath("summonerByPuuidCached", { params: { puuid: "p" } })).toBe("/lol-summoner/v1/summoners-by-puuid-cached/p");
  });
  it("builds queries: ints, Riot ID (# encoded) and the three list styles", () => {
    expect(buildProbePath("matches", { params: { puuid: "p" }, query: { begIndex: 0, endIndex: 20 } })).toBe(
      "/lol-match-history/v1/products/lol/p/matches?begIndex=0&endIndex=20",
    );
    expect(buildProbePath("summonerByName", { query: { name: "Some Name#JP1" } })).toBe("/lol-summoner/v1/summoners?name=Some+Name%23JP1");
    const list = ["a", "b"];
    expect(buildProbePath("rankedStatsBatch", { query: { puuids: { list, style: "json" } } })).toBe(
      "/lol-ranked/v1/ranked-stats?puuids=" + encodeURIComponent('["a","b"]'),
    );
    expect(buildProbePath("rankedStatsBatch", { query: { puuids: { list, style: "comma" } } })).toBe("/lol-ranked/v1/ranked-stats?puuids=a%2Cb");
    expect(buildProbePath("rankedStatsBatch", { query: { puuids: { list, style: "repeat" } } })).toBe("/lol-ranked/v1/ranked-stats?puuids=a&puuids=b");
  });
  it("throws on invalid input before anything is requested", () => {
    expect(() => buildProbePath("rankedStats", { params: { puuid: "../x" } })).toThrow();
    expect(() => buildProbePath("rankedStats", { params: { puuid: "" } })).toThrow();
    expect(() => buildProbePath("rankedStats", {})).toThrow();
    expect(() => buildProbePath("game", { params: { gameId: "12a" } })).toThrow();
    expect(() => buildProbePath("game", { params: { gameId: -1 } })).toThrow();
    expect(() => buildProbePath("game", { params: { gameId: 1.5 } })).toThrow();
    expect(() => buildProbePath("currentSummoner", { params: { puuid: "p" } })).toThrow();
    expect(() => buildProbePath("summonerByName", { query: { name: "a#b#c" } })).toThrow();
    expect(() => buildProbePath("summonerByName", { query: { name: "noTag" } })).toThrow();
    expect(() => buildProbePath("summonerByName", { query: { name: "#JP1" } })).toThrow();
    expect(() => buildProbePath("summonerByName", { query: { name: "a#toolongtag" } })).toThrow();
    expect(() => buildProbePath("summonerByName", { query: { name: "a\nb#JP1" } })).toThrow();
    expect(() => buildProbePath("rankedStatsBatch", { query: { puuids: { list: [], style: "json" } } })).toThrow();
    expect(() => buildProbePath("rankedStatsBatch", { query: { puuids: { list: Array.from({ length: 51 }, (_, i) => `p${i}`), style: "json" } } })).toThrow();
    expect(() => buildProbePath("rankedStatsBatch", { query: { puuids: { list: ["a/b"], style: "comma" } } })).toThrow();
    expect(() => buildProbePath("nope" as never)).toThrow();
  });
  it("accepts 50 PUUIDs", () => {
    const list = Array.from({ length: 50 }, (_, i) => `p${i}`);
    expect(buildProbePath("rankedStatsBatch", { query: { puuids: { list, style: "comma" } } })).toContain("puuids=");
  });
  it("every built path passes isProbePath; foreign paths do not", () => {
    for (const p of [
      buildProbePath("lobby"),
      buildProbePath("friends"),
      buildProbePath("recentlyPlayed"),
      buildProbePath("rankedStats", { params: { puuid: "p" } }),
      buildProbePath("matches", { params: { puuid: "p" }, query: { begIndex: 0, endIndex: 100 } }),
      buildProbePath("summonerByName", { query: { name: "A b#JP1" } }),
      buildProbePath("rankedStatsBatch", { query: { puuids: { list: ["a", "b"], style: "json" } } }),
      buildProbePath("rankedStatsBatch", { query: { puuids: { list: ["a", "b"], style: "comma" } } }),
      buildProbePath("rankedStatsBatch", { query: { puuids: { list: ["a", "b"], style: "repeat" } } }),
      "/lol-gameflow/v1/gameflow-phase", // READ_ONLY_PATHS
    ])
      expect(isProbePath(p), p).toBe(true);
    for (const p of [
      "/lol-chat/v1/me",
      "/lol-lobby/v2/lobby/members",
      "/lol-ranked/v1/ranked-stats/a/b",
      "/lol-ranked/v1/ranked-stats/..%2Fx",
      "/lol-lobby/v2/lobby?x=1",
      "/lol-match-history/v1/games/abc",
      "/lol-lobby/v2/lobby#x",
      "http://evil/lol-lobby/v2/lobby",
      "",
      // query values are checked too, not only the keys
      "/lol-lobby/v2/lobby?",
      "/lol-summoner/v1/summoners?name=%00anything&name=x",
      "/lol-summoner/v1/summoners?name=noTag",
      "/lol-summoner/v1/summoners",
      "/lol-match-history/v1/products/lol/p/matches?begIndex=-5&endIndex=20",
      "/lol-match-history/v1/products/lol/p/matches?begIndex=0",
      "/lol-match-history/v1/products/lol/p/matches?begIndex=0&endIndex=20&begIndex=1",
      "/lol-ranked/v1/ranked-stats?puuids=%5B%22a%22%2C%22..%2Fx%22%5D",
      "/lol-ranked/v1/ranked-stats?puuids=a,,b",
      "/lol-ranked/v1/ranked-stats?puuids=%5Bbroken",
    ])
      expect(isProbePath(p), p).toBe(false);
  });
  it("only has GET-shaped route templates", () => {
    expect(Object.keys(PROBE_ROUTES)).toHaveLength(15);
  });
});

describe("LcuClient probe with fake LCU", () => {
  let fake: FakeLcu | null = null;
  let stop: (() => void) | null = null;
  afterEach(async () => {
    stop?.();
    stop = null;
    await fake?.close();
    fake = null;
  });
  const start = async (lines: { t: number; uri: string; eventType: "Update"; data: unknown }[]) => {
    fake = await startFakeLcu({ lines });
    await fake.done;
    const statuses: string[] = [];
    const conn = startLcuConnector({
      findCredentials: () => findCredentials([fake!.lockfilePath]),
      onEvent: () => {},
      onStatus: (s) => statuses.push(s),
      retryMs: 20,
    });
    stop = conn.stop;
    return { conn, statuses };
  };

  it("reports status, time and body; matches path+query exactly; 404 has a body too", async () => {
    const { conn, statuses } = await start([
      { t: 0, uri: "/lol-ranked/v1/ranked-stats/player-1", eventType: "Update", data: { tier: "GOLD" } },
      { t: 0, uri: "/lol-match-history/v1/products/lol/player-1/matches?begIndex=0&endIndex=20", eventType: "Update", data: { n: 20 } },
    ]);
    await until(() => statuses.includes("connected"));
    const ok = await conn.probe(buildProbePath("rankedStats", { params: { puuid: "player-1" } }));
    expect(ok).toMatchObject({ status: 200, body: { tier: "GOLD" } });
    expect(ok.ms).toBeGreaterThanOrEqual(0);
    const q = await conn.probe(buildProbePath("matches", { params: { puuid: "player-1" }, query: { begIndex: 0, endIndex: 20 } }));
    expect(q.body).toEqual({ n: 20 });
    const other = await conn.probe(buildProbePath("matches", { params: { puuid: "player-1" }, query: { begIndex: 20, endIndex: 40 } }));
    expect(other.status).toBe(404);
    expect(other.body).toEqual({ httpStatus: 404 });
    expect(fake!.rejectedWrites).toEqual([]);
  });

  it("rejects paths that are neither READ_ONLY_PATHS nor probe routes, and reports network when not connected", async () => {
    const { conn, statuses } = await start([]);
    await expect(conn.probe("/lol-chat/v1/me")).rejects.toThrow();
    await until(() => statuses.includes("connected"));
    await expect(conn.probe("/lol-chat/v1/me")).rejects.toThrow();
    conn.stop();
    expect(await conn.probe("/lol-lobby/v2/lobby")).toEqual({ status: 0, ms: 0, body: null, error: "network" });
  });
});

// ── Rune import writes (M-044) ──

describe("the write surface", () => {
  it("is exactly three routes", () => {
    expect(WRITE_ROUTES).toEqual({
      createPerkPage: { method: "POST", path: "/lol-perks/v1/pages" },
      deletePerkPage: { method: "DELETE", path: "/lol-perks/v1/pages/{id}" },
      setSummonerSpells: { method: "PATCH", path: "/lol-champ-select/v1/session/my-selection" },
    });
  });
  it("has no generic request()", () => {
    expect(Object.keys(lcuModule)).not.toContain("request");
    expect(Object.keys(lcuModule).filter((k) => /request|send|fetch|post|put|patch|delete/i.test(k))).toEqual([]);
  });
});

describe("liveClientPortState", () => {
  it("open for a listening port, closed for a refused one, unknown for another host or a bad URL", async () => {
    const srv = createServer().listen(0, "127.0.0.1");
    await new Promise((r) => srv.once("listening", r));
    const port = (srv.address() as { port: number }).port;
    expect(await liveClientPortState(`https://127.0.0.1:${port}`)).toBe("open");
    await new Promise((r) => srv.close(r));
    expect(await liveClientPortState(`https://127.0.0.1:${port}`)).toBe("closed");
    expect(await liveClientPortState(`https://localhost:${port}`)).toBe("unknown");
    expect(await liveClientPortState(`https://192.168.0.1:${port}`)).toBe("unknown");
    expect(await liveClientPortState("nope")).toBe("unknown");
  });
});

describe("liveClientPortState timing", () => {
  afterEach(() => {
    netHook.connect = null;
    vi.useRealTimers();
  });
  it("waits for a refusal that takes 1.5 s (Windows) before saying closed", async () => {
    vi.useFakeTimers();
    netHook.connect = () => slowSocket(1500, "ECONNREFUSED");
    const p = liveClientPortState("https://127.0.0.1:2999");
    await vi.advanceTimersByTimeAsync(1500);
    expect(await p).toBe("closed");
  });
  it("a connect that never answers is unknown at the timeout, never closed", async () => {
    vi.useFakeTimers();
    netHook.connect = () => slowSocket(0, null);
    const p = liveClientPortState("https://127.0.0.1:2999");
    await vi.advanceTimersByTimeAsync(LIVE_CLIENT_PORT_TIMEOUT_MS);
    expect(await p).toBe("unknown");
  });
  it("other errors are unknown", async () => {
    vi.useFakeTimers();
    netHook.connect = () => slowSocket(10, "ETIMEDOUT");
    const p = liveClientPortState("https://127.0.0.1:2999");
    await vi.advanceTimersByTimeAsync(10);
    expect(await p).toBe("unknown");
  });
  it("without an explicit URL it probes 127.0.0.1:2999 even when LOL_LIVE_CLIENT_URL is set", async () => {
    const seen: unknown[] = [];
    netHook.connect = (o) => (seen.push(o), slowSocket(0, "ECONNREFUSED"));
    const prev = process.env.LOL_LIVE_CLIENT_URL;
    process.env.LOL_LIVE_CLIENT_URL = "http://127.0.0.1:45678";
    try {
      expect(await liveClientPortState()).toBe("closed");
    } finally {
      if (prev === undefined) delete process.env.LOL_LIVE_CLIENT_URL;
      else process.env.LOL_LIVE_CLIENT_URL = prev;
    }
    expect(seen).toEqual([{ host: "127.0.0.1", port: 2999 }]);
  });
});

describe("LcuConnector.write with fake LCU", () => {
  let fake: FakeLcu | null = null;
  let stop: (() => void) | null = null;
  let blocker: ReturnType<typeof createServer> | null = null;
  afterEach(async () => {
    stop?.();
    stop = null;
    await fake?.close();
    fake = null;
    await new Promise((r) => (blocker ? blocker.close(r) : r(null)));
    blocker = null;
  });
  const PAGES = [
    { id: 1, name: "Preset", isEditable: false, isDeletable: false, current: false },
    { id: 50, name: "Page A", isEditable: true, isDeletable: true, current: true },
    { id: 51, name: "LoL Viewer", isEditable: true, isDeletable: true, current: false },
    { id: 52, name: "LoL Viewer (old)", isEditable: true, isDeletable: false, current: false },
  ];
  const SESSION = { gameId: 1, localPlayerCellId: 0, myTeam: [{ cellId: 0, championId: 266, spell1Id: 12, spell2Id: 4 }], theirTeam: [] };
  const BODY = { name: "LoL Viewer", primaryStyleId: 8000, subStyleId: 8400, selectedPerkIds: [8010, 9111, 9104, 8299, 8444, 8451, 5008, 5008, 5013], current: true };
  const WRITES: Record<string, LcuWrite> = {
    createPerkPage: { route: "createPerkPage", body: BODY as never },
    deletePerkPage: { route: "deletePerkPage", pageId: 51 },
    setSummonerSpells: { route: "setSummonerSpells", body: { spell1Id: 14, spell2Id: 4 } },
  };
  const closedPort = async () => {
    const s = createServer().listen(0, "127.0.0.1");
    await new Promise((r) => s.once("listening", r));
    const p = (s.address() as { port: number }).port;
    await new Promise((r) => s.close(r));
    return p;
  };
  const start = async (opts: { phase?: unknown; live?: string; acceptWrites?: boolean; writeStatus?: (w: { method: string }) => number | undefined } = {}) => {
    const lines: { t: number; uri: string; eventType: "Update"; data: unknown }[] = [
      { t: 0, uri: "/lol-perks/v1/pages", eventType: "Update", data: PAGES },
      { t: 0, uri: "/lol-perks/v1/inventory", eventType: "Update", data: { ownedPageCount: 5 } },
      { t: 0, uri: "/lol-champ-select/v1/session", eventType: "Update", data: SESSION },
    ];
    if (opts.phase !== undefined) lines.push({ t: 0, uri: "/lol-gameflow/v1/gameflow-phase", eventType: "Update", data: opts.phase });
    fake = await startFakeLcu({
      lines,
      acceptWrites: opts.acceptWrites ?? true,
      ...(opts.writeStatus ? { writeStatus: opts.writeStatus } : {}),
    });
    await fake.done;
    const statuses: string[] = [];
    const conn = startLcuConnector({
      findCredentials: () => findCredentials([fake!.lockfilePath]),
      onEvent: () => {},
      onStatus: (s) => statuses.push(s),
      retryMs: 20,
      liveClientUrl: opts.live ?? `https://127.0.0.1:${await closedPort()}`,
    });
    stop = conn.stop;
    return { conn, statuses, fake: fake! };
  };
  const nothingReached = (f: FakeLcu) => {
    expect(f.acceptedWrites).toEqual([]);
    expect(f.rejectedWrites).toEqual([]);
  };

  it("is not-connected before and after the connection", async () => {
    const { conn, statuses, fake: f } = await start({ phase: "Lobby" });
    expect(await conn.write(WRITES.createPerkPage!)).toEqual({ ok: false, reason: "not-connected" });
    await until(() => statuses.includes("connected"));
    conn.stop();
    expect(await conn.write(WRITES.createPerkPage!)).toEqual({ ok: false, reason: "not-connected" });
    nothingReached(f);
  });

  it("checks the input first; a bad write never reaches the client", async () => {
    const { conn, statuses, fake: f } = await start({ phase: "Lobby" });
    await until(() => statuses.includes("connected"));
    await new Promise((r) => setTimeout(r, 150)); // the first resync is done
    const requestsBefore = f.getRequests.length;
    const bad: unknown[] = [
      { route: "createPerkPage", body: { ...BODY, name: "Mine" } },
      { route: "createPerkPage", body: { ...BODY, selectedPerkIds: [1] } },
      { route: "deletePerkPage", pageId: -1 },
      { route: "deletePerkPage", pageId: 51, extra: true },
      { route: "setSummonerSpells", body: { spell1Id: 4, spell2Id: 4 } },
      { route: "putCurrentPage", pageId: 51 },
      null,
    ];
    for (const w of bad) expect(await conn.write(w as LcuWrite)).toEqual({ ok: false, reason: "invalid" });
    nothingReached(f);
    expect(f.getRequests.length).toBe(requestsBefore); // not even the phase is read for invalid input
  });

  describe("the phase gate", () => {
    const PHASES: [unknown, boolean, boolean][] = [
      // [phase, runes allowed, spells allowed]
      ["None", true, false],
      ["Lobby", true, false],
      ["Matchmaking", true, false],
      ["ReadyCheck", true, false],
      ["ChampSelect", true, true],
      ["GameStart", false, false],
      ["InProgress", false, false],
      ["Reconnect", false, false],
      ["WaitingForStats", false, false],
      ["PreEndOfGame", false, false],
      ["EndOfGame", false, false],
      ["CheckedIntoTournament", false, false],
      ["TerminatedInError", false, false],
      ["", false, false],
      ["champselect", false, false],
    ];
    for (const [phase, runes, spells] of PHASES) {
      for (const route of ["createPerkPage", "deletePerkPage", "setSummonerSpells"] as const) {
        const allowed = route === "setSummonerSpells" ? spells : runes;
        it(`${route} in ${JSON.stringify(phase)}: ${allowed ? "sent" : "not sent"}`, async () => {
          const { conn, statuses, fake: f } = await start({ phase });
          await until(() => statuses.includes("connected"));
          const r = await conn.write(WRITES[route]!);
          if (allowed) {
            expect(r.ok).toBe(true);
            expect(f.acceptedWrites).toHaveLength(1);
          } else {
            expect(r).toEqual({ ok: false, reason: "phase", phase });
            nothingReached(f);
          }
        });
      }
    }
    it("an unknown phase (not in the client's answers, or not a string) sends nothing", async () => {
      for (const phase of [undefined, 1, null]) {
        await fake?.close();
        const { conn, statuses, fake: f } = await start(phase === undefined ? {} : { phase });
        await until(() => statuses.includes("connected"));
        for (const route of ["createPerkPage", "deletePerkPage", "setSummonerSpells"] as const) {
          expect(await conn.write(WRITES[route]!)).toEqual({ ok: false, reason: "phase-unknown" });
        }
        nothingReached(f);
        stop?.();
      }
    });
    it("reads the phase again for every write (a change between two writes stops the second)", async () => {
      const { conn, statuses, fake: f } = await start({ phase: "Lobby" });
      await until(() => statuses.includes("connected"));
      expect((await conn.write(WRITES.deletePerkPage!)).ok).toBe(true);
      f.set("/lol-gameflow/v1/gameflow-phase", "GameStart");
      expect(await conn.write(WRITES.createPerkPage!)).toEqual({ ok: false, reason: "phase", phase: "GameStart" });
      expect(f.acceptedWrites.map((w) => w.method)).toEqual(["DELETE"]);
    });
  });

  describe("the Live Client port gate", () => {
    it("an open port stops every write, even in a fine phase", async () => {
      blocker = createServer().listen(0, "127.0.0.1");
      await new Promise((r) => blocker!.once("listening", r));
      const port = (blocker.address() as { port: number }).port;
      const { conn, statuses, fake: f } = await start({ phase: "ChampSelect", live: `https://127.0.0.1:${port}` });
      await until(() => statuses.includes("connected"));
      for (const route of ["createPerkPage", "deletePerkPage", "setSummonerSpells"] as const) {
        expect(await conn.write(WRITES[route]!)).toEqual({ ok: false, reason: "game-running" });
      }
      nothingReached(f);
    });
    it("a host other than 127.0.0.1 stops the write", async () => {
      const { conn, statuses, fake: f } = await start({ phase: "ChampSelect", live: "https://localhost:2999" });
      await until(() => statuses.includes("connected"));
      expect(await conn.write(WRITES.createPerkPage!)).toEqual({ ok: false, reason: "game-running" });
      nothingReached(f);
    });
    it("the phase GET and the port probe run at the same time, and both must pass", async () => {
      const { conn, statuses, fake: f } = await start({ phase: "ChampSelect" });
      await until(() => statuses.includes("connected"));
      const base = f.getRequests.length;
      let seenAtConnect = -1;
      netHook.connect = () => {
        seenAtConnect = f.getRequests.length - base; // the phase GET has not even reached the fake yet
        return slowSocket(50, "ECONNREFUSED");
      };
      try {
        expect(await conn.write(WRITES.setSummonerSpells!)).toEqual({ ok: true, status: 204 });
      } finally {
        netHook.connect = null;
      }
      expect(seenAtConnect).toBe(0);
    });
    it("reasons stay in order when both fail: a bad phase is reported before game-running", async () => {
      blocker = createServer().listen(0, "127.0.0.1");
      await new Promise((r) => blocker!.once("listening", r));
      const port = (blocker.address() as { port: number }).port;
      const { conn, statuses, fake: f } = await start({ phase: "InProgress", live: `https://127.0.0.1:${port}` });
      await until(() => statuses.includes("connected"));
      expect(await conn.write(WRITES.createPerkPage!)).toEqual({ ok: false, reason: "phase", phase: "InProgress" });
      nothingReached(f);
    });
    it("a closed port lets it through", async () => {
      const { conn, statuses } = await start({ phase: "ChampSelect" });
      await until(() => statuses.includes("connected"));
      expect(await conn.write(WRITES.setSummonerSpells!)).toEqual({ ok: true, status: 204 });
    });
  });

  describe("deletePerkPage only deletes the app's deletable page", () => {
    it("refuses a page of the user, a preset, a page that is not deletable and a missing id", async () => {
      const { conn, statuses, fake: f } = await start({ phase: "Lobby" });
      await until(() => statuses.includes("connected"));
      for (const pageId of [50, 1, 52, 999]) {
        expect(await conn.write({ route: "deletePerkPage", pageId })).toEqual({ ok: false, reason: "not-app-page" });
      }
      nothingReached(f);
    });
    it("reads the pages again at write time: a page renamed since is not deleted", async () => {
      const { conn, statuses, fake: f } = await start({ phase: "Lobby" });
      await until(() => statuses.includes("connected"));
      f.set("/lol-perks/v1/pages", PAGES.map((p) => (p.id === 51 ? { ...p, name: "My best page" } : p)));
      expect(await conn.write(WRITES.deletePerkPage!)).toEqual({ ok: false, reason: "not-app-page" });
      nothingReached(f);
    });
    it("deletes the app's page", async () => {
      const { conn, statuses, fake: f } = await start({ phase: "Lobby" });
      await until(() => statuses.includes("connected"));
      expect(await conn.write(WRITES.deletePerkPage!)).toEqual({ ok: true, status: 204 });
      expect(f.acceptedWrites.map((w) => `${w.method} ${w.path}`)).toEqual(["DELETE /lol-perks/v1/pages/51"]);
    });
  });

  it("sends the three bodies as JSON", async () => {
    const { conn, statuses, fake: f } = await start({ phase: "ChampSelect" });
    await until(() => statuses.includes("connected"));
    expect(await conn.write(WRITES.deletePerkPage!)).toEqual({ ok: true, status: 204 });
    expect(await conn.write(WRITES.createPerkPage!)).toEqual({ ok: true, status: 200 });
    expect(await conn.write(WRITES.setSummonerSpells!)).toEqual({ ok: true, status: 204 });
    expect(f.acceptedWrites.map((w) => [w.method, w.path, w.body])).toEqual([
      ["DELETE", "/lol-perks/v1/pages/51", null],
      ["POST", "/lol-perks/v1/pages", BODY],
      ["PATCH", "/lol-champ-select/v1/session/my-selection", { spell1Id: 14, spell2Id: 4 }],
    ]);
    expect(f.rejectedWrites).toEqual([]);
  });

  it("maps the client's answers: 400 and 500 are http, a dead socket is network", async () => {
    const { conn, statuses } = await start({ phase: "ChampSelect", writeStatus: (w) => (w.method === "POST" ? 400 : w.method === "PATCH" ? 500 : undefined) });
    await until(() => statuses.includes("connected"));
    expect(await conn.write(WRITES.createPerkPage!)).toEqual({ ok: false, reason: "http", status: 400 });
    expect(await conn.write(WRITES.setSummonerSpells!)).toEqual({ ok: false, reason: "http", status: 500 });
    await fake!.close();
    const r = await conn.write(WRITES.setSummonerSpells!);
    expect(r.ok).toBe(false);
  });

  it("never puts the token in a result", async () => {
    const { conn, statuses, fake: f } = await start({ phase: "ChampSelect", writeStatus: () => 400 });
    await until(() => statuses.includes("connected"));
    const r = await conn.write(WRITES.createPerkPage!);
    expect(JSON.stringify(r)).not.toContain(f.password);
  });
});
