/**
 * Rune import readiness monitor (M-044, rewritten by M-045, design 17.7). Event-driven, no timers, no polling.
 * The builds come from the page's own data: a body the view itself received (main's CDP Fetch interception calls `intercepted`),
 * or, only when there is none for the current URL, one extra fetch of that URL by main (the "fallback", logged with a reason
 * code). The only triggers are a change of the view's normalized URL (a new document, or an in-page move of the main frame),
 * the view being shown, the setting turning on, and the Reload button. Page loading events, clicks and DOM reads are not inputs.
 * Reads only: the page data (through deps) and the League Client (GET through deps.get). It never writes.
 */
import type { ProbeResponse, ProbeRouteId, RunePageReason, RunesPageStatus, RunesStatus } from "@lol-viewer/protocol";
import { pagesState } from "./plan.ts";
import { pageStatusOf, readLolalyticsState, unknownChampionStatus, type BuildRead, type FetchFailure, type StateRead } from "./lolalytics-state.ts";
import { normalizeLolalyticsUrl, parseLolalyticsBuildUrl } from "./url.ts";

export const RUNES_CACHE_SIZE = 16;
export const RUNES_CACHE_TTL_MS = 10 * 60_000;
export const RUNES_FETCH_MIN_INTERVAL_MS = 10_000; // per key, except Reload
export const RUNES_PAGES_FOCUS_MIN_MS = 5000;

export type RunesViewEvent = "navigated" | "in-page" | "shown" | "hidden" | "destroyed";
export type FetchPageResult = { status: number; text: string } | { error: "timeout" | "too-large" | "network" | "not-html" };
/** Why the extra fetch was needed (logged as a code). */
export type FallbackReason = "attached-late" | "no-intercept" | "no-debugger" | "reload" | "stale" | "apply";

export type RunesMonitorDeps = {
  /** windowVisible() && view shown && showing a LoLalytics build page */
  isTarget(viewId: string): boolean;
  /** windowVisible() ? views.scanTargets() : [] — only for setEnabled(true) and windowShown(). */
  targets(): string[];
  /** wc.getURL() of the view (null: no such view) */
  url(viewId: string): string | null;
  /** The interceptor is attached to the view and working. */
  intercepting(viewId: string): boolean;
  fetchPage(url: string): Promise<FetchPageResult>;
  /** wc.reload(): the page loads again and the interceptor reads it. */
  reloadView(viewId: string): void;
  get(path: string): Promise<ProbeResponse>;
  buildPath(id: ProbeRouteId): string;
  push(s: RunesStatus): void;
  log(level: "info" | "warn", msg: string): void;
  now(): number;
};

export type CurrentBuilds = { url: string; championId: number; source: "page" | "fetch"; win: BuildRead; pick: BuildRead };
export type CurrentResult = CurrentBuilds | { error: RunePageReason | "not-build-page"; detail?: string } | null;

export type RunesMonitor = {
  readonly status: RunesStatus;
  readonly stats: { intercepted: number; fetches: number; pageReads: number };
  setEnabled(on: boolean): void;
  viewEvent(viewId: string, kind: RunesViewEvent): void;
  /** A body the view itself received (interceptor). Registered as in flight at once; parsed when it resolves (null: not readable). */
  intercepted(viewId: string, kind: "document" | "q-data", pageUrl: string, body: Promise<string | null>): void;
  /** The view's own main-frame document came back with a status other than 200. */
  documentStatus(viewId: string, pageUrl: string, http: number): void;
  /** The interceptor lost its debugger (or never had one) for this view. */
  interceptionLost(viewId: string): void;
  /** The Reload button: load the page again (the interceptor reads it), or fetch it when it cannot be intercepted. */
  reload(viewId: string): Promise<void>;
  /** For runes:apply: the builds of the page the view shows now (fetches once when there is nothing). */
  current(viewId: string): Promise<CurrentResult>;
  windowShown(): void;
  windowFocused(): void;
  lcuChanged(): void;
  /** After runes:apply: re-read the pages state (no page read). */
  afterApply(viewId: string): void;
  dispose(): void;
};

type Entry = { at: number; source: "page" | "fetch"; read: StateRead | FetchFailure };
const EMPTY: RunesStatus = { enabled: false, pages: "unknown", views: {} };

function statusLine(id: string, s: RunesPageStatus): string {
  return `${id} ${s.diag}`;
}

