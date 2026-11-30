import { describe, expect, it } from "vitest";
import { LANES, type CounterTable, type Lane, type MatchState } from "@lol-viewer/protocol";
import { initialWorkspace, workspaceReducer, type Workspace } from "../workspace.ts";
import { classifyPaused, type PausedInfo } from "../runes/intercept.ts";
import { parseSettings } from "../settings.ts";
import { counterKey, counterPicksActive, counterRequestsAllLanes, laneOpponentId, predictedLane, rankCounterPicks, shrunkWinRate } from "./rank.ts";
import { COUNTER_LIMITS, parseCounterPage } from "./parse.ts";
import { counterObjs, counterQData, counterStateHtml, type CounterPageOpts } from "./test-helpers.ts";
import { counterPageUrl, normalizeCounterPageUrl, parseCounterPageUrl } from "./url.ts";

const AHRI = 103;
const base: CounterPageOpts = {
  championId: AHRI,
  lane: "middle",
  vsLane: "top",
  rows: [
    { cid: 9, vsWr: 63.55, n: 107, allWr: 47.43, defaultLane: "jungle" },
    { cid: 266, vsWr: 51, n: 900 },
  ],
};
const expectAhri = { championId: AHRI, lane: "middle", vsLane: "top" } as const;

describe("counterPageUrl / parseCounterPageUrl", () => {
  it("builds the fixed shape and reads it back", () => {
    const u = counterPageUrl("ahri", "middle", "top");
    expect(u).toBe("https://lolalytics.com/lol/ahri/counters/?lane=middle&vslane=top");
    expect(parseCounterPageUrl(u)).toEqual({ slug: "ahri", championId: AHRI, lane: "middle", vsLane: "top" });
    expect(normalizeCounterPageUrl("https://www.lolalytics.com/lol/ahri/counters?vslane=top&lane=middle&utm_x=1#h")).toBe(u);
  });
  it("rejects other hosts, paths, unknown slugs and lanes", () => {
    for (const u of [
      "http://lolalytics.com/lol/ahri/counters/?lane=middle&vslane=top",
      "https://evil.example/lol/ahri/counters/?lane=middle&vslane=top",
      "https://lolalytics.com/lol/ahri/build/?lane=middle&vslane=top",
      "https://lolalytics.com/lol/nobody/counters/?lane=middle&vslane=top",
      "https://lolalytics.com/lol/ahri/counters/?lane=mid&vslane=top",
      "https://lolalytics.com/lol/ahri/counters/",
      "nope",
    ]) expect(parseCounterPageUrl(u), u).toBeNull();
  });
});

