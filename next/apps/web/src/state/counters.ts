import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { counterKey, counterPicksActive, counterRequests, laneOpponentId, predictedLane, rankCounterPicks, type CounterRanking, type Workspace } from "@lol-viewer/core";
import { CounterResultSchema, type CounterResult, type CountersApi, type Lane } from "@lol-viewer/protocol";

/** How long the renderer trusts a table it holds (main keeps 30 minutes too). */
const RESULT_TTL_MS = 30 * 60_000;
const KEEP = 60;

export type EnemyStatus = "ok" | "loading" | "failed";
export type CounterEnemy = { id: number; lane: Lane; status: EnemyStatus };

export type CounterPicksModel = {
  /** The lane the lists are for (manual choice or the prediction); null: not known. */
  lane: Lane | null;
  enemies: CounterEnemy[];
  ranking: CounterRanking;
  /** At least one table is being fetched. */
  loading: boolean;
  /** Tables are known for no enemy and none is being fetched. */
  allFailed: boolean;
  /** At least one table could be read. */
  anyOk: boolean;
  laneOpponentId: number | null;
  refresh: () => void;
};

type Held = { at: number; result: CounterResult };

/**
 * The Counter picks data (M-047, design 3.4 and 7): for the enemies in the table and my predicted lane it asks main for one
 * table per enemy (only the ones this hook does not hold yet), keeps the results per key, and ranks them. null when the section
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

  const refresh = useCallback(() => {
    if (lane) fetchKeys(requests, lane, true);
  }, [lane, requests, fetchKeys]);

  return useMemo(() => {
    const hasEnemy = ws.rows.some((r) => r.enemy != null);
    if (!applicable || !hasEnemy) return null;
    const now = Date.now();
    const enemies: CounterEnemy[] = requests.map((r) => {
      const h = held.get(r.key);
      const fresh = h && now - h.at <= RESULT_TTL_MS ? h : undefined;
      const status: EnemyStatus = fresh?.result.ok ? "ok" : loading.has(r.key) || !h ? "loading" : "failed";
      return { id: r.enemyId, lane: r.enemyLane, status };
    });
    const tables = requests.flatMap((r) => {
      const h = held.get(r.key);
      return h?.result.ok && now - h.at <= RESULT_TTL_MS ? [h.result.table] : [];
    });
    const self = ws.last?.self?.championId ?? ws.lastSelf?.championId ?? null;
    const opponent = lane ? laneOpponentId(ws, lane) : null;
    const ranking = rankCounterPicks({
      tables,
      laneOpponentId: opponent,
      favorites: lane ? favorites[lane] : [],
      enemyIds: ws.rows.flatMap((r) => (r.enemy != null ? [r.enemy] : [])),
      allyIds: ws.rows.flatMap((r) => (r.ally != null && r.ally !== self ? [r.ally] : [])),
    });
    const isLoading = requests.some((r) => loading.has(r.key));
    return { lane, enemies, ranking, loading: isLoading, allFailed: lane !== null && tables.length === 0 && !isLoading && requests.length > 0, anyOk: tables.length > 0, laneOpponentId: opponent, refresh };
  }, [applicable, requests, held, loading, lane, favorites, ws, refresh]);
}

export { counterKey };
