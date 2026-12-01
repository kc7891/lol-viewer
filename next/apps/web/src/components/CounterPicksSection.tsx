import { useEffect, useRef, useState } from "react";
import { FAVORITES_PER_LANE_MAX, getChampion, type FavoritePicks, type Workspace } from "@lol-viewer/core";
import type { CounterPeriod, Lane } from "@lol-viewer/protocol";
import { useBridge } from "../bridge/context.tsx";
import { useCounterPicks, type CounterLaneRow, type CounterPicksModel } from "../state/counters.ts";
import { useSettings } from "../state/settings.tsx";
import type { ToastKind } from "../state/toasts.tsx";
import { IconRefresh, IconStar, IconWarn } from "../ui/icons.tsx";
import { LANE_LABEL, LANE_SHORT } from "../ui/labels.ts";
import { ChampionIcon } from "./ChampionIcon.tsx";

const SKELETONS = 6;
const fmtScore = (score: number | null): string => (score === null ? "—" : `${score >= 0 ? "+" : "−"}${Math.abs(score).toFixed(1)}`);

export type CounterPicksViewProps = {
  model: CounterPicksModel;
  /** Open a Build viewer for `championId` in the row's lane against the row's opponent. */
  onOpen: (championId: number, lane: Lane, opponentId: number | null) => void;
  /** Open the enemy's LoLalytics counters page (a Counter viewer) for the enemy in the row's lane. */
  onOpenEnemy: (enemyId: number, lane: Lane) => void;
  /** Add / remove a favorite pick of the row's lane. */
  onToggleFavorite: (championId: number, lane: Lane) => void;
  /** No favorite picks registered for my lane yet: show how to add one. */
  noFavorites?: boolean;
};

type Ranked = CounterLaneRow["ranking"]["top"][number] | CounterLaneRow["ranking"]["favoritesOutside"][number];
const PERIOD_TIP: Record<CounterPeriod, string> = {
  patch: "Patch: this patch only (LoLalytics default)",
  "7d": "7d: the last 7 days (more games right after a new patch)",
};
const HEAD_TIP = "Each row: the champions that win most against the enemy team, played in that lane (LoLalytics).\nThe number is the win-rate edge in % points. The enemy laner counts double.";

/**
 * One lane's icons in a single line that scrolls sideways. The vertical wheel scrolls it while there is more to see in that
 * direction (then the page scrolls), and the edges fade where there is more content.
 */
function Strip({ children, label }: { children: React.ReactNode; label: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [edge, setEdge] = useState({ left: false, right: false });
  const updateRef = useRef<() => void>(() => {});
  // Listeners and the observer are set up once per strip (not on every parent render).
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => {
      const max = el.scrollWidth - el.clientWidth;
      const left = el.scrollLeft > 1;
      const right = el.scrollLeft < max - 1;
      setEdge((e) => (e.left === left && e.right === right ? e : { left, right }));
    };
    const onWheel = (e: WheelEvent) => {
      const max = el.scrollWidth - el.clientWidth;
      if (max <= 0 || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
      if ((e.deltaY > 0 && el.scrollLeft >= max - 1) || (e.deltaY < 0 && el.scrollLeft <= 0)) return; // at the end: let the page scroll
      e.preventDefault();
      el.scrollLeft += e.deltaY;
    };
    updateRef.current = update;
    update();
    el.addEventListener("scroll", update, { passive: true });
    el.addEventListener("wheel", onWheel, { passive: false });
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    ro?.observe(el);
    return () => {
      el.removeEventListener("scroll", update);
      el.removeEventListener("wheel", onWheel);
      ro?.disconnect();
    };
  }, []);
  // The content changed (other icons, another count): the fades may change.
  const count = Array.isArray(children) ? children.flat().length : 1;
  useEffect(() => updateRef.current(), [count]);
  return (
    <div className="cp-strip-wrap" data-left={edge.left || undefined} data-right={edge.right || undefined}>
      <div className="cp-strip" ref={ref} role="group" aria-label={label} data-testid="cp-strip">
        {children}
      </div>
    </div>
  );
}

/**
 * The enemy laner's icon at the left of a row: click opens their LoLalytics counters page. Dim while their data loads; dim with
 * a warning when it failed (click: fetch only that enemy again).
 */
