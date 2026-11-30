/**
 * Fixtures derived from the real scenario through the real reducers
 * (core.reduce for MatchState, core.workspaceReducer for the Workspace),
 * so stories always show states the app can actually reach.
 */
import {
  CHAMPIONS,
  counterRequests,
  DEFAULT_SETTINGS,
  initialDetectorState,
  initialMatchState,
  initialWorkspace,
  MAX_VIEWERS,
  normalizeLolalyticsUrl,
  rankCounterPicks,
  pageStatusOf,
  unknownChampionStatus,
  readLolalyticsState,
  parseScenario,
  reduce,
  scenarioEvents,
  viewerUrl,
  workspaceReducer,
  type DetectorState,
  type Workspace,
  type WorkspaceAction,
} from "@lol-viewer/core";
import type { Lane, LcuEvent, MatchState, RunesPageStatus, RunesStatus, RuneApplyResult, UpdateStatus, ViewStatus } from "@lol-viewer/protocol";
import { mockCounterTable } from "./bridge/mock.ts";
import type { CounterPicksModel, CounterRow, RowState } from "./state/counters.ts";
import stateHtml from "../../../packages/core/src/runes/fixtures/lolalytics-aatrox-build.state.html?raw";
import scenarioText from "../../../scenarios/ranked-two-matches.jsonl?raw";
import liveText from "../../../scenarios/live-ingame.jsonl?raw";

/** What the app holds at one moment: the League Client's facts and the user's workspace. */
export type Scene = { match: MatchState; ws: Workspace };

const connect: LcuEvent = { type: "connection", status: "connected" };
const events: LcuEvent[] = [connect, ...scenarioEvents(parseScenario(scenarioText))];

/** Feed the first `count` events through the detector, and every changed MatchState through the workspace. */
function replayEvents(list: readonly LcuEvent[], count: number): Scene {
  let d: DetectorState = initialDetectorState();
  let ws = initialWorkspace();
  for (const e of list.slice(0, count)) {
    const next = reduce(d, e);
    if (next.match !== d.match) ws = workspaceReducer(ws, { type: "match", state: next.match });
    d = next;
  }
  return { match: d.match, ws };
}

const replay = (count: number): Scene => replayEvents(events, count);

const indexOf = (pred: (e: LcuEvent) => boolean): number => events.findIndex(pred) + 1;

/** Apply user actions to a scene. */
export function act(scene: Scene, ...actions: WorkspaceAction[]): Scene {
  return { ...scene, ws: actions.reduce(workspaceReducer, scene.ws) };
}

const idle = replay(1);
const complete = replay(indexOf((e) => e.type === "champ-select-session" && (e.session?.theirTeam[4]?.championId ?? 0) > 0));

export const scenes = {
  disconnected: { match: { ...initialMatchState(), connection: "disconnected" } as MatchState, ws: initialWorkspace() } satisfies Scene,
  connecting: { match: { ...initialMatchState(), connection: "connecting" } as MatchState, ws: initialWorkspace() } satisfies Scene,
  idle,
  champSelectStart: replay(indexOf((e) => e.type === "champ-select-session")),
  champSelectPartial: replay(indexOf((e) => e.type === "champ-select-session" && (e.session?.myTeam[2]?.championId ?? 0) > 0)),
  /** All 10 picked: picked viewers for my pick (hover changes included) and every enemy waiting as an enemy pick. */
  champSelectComplete: complete,
  inGame: replay(indexOf((e) => e.type === "gameflow-phase" && e.phase === "InProgress")),
  /** The second match: everything from the first was closed (M-001). */
  secondMatch: replay(events.length),
} satisfies Record<string, Scene>;

export type SceneName = keyof typeof scenes;

const id = (name: string): number => {
  const c = CHAMPIONS.find((x) => x.name === name);
  if (!c) throw new Error(`fixture champion missing: ${name}`);
  return c.id;
};
export const champ = id;

const lastId = (s: Scene) => s.ws.nextId - 1;

/** Three viewers: my pick, a Counter from the enemy list, and the Top matchup. */
export const threeViewers: Scene = act(scenes.champSelectComplete, { type: "openPending", championId: id("Zed") }, { type: "openRow", index: 0 });

/** Same, with the Counter viewer hidden. */
export const withHidden: Scene = act(threeViewers, { type: "toggleHidden", id: lastId(threeViewers) - 1 });

/** Viewers opened by hand before any champion select: one with a champion, one still empty. */
export const manualViewers: Scene = act(
  scenes.idle,
  { type: "addViewer" },
  { type: "setChampion", id: 1, championId: id("Ahri") },
  { type: "setOpponent", id: 1, opponentId: id("Zed") },
  { type: "setLane", id: 1, lane: "middle" },
  { type: "addViewer" },
);

