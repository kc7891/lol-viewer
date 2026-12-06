import { describe, expect, it } from "vitest";
import { LANES, type CounterTable, type Lane, type MatchState } from "@lol-viewer/protocol";
import { initialWorkspace, workspaceReducer, type Workspace } from "../workspace.ts";
import { classifyPaused, type PausedInfo } from "../runes/intercept.ts";
import { parseSettings } from "../settings.ts";
import { COUNTER_THIN_GAMES, COUNTER_MIN_GAMES, COUNTER_MIN_LANE_SCORE, counterEdge, counterAutoRefresh, counterKey, counterPicksActive, counterRequests, isThinTable, nextCounterPeriod, laneBaseline, laneOpponentId, predictedLane, rankCounterPicks, shrunkWinRate } from "./rank.ts";
import { CHAMPIONS } from "../champions.ts";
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
    expect(parseEnemyPageUrl(u)).toEqual({ slug: "ahri", championId: AHRI, lane: "middle", period: "patch" });
    expect(normalizeEnemyPageUrl("https://www.lolalytics.com/lol/ahri/build?utm_x=1&lane=middle#h")).toBe(u);
  });
  it("adds &patch=7 only for the last 7 days, and accepts no other patch parameter", () => {
    const u = enemyPageUrl("ahri", "middle", "7d");
    expect(u).toBe("https://lolalytics.com/lol/ahri/build/?lane=middle&patch=7");
    expect(enemyPageUrl("ahri", "middle", "patch")).toBe("https://lolalytics.com/lol/ahri/build/?lane=middle");
    expect(parseEnemyPageUrl(u)).toEqual({ slug: "ahri", championId: AHRI, lane: "middle", period: "7d" });
    expect(normalizeEnemyPageUrl("https://www.lolalytics.com/lol/ahri/build/?patch=7&lane=middle&utm=1")).toBe(u);
    for (const bad of ["patch=8", "patch=16.23", "patch=30", "patch=", "patch=7&patch=7", "patch=7&patch=30"]) {
      expect(parseEnemyPageUrl(`https://lolalytics.com/lol/ahri/build/?lane=middle&${bad}`), bad).toBeNull();
    }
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
  it("checks the columns (enemy_h): rows must follow them, and the list must be there", () => {
    const colsOf = (s: Record<string, unknown>, o: unknown[]) => o[Number.parseInt(s.enemy_h as string, 36)] as string[];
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
  it("self.lane, then my row, then the leftmost picked viewer, else null", () => {
    const ws = withRows([{}, {}, { ally: AHRI }], { lastSelf: { championId: AHRI, lane: "support" } });
    expect(predictedLane(ws)).toBe("support");
    expect(predictedLane({ ...ws, lastSelf: { championId: AHRI, lane: null } })).toBe("middle");
    const viewers = [
      { id: 2, championId: 1, opponentId: null, lane: "bottom", mode: "build", picked: true, hidden: false, nav: 1 },
      { id: 1, championId: 2, opponentId: null, lane: "top", mode: "build", picked: true, hidden: false, nav: 1 },
    ] as Workspace["viewers"];
    expect(predictedLane({ ...ws, rows: withRows([]).rows, lastSelf: null, viewers })).toBe("bottom");
    expect(predictedLane(withRows([]))).toBeNull();
  });
  it("prefers the live self of the last state over lastSelf", () => {
    const ws = withRows([], { lastSelf: { championId: AHRI, lane: "top" }, last: ms({ self: { championId: AHRI, lane: "jungle" } }) });
    expect(predictedLane(ws)).toBe("jungle");
  });
});

describe("counterRequests / laneOpponentId / counterPicksActive", () => {
  it("one request per enemy in the table, with the lane of its row; no lane of mine in the key", () => {
    const ws = withRows([{ enemy: 266 }, {}, { enemy: AHRI }, {}, { enemy: 9 }]);
    expect(counterRequests(ws)).toEqual([
      { enemyId: 266, enemyLane: "top", period: "patch", key: counterKey(266, "top") },
      { enemyId: AHRI, enemyLane: "middle", period: "patch", key: "103|middle|patch" },
      { enemyId: 9, enemyLane: "support", period: "patch", key: "9|support|patch" },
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
  // Real champions that play the lane (lane suitability >= 1): candidates must play the row's lane.
  const TOP = CHAMPIONS.filter((c) => c.lanes.top >= COUNTER_MIN_LANE_SCORE).map((c) => c.id);
  const JG = CHAMPIONS.filter((c) => c.lanes.jungle >= COUNTER_MIN_LANE_SCORE && c.lanes.top === 0).map((c) => c.id);
  const OFF_TOP = CHAMPIONS.find((c) => c.lanes.top === 0)!.id;
  const [A, B, C, D, E, F, G] = TOP as [number, number, number, number, number, number, number];
  type Spec = Partial<Record<Lane, [number, number, number][]>>;
  /**
   * `[champion, its win rate against the enemy, games]` per lane (vsWr is already 100 - wr). Each lane with rows also gets a
   * huge 50% row of the enemy itself (never offered), so the lane's baseline is 50 and the scores read like `vsWr - 50`.
   */
  const table = (championId: number, lanes: Spec, filler = true): CounterTable => {
    const rows = { top: [], jungle: [], middle: [], bottom: [], support: [] } as CounterTable["rows"];
    for (const l of LANES) {
      const list = (lanes[l] ?? []).map(([c, vsWr, n]) => ({ championId: c, vsWr, n }));
      rows[l] = filler && list.length ? [...list, { championId, vsWr: 50, n: 1e9 }] : list;
    }
    return { championId, lane: "middle", patch: null, rows };
  };
  const rank = (tables: CounterTable[], o: Partial<Parameters<typeof rankCounterPicks>[0]> = {}) =>
    rankCounterPicks({ lane: "top", tables, laneOpponentId: null, favorites: [], enemyIds: tables.map((t) => t.championId), allyIds: [], ...o });
  const score = (x: { score: number | null }) => Number(x.score!.toFixed(3));

  it("measures against the lane's games-weighted average, pulled toward 0 with K = 150", () => {
    expect(laneBaseline([{ vsWr: 40, n: 300 }, { vsWr: 46, n: 100 }])).toBeCloseTo(41.5);
    expect(laneBaseline([])).toBeNull();
    expect(counterEdge(60, 150, 50)).toBeCloseTo(5);
    expect(counterEdge(60, 0, 50)).toBe(0);
    expect(shrunkWinRate(60, 150)).toBeCloseTo(55);
    expect(rank([table(1, { top: [[A, 60, 150]] })]).top[0]!.score).toBeCloseTo(5);
  });
  it("a strong enemy (everyone below 50%) still has counters: the ones that do best against it", () => {
    // Real data had Ekko at 54%: "wins more than 50%" left one champion. Baseline (300*40 + 300*44 + 300*48) / 900 = 44.
    const t = table(1, { top: [[A, 40, 300], [B, 44, 300], [C, 48, 300]] }, false);
    const r = rank([t]);
    expect(r.top.map((x) => x.championId)).toEqual([C]);
    expect(r.top[0]!.score).toBeCloseTo((4 * 300) / 450);
  });
  it("leaves out champions that do not play the row's lane (off-meta), but still lists them as favorites", () => {
    const t = table(1, { top: [[OFF_TOP, 70, 5000], [A, 55, 5000]] });
    expect(rank([t]).top.map((x) => x.championId)).toEqual([A]);
    expect(rank([t], { favorites: [OFF_TOP] }).favoritesOutside.map((x) => x.championId)).toEqual([OFF_TOP]);
  });
  it("uses only the rows of the lane asked for", () => {
    const t = table(1, { top: [[A, 60, 150]], jungle: [[JG[0]!, 60, 150]] });
    expect(rank([t], { lane: "top" }).top.map((x) => x.championId)).toEqual([A]);
    expect(rank([t], { lane: "jungle" }).top.map((x) => x.championId)).toEqual([JG[0]]);
    expect(rank([t], { lane: "support" }).top).toEqual([]);
  });
  it("averages over the enemies with weight 2 for the lane opponent; a missing row counts as 0", () => {
    const a = table(1, { top: [[A, 60, 150], [B, 60, 150]] });
    const b = table(2, { top: [[A, 56, 150]] });
    const r = rank([a, b], { laneOpponentId: 2 });
    // A: (1*5 + 2*3) / 3 = 3.667 ; B: (1*5 + 2*0) / 3 = 1.667
    expect(r.top.map((x) => [x.championId, score(x)])).toEqual([[A, 3.667], [B, 1.667]]);
    expect(r.top[0]!.perEnemy).toEqual([{ enemyId: 1, vsWr: 60, n: 150 }, { enemyId: 2, vsWr: 56, n: 150 }]);
  });
  it("without a lane opponent every enemy weighs 1", () => {
    expect(rank([table(1, { top: [[A, 60, 150]] }), table(2, { top: [[A, 56, 150]] })]).top[0]!.score).toBeCloseTo(4);
  });
  it("excludes enemies, allies, champions with fewer than 100 games everywhere, and scores <= 0", () => {
    const t = table(1, { top: [[A, 70, 500], [B, 70, 500], [C, 70, COUNTER_MIN_GAMES - 1], [D, 45, 500], [E, 50, 500], [F, 62, 500]] });
    const r = rank([t], { enemyIds: [1, A], allyIds: [B] });
    expect(r.top.map((x) => x.championId)).toEqual([F]);
  });
  it("a champion with a thin row in one table but a real one in another stays", () => {
    expect(rank([table(1, { top: [[A, 70, 5]] }), table(2, { top: [[A, 60, 400]] })]).top.map((x) => x.championId)).toEqual([A]);
  });
  it("breaks ties by total games then id, and caps at max", () => {
    const [lo, mid, hi] = [E, F, G].sort((x, y) => x - y) as [number, number, number];
    const t = table(1, { top: [[hi, 60, 150], [mid, 60, 300], [lo, 60, 150]] });
    expect(rank([t]).top.map((x) => x.championId)).toEqual([mid, lo, hi]);
    expect(rank([t], { max: 2 }).top).toHaveLength(2);
    expect(rank([]).top).toEqual([]);
  });
  it("marks favorites and lists the ones outside the top with their score, or null", () => {
    const ids = TOP.slice(0, 22);
    const rows: [number, number, number][] = ids.slice(0, 20).map((id, i) => [id, 70 - i, 200]);
    const r = rank([table(1, { top: rows })], { favorites: [ids[0]!, ids[19]!, ids[21]!, 1], max: 15 });
    expect(r.top).toHaveLength(15);
    expect(r.top[0]!.favorite).toBe(true);
    expect(r.favoritesOutside.map((x) => x.championId)).toEqual([ids[19], ids[21]]); // 1 is the enemy
    expect(r.favoritesOutside[0]!.score).toBeGreaterThan(0);
    expect(r.favoritesOutside[1]!.score).toBeNull();
  });
  it("a favorite whose score is <= 0 is still shown outside, but not an excluded one", () => {
    const r = rank([table(1, { top: [[A, 40, 300]] })], { favorites: [A, B], allyIds: [B] });
    expect(r.top).toEqual([]);
    expect(r.favoritesOutside.map((x) => [x.championId, x.score !== null && x.score < 0])).toEqual([[A, true]]);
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

describe("parseEnemyPage columns (the real page has 6: id, wr, d1, d2, pr, n — checked 2026-11-30)", () => {
  const top = [{ championId: 9, vsWr: 63.55, n: 107 }, { championId: 266, vsWr: 51, n: 900 }];
  it("finds id, wr and n by name, in any order and with extra columns", () => {
    for (const columns of [["id", "wr", "d1", "d2", "pr", "n"], ["n", "pr", "wr", "id"], ["id", "wr", "n", "d1", "d2", "pr", "new"]]) {
      const r = parseEnemyPage(enemyStateHtml({ ...base, columns }), expectAhri);
      expect(r.ok, columns.join(",")).toBe(true);
      if (r.ok) expect(r.table.rows.top).toEqual(top);
    }
  });
  it("refuses a table without id, wr or n, or with a repeated column", () => {
    for (const columns of [["id", "wr", "d1", "d2", "pr"], ["id", "d1", "n"], ["wr", "n"], ["id", "wr", "n", "n"]]) {
      expect(parseEnemyPage(enemyStateHtml({ ...base, columns }), expectAhri), columns.join(",")).toEqual({ ok: false, reason: "bad-shape" });
    }
  });
});

describe("period (design 12)", () => {
  it("the key and the requests carry the period", () => {
    expect(counterKey(AHRI, "middle", "7d")).toBe("103|middle|7d");
    expect(counterKey(AHRI, "middle")).not.toBe(counterKey(AHRI, "middle", "7d"));
    const ws = withRows([{ enemy: 266 }]);
    expect(counterRequests(ws, "7d")).toEqual([{ enemyId: 266, enemyLane: "top", period: "7d", key: "266|top|7d" }]);
  });
  it("the header patch must be 7 for the last 7 days, and not 7 for this patch", () => {
    const seven = { ...base, patch: "7" };
    expect(parseEnemyPage(enemyStateHtml(seven), { ...expectAhri, period: "7d" })).toMatchObject({ ok: true, table: { patch: "7" } });
    expect(parseEnemyPage(enemyStateHtml(seven), expectAhri)).toEqual({ ok: false, reason: "header-mismatch" });
    expect(parseEnemyPage(enemyStateHtml(seven), { ...expectAhri, period: "patch" })).toEqual({ ok: false, reason: "header-mismatch" });
    expect(parseEnemyPage(enemyStateHtml(base), { ...expectAhri, period: "7d" })).toEqual({ ok: false, reason: "header-mismatch" });
    expect(parseEnemyPage(enemyStateHtml(base), { ...expectAhri, period: "patch" })).toMatchObject({ ok: true });
  });
  it("classifyPaused reads the 7-day page as counters too", () => {
    const url = enemyPageUrl("ahri", "middle", "7d");
    const p: PausedInfo = { url, resourceType: "Document", frameId: "M", status: 200, headers: [{ name: "Content-Type", value: "text/html" }] };
    expect(classifyPaused(p, "M", "counters")).toMatchObject({ action: "read", kind: "counters", pageUrl: url });
  });
  it("isThinTable: all lanes together under 20,000 games", () => {
    const table = (n: number): CounterTable => ({ championId: AHRI, lane: "middle", patch: null, rows: { top: [{ championId: 266, vsWr: 50, n }], jungle: [], middle: [{ championId: 9, vsWr: 50, n }], bottom: [], support: [] } });
    expect(COUNTER_THIN_GAMES).toBe(20_000);
    expect(isThinTable(table(9_999))).toBe(true);
    expect(isThinTable(table(10_000))).toBe(false);
  });
  it("nextCounterPeriod: a thin Patch table switches to 7d once, and a manual choice is never overridden", () => {
    const table = (n: number): CounterTable => ({ championId: AHRI, lane: "middle", patch: null, rows: { top: [{ championId: 266, vsWr: 50, n }], jungle: [], middle: [], bottom: [], support: [] } });
    const thin = [table(100), table(60_000)];
    const full = [table(60_000)];
    expect(nextCounterPeriod({ current: "patch", manual: false, tables: thin })).toBe("7d");
    expect(nextCounterPeriod({ current: "patch", manual: false, tables: full })).toBe("patch");
    expect(nextCounterPeriod({ current: "patch", manual: false, tables: [] })).toBe("patch");
    expect(nextCounterPeriod({ current: "patch", manual: true, tables: thin })).toBe("patch");
    expect(nextCounterPeriod({ current: "7d", manual: false, tables: thin })).toBe("7d");
    expect(nextCounterPeriod({ current: "7d", manual: true, tables: full })).toBe("7d");
  });
});

describe("counterAutoRefresh (M-050)", () => {
  it("is on in champ select and before any client state, off in every other phase", () => {
    expect(counterAutoRefresh(withRows([]))).toBe(true);
    expect(counterAutoRefresh(withRows([], { last: ms({}) }))).toBe(true);
    for (const phase of ["None", "Lobby", "Matchmaking", "ReadyCheck", "EndOfGame", "InProgress"] as const) {
      expect(counterAutoRefresh(withRows([], { last: ms({ phase }) })), phase).toBe(false);
    }
  });
  it("after the game the finished match's enemies are still asked about but not refreshed on their own; a new match is", () => {
    const at = (state: MatchState, ws: Workspace) => workspaceReducer(ws, { type: "match", state });
    let ws = at(ms({ matchSeq: 1, enemies: [266, AHRI] }), initialWorkspace());
    ws = at(ms({ matchSeq: 1, enemies: [266, AHRI], phase: "InProgress" }), ws);
    ws = at(ms({ matchSeq: 1, enemies: [266, AHRI], phase: "Lobby" }), ws);
    expect(counterRequests(ws).length).toBe(2);
    expect(counterPicksActive(ws)).toBe(true);
    expect(counterAutoRefresh(ws)).toBe(false);
    ws = at(ms({ matchSeq: 2, enemies: [] }), ws);
    expect(counterRequests(ws)).toEqual([]);
    expect(counterAutoRefresh(ws)).toBe(true);
  });
});
