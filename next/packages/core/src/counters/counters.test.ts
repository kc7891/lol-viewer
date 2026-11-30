import { describe, expect, it } from "vitest";
import { LANES, type CounterTable, type Lane, type MatchState } from "@lol-viewer/protocol";
import { initialWorkspace, workspaceReducer, type Workspace } from "../workspace.ts";
import { classifyPaused, type PausedInfo } from "../runes/intercept.ts";
import { parseSettings } from "../settings.ts";
import { counterKey, counterPicksActive, counterRequests, laneOpponentId, predictedLane, rankCounterPicks, shrunkWinRate } from "./rank.ts";
import { COUNTER_LIMITS, parseEnemyPage } from "./parse.ts";
import { enemyObjs, enemyStateHtml, type EnemyPageOpts } from "./test-helpers.ts";
import { enemyPageUrl, normalizeEnemyPageUrl, parseEnemyPageUrl } from "./url.ts";

const AHRI = 103;
const base: EnemyPageOpts = {
  championId: AHRI,
  lane: "middle",
  rows: {
    top: [{ id: 9, wr: 36.45, n: 107 }, { id: 266, wr: 49, n: 900 }],
    middle: [{ id: 266, wr: 45, n: 300 }],
  },
};
const expectAhri = { championId: AHRI, lane: "middle" } as const;
const mutateState = (f: (state: Record<string, unknown>, objs: unknown[]) => void): EnemyPageOpts => ({
  ...base,
  mutate: (objs) => f(objs.find((o) => typeof o === "object" && o !== null && "enemy_h" in o) as Record<string, unknown>, objs),
});

describe("enemyPageUrl / parseEnemyPageUrl", () => {
  it("builds the fixed shape and reads it back", () => {
    const u = enemyPageUrl("ahri", "middle");
    expect(u).toBe("https://lolalytics.com/lol/ahri/build/?lane=middle");
    expect(parseEnemyPageUrl(u)).toEqual({ slug: "ahri", championId: AHRI, lane: "middle" });
    expect(normalizeEnemyPageUrl("https://www.lolalytics.com/lol/ahri/build?utm_x=1&lane=middle#h")).toBe(u);
  });
  it("rejects other hosts, paths, unknown slugs and lanes", () => {
    for (const u of [
      "http://lolalytics.com/lol/ahri/build/?lane=middle",
      "https://evil.example/lol/ahri/build/?lane=middle",
      "https://lolalytics.com/lol/ahri/counters/?lane=middle&vslane=top",
      "https://lolalytics.com/lol/ahri/vs/zed/build/?lane=middle",
      "https://lolalytics.com/lol/nobody/build/?lane=middle",
      "https://lolalytics.com/lol/ahri/build/?lane=mid",
      "https://lolalytics.com/lol/ahri/build/",
      "nope",
    ]) expect(parseEnemyPageUrl(u), u).toBeNull();
  });
});