/** An empty viewer, just added. */
export const emptyViewer: Scene = act(scenes.idle, { type: "addViewer" });

/** Viewer limit: MAX_VIEWERS viewers, every one with a champion. */
export const viewerLimit: Scene = act(
  scenes.idle,
  ...Array.from({ length: MAX_VIEWERS }, (_, i): WorkspaceAction[] => [
    { type: "addViewer" },
    { type: "setChampion", id: i + 1, championId: CHAMPIONS[i * 7]!.id },
  ]).flat(),
);

// ── In game with Live Client data (M-025..M-029) ──

const liveEvents: LcuEvent[] = [connect, ...scenarioEvents(parseScenario(liveText))];
const livePlayerIdx = liveEvents.flatMap((e, i) => (e.type === "live-players" && e.players ? [i + 1] : []));
const liveCount = (n: number) => livePlayerIdx[n]!;

const liveMid = replayEvents(liveEvents, liveCount(1));

export const liveScenes = {
  /** In game, nothing from the Live Client yet: the table is the champ-select guess. */
  inGameGuessed: replayEvents(liveEvents, liveEvents.findIndex((e) => e.type === "current-summoner") + 1),
  /** First playerlist (level 1, starting items). */
  liveEarly: replayEvents(liveEvents, liveCount(0)),
  /** Second playerlist (mid game): rows on their real lanes, gold and level differences. */
  liveMid,
  /** After the correction I swapped two enemy rows; the next playerlist leaves the swap alone (M-027). */
  liveSwappedAfter: ((): Scene => {
    const swapped = act(liveMid, { type: "swapRows", side: "enemy", from: 0, to: 4 });
    return { ...swapped, ws: workspaceReducer(swapped.ws, { type: "match", state: liveMid.match }) };
  })(),
} satisfies Record<string, Scene>;

/** The first viewer of a scene (for single-pane component stories). */
export const firstViewer = (s: Scene) => s.ws.viewers[0]!;

// ── Desktop update states (Settings > Version, Top bar dot) ──

const upd = (patch: Partial<UpdateStatus>): UpdateStatus => ({
  state: "idle",
  currentVersion: "0.1.0",
  latestVersion: null,
  percent: null,
  error: null,
  ...patch,
});

export const updateStatuses = {
  unsupported: upd({ state: "unsupported" }),
  idle: upd({}),
  checking: upd({ state: "checking" }),
  notAvailable: upd({ state: "not-available", latestVersion: "0.1.0" }),
  available: upd({ state: "available", latestVersion: "0.2.0" }),
  downloading: upd({ state: "downloading", latestVersion: "0.2.0", percent: 42 }),
  downloaded: upd({ state: "downloaded", latestVersion: "0.2.0", percent: 100 }),
  error: upd({ state: "error", error: "Could not reach the update server." }),
} satisfies Record<string, UpdateStatus>;

// ── Rune import (setting runeImport, M-044) ──

const addViewerOf = (scene: Scene, name: string, lane: "top" | null = "top"): Scene =>
  act(scene, { type: "addViewer" }, { type: "setChampion", id: scene.ws.nextId, championId: id(name) }, ...(lane ? [{ type: "setLane", id: scene.ws.nextId, lane } as const] : []));

/** The viewer that shows `name`'s build page. */
export const viewerOfChampion = (s: Scene, name: string) => {
  const v = s.ws.viewers.find((x) => x.championId === id(name));
  if (!v) throw new Error(`fixture viewer missing: ${name}`);
  return v;
};

export const runesScenes = {
  /** Champ select, my pick is Aatrox (top): the viewer of my pick shows Aatrox's Build page. */
  champSelect: scenes.secondMatch,
  /** Champ select, I picked another champion; an Aatrox viewer was opened by hand. */
  wrongChampion: addViewerOf(scenes.champSelectComplete, "Aatrox"),
  /** In the lobby (spells will be skipped). */
  lobby: addViewerOf(act(replay(indexOf((e) => e.type === "gameflow-phase" && e.phase === "Lobby")), { type: "closeAll" }), "Aatrox"),
  /** In game: nothing is written. */
  inGame: addViewerOf(act(scenes.inGame, { type: "closeAll" }), "Aatrox"),
  /** No League Client. */
  disconnected: addViewerOf(scenes.disconnected, "Aatrox"),
} satisfies Record<string, Scene>;