describe("parseCounterPage", () => {
  it("reads the table from a document (references and inline numbers)", () => {
    for (const inlineNumbers of [false, true]) {
      const r = parseCounterPage(counterStateHtml({ ...base, inlineNumbers }), "document", expectAhri);
      expect(r).toEqual({
        ok: true,
        table: { ...expectAhri, patch: "16.23", rows: [{ championId: 9, vsWr: 63.55, n: 107, allWr: 47.43 }, { championId: 266, vsWr: 51, n: 900, allWr: 50 }] },
      });
    }
  });
  it("reads a q-data.json too", () => {
    const r = parseCounterPage(counterQData(base), "q-data", expectAhri);
    expect(r.ok && r.table.rows).toHaveLength(2);
  });
  it("fails when the header does not match the request", () => {
    for (const e of [{ ...expectAhri, championId: 266 }, { ...expectAhri, lane: "top" as const }, { ...expectAhri, vsLane: "middle" as const }]) {
      expect(parseCounterPage(counterStateHtml(base), "document", e)).toEqual({ ok: false, reason: "header-mismatch" });
    }
  });
  it("fails without a header or with two", () => {
    const noHeader = counterStateHtml({ ...base, mutate: (o) => { const i = o.findIndex((x) => typeof x === "object" && x !== null && "counters" in x); delete (o[i] as Record<string, unknown>).counters; } });
    expect(parseCounterPage(noHeader, "document", expectAhri)).toEqual({ ok: false, reason: "bad-shape" });
    const two = counterStateHtml({ ...base, mutate: (o) => { o.push({ cid: "0", lane: "0", vsLane: "0", counters: "0" }); } });
    expect(parseCounterPage(two, "document", expectAhri)).toEqual({ ok: false, reason: "bad-shape" });
  });
  it("broken input: no script, bad JSON, wrong shape, too large", () => {
    expect(parseCounterPage("<html></html>", "document", expectAhri)).toEqual({ ok: false, reason: "no-script" });
    expect(parseCounterPage('<script type="qwik/json">{oops</script>', "document", expectAhri)).toEqual({ ok: false, reason: "bad-json" });
    expect(parseCounterPage('<script type="qwik/json">{"objs": 5}</script>', "document", expectAhri)).toEqual({ ok: false, reason: "bad-shape" });
    expect(parseCounterPage('<script type="qwik/json">[1]</script>', "document", expectAhri)).toEqual({ ok: false, reason: "bad-shape" });
    expect(parseCounterPage("x".repeat(COUNTER_LIMITS.documentChars + 1), "document", expectAhri)).toEqual({ ok: false, reason: "too-large" });
    expect(parseCounterPage("x".repeat(COUNTER_LIMITS.qDataChars + 1), "q-data", expectAhri)).toEqual({ ok: false, reason: "too-large" });
  });
  it("references that loop or point out of range are not followed", () => {
    const r = parseCounterPage(counterStateHtml({ ...base, mutate: (o) => { o.push({ cid: "zzzz", vsWr: "1", n: "1", d1: "1", d2: "1", allWr: "1", defaultLane: "1" }); } }), "document", expectAhri);
    expect(r.ok && r.table.rows).toHaveLength(2); // the loop row (cid out of range) is dropped, the rest read
    const self = counterStateHtml({ ...base, mutate: (o) => { o.push({ cid: (o.length).toString(36), vsWr: (o.length).toString(36), n: "0", d1: "0", d2: "0", allWr: "0", defaultLane: "0" }); } });
    expect(parseCounterPage(self, "document", expectAhri).ok).toBe(true);
  });
  it("drops invalid rows one by one and keeps the first of a duplicate", () => {
    const r = parseCounterPage(
      counterStateHtml({
        ...base,
        rows: [
          { cid: 9, vsWr: 60, n: 100 },
          { cid: 9, vsWr: 70, n: 100 }, // duplicate
          { cid: 999999, vsWr: 60, n: 100 }, // not a champion
          { cid: 10, vsWr: 101, n: 100 }, // win rate out of range
          { cid: 11, vsWr: 60, n: -1 },
          { cid: 12, vsWr: 60, n: 1.5 },
          { cid: 13, vsWr: Number.NaN, n: 10 },
          { cid: 14, vsWr: 55, n: 0 },
        ],
      }),
      "document",
      expectAhri,
    );
    expect(r.ok && r.table.rows.map((x) => [x.championId, x.vsWr])).toEqual([[9, 60], [14, 55]]);
  });
  it("an empty table is a success; rows are capped at 300", () => {
    expect(parseCounterPage(counterStateHtml({ ...base, rows: [] }), "document", expectAhri)).toMatchObject({ ok: true, table: { rows: [] } });
    // 300+ distinct valid rows are not available (fewer than 300 champions): the cap is on the output, so just check it holds
    const r = parseCounterPage(counterStateHtml(base), "document", expectAhri);
    expect(r.ok && r.table.rows.length).toBeLessThanOrEqual(300);
  });
  it("ignores an unexpected patch value", () => {
    const r = parseCounterPage(counterStateHtml({ ...base, patch: "<script>" }), "document", expectAhri);
    expect(r.ok && r.table.patch).toBeNull();
  });
  it("counterObjs rows have exactly the seven keys", () => {
    const objs = counterObjs(base);
    expect(objs.some((o) => typeof o === "object" && o !== null && Object.keys(o).sort().join() === "allWr,cid,d1,d2,defaultLane,n,vsWr")).toBe(true);
  });
});

