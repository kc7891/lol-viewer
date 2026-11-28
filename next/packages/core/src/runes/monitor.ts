/**
 * Rune import readiness monitor (M-044). Event-driven, never polling: a scan or a pages read happens only after an event
 * (loaded, navigated, input, shown, the setting turning on, ...). Timers are injected, at most one per view, and all of them are
 * cancelled on hidden / destroyed / setting off / dispose, so nothing runs while nothing happens.
 * Reads only: the page (through deps.scan) and the League Client (GET through deps.get). It never writes.
 */
import type { ProbeResponse, ProbeRouteId, RunesPageStatus, RunesStatus } from "@lol-viewer/protocol";
import { pagesState } from "./plan.ts";
import { pageReadiness, type ScanResult } from "./scan.ts";

export const RUNES_SCAN_DEBOUNCE_MS = 250;
export const RUNES_FOLLOW_UP_MS = 1000;
export const RUNES_PAGES_FOCUS_MIN_MS = 5000;

export type RunesViewEvent = "loaded" | "navigated" | "input" | "shown" | "hidden" | "destroyed";

export type RunesMonitorDeps = {
  /** windowVisible() && views.isScanTarget(viewId) */
  isTarget(viewId: string): boolean;
  /** windowVisible() ? views.scanTargets() : [] — only for setEnabled(true) and windowShown(). */
  targets(): string[];
  scan(viewId: string): Promise<ScanResult>;
  get(path: string): Promise<ProbeResponse>;
  buildPath(id: ProbeRouteId): string;
  push(s: RunesStatus): void;
  log(level: "info" | "warn", msg: string): void;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(h: unknown): void;
  now(): number;
};

export type RunesMonitor = {
  readonly status: RunesStatus;
  readonly stats: { scans: number; pageReads: number };
  setEnabled(on: boolean): void;
  viewEvent(viewId: string, kind: RunesViewEvent): void;
  /** The main window was restored / shown: schedule a scan of every target (like `shown`). */
  windowShown(): void;
  /** The main window got focus: re-read the pages state, only while it is "full" and at most every 5 s. */
  windowFocused(): void;
  /** Connection or gameflow phase changed: re-read the pages state. */
  lcuChanged(): void;
  /** After runes:apply: re-read the pages state and scan the view (debounced like loaded). */
  afterApply(viewId: string): void;
  dispose(): void;
};

type Pending = { handle: unknown; followUp: boolean };
const EMPTY: RunesStatus = { enabled: false, pages: "unknown", views: {} };

function statusLine(id: string, s: RunesPageStatus): string {
  return s.state === "ready" ? `${id} ready build=${s.build} champion=${s.championId}` : `${id} ${s.diag}`;
}