/** Darius' page whose layout "changed" while I (Aatrox) am in champ select: the Not-detected scene. */
export const runesNotDetected: Scene = addViewerOf(act(scenes.secondMatch, { type: "closeAll" }), "Darius");

/** The Aatrox build page as the viewer opens it. */
export const AATROX_URL = viewerUrl(viewerOfChampion(runesScenes.champSelect, "Aatrox"), DEFAULT_SETTINGS.urls)!;
export const DARIUS_URL = "https://lolalytics.com/lol/darius/build/?lane=top";

/** The committed state fixture with `edit` applied to its parsed `objs` (indexes are base 36: see the fixture). */
const stateVariant = (edit: (objs: unknown[]) => void = () => {}): string => {
  const start = stateHtml.indexOf('type="qwik/json">') + 'type="qwik/json">'.length;
  const end = stateHtml.indexOf("</script>", start);
  const data = JSON.parse(stateHtml.slice(start, end)) as { objs: unknown[] };
  edit(data.objs);
  return stateHtml.slice(0, start) + JSON.stringify(data) + stateHtml.slice(end);
};
const at = (ref: string) => Number.parseInt(ref, 36);
/** What main pushes for `url`, from the real core parser (readLolalyticsState + pageStatusOf) over the (edited) fixture. */
const statusOf = (url: string, html: string): RunesPageStatus => {
  const key = normalizeLolalyticsUrl(url)!;
  return pageStatusOf(readLolalyticsState(html, "document", url), key, "page");
};
// Edits (indexes of the fixture): pick's secondary runes "s" and "t" are made Precision runes like the primary style.
const breakPickSecondary = (o: unknown[]) => {
  o[at("s")] = 8014;
  o[at("t")] = 8009;
};
/** Most Common uses Teleport instead of Ignite, so the two builds' summaries differ in the stories. */
const pickTeleport = (o: unknown[]) => {
  o[at("k")] = 12;
};
const dropPickRunes = (o: unknown[]) => {
  o[at("z")] = { notset: "0" };
};

/** What main pushes for Aatrox's page, for every way a page can be read or not (the real parser over edited copies of the fixture). */
export const RUNE_PAGE_STATUSES = {
  /** Both builds fine. */
  read: statusOf(AATROX_URL, stateVariant(pickTeleport)),
  /** Most Common has an invalid rune page (its secondary runes are in the primary style); Highest Win is fine. */
  "read-partial": statusOf(AATROX_URL, stateVariant((o) => { pickTeleport(o); breakPickSecondary(o); })),
  /** Highest Win is not in the data; Most Common is fine. */
  "read-win-missing": statusOf(AATROX_URL, stateVariant((o) => { pickTeleport(o); o[at("i")] = { notabuild: "0" }; })),
  /** Neither build is usable. */
  "read-both-broken": statusOf(AATROX_URL, stateVariant((o) => { breakPickSecondary(o); dropPickRunes(o); o[at("i")] = { notabuild: "0" }; })),
  "unknown-champion": unknownChampionStatus("https://lolalytics.com/lol/newchamp/build/"),
  "fetch-failed": pageStatusOf({ ok: false, reason: "fetch-failed", detail: "http-503" }, normalizeLolalyticsUrl(AATROX_URL)!, "fetch"),
  "state-not-found": statusOf(AATROX_URL, "<html><body>no state here</body></html>"),
  "url-mismatch": statusOf(AATROX_URL, stateVariant((o) => { o[at("17")] = 122; })),
} satisfies Record<string, RunesPageStatus>;
/** A page whose data is gone (the site changed) for another champion: the Not-detected scene. */
export const DARIUS_BROKEN_STATUS: RunesPageStatus = statusOf(DARIUS_URL, "<html><body>no state here</body></html>");

const win = { build: "win", championId: 266 } as const;
const written = { status: "written", replaced: true, keystoneId: 8010, primaryStyleId: 8000, subStyleId: 8400 } as const;
const err = (error: Extract<RuneApplyResult, { status: "error" }>["error"], extra: Record<string, unknown> = {}): RuneApplyResult =>
  ({ status: "error", error, ...extra }) as RuneApplyResult;

