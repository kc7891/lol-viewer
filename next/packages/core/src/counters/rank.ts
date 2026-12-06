/** Counter picks: which lane I play, which enemies to ask about, and the ranking of the counter champions (M-048). Pure. */
import { IN_GAME_PHASES, LANES, type CounterPeriod, type CounterTable, type Lane } from "@lol-viewer/protocol";
import { getChampion } from "../champions.ts";
import { MAX_ENEMY_PICKS, type Workspace } from "../workspace.ts";

/** The cache / dedupe key of one enemy's table (renderer and main use the same): the enemy, the enemy's lane and the period. My own lane is not part of it. */
export const counterKey = (championId: number, lane: Lane, period: CounterPeriod = "patch"): string => `${championId}|${lane}|${period}`;

/** A table with fewer games than this (all five lanes together) is "thin": right after a new patch (design 12.3). */
export const COUNTER_THIN_GAMES = 20_000;
/** Whether the enemy's table has few games on this period. */
export const isThinTable = (t: CounterTable): boolean => LANES.reduce((s, l) => s + t.rows[l].reduce((a, r) => a + r.n, 0), 0) < COUNTER_THIN_GAMES;

/**
 * The period to ask for (design 12.2a). Each match starts on "patch" and automatic; while automatic, a thin loaded Patch table
 * switches to "7d" (and it stays there). A manual choice (`manual`) is never changed.
 */
export function nextCounterPeriod(input: { current: CounterPeriod; manual: boolean; tables: readonly CounterTable[] }): CounterPeriod {
  if (input.manual || input.current !== "patch") return input.current;
  return input.tables.some(isThinTable) ? "7d" : "patch";
}

export const FAVORITES_MAX = 10;
export const COUNTER_TOP_MAX = 15;
/** A row with fewer games than this is never offered (unless it is the only thing a favorite has: see rankCounterPicks). */
export const COUNTER_MIN_GAMES = 100;
/** Games that pull a win rate toward 50%. */
export const COUNTER_SHRINK_K = 150;
/** A candidate must play the row's lane: lane suitability (0-5, champion_lane.csv) at least this. */
export const COUNTER_MIN_LANE_SCORE = 1;
export const COUNTER_LANE_WEIGHT = 2;

/** The lane I am predicted to play: my LCU position, my row in the table, my leftmost picked viewer; else null. */
export function predictedLane(ws: Workspace): Lane | null {
  const self = ws.last?.self ?? ws.lastSelf;
  if (self?.lane) return self.lane;
  if (self) {
    const row = ws.rows.findIndex((r) => r.ally === self.championId);
    if (row >= 0) return LANES[row]!;
  }
  return ws.viewers.find((v) => v.picked && v.lane)?.lane ?? null;
}

/** Whether the section may show at all: not in game, not ARAM (no lanes). */
export function counterPicksActive(ws: Workspace): boolean {
  const last = ws.last;
  if (!last) return true;
  return !last.isAram && !(IN_GAME_PHASES as readonly string[]).includes(last.phase);
}

/**
 * Whether tables already held are asked for again on their own (past their time, or failed): only in champ select (or before
 * any client state). After champ select (the game is over, a dodge, the next queue) the rows are a past match's: what is held
 * stays shown and only tables never held are asked for; ⟳ and an enemy's retry still ask (M-050).
 */
export function counterAutoRefresh(ws: Workspace): boolean {
  return ws.last == null || ws.last.phase === "ChampSelect";
}

export type CounterRequestSpec = { enemyId: number; enemyLane: Lane; period: CounterPeriod; key: string };

/** The enemies in the table (at most 5, row order), each with their row's lane, and the key of the table to ask for. */
export function counterRequests(ws: Workspace, period: CounterPeriod = "patch"): CounterRequestSpec[] {
  const out: CounterRequestSpec[] = [];
  ws.rows.forEach((r, i) => {
    const id = r.enemy;
    if (id == null || out.length >= MAX_ENEMY_PICKS || out.some((o) => o.enemyId === id) || !getChampion(id)) return;
    out.push({ enemyId: id, enemyLane: LANES[i]!, period, key: counterKey(id, LANES[i]!, period) });
  });
  return out;
}

/** The enemy in a lane's row (that lane's opponent), or null. */
export const laneOpponentId = (ws: Workspace, lane: Lane): number | null => ws.rows[LANES.indexOf(lane)]?.enemy ?? null;

