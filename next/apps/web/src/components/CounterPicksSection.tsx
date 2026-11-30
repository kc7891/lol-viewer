import { useEffect, useRef, useState } from "react";
import { FAVORITES_PER_LANE_MAX, getChampion, type FavoritePicks, type Workspace } from "@lol-viewer/core";
import { LANES, type Lane } from "@lol-viewer/protocol";
import { useBridge } from "../bridge/context.tsx";
import { useCounterPicks, type CounterEnemy, type CounterLaneRow, type CounterPicksModel } from "../state/counters.ts";
import { useSettings } from "../state/settings.tsx";
import type { ToastKind } from "../state/toasts.tsx";
import { IconRefresh, IconStar, IconWarn } from "../ui/icons.tsx";
import { LANE_LABEL, LANE_SHORT } from "../ui/labels.ts";
import { ChampionIcon } from "./ChampionIcon.tsx";

const SKELETONS = 6;
const fmtScore = (score: number | null): string => (score === null ? "—" : `${score >= 0 ? "+" : "−"}${Math.abs(score).toFixed(1)}`);

export type CounterPicksViewProps = {
  model: CounterPicksModel;
  /** The lane choice is "Auto" (no manual override). */
  auto: boolean;
  onLane: (lane: Lane | null) => void;
  /** Open a Build viewer for `championId` in the row's lane against the row's opponent. */
  onOpen: (championId: number, lane: Lane, opponentId: number | null) => void;
  /** Add / remove a favorite pick of the row's lane. */
  onToggleFavorite: (championId: number, lane: Lane) => void;
  /** No favorite picks registered for my lane yet: show how to add one. */
  noFavorites?: boolean;
};

type Ranked = CounterLaneRow["ranking"]["top"][number] | CounterLaneRow["ranking"]["favoritesOutside"][number];
const HEAD_TIP = "Each row: the champions that win most against the enemies, played in that lane (LoLalytics).\nThe number is the win-rate edge in % points. The enemy in that lane counts double.";

/**
 * One lane's icons in a single line that scrolls sideways. The vertical wheel scrolls it while there is more to see in that
 * direction (then the page scrolls), and the edges fade where there is more content.
 */
function Strip({ children, label }: { children: React.ReactNode; label: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [edge, setEdge] = useState({ left: false, right: false });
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
  }, [children]);
  return (
    <div className="cp-strip-wrap" data-left={edge.left || undefined} data-right={edge.right || undefined}>
      <div className="cp-strip" ref={ref} role="group" aria-label={label} data-testid="cp-strip">
        {children}
      </div>
    </div>
  );
}

/** One enemy of the `vs` strip: dim while loading, dim with a warning when it failed (click: fetch only that enemy again). */
function EnemyChip({ e, name }: { e: CounterEnemy; name: string }) {
  const body = (
    <>
      <ChampionIcon id={e.enemyId} size={18} />
      {e.state === "failed" && (
        <span className="cp-warn" aria-hidden>
          <IconWarn size={9} />
        </span>
      )}
    </>
  );
  if (e.state === "failed") {
    return (
      <button type="button" className="cp-enemy cp-vs-chip" data-status="failed" data-enemy={e.enemyId} title={`${name} — could not load. Click to try again.`} aria-label={`Could not load ${name}: retry`} onClick={e.refresh}>
        {body}
      </button>
    );
  }
  return (
    <span className="cp-enemy cp-vs-chip" data-status={e.state} data-enemy={e.enemyId} title={e.state === "loading" ? `${name} — loading…` : name}>
      {body}
    </span>
  );
}

/** The sidebar's Counter picks (M-047, design 11.4): one row per lane, the best counters to the enemies in that lane. */
export function CounterPicksView({ model, auto, onLane, onOpen, onToggleFavorite, noFavorites = false }: CounterPicksViewProps) {
  const { lane, enemies, rows, loading, pending, allFailed } = model;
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
    <section className="side-section counter-picks" aria-label="Counter picks" data-loading={loading || undefined}>
      <header className="section-head">
        <h2 title={HEAD_TIP}>
          Counter picks
          {loading && <span className="cp-spinner" role="status" aria-label="Loading counters" />}
        </h2>
        <div className="head-actions">
          {lane === null && (
            <span className="cp-lane-unknown" title="Your lane is not known yet: choose one to mark your row.">
              Lane?
            </span>
          )}
          <select
            className="cp-lane"
            aria-label="Lane for counter picks"
            value={auto ? "auto" : (lane ?? "auto")}
            onChange={(e) => onLane(e.target.value === "auto" ? null : (e.target.value as Lane))}
          >
            <option value="auto">{auto && lane ? `Auto (${LANE_LABEL[lane]})` : "Auto"}</option>
            {LANES.map((l) => (
              <option key={l} value={l}>
                {LANE_LABEL[l]}
              </option>
            ))}
          </select>
          <button type="button" className="icon-btn" aria-label="Refresh counter picks" title="Fetch the counters again" disabled={loading} onClick={model.refresh}>
            <IconRefresh size={14} />
          </button>
        </div>
      </header>

      <div className="cp-vs" data-testid="cp-vs" aria-label="Enemies the counters are for">
        <span className="cp-vs-label">vs</span>
        {enemies.map((e) => (
          <EnemyChip key={`${e.enemyId}|${e.lane}`} e={e} name={name(e.enemyId)} />
        ))}
      </div>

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
                {r.opponentId !== null ? (
                  <span className="cp-enemy" title={`${name(r.opponentId)} — the enemy ${LANE_LABEL[r.lane]} (counts double)`}>
                    <ChampionIcon id={r.opponentId} size={22} />
                  </span>
                ) : (
                  <span className="cp-enemy cp-enemy-none" title={`No enemy ${LANE_LABEL[r.lane]} yet`} aria-label="No enemy in this lane">
                    <span aria-hidden>—</span>
                  </span>
                )}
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
  notify,
}: {
  ws: Workspace;
  /** Open a Build viewer for `championId` in lane `lane` against `opponentId` (the enemy in that lane's row). */
  onOpen: (championId: number, lane: Lane, opponentId: number | null) => void;
  notify: (text: string, kind?: ToastKind) => void;
}) {
  const bridge = useBridge();
  const { settings, update } = useSettings();
  const [override, setOverride] = useState<Lane | null>(null);
  // A new match (the seen enemies are gone) goes back to Auto.
  const seen = useRef(ws.seenEnemies.length);
  useEffect(() => {
    if (seen.current > 0 && ws.seenEnemies.length === 0) setOverride(null);
    seen.current = ws.seenEnemies.length;
  }, [ws.seenEnemies.length]);

  const model = useCounterPicks(ws, settings.counterPicks, settings.favoritePicks, override, bridge.counters);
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
      auto={override === null}
      onLane={setOverride}
      onOpen={onOpen}
      onToggleFavorite={toggleFavorite}
      noFavorites={model.lane !== null && settings.favoritePicks[model.lane].length === 0}
    />
  );
}

const toggled = (f: FavoritePicks, lane: Lane, list: number[]): FavoritePicks => ({ ...f, [lane]: list });