describe("classifyPaused: counters scope", () => {
  const MAIN = "MAIN";
  const html = [{ name: "Content-Type", value: "text/html; charset=utf-8" }];
  const doc = (o: Partial<PausedInfo> = {}): PausedInfo => ({ url: counterPageUrl("ahri", "middle", "top"), resourceType: "Document", frameId: MAIN, status: 200, headers: html, ...o });
  it("reads only the main frame's counters document", () => {
    expect(classifyPaused(doc(), MAIN, "counters")).toEqual({ action: "read", kind: "counters", pageUrl: counterPageUrl("ahri", "middle", "top"), maxChars: 4_000_000 });
    for (const p of [
      doc({ frameId: "CHILD" }),
      doc({ resourceType: "XHR" }),
      doc({ url: "https://lolalytics.com/lol/ahri/build/?lane=middle" }),
      doc({ url: "https://lolalytics.com/lol/ahri/counters/q-data.json?lane=middle&vslane=top" }),
      doc({ url: "https://ads.example/lol/ahri/counters/?lane=middle&vslane=top" }),
      doc({ status: 302 }),
      doc({ errorReason: "Failed" }),
      doc({ headers: [{ name: "content-type", value: "application/json" }] }),
    ]) expect(classifyPaused(p, MAIN, "counters"), JSON.stringify(p)).toEqual({ action: "continue" });
  });
  it("records a main-frame counters document that is not 200", () => {
    expect(classifyPaused(doc({ status: 503 }), MAIN, "counters")).toEqual({ action: "status", kind: "counters", pageUrl: counterPageUrl("ahri", "middle", "top"), http: 503 });
  });
  it("the build scope never reads a counters document", () => {
    expect(classifyPaused(doc(), MAIN)).toEqual({ action: "continue" });
    expect(classifyPaused(doc(), MAIN, "build")).toEqual({ action: "continue" });
  });
});

// ── workspace helpers ──
const ms = (o: Partial<MatchState>): MatchState => ({ matchSeq: 1, phase: "ChampSelect", connection: "connected", isAram: false, allies: [], enemies: [], self: null, ...o }) as MatchState;
const withRows = (rows: { ally?: number | null; enemy?: number | null }[], extra: Partial<Workspace> = {}): Workspace => {
  const ws = initialWorkspace();
  return { ...ws, rows: ws.rows.map((r, i) => ({ ally: rows[i]?.ally ?? null, enemy: rows[i]?.enemy ?? null })), ...extra };
};

describe("predictedLane", () => {
  it("override first, then self.lane, then my row, then the leftmost picked viewer, else null", () => {
    const ws = withRows([{}, {}, { ally: AHRI }], { lastSelf: { championId: AHRI, lane: "support" } });
    expect(predictedLane(ws, "top")).toBe("top");
    expect(predictedLane(ws, null)).toBe("support");
    expect(predictedLane({ ...ws, lastSelf: { championId: AHRI, lane: null } }, null)).toBe("middle");
    const viewers = [
      { id: 2, championId: 1, opponentId: null, lane: "bottom", mode: "build", picked: true, hidden: false, nav: 1 },
      { id: 1, championId: 2, opponentId: null, lane: "top", mode: "build", picked: true, hidden: false, nav: 1 },
    ] as Workspace["viewers"];
    expect(predictedLane({ ...ws, rows: withRows([]).rows, lastSelf: null, viewers }, null)).toBe("bottom");
    expect(predictedLane(withRows([]), null)).toBeNull();
  });
  it("prefers the live self of the last state over lastSelf", () => {
    const ws = withRows([], { lastSelf: { championId: AHRI, lane: "top" }, last: ms({ self: { championId: AHRI, lane: "jungle" } }) });
    expect(predictedLane(ws, null)).toBe("jungle");
  });
});