function EnemyLaner({ r, name, onOpen }: { r: CounterLaneRow; name: string; onOpen: () => void }) {
  const e = r.opponent;
  if (r.opponentId === null || !e) {
    if (r.opponentId === null) {
      return (
        <span className="cp-enemy cp-enemy-none" title={`No enemy ${LANE_LABEL[r.lane]} yet`} aria-label={`No enemy ${LANE_LABEL[r.lane]} yet`}>
          <span aria-hidden>—</span>
        </span>
      );
    }
    return (
      <span className="cp-enemy" title={name}>
        <ChampionIcon id={r.opponentId} size={22} />
      </span>
    );
  }
  if (e.state === "failed") {
    return (
      <button type="button" className="cp-enemy cp-enemy-btn" data-status="failed" data-enemy={e.enemyId} title={`Could not load counters for ${name}. Click to retry.`} aria-label={`Could not load counters for ${name}. Click to retry.`} onClick={e.refresh}>
        <ChampionIcon id={e.enemyId} size={22} />
        <span className="cp-warn" aria-hidden>
          <IconWarn size={10} />
        </span>
      </button>
    );
  }
  return (
    <button
      type="button"
      className="cp-enemy cp-enemy-btn"
      data-status={e.state === "loading" ? "loading" : undefined}
      data-enemy={e.enemyId}
      title={`${name}: open counters`}
      aria-label={`Open ${name} counters (${LANE_LABEL[r.lane]})`}
      onClick={onOpen}
    >
      <ChampionIcon id={e.enemyId} size={22} />
      {e.state === "loading" && <span className="cp-mini-spin" aria-hidden />}
    </button>
  );
}

/** The sidebar's Counter picks (M-048, design 11.4): one row per lane, the best counters to the enemies in that lane. */
export function CounterPicksView({ model, onOpen, onOpenEnemy, onToggleFavorite, noFavorites = false }: CounterPicksViewProps) {
  const { rows, loading, pending, allFailed, period, setPeriod, autoSwitched } = model;
  const name = (id: number) => getChampion(id)?.name ?? "?";

  const tip = (c: Ranked, r: CounterLaneRow) => {
    return [
      `${name(c.championId)} — ${c.score === null ? "no data" : `${fmtScore(c.score)} pt (${LANE_LABEL[r.lane]})`}${c.favorite ? " ★" : ""}`,
      ...c.perEnemy.map((p) => `vs ${name(p.enemyId)} ${p.vsWr.toFixed(1)}% (${p.n})`),
      c.favorite ? `Right-click: remove from your ${LANE_LABEL[r.lane]} picks` : `Right-click: add to your ${LANE_LABEL[r.lane]} picks`,
    ].join("\n");
  };

  const icon = (c: Ranked, r: CounterLaneRow) => (
    <button
      key={c.championId}
      type="button"
      className="cp-icon"
      data-cp-id={c.championId}
      data-fav={c.favorite || undefined}
      title={tip(c, r)}
      aria-label={`${name(c.championId)}${c.favorite ? ", your pick" : ""}: open Build viewer in ${LANE_LABEL[r.lane]}${r.opponentId !== null ? ` against ${name(r.opponentId)}` : ""}`}
      onClick={() => onOpen(c.championId, r.lane, r.opponentId)}
      onContextMenu={(e) => {
        e.preventDefault();
        onToggleFavorite(c.championId, r.lane);
      }}
      onKeyDown={(e) => {
        if (e.key === "f" || e.key === "F") onToggleFavorite(c.championId, r.lane);
      }}
    >
      <ChampionIcon id={c.championId} size={30} />
      {c.favorite && (
        <span className="cp-star" aria-hidden>
          <IconStar size={8} />
        </span>
      )}
      <span className="cp-score">{fmtScore(c.score)}</span>
    </button>
  );

  const rowBody = (r: CounterLaneRow) => {
    if (pending) {
      return (
        <div className="cp-strip-wrap">
          <div className="cp-strip cp-skeletons" aria-hidden>
            {Array.from({ length: SKELETONS }, (_, i) => (
              <span key={i} className="cp-skeleton" />
            ))}
          </div>
        </div>
      );
    }
    const { top, favoritesOutside } = r.ranking;
    if (top.length === 0 && favoritesOutside.length === 0) return <span className="cp-msg">No counters found</span>;
    return (
      <Strip label={`Counters in ${LANE_LABEL[r.lane]}`}>
        {top.map((c) => icon(c, r))}
        {favoritesOutside.length > 0 && <span className="cp-divider" aria-hidden />}
        {favoritesOutside.map((c) => icon(c, r))}
      </Strip>
    );
  };

  return (
    <section className="side-section counter-picks" aria-label="Counter" data-loading={loading || undefined}>
      <header className="section-head">
        <h2 title={HEAD_TIP}>
          Counter
          {loading && <span className="cp-spinner" role="status" aria-label="Loading counters" />}
        </h2>
        <div className="head-actions">
          <div className="cp-period" role="group" aria-label="Counter data period">
            <button type="button" className="cp-period-btn" aria-pressed={period === "patch"} title={PERIOD_TIP.patch} onClick={() => setPeriod("patch")}>
              Patch
            </button>
            <button type="button" className="cp-period-btn" aria-pressed={period === "7d"} title={PERIOD_TIP["7d"]} onClick={() => setPeriod("7d")}>
              7d
            </button>
          </div>
          <button type="button" className="icon-btn" aria-label="Refresh counter picks" title="Fetch the counters again" disabled={loading} onClick={model.refresh}>
            <IconRefresh size={14} />
          </button>
        </div>
      </header>

      {autoSwitched && !allFailed && (
        <p className="hint cp-thin" data-testid="cp-thin">
          New patch, few games: showing 7d.
        </p>
      )}

      {allFailed ? (
        <p className="hint cp-error" role="alert">
          Could not load LoLalytics counters.
          <button type="button" className="icon-btn cp-retry" aria-label="Try again" title="Fetch the counters again" onClick={model.refresh}>
            <IconRefresh size={12} />
          </button>
        </p>
      ) : (
        <>
          <div className="cp-rows">
            {rows.map((r) => (
              <div key={r.lane} className="cp-row" data-testid="cp-row" data-lane={r.lane} data-enemy={r.opponentId ?? undefined} data-mine={r.mine || undefined} data-state={pending ? "loading" : "ok"}>
                <span className="cp-lane-label">
                  {LANE_SHORT[r.lane]}
                  {r.mine && <span className="you">YOU</span>}
                </span>
                <EnemyLaner r={r} name={r.opponentId !== null ? name(r.opponentId) : ""} onOpen={() => r.opponentId !== null && onOpenEnemy(r.opponentId, r.lane)} />
                <div className="cp-body">{rowBody(r)}</div>
              </div>
            ))}
          </div>
          {noFavorites && rows.some((r) => r.mine && r.ranking.top.length > 0) && <p className="hint cp-fav-hint">Right-click a champion to mark it as your pick.</p>}
        </>
      )}
    </section>
  );
}

