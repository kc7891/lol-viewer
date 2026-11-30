import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { counterKey, counterPicksActive, counterRequests, predictedLane, rankCounterPicks, type CounterRanking, type Workspace } from "@lol-viewer/core";
import { CounterResultSchema, type CounterResult, type CountersApi, type Lane } from "@lol-viewer/protocol";

/** How long the renderer trusts a table it holds (main keeps 30 minutes too). */
const RESULT_TTL_MS = 30 * 60_000;
const KEEP = 60;

export type RowState = "loading" | "failed" | "ok";
/** One enemy's row: the counters to that enemy only, for my lane. */
export type CounterRow = {
  enemyId: number;
  /** The enemy's lane (the table row they are in). */
  lane: Lane;
  /** The enemy is my lane opponent (their lane is my lane): the row is emphasized. */
  mine: boolean;
  state: RowState;
  /** Up to 15 counters to this enemy, best first, and my lane's favorites that are not among them. */
  ranking: CounterRanking;
  /** Fetch this enemy's table again. */
  refresh: () => void;
};

export type CounterPicksModel = {
  /** The lane the rows are for (manual choice or the prediction); null: not known (no rows). */
  lane: Lane | null;
  /** In the table's order (TOP to SUP). */
  rows: CounterRow[];
  /** At least one table is being fetched. */
  loading: boolean;
  /** There are rows, none is being fetched and every one failed. */
  allFailed: boolean;
  refresh: () => void;
};

type Held = { at: number; result: CounterResult };

/**
 * The Counter picks data (M-047, design 3.4 and 10): for the enemies in the table and my predicted lane it asks main for one
 * table per enemy (only the ones this hook does not hold yet), keeps the results per key, and ranks each enemy's table on its own (one row per enemy). null when the section
 * does not apply (no desktop bridge, setting off, in game, ARAM, no enemy in the table).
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
  const requests = useMemo(() => (applicable && lane ? counterRequests(ws, lane) : []), [applicable, lane, ws.rows]); // eslint-disable-line react-hooks/exhaustive-deps
  const keySig = requests.map((r) => r.key).join(",");

  const fetchKeys = useCallback(
    (keys: { enemyId: number; enemyLane: Lane; key: string }[], myLane: Lane, force: boolean) => {
      if (!api || keys.length === 0) return;
      setLoading((s) => new Set([...s, ...keys.map((k) => k.key)]));
      for (const k of keys) {
        void api
          .get({ championId: k.enemyId, lane: k.enemyLane, vsLane: myLane, ...(force ? { force: true } : {}) })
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
    if (!lane || requests.length === 0) return;
    const now = Date.now();
    const missing = requests.filter((r) => {
      const h = held.get(r.key);
      return !h || !h.result.ok || now - h.at > RESULT_TTL_MS;
    });
    fetchKeys(missing, lane, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keySig, lane, fetchKeys]);

  const refreshKeys = useCallback(
    (keys: readonly string[] | null) => {
      if (lane) fetchKeys(requests.filter((r) => !keys || keys.includes(r.key)), lane, true);
    },
    [lane, requests, fetchKeys],
  );

  return useMemo(() => {
    const hasEnemy = ws.rows.some((r) => r.enemy != null);
    if (!applicable || !hasEnemy) return null;
    const now = Date.now();
    const self = ws.last?.self?.championId ?? ws.lastSelf?.championId ?? null;
    const enemyIds = ws.rows.flatMap((r) => (r.enemy != null ? [r.enemy] : []));
    const allyIds = ws.rows.flatMap((r) => (r.ally != null && r.ally !== self ? [r.ally] : []));
    const rows = requests.map((r): CounterRow => {
      const h = held.get(r.key);
      const fresh = h?.result.ok && now - h.at <= RESULT_TTL_MS ? h.result.table : undefined;
      const state: RowState = fresh ? "ok" : loading.has(r.key) || !h ? "loading" : "failed";
      return {
        enemyId: r.enemyId,
        lane: r.enemyLane,
        mine: r.enemyLane === lane,
        state,
        ranking: rankCounterPicks({ tables: fresh ? [fresh] : [], laneOpponentId: r.enemyId, favorites: lane ? favorites[lane] : [], enemyIds, allyIds }),
        refresh: () => refreshKeys([r.key]),
      };
    });
    const isLoading = requests.some((r) => loading.has(r.key));
    return { lane, rows, loading: isLoading, allFailed: rows.length > 0 && !isLoading && rows.every((r) => r.state === "failed"), refresh: () => refreshKeys(null) };
  }, [applicable, requests, held, loading, lane, favorites, ws, refreshKeys]);
}

export { counterKey };