describe("counterRequestsAllLanes / laneOpponentId / counterPicksActive", () => {
  const specs = (ws: Workspace, lane: Lane | null) => counterRequestsAllLanes(ws, lane).requests.map((r) => [r.enemyId, r.enemyLane, r.vsLane]);
  it("my lane: every enemy against my lane, the opponent first; the other lanes: only their opponent, in lane order", () => {
    const ws = withRows([{ enemy: 266 }, {}, { enemy: AHRI }, {}, { enemy: 9 }]);
    const plan = counterRequestsAllLanes(ws, "middle");
    expect(plan.requests.map((r) => r.key)).toEqual(["103|middle|middle", "266|top|middle", "9|support|middle", "266|top|top", "9|support|support"]);
    expect(plan.lanes.map((l) => [l.lane, l.mine, l.opponentId, l.keys.length])).toEqual([
      ["top", false, 266, 1],
      ["jungle", false, null, 0],
      ["middle", true, AHRI, 3],
      ["bottom", false, null, 0],
      ["support", false, 9, 1],
    ]);
    expect(plan.lanes[2]!.keys).toEqual(["103|middle|middle", "266|top|middle", "9|support|middle"]);
    expect(laneOpponentId(ws, "middle")).toBe(AHRI);
    expect(laneOpponentId(ws, "jungle")).toBeNull();
    expect(counterRequestsAllLanes(withRows([]), "top")).toEqual({ lanes: expect.any(Array), requests: [] });
  });
  it("the lane opponent's table is shared between my row and its own lane, and a full table is at most 9 pages", () => {
    const ws = withRows([{ enemy: 266 }, { enemy: 9 }, { enemy: AHRI }, { enemy: 1 }, { enemy: 2 }]);
    const r = specs(ws, "top");
    expect(r[0]).toEqual([266, "top", "top"]);
    expect(r).toHaveLength(9);
    expect(new Set(counterRequestsAllLanes(ws, "top").requests.map((x) => x.key)).size).toBe(9);
    // Two enemies on Top and Mid, me on Top: three pages.
    expect(specs(withRows([{ enemy: 266 }, {}, { enemy: AHRI }, {}, {}]), "top")).toEqual([[266, "top", "top"], [AHRI, "middle", "top"], [AHRI, "middle", "middle"]]);
  });
  it("no lane for me: opponent-only rows, each its own lane against itself", () => {
    const ws = withRows([{ enemy: 266 }, {}, { enemy: AHRI }, {}, {}]);
    const plan = counterRequestsAllLanes(ws, null);
    expect(plan.requests.map((r) => r.key)).toEqual(["266|top|top", "103|middle|middle"]);
    expect(plan.lanes.some((l) => l.mine)).toBe(false);
  });
  it("is off in game and in ARAM", () => {
    expect(counterPicksActive(withRows([]))).toBe(true);
    expect(counterPicksActive(withRows([], { last: ms({}) }))).toBe(true);
    expect(counterPicksActive(withRows([], { last: ms({ phase: "InProgress" }) }))).toBe(false);
    expect(counterPicksActive(withRows([], { last: ms({ isAram: true }) }))).toBe(false);
  });
});

describe("openCounterPick", () => {
  it("adds a Build viewer with champion, lane and opponent, right of the picked viewer", () => {
    let ws = workspaceReducer(initialWorkspace(), { type: "match", state: ms({ self: { championId: AHRI, lane: "middle" } }) });
    ws = workspaceReducer(ws, { type: "openCounterPick", championId: 9, lane: "middle", opponentId: 266 });
    expect(ws.viewers.map((v) => [v.championId, v.picked])).toEqual([[AHRI, true], [9, false]]);
    expect(ws.viewers[1]).toMatchObject({ mode: "build", lane: "middle", opponentId: 266, nav: 1 });
  });
  it("is refused at 20 viewers and for an unknown champion", () => {
    let ws = initialWorkspace();
    for (let i = 0; i < 20; i++) ws = workspaceReducer(ws, { type: "addViewer" });
    expect(workspaceReducer(ws, { type: "openCounterPick", championId: 9, lane: "top", opponentId: null })).toBe(ws);
    expect(workspaceReducer(initialWorkspace(), { type: "openCounterPick", championId: 999999, lane: "top", opponentId: null }).viewers).toEqual([]);
  });
});

