/** Counter picks: which lane I play, which enemies to ask about, and the ranking of the counter champions (M-047). Pure. */
import { IN_GAME_PHASES, LANES, type CounterTable, type Lane } from "@lol-viewer/protocol";
import { getChampion } from "../champions.ts";
import { MAX_ENEMY_PICKS, type Workspace } from "../workspace.ts";

/** The cache / dedupe key of one counters table (renderer and main use the same). */
export const counterKey = (championId: number, lane: Lane, vsLane: Lane): string => `${championId}|${lane}|${vsLane}`;

export const FAVORITES_MAX = 10;
export const COUNTER_TOP_MAX = 15;
/** A row with fewer games than this is never offered (unless it is the only thing a favorite has: see rankCounterPicks). */
export const COUNTER_MIN_GAMES = 30;
/** Games that pull a win rate toward 50%. */
export const COUNTER_SHRINK_K = 150;
export const COUNTER_LANE_WEIGHT = 2;

/** The lane I am predicted to play: the manual choice, my LCU position, my row in the table, my leftmost picked viewer; else null. */
export function predictedLane(ws: Workspace, override: Lane | null): Lane | null {
  if (override) return override;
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

/** One page to ask for: the enemy `enemyId` playing `enemyLane`, with the win rates of its counters in lane `vsLane`. */
export type CounterRequestSpec = { enemyId: number; enemyLane: Lane; vsLane: Lane; key: string };

/** One lane's row in the section: that lane's enemy, and the pages its list is computed from. */
export type CounterLanePlan = {
  lane: Lane;
  /** My predicted lane: the list uses every enemy (the lane opponent counts double). */
  mine: boolean;
  /** The enemy in this lane's row, or null (nobody yet: nothing to fetch). */
  opponentId: number | null;
  /** The keys of the tables this row's list is computed from (opponent first). Empty when there is no opponent. */
  keys: string[];
};
export type CounterPlan = { lanes: CounterLanePlan[]; requests: CounterRequestSpec[] };

/**
 * What to fetch for the all-lanes section (design 10.1), at most 9 pages. My lane: every enemy in the table against my lane
 * (the lane opponent first). Every other lane L: only that lane's enemy, `lane=L&vslane=L`. A lane with no enemy yet is skipped.
 * Order: my lane's opponent, my lane's other enemies, the other lanes' opponents in LANES order; no key twice.
 * `myLane` null: five opponent-only rows.
 */
export function counterRequestsAllLanes(ws: Workspace, myLane: Lane | null): CounterPlan {
  const requests: CounterRequestSpec[] = [];
  const add = (enemyId: number, enemyLane: Lane, vsLane: Lane): string => {
    const key = counterKey(enemyId, enemyLane, vsLane);
    if (!requests.some((r) => r.key === key)) requests.push({ enemyId, enemyLane, vsLane, key });
    return key;
  };
  const opponent = (lane: Lane): number | null => {
    const id = ws.rows[LANES.indexOf(lane)]?.enemy ?? null;
    return id != null && getChampion(id) ? id : null;
  };
  const mineKeys: string[] = [];
  if (myLane) {
    const opp = opponent(myLane);
    if (opp != null) mineKeys.push(add(opp, myLane, myLane));
    const seen = new Set<number>(opp != null ? [opp] : []);
    ws.rows.forEach((r, i) => {
      const id = r.enemy;
      if (id == null || seen.has(id) || seen.size >= MAX_ENEMY_PICKS || !getChampion(id)) return;
      seen.add(id);
      mineKeys.push(add(id, LANES[i]!, myLane));
    });
  }
  const lanes = LANES.map((lane): CounterLanePlan => {
    const opponentId = opponent(lane);
    if (lane === myLane) return { lane, mine: true, opponentId, keys: mineKeys };
    return { lane, mine: false, opponentId, keys: opponentId != null ? [add(opponentId, lane, lane)] : [] };
  });
  return { lanes, requests };
}

/** The enemy in my lane's row (the lane opponent), or null. */
export const laneOpponentId = (ws: Workspace, myLane: Lane): number | null => ws.rows[LANES.indexOf(myLane)]?.enemy ?? null;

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

export function rankCounterPicks(input: {
  /** The tables that could be read (one per enemy). */
  tables: readonly CounterTable[];
  /** The enemy in my lane (weight 2), or null. */
  laneOpponentId: number | null;
  /** Favorites of my lane, in the user's order. */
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
    for (const r of t.rows) {
      if (excluded.has(r.championId)) continue;
      const a = acc.get(r.championId) ?? { sum: 0, games: 0, maxN: 0, per: [] };
      a.sum += weight(t) * (shrunkWinRate(r.vsWr, r.n) - 50);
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
  const ranked = [...acc.entries()]
    .filter(([, a]) => a.maxN >= COUNTER_MIN_GAMES)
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