export function createRunesMonitor(deps: RunesMonitorDeps): RunesMonitor {
  let enabled = false;
  let status: RunesStatus = { ...EMPTY };
  const stats = { intercepted: 0, fetches: 0, pageReads: 0 };
  /** normalized URL -> data (LRU: the oldest is dropped at 16). */
  const cache = new Map<string, Entry>();
  /** normalized URL -> the interception parse or the fallback fetch in flight (at most one per URL). */
  const inflight = new Map<string, Promise<void>>();
  /** The normalized URL each view shows (set by evaluate). */
  const viewKey = new Map<string, string>();
  /** A trigger came while the view was not shown. */
  const dirty = new Set<string>();
  /** The interceptor lost the view: the next URL change without data uses the fallback with reason no-debugger. */
  const lost = new Set<string>();
  const lastFetch = new Map<string, number>();
  let epoch = 0;
  /** The epoch of the pages read in flight (null: none). */
  let pagesReading: number | null = null;
  let pagesAgain = false;
  let lastPagesRead = -Infinity;

  const publish = (next: RunesStatus) => {
    status = next;
    deps.push(next);
  };
  const setView = (id: string, next: RunesPageStatus | null) => {
    const before = status.views[id];
    if (JSON.stringify(next) === JSON.stringify(before ?? null)) return;
    const views = { ...status.views };
    if (next) views[id] = next;
    else delete views[id];
    publish({ ...status, views });
    if (next) deps.log(next.state === "read" ? "info" : "warn", statusLine(id, next));
  };
  const clearAll = () => {
    cache.clear();
    inflight.clear();
    viewKey.clear();
    dirty.clear();
    lost.clear();
    lastFetch.clear();
  };

  const touch = (key: string): Entry | undefined => {
    const e = cache.get(key);
    if (e) {
      cache.delete(key);
      cache.set(key, e);
    }
    return e;
  };
  const fresh = (e: Entry | undefined): e is Entry => !!e && deps.now() - e.at <= RUNES_CACHE_TTL_MS;
  const store = (key: string, source: Entry["source"], read: Entry["read"]) => {
    cache.delete(key);
    cache.set(key, { at: deps.now(), source, read });
    while (cache.size > RUNES_CACHE_SIZE) cache.delete(cache.keys().next().value!);
  };
  const statusOf = (key: string, e: Entry): RunesPageStatus => pageStatusOf(e.read, key, e.source);
  /** Send the data of `key` to every view that shows it. */
  const publishKey = (key: string) => {
    const e = cache.get(key);
    if (!e) return;
    for (const [id, k] of viewKey) if (k === key) setView(id, statusOf(key, e));
  };

  const track = (key: string, p: Promise<void>): Promise<void> => {
    const myEpoch = epoch;
    inflight.set(key, p);
    void p.finally(() => {
      if (myEpoch === epoch && inflight.get(key) === p) inflight.delete(key);
    });
    return p;
  };

  /** The one extra request: only when there is no data for the URL. */
  function fallback(key: string, reason: FallbackReason, force = false): Promise<void> {
    const running = inflight.get(key);
    if (running) return running;
    const last = lastFetch.get(key);
    if (!force && last !== undefined && deps.now() - last < RUNES_FETCH_MIN_INTERVAL_MS) {
      // Throttled: use what there is. Nothing is made up (a failure stored here would stay for the whole 10 minutes).
      publishKey(key);
      return Promise.resolve();
    }
    lastFetch.set(key, deps.now());
    stats.fetches++;
    deps.log("info", `fallback reason=${reason}`);
    const myEpoch = epoch;
    const p = (async () => {
      let read: Entry["read"];
      try {
        const r = await deps.fetchPage(key);
        if ("error" in r) read = { ok: false, reason: "fetch-failed", detail: r.error };
        else if (r.status !== 200) read = { ok: false, reason: "fetch-failed", detail: `http-${r.status}` };
        else read = readLolalyticsState(r.text, "document", key);
      } catch {
        read = { ok: false, reason: "fetch-failed", detail: "network" };
      }
      if (!enabled || myEpoch !== epoch) return;
      store(key, "fetch", read);
      publishKey(key);
    })();
    return track(key, p);
  }

  /** The view's URL is (or may be) new: show what we have, wait for what is coming, or use the fallback. */
  async function evaluate(id: string, hint?: FallbackReason): Promise<void> {
    if (!enabled) return;
    const url = deps.url(id);
    const key = url ? normalizeLolalyticsUrl(url) : null;
    if (!key) {
      viewKey.delete(id);
      setView(id, null);
      return;
    }
    viewKey.set(id, key);
    if (parseLolalyticsBuildUrl(key)?.championId == null) {
      setView(id, unknownChampionStatus(key));
      return;
    }
    const e = touch(key);
    if (fresh(e)) {
      setView(id, statusOf(key, e));
      return;
    }
    const running = inflight.get(key);
    if (running) {
      await running;
      if (cache.has(key)) return; // the parse published it
    }
    if (!deps.isTarget(id)) {
      dirty.add(id);
      return;
    }
    dirty.delete(id);
    const reason: FallbackReason = e ? "stale" : lost.has(id) || !deps.intercepting(id) ? (hint ?? "no-debugger") : (hint ?? "no-intercept");
    lost.delete(id);
    await fallback(key, reason);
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
      clearAll();
      if (!on) {
        pagesAgain = false;
        pagesReading = null;
        publish({ ...EMPTY });
        return;
      }
      publish({ enabled: true, pages: "unknown", views: {} });
      void readPages();
      for (const id of deps.targets()) void evaluate(id, "attached-late");
    },
    viewEvent(id, kind) {
      if (!enabled) return;
      switch (kind) {
        case "navigated":
          void evaluate(id);
          return;
        case "in-page": {
          const url = deps.url(id);
          const key = url ? normalizeLolalyticsUrl(url) : null;
          if (key !== (viewKey.get(id) ?? null)) void evaluate(id);
          return;
        }
        case "shown":
          // A view that was never evaluated since the setting turned on was loaded before: its first read is "attached-late".
          if (deps.isTarget(id) && (dirty.has(id) || !(id in status.views))) void evaluate(id, viewKey.has(id) ? undefined : "attached-late");
          return;
        case "hidden":
          return; // nothing to cancel: there are no timers, and the interception goes on
        case "destroyed":
          dirty.delete(id);
          lost.delete(id);
          viewKey.delete(id);
          setView(id, null);
          return;
      }
    },
    intercepted(id, kind, pageUrl, body) {
      if (!enabled) return;
      const key = normalizeLolalyticsUrl(pageUrl);
      if (!key || parseLolalyticsBuildUrl(key)?.championId == null) return;
      const myEpoch = epoch;
      const p = (async () => {
        let text: string | null = null;
        try {
          text = await body;
        } catch {
          text = null;
        }
        if (text === null || !enabled || myEpoch !== epoch) return;
        stats.intercepted++;
        store(key, "page", readLolalyticsState(text, kind, key));
        publishKey(key);
      })();
      void id;
      track(key, p);
    },
    documentStatus(_id, pageUrl, http) {
      if (!enabled) return;
      const key = normalizeLolalyticsUrl(pageUrl);
      if (!key) return;
      store(key, "page", { ok: false, reason: "fetch-failed", detail: `http-${http}` });
      publishKey(key);
    },
    interceptionLost(id) {
      if (enabled) lost.add(id);
    },
    async reload(id) {
      if (!enabled) return;
      const url = deps.url(id);
      const key = viewKey.get(id) ?? (url ? normalizeLolalyticsUrl(url) : null);
      if (!key) return;
      cache.delete(key);
      lastFetch.delete(key);
      viewKey.set(id, key);
      setView(id, null);
      // Always reload the view itself: that is what clears a failed main-frame load (page-failed). When the interceptor is
      // attached it reads the new document; when it is not, the data is fetched once (not subject to the 10 s limit).
      const intercepting = deps.intercepting(id);
      deps.reloadView(id);
      if (!intercepting) await fallback(key, "reload", true);
    },
    async current(id) {
      if (!enabled) return null;
      const url = deps.url(id);
      if (!url) return null;
      const key = normalizeLolalyticsUrl(url);
      if (!key) return { error: "not-build-page" };
      if (parseLolalyticsBuildUrl(key)?.championId == null) return { error: "unknown-champion" };
      let e = touch(key);
      // What the page itself delivered is what the user sees, however old; fetched data only while it is fresh.
      if (!(e && (e.source === "page" || fresh(e)))) {
        const running = inflight.get(key);
        if (running) await running;
        else await fallback(key, "apply", true);
        e = cache.get(key);
      }
      if (!e) return { error: "fetch-failed", detail: "network" };
      if (!e.read.ok) return { error: e.read.reason as RunePageReason, detail: e.read.detail };
      return { url: key, championId: e.read.championId, source: e.source, win: e.read.win, pick: e.read.pick };
    },
    windowShown() {
      if (!enabled) return;
      for (const id of deps.targets()) if (dirty.has(id) || !(id in status.views)) void evaluate(id, viewKey.has(id) ? undefined : "attached-late");
    },
    windowFocused() {
      if (!enabled || status.pages !== "full") return;
      if (deps.now() - lastPagesRead < RUNES_PAGES_FOCUS_MIN_MS) return;
      void readPages();
    },
    lcuChanged() {
      if (enabled) void readPages();
    },
    afterApply() {
      if (enabled) void readPages();
    },
    dispose() {
      enabled = false;
      epoch++;
      clearAll();
      pagesReading = null;
    },
  };
}