/** Counter picks for the sidebar: wires the data (state/counters.ts), the lane choice and the favorites to the view. */
export function CounterPicksSection({
  ws,
  onOpen,
  onOpenEnemy,
  notify,
}: {
  ws: Workspace;
  /** Open a Build viewer for `championId` in lane `lane` against `opponentId` (the enemy in that lane's row). */
  onOpen: (championId: number, lane: Lane, opponentId: number | null) => void;
  /** Open the enemy's LoLalytics counters page for the enemy in lane `lane`. */
  onOpenEnemy: (enemyId: number, lane: Lane) => void;
  notify: (text: string, kind?: ToastKind) => void;
}) {
  const bridge = useBridge();
  const { settings, update } = useSettings();
  const model = useCounterPicks(ws, settings.counterPicks, settings.favoritePicks, bridge.counters);
  if (!model) return null;

  const toggleFavorite = (id: number, lane: Lane) => {
    const list = settings.favoritePicks[lane];
    const name = getChampion(id)?.name ?? "?";
    if (list.includes(id)) {
      update({ favoritePicks: toggled(settings.favoritePicks, lane, list.filter((x) => x !== id)) });
      notify(`${name} removed from your ${LANE_LABEL[lane]} picks.`);
    } else if (list.length >= FAVORITES_PER_LANE_MAX) {
      notify(`Your ${LANE_LABEL[lane]} picks are full (${FAVORITES_PER_LANE_MAX}). Remove one in Settings.`, "warn");
    } else {
      update({ favoritePicks: toggled(settings.favoritePicks, lane, [...list, id]) });
      notify(`${name} added to your ${LANE_LABEL[lane]} picks.`);
    }
  };
  return (
    <CounterPicksView
      model={model}
      onOpen={onOpen}
      onOpenEnemy={onOpenEnemy}
      onToggleFavorite={toggleFavorite}
      noFavorites={model.lane !== null && settings.favoritePicks[model.lane].length === 0}
    />
  );
}

const toggled = (f: FavoritePicks, lane: Lane, list: number[]): FavoritePicks => ({ ...f, [lane]: list });
