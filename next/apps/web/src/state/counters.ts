import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { counterAutoRefresh, counterKey, counterPicksActive, counterRequests, laneOpponentId, nextCounterPeriod, predictedLane, rankCounterPicks, type CounterRanking, type Workspace } from "@lol-viewer/core";
import { CounterResultSchema, LANES, type CounterPeriod, type CounterResult, type CounterTable, type CountersApi, type Lane } from "@lol-viewer/protocol";

/** How long the renderer trusts a table it holds (main keeps 12 hours too, M-051). */
const RESULT_TTL_MS = 12 * 60 * 60_000;
const KEEP = 60;

export type EnemyState = "loading" | "failed" | "ok";
/** One enemy whose build page is asked for (their icon in their lane's row shows how it went). */
export type CounterEnemy = {
  enemyId: number;
  /** The enemy's lane (the table row they are in). */
  lane: Lane;
  state: EnemyState;
  /** Fetch this enemy's page again. */
  refresh: () => void;
};
/** One lane's row: the champions that do best against the enemies in that lane. */
export type CounterLaneRow = {
  lane: Lane;
  /** The enemy in this lane's row of the table (their icon at the left of the row), or null. */
  opponentId: number | null;
  /** How loading the opponent's page went (null: no opponent). Shown on their icon. */
  opponent: CounterEnemy | null;
  /** This is my predicted lane: the row is emphasized (YOU). */
  mine: boolean;
  /** Up to 15 counters, best first, and this lane's favorites that are not among them. */
  ranking: CounterRanking;
};

export type CounterPicksModel = {
  /** My lane (the prediction): only the emphasis. null: not known, no row is emphasized. */
  lane: Lane | null;
  /** The enemies in the table (TOP to SUP), with how loading them went. */
  enemies: CounterEnemy[];
  /** The data period asked for. Every match starts on "patch" and automatic. */
  period: CounterPeriod;
  /** Choose a period by hand: from then on, for the rest of the match, it is never switched automatically. */
  setPeriod: (period: CounterPeriod) => void;
  /** The period is "7d" because the tables of this patch have few games (not chosen by hand): the note is shown. */
  autoSwitched: boolean;
  /** Always the five lanes, TOP to SUP. */
  rows: CounterLaneRow[];
  /** At least one enemy's page is being fetched. */
  loading: boolean;
  /** Nothing is readable yet and something is being fetched: rows show skeletons. */
  pending: boolean;
  /** There are enemies, none is being fetched and every one failed. */
  allFailed: boolean;
  /** Fetch every enemy's page again. */
  refresh: () => void;
};

type Held = { at: number; result: CounterResult };
/** A table past its time whose refresh failed is asked for again after this long. */
const STALE_RETRY_MS = 5 * 60_000;

/**
 * The Counter picks data (M-048, design 3.4 and 11): for the enemies in the table it asks main for one table per enemy (all
 * lanes; only the ones this hook does not hold yet), keeps the results per key (enemy + the enemy's lane, so my own lane never
 * asks again), and ranks each lane's row over every enemy's table. null when the section does not apply (no desktop bridge,
 * setting off, in game, ARAM, no enemy in the table). After champ select it asks only for tables it never held (M-050).
 */