describe("parseEnemyPage", () => {
  it("reads every lane from a document (references and inline numbers), and turns wr into the champion's own win rate", () => {
    for (const inlineNumbers of [false, true]) {
      const r = parseEnemyPage(enemyStateHtml({ ...base, inlineNumbers }), expectAhri);
      expect(r).toEqual({
        ok: true,
        table: {
          ...expectAhri,
          patch: "16.23",
          rows: {
            top: [{ championId: 9, vsWr: 63.55, n: 107 }, { championId: 266, vsWr: 51, n: 900 }],
            jungle: [],
            middle: [{ championId: 266, vsWr: 55, n: 300 }],
            bottom: [],
            support: [],
          },
        },
      });
    }
  });
  it("fails when the header does not match the request", () => {
    for (const e of [{ ...expectAhri, championId: 266 }, { ...expectAhri, lane: "top" as const }]) {
      expect(parseEnemyPage(enemyStateHtml(base), e)).toEqual({ ok: false, reason: "header-mismatch" });
    }
  });
  it("fails without a header, with two headers, without the table or with two", () => {
    const noHeader = enemyStateHtml({ ...base, mutate: (o) => { const i = o.findIndex((x) => typeof x === "object" && x !== null && "counters" in x); delete (o[i] as Record<string, unknown>).counters; } });
    expect(parseEnemyPage(noHeader, expectAhri)).toEqual({ ok: false, reason: "bad-shape" });
    const twoHeaders = enemyStateHtml({ ...base, mutate: (o) => { o.push({ cid: "0", lane: "0", counters: "0" }); } });
    expect(parseEnemyPage(twoHeaders, expectAhri)).toEqual({ ok: false, reason: "bad-shape" });
    expect(parseEnemyPage(enemyStateHtml(mutateState((s) => void delete s.enemy)), expectAhri)).toEqual({ ok: false, reason: "bad-shape" });
    const twoTables = enemyStateHtml(mutateState((s, o) => void o.push({ ...s })));
    expect(parseEnemyPage(twoTables, expectAhri)).toEqual({ ok: false, reason: "bad-shape" });
  });
  it("checks the columns (enemy_h): id and wr first, five of them", () => {
    const colsOf = (s: Record<string, unknown>, o: unknown[]) => o[Number.parseInt(s.enemy_h as string, 36)] as string[];
    const swapped = enemyStateHtml(mutateState((s, o) => void colsOf(s, o).reverse()));
    expect(parseEnemyPage(swapped, expectAhri)).toEqual({ ok: false, reason: "bad-shape" });
    const short = enemyStateHtml(mutateState((s, o) => void colsOf(s, o).pop()));
    expect(parseEnemyPage(short, expectAhri)).toEqual({ ok: false, reason: "bad-shape" });
    const missing = enemyStateHtml(mutateState((s) => void delete s.enemy_h));
    expect(parseEnemyPage(missing, expectAhri)).toEqual({ ok: false, reason: "bad-shape" });
  });
  it("checks the lane keys: exactly the five lanes, each a list", () => {
    const laneMap = (s: Record<string, unknown>, o: unknown[]) => o[Number.parseInt(s.enemy as string, 36)] as Record<string, unknown>;
    expect(parseEnemyPage(enemyStateHtml(mutateState((s, o) => void delete laneMap(s, o).support)), expectAhri)).toEqual({ ok: false, reason: "bad-shape" });
    expect(parseEnemyPage(enemyStateHtml(mutateState((s, o) => void (laneMap(s, o).mid = laneMap(s, o).top))), expectAhri)).toEqual({ ok: false, reason: "bad-shape" });
    expect(parseEnemyPage(enemyStateHtml(mutateState((s, o) => void (laneMap(s, o).top = "zzzz"))), expectAhri)).toEqual({ ok: false, reason: "bad-shape" });
  });
  it("a lane with more rows than the limit is refused", () => {
    const many = Array.from({ length: COUNTER_LIMITS.rowsPerLane + 1 }, (_, i) => ({ id: 9, wr: 40, n: i }));
    expect(parseEnemyPage(enemyStateHtml({ ...base, rows: { top: many } }), expectAhri)).toEqual({ ok: false, reason: "bad-shape" });
  });
  it("broken input: no script, bad JSON, wrong shape, too large", () => {
    expect(parseEnemyPage("<html></html>", expectAhri)).toEqual({ ok: false, reason: "no-script" });
    expect(parseEnemyPage('<script type="qwik/json">{oops</script>', expectAhri)).toEqual({ ok: false, reason: "bad-json" });
    expect(parseEnemyPage('<script type="qwik/json">{"objs": 5}</script>', expectAhri)).toEqual({ ok: false, reason: "bad-shape" });
    expect(parseEnemyPage('<script type="qwik/json">[1]</script>', expectAhri)).toEqual({ ok: false, reason: "bad-shape" });
    expect(parseEnemyPage("x".repeat(COUNTER_LIMITS.documentChars + 1), expectAhri)).toEqual({ ok: false, reason: "too-large" });
    const tooMany = JSON.stringify({ objs: new Array(COUNTER_LIMITS.objs + 1).fill(0) });
    expect(parseEnemyPage(`<script type="qwik/json">${tooMany}</script>`, expectAhri)).toEqual({ ok: false, reason: "bad-shape" });
  });
  it("references that loop or point out of range are not followed", () => {
    const row = (o: unknown[]) => { o.push(["zzzz", "1", "1", "1", "1", "1"]); return (o.length - 1).toString(36); };
    const r = parseEnemyPage(enemyStateHtml(mutateState((s, o) => { const lane = o[Number.parseInt((o[Number.parseInt(s.enemy as string, 36)] as Record<string, string>).top!, 36)] as string[]; lane.push(row(o)); })), expectAhri);
    expect(r.ok && r.table.rows.top).toHaveLength(2); // the row with an id out of range is dropped, the rest read
    const self = enemyStateHtml(mutateState((_s, o) => void o.push([(o.length).toString(36)])));
    expect(parseEnemyPage(self, expectAhri).ok).toBe(true);
  });
  it("drops invalid rows one by one and keeps the first of a duplicate", () => {
    const r = parseEnemyPage(
      enemyStateHtml({
        ...base,
        rows: {
          top: [
            { id: 9, wr: 40, n: 100 },
            { id: 9, wr: 30, n: 100 }, // duplicate
            { id: 999999, wr: 40, n: 100 }, // not a champion
            { id: 10, wr: 101, n: 100 }, // win rate out of range
            { id: 11, wr: 40, n: -1 },
            { id: 12, wr: 40, n: 1.5 },
            { id: 13, wr: Number.NaN, n: 10 },
            { id: 14, wr: 45, n: 0 },
          ],
        },
      }),
      expectAhri,
    );
    expect(r.ok && r.table.rows.top.map((x) => [x.championId, x.vsWr])).toEqual([[9, 60], [14, 55]]);
  });
  it("drops rows of the wrong length", () => {
    const r = parseEnemyPage(enemyStateHtml(mutateState((s, o) => { const lane = o[Number.parseInt((o[Number.parseInt(s.enemy as string, 36)] as Record<string, string>).top!, 36)] as string[]; o.push(["0", "0"]); lane.push((o.length - 1).toString(36)); })), expectAhri);
    expect(r.ok && r.table.rows.top).toHaveLength(2);
  });
  it("an empty table is a success", () => {
    expect(parseEnemyPage(enemyStateHtml({ ...base, rows: {} }), expectAhri)).toMatchObject({ ok: true, table: { rows: { top: [], support: [] } } });
  });
  it("ignores an unexpected patch value", () => {
    const r = parseEnemyPage(enemyStateHtml({ ...base, patch: "<script>" }), expectAhri);
    expect(r.ok && r.table.patch).toBeNull();
  });
  it("enemyObjs writes the enemy state with a 5-column header and 6-number rows", () => {
    const objs = enemyObjs(base);
    expect(objs.some((o) => typeof o === "object" && o !== null && "enemy" in o && "enemy_h" in o)).toBe(true);
    expect(objs.some((o) => Array.isArray(o) && o.length === 6)).toBe(true);
  });
});