/** Every result the Runes button can end in (design 11), as plain values (the toast text comes from core.runeResultMessage). */
export const RUNE_RESULTS: Record<string, RuneApplyResult> = {
  applied: { status: "applied", ...win, runes: written, spells: { status: "written", spellIds: [14, 4] } },
  appliedPick: { status: "applied", build: "pick", championId: 266, runes: written, spells: { status: "unchanged", spellIds: [12, 4] } },
  alreadySet: { status: "applied", ...win, runes: { ...written, status: "unchanged", replaced: false }, spells: { status: "unchanged", spellIds: [14, 4] } },
  spellsSkipped: { status: "applied", ...win, runes: written, spells: { status: "skipped", reason: "not-in-champ-select" } },
  spellsGame: { status: "applied", ...win, runes: written, spells: { status: "failed", error: "game-in-progress" } },
  spellsRejected: { status: "applied", ...win, runes: written, spells: { status: "failed", error: "lcu-rejected", httpStatus: 400 } },
  spellsUnavailable: { status: "applied", ...win, runes: written, spells: { status: "failed", error: "lcu-unavailable" } },
  disabled: err("disabled"),
  busy: err("busy"),
  notConnected: err("not-connected"),
  noView: err("no-view"),
  notBuildPage: err("not-build-page"),
  pageNotReady: err("page-not-ready", { pageReason: "state-not-found", detail: "no-script" }),
  pageNotReadyBuild: err("page-not-ready", { pageReason: "validation-failed", part: "secondary", build: "pick" }),
  championMismatch: err("champion-mismatch", { pageChampionId: 266, myChampionId: 122 }),
  gameInProgress: err("game-in-progress"),
  gameInProgressAfterDelete: err("game-in-progress", { afterDelete: true }),
  pagesFull: err("pages-full"),
  lcuRejected: err("lcu-rejected", { httpStatus: 400 }),
  lcuRejectedAfterDelete: err("lcu-rejected", { httpStatus: 400, afterDelete: true }),
  lcuUnavailable: err("lcu-unavailable"),
  lcuUnavailableAfterDelete: err("lcu-unavailable", { afterDelete: true }),
};

/** What main pushes while the setting is on: the pages state and (when there is one) this view's page status. */
export const runesStatusOf = (viewId: string, page: RunesPageStatus | null, pages: RunesStatus["pages"] = "has-app-page"): RunesStatus => ({
  enabled: true,
  pages,
  views: page ? { [viewId]: page } : {},
});

/** What the desktop app reports for a native view that shows `url`. */
export const viewStatusOf = (viewId: string, url: string, state: ViewStatus["status"] = "ready"): ViewStatus => ({
  viewId,
  status: state,
  url,
  title: "",
  canGoBack: false,
  canGoForward: false,
});

const counterIds = (scene: Scene) => ({
  enemyIds: scene.ws.rows.flatMap((r) => (r.enemy != null ? [r.enemy] : [])),
  allyIds: scene.ws.rows.flatMap((r) => (r.ally != null ? [r.ally] : [])),
});

/**
 * Favorite picks for the Counter picks stories (M-047): from the mock table of my lane opponent, the 2nd and 5th counters (framed
 * in that row) and one champion beyond the top 15 (after the divider at the end of that row). Same every time.
 */
export function counterFavorites(scene: Scene, lane: Lane): { inTop: number[]; outside: number[]; all: number[] } {
  const opp = counterRequests(scene.ws, lane).find((r) => r.enemyLane === lane)!;
  const tables = [mockCounterTable({ championId: opp.enemyId, lane: opp.enemyLane, vsLane: lane })];
  const full = rankCounterPicks({ tables, laneOpponentId: opp.enemyId, favorites: [], ...counterIds(scene), max: 60 }).top;
  const inTop = [full[1]!.championId, full[4]!.championId];
  const outside = [full[20]!.championId];
  return { inTop, outside, all: [...inTop, ...outside] };
}

/**
 * A Counter picks model for the stories, from the mock tables with the real ranking. `states` overrides a row's state by the
 * enemy's lane (loading / failed); `favorites` are my lane's.
 */
export function counterModel(scene: Scene, myLane: Lane | null, opts: { favorites?: number[]; states?: Partial<Record<Lane, RowState>> } = {}): CounterPicksModel {
  const rows = myLane
    ? counterRequests(scene.ws, myLane).map((r): CounterRow => {
        const state: RowState = opts.states?.[r.enemyLane] ?? "ok";
        const tables = state === "ok" ? [mockCounterTable({ championId: r.enemyId, lane: r.enemyLane, vsLane: myLane })] : [];
        return {
          enemyId: r.enemyId,
          lane: r.enemyLane,
          mine: r.enemyLane === myLane,
          state,
          ranking: rankCounterPicks({ tables, laneOpponentId: r.enemyId, favorites: opts.favorites ?? [], ...counterIds(scene) }),
          refresh: () => {},
        };
      })
    : [];
  return {
    lane: myLane,
    rows,
    loading: rows.some((r) => r.state === "loading"),
    allFailed: rows.length > 0 && rows.every((r) => r.state === "failed"),
    refresh: () => {},
  };
}