export function useCounterPicks(
  ws: Workspace,
  enabled: boolean,
  favorites: Record<Lane, number[]>,
  api: CountersApi | undefined,
): CounterPicksModel | null {
  const [held, setHeld] = useState<Map<string, Held>>(() => new Map());
  const [loading, setLoading] = useState<ReadonlySet<string>>(() => new Set());
  const [period, setPeriodState] = useState<CounterPeriod>("patch");
  const [manual, setManual] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  // A new match (the client's match number changed) starts again on Patch, automatic. seenEnemies is not used for this: it
  // stays empty in blind pick, and is reset and refilled in one step.
  const matchSeq = ws.last?.matchSeq ?? null;
  const seenMatch = useRef(matchSeq);
  useEffect(() => {
    if (seenMatch.current !== null && matchSeq !== null && matchSeq !== seenMatch.current) {
      setPeriodState("patch");
      setManual(false);
    }
    seenMatch.current = matchSeq;
  }, [matchSeq]);

  const applicable = !!api && enabled && counterPicksActive(ws);
  const autoRefresh = applicable && counterAutoRefresh(ws);
  const lane = applicable ? predictedLane(ws) : null;
  const requests = useMemo(() => (applicable ? counterRequests(ws, period) : []), [applicable, ws.rows, period]); // eslint-disable-line react-hooks/exhaustive-deps
  const keySig = requests.map((r) => r.key).join(",");

  const fetchKeys = useCallback(
    (keys: { enemyId: number; enemyLane: Lane; period: CounterPeriod; key: string }[], force: boolean) => {
      if (!api || keys.length === 0) return;
      // Tell main the setting is on BEFORE asking (IPC keeps the order): App's own effect runs after this child's, so right
      // after the switch is turned on the requests would otherwise reach main first and be answered "disabled".
      api.setEnabled(true);
      setLoading((s) => new Set([...s, ...keys.map((k) => k.key)]));
      for (const k of keys) {
        void api
          .get({ championId: k.enemyId, lane: k.enemyLane, period: k.period, ...(force ? { force: true } : {}) })
          .then(
            (raw): CounterResult => {
              const r = CounterResultSchema.safeParse(raw);
              return r.success ? r.data : { ok: false, reason: "bad-shape" };
            },
            (): CounterResult => ({ ok: false, reason: "timeout" }),
          )
          .then((result) => {
            if (!alive.current) return;
            setHeld((m) => {
              const old = m.get(k.key);
              const next = new Map(m);
              if (!result.ok && old?.result.ok) {
                // A failure never replaces a table: a good one stays as it is; one past its time stays shown and is asked for
                // again in STALE_RETRY_MS (not at once, or a site that is down would be asked every second).
                if (Date.now() - old.at <= RESULT_TTL_MS) return m;
                next.set(k.key, { at: Date.now() - RESULT_TTL_MS + STALE_RETRY_MS, result: old.result });
                return next;
              }
              next.set(k.key, { at: Date.now(), result });
              while (next.size > KEEP) next.delete(next.keys().next().value!);
              return next;
            });
            setLoading((s) => {
              const next = new Set(s);
              next.delete(k.key);
              return next;
            });
          });
      }
    },
    [api],
  );

  // A table is good for RESULT_TTL_MS: in champ select, wake up when the first one we use runs out, so it is asked for again
  // (it stays shown). After champ select nothing is asked for again on its own (M-050).
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!autoRefresh) return;
    let first = Infinity;
    for (const r of requests) {
      const h = held.get(r.key);
      if (h?.result.ok) first = Math.min(first, h.at + RESULT_TTL_MS);
    }
    if (!Number.isFinite(first)) return;
    const t = setTimeout(() => setTick((n) => n + 1), Math.max(0, first - Date.now()) + 1000);
    return () => clearTimeout(t);
  }, [requests, held, autoRefresh]);

  // Ask for what is missing; in champ select also what is expired or failed. Whenever the set of tables wanted changes, or a table runs out.
  useEffect(() => {
    if (requests.length === 0) return;
    const now = Date.now();
    const missing = requests.filter((r) => {
      const h = held.get(r.key);
      if (!h) return true;
      if (!autoRefresh) return false; // after champ select: what is held stays (M-050)
      return !h.result.ok || now - h.at > RESULT_TTL_MS;
    });
    fetchKeys(missing, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keySig, fetchKeys, tick, autoRefresh]);

  // Automatic: a thin table of this patch switches to 7d once. The Patch rows stay until the 7d pages arrive.
  const patchTables = useMemo(
    () =>
      requests.flatMap((r) => {
        const h = held.get(r.key);
        return r.period === "patch" && h?.result.ok && Date.now() - h.at <= RESULT_TTL_MS ? [h.result.table] : [];
      }),
    [requests, held],
  );
  useEffect(() => {
    const next = nextCounterPeriod({ current: period, manual, tables: patchTables });
    if (next !== period) setPeriodState(next);
  }, [period, manual, patchTables]);
  const setPeriod = useCallback((p: CounterPeriod) => {
    setManual(true);
    setPeriodState(p);
  }, []);

  const refreshKeys = useCallback(
    (keys: readonly string[] | null) => {
      fetchKeys(requests.filter((r) => !keys || keys.includes(r.key)), true);
    },
    [requests, fetchKeys],
  );

  return useMemo(() => {
    const hasEnemy = ws.rows.some((r) => r.enemy != null);
    if (!applicable || !hasEnemy) return null;
    const self = ws.last?.self?.championId ?? ws.lastSelf?.championId ?? null;
    const enemyIds = ws.rows.flatMap((r) => (r.enemy != null ? [r.enemy] : []));
    const allyIds = ws.rows.flatMap((r) => (r.ally != null && r.ally !== self ? [r.ally] : []));
    const state = (key: string): { state: EnemyState; table?: CounterTable } => {
      const h = held.get(key);
      // A table past its time is still shown (as ok) while it is asked for again; only a real failure is "failed".
      if (h?.result.ok) return { state: "ok", table: h.result.table };
      return { state: loading.has(key) || !h ? "loading" : "failed" };
    };
    const states = requests.map((r) => {
      const s = state(r.key);
      if (s.state !== "loading") return { r, ...s };
      // While this period's page is coming, the rows keep the other period's table of that enemy (no flicker to empty).
      const o = state(counterKey(r.enemyId, r.enemyLane, r.period === "patch" ? "7d" : "patch"));
      return { r, state: s.state, table: o.table };
    });
    const enemies = states.map(({ r, state: st }): CounterEnemy => ({ enemyId: r.enemyId, lane: r.enemyLane, state: st, refresh: () => refreshKeys([r.key]) }));
    const tables = states.flatMap((x) => (x.table ? [x.table] : []));
    const rows = LANES.map((l): CounterLaneRow => {
      const opponentId = laneOpponentId(ws, l);
      return {
        lane: l,
        opponentId,
        opponent: enemies.find((e) => e.enemyId === opponentId) ?? null,
        mine: l === lane,
        ranking: rankCounterPicks({ lane: l, tables, laneOpponentId: opponentId, favorites: favorites[l], enemyIds, allyIds }),
      };
    });
    const isLoading = states.some((x) => loading.has(x.r.key));
    const pending = tables.length === 0 && states.some((x) => x.state === "loading");
    return {
      lane,
      enemies,
      period,
      setPeriod,
      autoSwitched: period === "7d" && !manual,
      rows,
      loading: isLoading,
      pending,
      allFailed: enemies.length > 0 && !isLoading && enemies.every((e) => e.state === "failed"),
      refresh: () => refreshKeys(null),
    };
  }, [applicable, requests, held, loading, lane, favorites, ws, refreshKeys, period, setPeriod, manual]);
}

export { counterKey };