export type RankedCounter = {
  championId: number;
  /** Weighted average of (shrunk win rate - 50), in percentage points. null: the champion is in none of the tables. */
  score: number | null;
  favorite: boolean;
  perEnemy: { enemyId: number; vsWr: number; n: number }[];
};
export type CounterRanking = { top: (RankedCounter & { score: number })[]; favoritesOutside: RankedCounter[] };

/** n-shrunk win rate: pulls a small sample toward 50%. */
export const shrunkWinRate = (vsWr: number, n: number): number => (vsWr * n + 50 * COUNTER_SHRINK_K) / (n + COUNTER_SHRINK_K);

/**
 * The win rate an average champion of `lane` has against this enemy: the games-weighted mean of `vsWr` over the lane's rows
 * (null without games). A counter is measured against this, not against 50%: a strong enemy (Ekko at 54%) beats almost
 * everyone, so "wins more than 50%" would leave one or two champions (real data, 2026-11-30).
 */
export function laneBaseline(rows: readonly { vsWr: number; n: number }[]): number | null {
  let games = 0;
  let sum = 0;
  for (const r of rows) {
    games += r.n;
    sum += r.vsWr * r.n;
  }
  return games > 0 ? sum / games : null;
}

/** How much better than the lane's average this champion does against the enemy (% points), pulled toward 0 with K games. */
export const counterEdge = (vsWr: number, n: number, baseline: number): number => ((vsWr - baseline) * n) / (n + COUNTER_SHRINK_K);

export function rankCounterPicks(input: {
  /** The lane of this row: the candidates are the rows of this lane of every table. */
  lane: Lane;
  /** The enemy tables that could be read (one per enemy). */
  tables: readonly CounterTable[];
  /** The enemy in this lane (weight 2), or null. */
  laneOpponentId: number | null;
  /** Favorites of this lane, in the user's order. */
  favorites: readonly number[];
  /** All enemies and all allies in the table: never offered. */
  enemyIds: readonly number[];
  allyIds: readonly number[];
  max?: number;
}): CounterRanking {
  const max = input.max ?? COUNTER_TOP_MAX;
  const excluded = new Set([...input.enemyIds, ...input.allyIds]);
  const favs = new Set(input.favorites);
  const weight = (t: CounterTable) => (t.championId === input.laneOpponentId ? COUNTER_LANE_WEIGHT : 1);
  const total = input.tables.reduce((s, t) => s + weight(t), 0);

  type Acc = { sum: number; games: number; maxN: number; per: RankedCounter["perEnemy"] };
  const acc = new Map<number, Acc>();
  for (const t of input.tables) {
    const baseline = laneBaseline(t.rows[input.lane]);
    if (baseline === null) continue;
    for (const r of t.rows[input.lane]) {
      if (excluded.has(r.championId)) continue;
      const a = acc.get(r.championId) ?? { sum: 0, games: 0, maxN: 0, per: [] };
      a.sum += weight(t) * counterEdge(r.vsWr, r.n, baseline);
      a.games += r.n;
      a.maxN = Math.max(a.maxN, r.n);
      a.per.push({ enemyId: t.championId, vsWr: r.vsWr, n: r.n });
      acc.set(r.championId, a);
    }
  }
  const entry = (id: number, a: Acc | undefined): RankedCounter => ({
    championId: id,
    score: a && total > 0 ? a.sum / total : a ? 0 : null,
    favorite: favs.has(id),
    perEnemy: a?.per ?? [],
  });
  // Off-meta picks (lane suitability 0 in champion_lane.csv, e.g. Orianna top) win small samples and are no advice: left out of
  // the list (a favorite still shows at the end of the row). Real data, 2026-11-30: without this, Ekko mid's Top row was led by
  // Orianna / Katarina / Azir with 35-219 games.
  const playsLane = (id: number) => (getChampion(id)?.lanes[input.lane] ?? 0) >= COUNTER_MIN_LANE_SCORE;
  const ranked = [...acc.entries()]
    .filter(([id, a]) => a.maxN >= COUNTER_MIN_GAMES && playsLane(id))
    .map(([id, a]) => ({ e: entry(id, a), games: a.games }))
    .filter((x) => (x.e.score ?? 0) > 0)
    .sort((a, b) => b.e.score! - a.e.score! || b.games - a.games || a.e.championId - b.e.championId);
  const top = ranked.slice(0, max).map((x) => x.e as RankedCounter & { score: number });
  const inTop = new Set(top.map((t) => t.championId));
  const favoritesOutside = input.favorites
    .filter((id, i, all) => all.indexOf(id) === i && !inTop.has(id) && !excluded.has(id) && !!getChampion(id))
    .map((id) => entry(id, acc.get(id)));
  return { top, favoritesOutside };
}
