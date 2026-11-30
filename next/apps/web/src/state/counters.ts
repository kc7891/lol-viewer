import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { counterKey, counterPicksActive, counterRequests, laneOpponentId, predictedLane, rankCounterPicks, type CounterRanking, type Workspace } from "@lol-viewer/core";
import { CounterResultSchema, LANES, type CounterResult, type CounterTable, type CountersApi, type Lane } from "@lol-viewer/protocol";

/** How long the renderer trusts a table it holds (main keeps 30 minutes too). */
const RESULT_TTL_MS = 30 * 60_000;
const KEEP = 60;

export type EnemyState = "loading" | "failed" | "ok";
/** One enemy whose build page is asked for (the `vs` strip). */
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
  /** This is my predicted lane: the row is emphasized (YOU). */
  mine: boolean;
  /** Up to 15 counters, best first, and this lane's favorites that are not among them. */
  ranking: CounterRanking;
};

export type CounterPicksModel = {
  /** My lane (manual choice or the prediction): only the emphasis. null: not known. */
  lane: Lane | null;
  /** The enemies in the table (TOP to SUP), with how loading them went. */
  enemies: CounterEnemy[];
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

/**
 * The Counter picks data (M-047, design 3.4 and 11): for the enemies in the table it asks main for one table per enemy (all
 * lanes; only the ones this hook does not hold yet), keeps the results per key (enemy + the enemy's lane, so my own lane never
 * asks again), and ranks each lane's row over every enemy's table. null when the section does not apply (no desktop bridge,
 * setting off, in game, ARAM, no enemy in the table).
 */
export function useCounterPicks(
  ws: Workspace,
  enabled: boolean,
  favorites: Record<Lane, number[]>,
  laneOverride: Lane | null,
  api: CountersApi | undefined,
): CounterPicksModel | null {
  const [held, setHeld] = useState<Map<string, Held>>(() => new Map());
  const [loading, setLoading] = useState<ReadonlySet<string>>(() => new Set());
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const applicable = !!api && enabled && counterPicksActive(ws);
  const lane = applicable ? predictedLane(ws, laneOverride) : null;
  const requests = useMemo(() => (applicable ? counterRequests(ws) : []), [applicable, ws.rows]); // eslint-disable-line react-hooks/exhaustive-deps
  const keySig = requests.map((r) => r.key).join(",");

  const fetchKeys = useCallback(
    (keys: { enemyId: number; enemyLane: Lane; key: string }[], force: boolean) => {
      if (!api || keys.length === 0) return;
      setLoading((s) => new Set([...s, ...keys.map((k) => k.key)]));
      for (const k of keys) {
        void api
          .get({ championId: k.enemyId, lane: k.enemyLane, ...(force ? { force: true } : {}) })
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
              // A failure never replaces a table that is still good.
              if (!result.ok && old?.result.ok && Date.now() - old.at <= RESULT_TTL_MS) return m;
              const next = new Map(m);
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

  // Ask for what is missing (or expired, or failed) whenever the set of tables wanted changes.
  useEffect(() => {
    if (requests.length === 0) return;
    const now = Date.now();
    const missing = requests.filter((r) => {
      const h = held.get(r.key);
      return !h || !h.result.ok || now - h.at > RESULT_TTL_MS;
    });
    fetchKeys(missing, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keySig, fetchKeys]);

  const refreshKeys = useCallback(
    (keys: readonly string[] | null) => {
      fetchKeys(requests.filter((r) => !keys || keys.includes(r.key)), true);
    },
    [requests, fetchKeys],
  );

  return useMemo(() => {
    const hasEnemy = ws.rows.some((r) => r.enemy != null);
    if (!applicable || !hasEnemy) return null;
    const now = Date.now();
    const self = ws.last?.self?.championId ?? ws.lastSelf?.championId ?? null;
    const enemyIds = ws.rows.flatMap((r) => (r.enemy != null ? [r.enemy] : []));
    const allyIds = ws.rows.flatMap((r) => (r.ally != null && r.ally !== self ? [r.ally] : []));
    const state = (key: string): { state: EnemyState; table?: CounterTable } => {
      const h = held.get(key);
      const fresh = h?.result.ok && now - h.at <= RESULT_TTL_MS ? h.result.table : undefined;
      return fresh ? { state: "ok", table: fresh } : { state: loading.has(key) || !h ? "loading" : "failed" };
    };
    const states = requests.map((r) => ({ r, ...state(r.key) }));
    const enemies = states.map(({ r, state: st }): CounterEnemy => ({ enemyId: r.enemyId, lane: r.enemyLane, state: st, refresh: () => refreshKeys([r.key]) }));
    const tables = states.flatMap((x) => (x.table ? [x.table] : []));
    const rows = LANES.map((l): CounterLaneRow => {
      const opponentId = laneOpponentId(ws, l);
      return {
        lane: l,
        opponentId,
        mine: l === lane,
        ranking: rankCounterPicks({ lane: l, tables, laneOpponentId: opponentId, favorites: favorites[l], enemyIds, allyIds }),
      };
    });
    const isLoading = states.some((x) => loading.has(x.r.key));
    const pending = tables.length === 0 && states.some((x) => x.state === "loading");
    return {
      lane,
      enemies,
      rows,
      loading: isLoading,
      pending,
      allFailed: enemies.length > 0 && !isLoading && enemies.every((e) => e.state === "failed"),
      refresh: () => refreshKeys(null),
    };
  }, [applicable, requests, held, loading, lane, favorites, ws, refreshKeys]);
}

export { counterKey };