export function createRunesMonitor(deps: RunesMonitorDeps): RunesMonitor {
  let enabled = false;
  let status: RunesStatus = { ...EMPTY };
  const stats = { scans: 0, pageReads: 0 };
  const timers = new Map<string, Pending>();
  /** The scan in flight per view, tagged `epoch:generation`. A scan that ended up in an older epoch or generation never clears or touches a newer one's. */
  const scanning = new Map<string, string>();
  /** A scan was due while one was running (same epoch and generation): scan once more when it ends. */
  const again = new Set<string>();
  /** The view's status JSON from before the first input of the current burst (undefined = no input burst). */
  const inputBefore = new Map<string, string>();
  /** After `navigated`: read once more after a second, whatever the first result was (the URL changed, so "unchanged" cannot be told). */
  const navFollowUp = new Set<string>();
  /** Bumped on destroyed / setting off: a result that belongs to an older generation is dropped. */
  const generation = new Map<string, number>();
  let epoch = 0;
  /** The epoch of the pages read in flight (null: none). */
  let pagesReading: number | null = null;
  let pagesAgain = false;
  let lastPagesRead = -Infinity;

  const publish = (next: RunesStatus) => {
    status = next;
    deps.push(next);
  };
  const gen = (id: string) => generation.get(id) ?? 0;

  const cancel = (id: string) => {
    const t = timers.get(id);
    if (t) deps.clearTimeout(t.handle);
    timers.delete(id);
  };
  const cancelAll = () => {
    for (const id of [...timers.keys()]) cancel(id);
  };

  const schedule = (id: string, ms: number, followUp = false) => {
    cancel(id);
    const handle = deps.setTimeout(() => {
      timers.delete(id);
      void runScan(id, followUp);
    }, ms);
    timers.set(id, { handle, followUp });
  };

  async function runScan(id: string, followUp: boolean): Promise<void> {
    if (!enabled) return;
    if (!deps.isTarget(id)) {
      inputBefore.delete(id);
      navFollowUp.delete(id);
      return;
    }
    const myEpoch = epoch;
    const myGen = gen(id);
    const token = `${myEpoch}:${myGen}`;
    if (scanning.get(id) === token) {
      again.add(id);
      return;
    }
    scanning.set(id, token);
    stats.scans++;
    let result: ScanResult;
    try {
      result = await deps.scan(id);
    } catch {
      result = { error: "script-error" };
    }
    if (scanning.get(id) === token) scanning.delete(id);
    // Older epoch or generation: the result is dropped, and what is queued belongs to the newer one (it keeps running).
    if (!enabled || myEpoch !== epoch || myGen !== gen(id)) return;

    const before = status.views[id];
    const next = pageReadiness("", result);
    const beforeJson = JSON.stringify(before ?? null);
    const nextJson = JSON.stringify(next);
    if (nextJson !== beforeJson) {
      const views = { ...status.views };
      if (next) views[id] = next;
      else delete views[id];
      publish({ ...status, views });
      if (next) deps.log(next.state === "ready" ? "info" : "warn", statusLine(id, next));
    }

    // An input burst: if nothing changed, read once more after a second (Qwik may redraw late). That second read ends it.
    const sent = inputBefore.get(id);
    const nav = navFollowUp.delete(id);
    if (!followUp && ((sent !== undefined && sent === nextJson) || nav)) {
      inputBefore.delete(id);
      if (deps.isTarget(id) && !again.has(id)) schedule(id, RUNES_FOLLOW_UP_MS, true);
    } else if (sent !== undefined) inputBefore.delete(id);

    if (again.delete(id)) void runScan(id, true);
  }

  async function readPages(): Promise<void> {
    if (!enabled) return;
    if (pagesReading === epoch) {
      pagesAgain = true;
      return;
    }
    const myEpoch = epoch;
    pagesReading = myEpoch;
    stats.pageReads++;
    lastPagesRead = deps.now();
    let state: RunesStatus["pages"] = "unknown";
    try {
      const pages = await deps.get(deps.buildPath("perkPages"));
      if (pages.status === 200) {
        const inv = await deps.get(deps.buildPath("perkInventory"));
        state = pagesState(pages.body, inv.status === 200 ? inv.body : null);
      }
    } catch {
      state = "unknown";
    }
    if (pagesReading === myEpoch) pagesReading = null;
    if (myEpoch !== epoch) return; // a read from before the setting was switched: dropped, the newer read owns the flags
    if (enabled && state !== status.pages) {
      publish({ ...status, pages: state });
      deps.log("info", `pages ${state}`);
    }
    if (pagesAgain) {
      pagesAgain = false;
      void readPages();
    }
  }

  return {
    get status() {
      return status;
    },
    stats,
    setEnabled(on) {
      if (on === enabled) return;
      enabled = on;
      epoch++;
      if (!on) {
        cancelAll();
        scanning.clear();
        again.clear();
        inputBefore.clear();
        navFollowUp.clear();
        pagesAgain = false;
        pagesReading = null;
        publish({ ...EMPTY });
        return;
      }
      publish({ enabled: true, pages: "unknown", views: {} });
      void readPages();
      for (const id of deps.targets()) schedule(id, RUNES_SCAN_DEBOUNCE_MS);
    },
    viewEvent(id, kind) {
      if (!enabled) return;
      // Nothing is scheduled for a view that is not a scan target now (hidden, cached, window minimized): no timers at all.
      if ((kind === "loaded" || kind === "navigated" || kind === "shown" || kind === "input") && !deps.isTarget(id)) {
        cancel(id);
        inputBefore.delete(id);
        navFollowUp.delete(id);
        return;
      }
      switch (kind) {
        case "loaded":
        case "shown":
          schedule(id, RUNES_SCAN_DEBOUNCE_MS);
          return;
        case "navigated":
          navFollowUp.add(id);
          schedule(id, RUNES_SCAN_DEBOUNCE_MS);
          return;
        case "input":
          if (!inputBefore.has(id)) inputBefore.set(id, JSON.stringify(status.views[id] ?? null));
          schedule(id, RUNES_SCAN_DEBOUNCE_MS);
          return;
        case "hidden":
          cancel(id);
          inputBefore.delete(id);
          navFollowUp.delete(id);
          return;
        case "destroyed": {
          cancel(id);
          inputBefore.delete(id);
          navFollowUp.delete(id);
          again.delete(id);
          generation.set(id, gen(id) + 1);
          if (id in status.views) {
            const views = { ...status.views };
            delete views[id];
            publish({ ...status, views });
          }
          return;
        }
      }
    },
    windowShown() {
      if (!enabled) return;
      for (const id of deps.targets()) schedule(id, RUNES_SCAN_DEBOUNCE_MS);
    },
    windowFocused() {
      if (!enabled || status.pages !== "full") return;
      if (deps.now() - lastPagesRead < RUNES_PAGES_FOCUS_MIN_MS) return;
      void readPages();
    },
    lcuChanged() {
      if (enabled) void readPages();
    },
    afterApply(id) {
      if (!enabled) return;
      void readPages();
      schedule(id, RUNES_SCAN_DEBOUNCE_MS);
    },
    dispose() {
      enabled = false;
      epoch++;
      cancelAll();
      scanning.clear();
      again.clear();
      inputBefore.clear();
      navFollowUp.clear();
      pagesReading = null;
    },
  };
}
