/**
 * Counter picks in the main process (🔴 zone, M-047, design counter-picks-design.md 3.3 and 6). The tables come from the
 * enemies' LoLalytics build pages (`/lol/{slug}/build/?lane=..`), opened one at a time in ONE hidden background view (not attached to any window, the same partition and the
 * same locked-down webPreferences as the external views: no preload, no Node, sandboxed, muted). What that view receives is read
 * through the same LolalyticsInterceptor (CDP Fetch domain only, the build-page document only, read for counters and never for runes). Nothing is fetched directly: no
 * session.fetch, no net.fetch, no q-data.json. While the setting counterPicks is off there is no view and no debugger, and
 * counters:get answers "disabled". Every IPC call comes from our own window only and is checked with the protocol's schemas.
 */
import { ipcMain, WebContentsView } from "electron";
import { normalizeEnemyPageUrl } from "@lol-viewer/core";
import type { CounterResult } from "@lol-viewer/protocol";
import { CountersController } from "./counters-core.ts";
import { log } from "./log.ts";
import { LolalyticsInterceptor } from "./lolalytics-intercept.ts";

const VIEW_ID = "counters-bg";

const isLolalyticsUrl = (url: string): boolean => {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && (u.hostname === "lolalytics.com" || u.hostname === "www.lolalytics.com");
  } catch {
    return false;
  }
};

export type CountersSetup = {
  fromApp: (e: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) => boolean;
  /** The same session partition as the external views (cookies, cache). */
  partition: string;
};

export function setupCounters({ fromApp, partition }: CountersSetup) {
  let view: WebContentsView | null = null;
  const watcher = new LolalyticsInterceptor(
    () => {}, // the build page is never watched here
    (_id, pageUrl, http) => ctl.onStatus(pageUrl, http),
    () => ctl.onLost(),
    (_id, pageUrl, body) => ctl.onDocument(pageUrl, body),
  );

  const create = (): WebContentsView => {
    const v = new WebContentsView({
      webPreferences: { partition, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true /* no preload */ },
    });
    const wc = v.webContents;
    wc.setAudioMuted(true);
    // Nobody looks at this view: a popup it asks for (an ad, a script) is refused and NOT opened in the user's browser.
    wc.setWindowOpenHandler(() => ({ action: "deny" }));
    // The hidden view only ever shows the page it was asked to open (and LoLalytics redirects of it).
    const guard = (ev: Electron.Event, url: string) => {
      if (!isLolalyticsUrl(url)) ev.preventDefault();
    };
    wc.on("will-navigate", guard);
    wc.on("will-redirect", guard);
    wc.on("did-finish-load", () => ctl.onFinished());
    wc.on("did-fail-load", (_e, code, _d, _u, isMainFrame) => {
      // -3 (ERR_ABORTED) is the previous page's load being cancelled by the next loadURL: it is not the end of the current one,
      // and counting it would start the next page's gap too early.
      if (isMainFrame && code !== -3) ctl.onFinished();
    });
    return v;
  };

  const ctl: CountersController = new CountersController({
    async ensureView() {
      if (!view || view.webContents.isDestroyed()) view = create();
      return watcher.ensure(VIEW_ID, view.webContents, "counters");
    },
    open(url) {
      // Only the fixed enemy build-page URL shape is ever loaded (re-checked here, whatever the controller says).
      if (!view || view.webContents.isDestroyed() || normalizeEnemyPageUrl(url) !== url) return; // canonical form only: no extra query
      void view.webContents.loadURL(url).catch(() => {
        /* reported through did-fail-load */
      });
    },
    closeView() {
      const v = view;
      view = null;
      if (!v || v.webContents.isDestroyed()) return;
      watcher.release(VIEW_ID, v.webContents); // before the view is closed
      v.webContents.close();
    },
    now: () => Date.now(),
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
    log: (m) => log.warn("counters", m.replace(/^counters: /, "")),
  });

  ipcMain.handle("counters:get", (e, raw: unknown): Promise<CounterResult> | null => (fromApp(e) ? ctl.get(raw) : null));
  ipcMain.on("counters:set-enabled", (e, v: unknown) => {
    if (!fromApp(e) || typeof v !== "boolean" || v === ctl.enabled) return;
    ctl.setEnabled(v);
    log.info("counters", v ? "on" : "off");
  });

  return {
    /** For the E2E diagnostics object (__lolViewer, LOL_VIEWER_E2E=1 only). */
    diagnostics: () => ({ enabled: ctl.enabled, hasView: view !== null && !view.webContents.isDestroyed(), debugger: view !== null && !view.webContents.isDestroyed() && view.webContents.debugger.isAttached(), opened: ctl.stats.opened, cacheHits: ctl.stats.hits, failures: ctl.stats.failures, viewUrl: view && !view.webContents.isDestroyed() ? view.webContents.getURL() : null, attachedToWindow: false }),
    dispose: () => ctl.dispose(),
  };
}