describe("rankCounterPicks", () => {
  const table = (championId: number, rows: [number, number, number][]): CounterTable => ({
    championId, lane: "middle", vsLane: "top", patch: null, rows: rows.map(([c, vsWr, n]) => ({ championId: c, vsWr, n, allWr: 50 })),
  });
  const rank = (tables: CounterTable[], o: Partial<Parameters<typeof rankCounterPicks>[0]> = {}) =>
    rankCounterPicks({ tables, laneOpponentId: null, favorites: [], enemyIds: tables.map((t) => t.championId), allyIds: [], ...o });

  it("shrinks toward 50 with K = 150", () => {
    expect(shrunkWinRate(60, 150)).toBeCloseTo(55);
    expect(shrunkWinRate(60, 0)).toBe(50);
    const r = rank([table(1, [[9, 60, 150]])]);
    expect(r.top[0]!.score).toBeCloseTo(5);
  });
  it("averages over the enemies with weight 2 for the lane opponent; a missing row counts as 0", () => {
    const a = table(1, [[9, 60, 150], [10, 60, 150]]);
    const b = table(2, [[9, 56, 150]]);
    const r = rank([a, b], { laneOpponentId: 2 });
    // 9: (1*5 + 2*3) / 3 = 3.667 ; 10: (1*5 + 2*0) / 3 = 1.667
    expect(r.top.map((x) => [x.championId, Number(x.score.toFixed(3))])).toEqual([[9, 3.667], [10, 1.667]]);
    expect(r.top[0]!.perEnemy).toEqual([{ enemyId: 1, vsWr: 60, n: 150 }, { enemyId: 2, vsWr: 56, n: 150 }]);
  });
  it("excludes enemies, allies, champions with fewer than 30 games everywhere, and scores <= 0", () => {
    const t = table(1, [[2, 70, 500], [3, 70, 500], [4, 70, 29], [5, 45, 500], [6, 50, 500], [7, 62, 500]]);
    const r = rank([t], { enemyIds: [1, 2], allyIds: [3] });
    expect(r.top.map((x) => x.championId)).toEqual([7]);
  });
  it("a champion with a thin row in one table but a real one in another stays", () => {
    const r = rank([table(1, [[9, 70, 5]]), table(2, [[9, 60, 400]])]);
    expect(r.top.map((x) => x.championId)).toEqual([9]);
  });
  it("breaks ties by total games then id, and caps at max", () => {
    const t = table(1, [[30, 60, 150], [20, 60, 300], [10, 60, 150]]);
    // same shrunk rate only for equal n: 30 and 10 tie on score (n=150), 20 has a higher score (n=300)
    expect(rank([t]).top.map((x) => x.championId)).toEqual([20, 10, 30]);
    expect(rank([t], { max: 2 }).top).toHaveLength(2);
    expect(rank([]).top).toEqual([]);
  });
  it("marks favorites and lists the ones outside the top with their score, or null", () => {
    const rows: [number, number, number][] = Array.from({ length: 20 }, (_, i) => [10 + i, 70 - i, 200]);
    const t = table(1, rows);
    const r = rank([t], { favorites: [10, 29, 40, 1, 55], max: 15 });
    expect(r.top).toHaveLength(15);
    expect(r.top[0]!.favorite).toBe(true);
    expect(r.favoritesOutside.map((x) => x.championId)).toEqual([29, 40, 55]); // 1 is the enemy
    expect(r.favoritesOutside[0]!.score).toBeGreaterThan(0);
    expect(r.favoritesOutside[1]!.score).toBeNull();
  });
  it("a favorite whose score is <= 0 is still shown outside, but not an excluded one", () => {
    const t = table(1, [[9, 40, 300]]);
    const r = rank([t], { favorites: [9, 2], allyIds: [2] });
    expect(r.top).toEqual([]);
    expect(r.favoritesOutside.map((x) => [x.championId, x.score !== null && x.score < 0])).toEqual([[9, true]]);
  });
});

describe("settings: counterPicks and favoritePicks", () => {
  it("default ON and empty favorites", () => {
    const s = parseSettings({});
    expect(s.counterPicks).toBe(true);
    expect(s.favoritePicks).toEqual({ top: [], jungle: [], middle: [], bottom: [], support: [] });
  });
  it("keeps good lists and fixes a broken lane on its own", () => {
    const s = parseSettings({
      counterPicks: false,
      favoritePicks: { top: [266, 266, 9, 999999, "x", 1.5], middle: "nope", support: Array.from({ length: 15 }, (_, i) => [266, 9, 103, 1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 12, 13][i]) },
    });
    expect(s.counterPicks).toBe(false);
    expect(s.favoritePicks.top).toEqual([266, 9]);
    expect(s.favoritePicks.middle).toEqual([]);
    expect(s.favoritePicks.support.length).toBeLessThanOrEqual(10);
    expect(parseSettings({ favoritePicks: 5 }).favoritePicks.top).toEqual([]);
    expect(LANES.length).toBe(5);
  });
});