describe("classifyPaused: counters scope", () => {
  const MAIN = "MAIN";
  const html = [{ name: "Content-Type", value: "text/html; charset=utf-8" }];
  const url = enemyPageUrl("ahri", "middle");
  const doc = (o: Partial<PausedInfo> = {}): PausedInfo => ({ url, resourceType: "Document", frameId: MAIN, status: 200, headers: html, ...o });
  it("reads only the main frame's enemy build-page document (as counters, never as a build)", () => {
    expect(classifyPaused(doc(), MAIN, "counters")).toEqual({ action: "read", kind: "counters", pageUrl: url, maxChars: 4_000_000 });
    for (const p of [
      doc({ frameId: "CHILD" }),
      doc({ resourceType: "XHR" }),
      doc({ url: "https://lolalytics.com/lol/ahri/build/" }),
      doc({ url: "https://lolalytics.com/lol/ahri/vs/zed/build/?lane=middle" }),
      doc({ url: "https://lolalytics.com/lol/ahri/build/q-data.json?lane=middle" }),
      doc({ url: "https://lolalytics.com/lol/ahri/counters/?lane=middle&vslane=top" }),
      doc({ url: "https://ads.example/lol/ahri/build/?lane=middle" }),
      doc({ status: 302 }),
      doc({ errorReason: "Failed" }),
      doc({ headers: [{ name: "content-type", value: "application/json" }] }),
    ]) expect(classifyPaused(p, MAIN, "counters"), JSON.stringify(p)).toEqual({ action: "continue" });
  });
  it("records a main-frame enemy page that is not 200", () => {
    expect(classifyPaused(doc({ status: 503 }), MAIN, "counters")).toEqual({ action: "status", kind: "counters", pageUrl: url, http: 503 });
  });
  it("the build scope (a viewer) still reads the same page as a rune build and never as counters", () => {
    expect(classifyPaused(doc(), MAIN)).toMatchObject({ action: "read", kind: "document" });
    expect(classifyPaused(doc(), MAIN, "build")).toMatchObject({ action: "read", kind: "document" });
    expect(classifyPaused(doc({ status: 503 }), MAIN, "build")).toMatchObject({ action: "status", kind: "document" });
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

describe("counterRequests / laneOpponentId / counterPicksActive", () => {
  it("one request per enemy in the table, with the lane of its row; no lane of mine in the key", () => {
    const ws = withRows([{ enemy: 266 }, {}, { enemy: AHRI }, {}, { enemy: 9 }]);
    expect(counterRequests(ws)).toEqual([
      { enemyId: 266, enemyLane: "top", key: counterKey(266, "top") },
      { enemyId: AHRI, enemyLane: "middle", key: "103|middle" },
      { enemyId: 9, enemyLane: "support", key: "9|support" },
    ]);
    expect(laneOpponentId(ws, "middle")).toBe(AHRI);
    expect(laneOpponentId(ws, "jungle")).toBeNull();
    expect(counterRequests(withRows([]))).toEqual([]);
  });
  it("an enemy that moves to another row is a new key", () => {
    expect(counterRequests(withRows([{ enemy: 9 }]))[0]!.key).not.toBe(counterRequests(withRows([{}, { enemy: 9 }]))[0]!.key);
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

describe("rankCounterPicks (one row of one lane)", () => {
  type Spec = Partial<Record<Lane, [number, number, number][]>>;
  /** `[champion, its win rate against the enemy, games]` per lane: vsWr is already 100 - wr. */
  const table = (championId: number, lanes: Spec): CounterTable => {
    const rows = { top: [], jungle: [], middle: [], bottom: [], support: [] } as CounterTable["rows"];
    for (const l of LANES) rows[l] = (lanes[l] ?? []).map(([c, vsWr, n]) => ({ championId: c, vsWr, n }));
    return { championId, lane: "middle", patch: null, rows };
  };
  const rank = (tables: CounterTable[], o: Partial<Parameters<typeof rankCounterPicks>[0]> = {}) =>
    rankCounterPicks({ lane: "top", tables, laneOpponentId: null, favorites: [], enemyIds: tables.map((t) => t.championId), allyIds: [], ...o });

  it("shrinks toward 50 with K = 150", () => {
    expect(shrunkWinRate(60, 150)).toBeCloseTo(55);
    expect(shrunkWinRate(60, 0)).toBe(50);
    expect(rank([table(1, { top: [[9, 60, 150]] })]).top[0]!.score).toBeCloseTo(5);
  });
  it("uses only the rows of the lane asked for", () => {
    const t = table(1, { top: [[9, 60, 150]], jungle: [[10, 60, 150]] });
    expect(rank([t], { lane: "top" }).top.map((x) => x.championId)).toEqual([9]);
    expect(rank([t], { lane: "jungle" }).top.map((x) => x.championId)).toEqual([10]);
    expect(rank([t], { lane: "support" }).top).toEqual([]);
  });
  it("averages over the enemies with weight 2 for the lane opponent; a missing row counts as 0", () => {
    const a = table(1, { top: [[9, 60, 150], [10, 60, 150]] });
    const b = table(2, { top: [[9, 56, 150]] });
    const r = rank([a, b], { laneOpponentId: 2 });
    // 9: (1*5 + 2*3) / 3 = 3.667 ; 10: (1*5 + 2*0) / 3 = 1.667
    expect(r.top.map((x) => [x.championId, Number(x.score.toFixed(3))])).toEqual([[9, 3.667], [10, 1.667]]);
    expect(r.top[0]!.perEnemy).toEqual([{ enemyId: 1, vsWr: 60, n: 150 }, { enemyId: 2, vsWr: 56, n: 150 }]);
  });
  it("without a lane opponent every enemy weighs 1", () => {
    const a = table(1, { top: [[9, 60, 150]] });
    const b = table(2, { top: [[9, 56, 150]] });
    expect(rank([a, b]).top[0]!.score).toBeCloseTo(4);
  });
  it("excludes enemies, allies, champions with fewer than 30 games everywhere, and scores <= 0", () => {
    const t = table(1, { top: [[2, 70, 500], [3, 70, 500], [4, 70, 29], [5, 45, 500], [6, 50, 500], [7, 62, 500]] });
    const r = rank([t], { enemyIds: [1, 2], allyIds: [3] });
    expect(r.top.map((x) => x.championId)).toEqual([7]);
  });
  it("a champion with a thin row in one table but a real one in another stays", () => {
    const r = rank([table(1, { top: [[9, 70, 5]] }), table(2, { top: [[9, 60, 400]] })]);
    expect(r.top.map((x) => x.championId)).toEqual([9]);
  });
  it("breaks ties by total games then id, and caps at max", () => {
    const t = table(1, { top: [[30, 60, 150], [20, 60, 300], [10, 60, 150]] });
    expect(rank([t]).top.map((x) => x.championId)).toEqual([20, 10, 30]);
    expect(rank([t], { max: 2 }).top).toHaveLength(2);
    expect(rank([]).top).toEqual([]);
  });
  it("marks favorites and lists the ones outside the top with their score, or null", () => {
    const rows: [number, number, number][] = Array.from({ length: 20 }, (_, i) => [10 + i, 70 - i, 200]);
    const r = rank([table(1, { top: rows })], { favorites: [10, 29, 40, 1, 55], max: 15 });
    expect(r.top).toHaveLength(15);
    expect(r.top[0]!.favorite).toBe(true);
    expect(r.favoritesOutside.map((x) => x.championId)).toEqual([29, 40, 55]); // 1 is the enemy
    expect(r.favoritesOutside[0]!.score).toBeGreaterThan(0);
    expect(r.favoritesOutside[1]!.score).toBeNull();
  });
  it("a favorite whose score is <= 0 is still shown outside, but not an excluded one", () => {
    const r = rank([table(1, { top: [[9, 40, 300]] })], { favorites: [9, 2], allyIds: [2] });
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
