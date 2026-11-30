import { useEffect, useRef, useState } from "react";
import { FAVORITES_PER_LANE_MAX, getChampion, type FavoritePicks, type Workspace } from "@lol-viewer/core";
import { LANES, type Lane } from "@lol-viewer/protocol";
import { useBridge } from "../bridge/context.tsx";
import { useCounterPicks, type CounterPicksModel } from "../state/counters.ts";
import { useSettings } from "../state/settings.tsx";
import type { ToastKind } from "../state/toasts.tsx";
import { IconRefresh, IconStar, IconWarn } from "../ui/icons.tsx";
import { LANE_LABEL } from "../ui/labels.ts";
import { ChampionIcon } from "./ChampionIcon.tsx";

const SKELETONS = 15;
const fmtScore = (score: number | null): string => (score === null ? "—" : `${score >= 0 ? "+" : "−"}${Math.abs(score).toFixed(1)}`);

export type CounterPicksViewProps = {
  model: CounterPicksModel;
  /** The lane choice is "Auto" (no manual override). */
  auto: boolean;
  onLane: (lane: Lane | null) => void;
  onOpen: (championId: number) => void;
  onToggleFavorite: (championId: number) => void;
  /** No favorite picks registered for this lane yet: show how to add one. */
  noFavorites?: boolean;
};

/** The sidebar's Counter picks (M-047, design 3.7): the best counters to the enemies in the table, for the lane I am predicted to play. */
export function CounterPicksView({ model, auto, onLane, onOpen, onToggleFavorite, noFavorites = false }: CounterPicksViewProps) {
  const { lane, enemies, ranking, loading, allFailed, anyOk } = model;
  const name = (id: number) => getChampion(id)?.name ?? "?";

  const tip = (c: { championId: number; score: number | null; perEnemy: { enemyId: number; vsWr: number; n: number }[]; favorite: boolean }) =>
    [
      `${name(c.championId)} — ${c.score === null ? "no data" : `${fmtScore(c.score)} pt`}${c.favorite ? " ★" : ""}`,
      ...c.perEnemy.map((p) => `vs ${name(p.enemyId)} ${p.vsWr.toFixed(1)}% (${p.n})`),
      c.favorite ? "Right-click: remove from your picks" : "Right-click: add to your picks",
    ].join("\n");

  const icon = (c: (typeof ranking.top)[number] | (typeof ranking.favoritesOutside)[number]) => (
    <button
      key={c.championId}
      type="button"
      className="cp-icon"
      data-cp-id={c.championId}
      data-fav={c.favorite || undefined}
      title={tip(c)}
      aria-label={`${name(c.championId)}${c.favorite ? ", your pick" : ""}: open Build viewer`}
      onClick={() => onOpen(c.championId)}
      onContextMenu={(e) => {
        e.preventDefault();
        onToggleFavorite(c.championId);
      }}
      onKeyDown={(e) => {
        if (e.key === "f" || e.key === "F") onToggleFavorite(c.championId);
      }}
    >
      <ChampionIcon id={c.championId} size={36} />
      {c.favorite && (
        <span className="cp-star" aria-hidden>
          <IconStar size={9} />
        </span>
      )}
      <span className="cp-score">{fmtScore(c.score)}</span>
    </button>
  );

  const showSkeleton = lane !== null && loading && ranking.top.length === 0 && !anyOk;
  return (
    <section className="side-section counter-picks" aria-label="Counter picks" data-loading={loading || undefined}>
      <header className="section-head">
        <h2 title={"Champions that win most against the enemies, for your lane (LoLalytics).\nThe number is the average win-rate edge in % points; your lane opponent counts double."}>
          Counter picks
          {loading && <span className="cp-spinner" role="status" aria-label="Loading counters" />}
        </h2>
        <div className="head-actions">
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
          <button type="button" className="icon-btn" aria-label="Refresh counter picks" title="Fetch the counters again" disabled={lane === null || loading} onClick={model.refresh}>
            <IconRefresh size={14} />
          </button>
        </div>
      </header>

      {lane === null ? (
        <p className="hint">Pick a lane to see counters.</p>
      ) : (
        <>
          <div className="cp-vs" aria-label="Enemies">
            <span className="cp-vs-label">vs</span>
            {enemies.map((e) => (
              <span
                key={e.id}
                className="cp-enemy"
                data-status={e.status}
                title={e.status === "failed" ? `Could not load counters for ${name(e.id)}` : e.status === "loading" ? `Loading counters for ${name(e.id)}` : name(e.id)}
              >
                <ChampionIcon id={e.id} size={22} />
                {e.status === "failed" && (
                  <span className="cp-warn" aria-label={`Could not load counters for ${name(e.id)}`}>
                    <IconWarn size={10} />
                  </span>
                )}
              </span>
            ))}
          </div>
          {allFailed ? (
            <p className="hint cp-error" role="alert">
              Could not load LoLalytics counters.
            </p>
          ) : showSkeleton ? (
            <div className="cp-grid" aria-hidden>
              {Array.from({ length: SKELETONS }, (_, i) => (
                <span key={i} className="cp-skeleton" />
              ))}
            </div>
          ) : ranking.top.length > 0 ? (
            <div className="cp-grid" data-testid="cp-grid">
              {ranking.top.map(icon)}
            </div>
          ) : anyOk ? (
            <p className="hint">No counters found for these enemies.</p>
          ) : null}
          {noFavorites && ranking.top.length > 0 && <p className="hint cp-fav-hint">Right-click a champion to mark it as your pick.</p>}
          {ranking.favoritesOutside.length > 0 && (
            <div className="cp-yours">
              <span className="cp-yours-label">Your picks</span>
              <div className="cp-yours-list">{ranking.favoritesOutside.map(icon)}</div>
            </div>
          )}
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
  /** Open a Build viewer for `championId` in lane `lane` against `opponentId` (the enemy in my lane's row). */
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

  const toggleFavorite = (id: number) => {
    const lane = model.lane;
    if (!lane) return;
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
      onOpen={(id) => model.lane && onOpen(id, model.lane, model.laneOpponentId)}
      onToggleFavorite={toggleFavorite}
      noFavorites={model.lane !== null && settings.favoritePicks[model.lane].length === 0}
    />
  );
}

const toggled = (f: FavoritePicks, lane: Lane, list: number[]): FavoritePicks => ({ ...f, [lane]: list });
