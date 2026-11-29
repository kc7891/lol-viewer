/**
 * ExternalViewManager — owns every third-party page (lolalytics, u.gg).
 *
 * Third-party pages are native WebContentsViews layered over the window at the
 * rectangle the renderer reports for its <ExternalViewSlot>. No iframe: the
 * pages never enter our DOM and get no preload, no Node, and their own session.
 *
 * Lifecycle rules live here and only here:
 *  - attach   : reuse a cached view for the same viewId, else create one
 *  - detach   : remove from the window, keep up to MAX_CACHED for quick re-show
 *  - eviction : least recently detached views beyond the cache are destroyed
 *
 * Pages still get no preload / Node. The one thing we run in a page is the fixed scan script (M-044, core's
 * LOLALYTICS_SCAN_SCRIPT, read-only) in an isolated world, and only on a LoLalytics build page.
 */
import { clipboard, Menu, shell, WebContentsView, type BrowserWindow } from "electron";
import { isLolalyticsBuildUrl, LOLALYTICS_SCAN_SCRIPT, type ScanResult } from "@lol-viewer/core";
import { isTrustedNavigation, type Rect, type ViewCommand, type ViewStatus } from "@lol-viewer/protocol";

const MAX_CACHED = 4;
const PARTITION = "persist:external";
const SCAN_WORLD_ID = 1001; // isolated world (0 = page, 999 = Electron's preload world)
const SCAN_TIMEOUT_MS = 3000;

export type ViewEventKind = "loaded" | "navigated" | "input" | "shown" | "hidden" | "destroyed";

type Entry = {
  view: WebContentsView;
  url: string;
  attached: boolean;
  visible: boolean;
  bounds: Rect;
  /** The input-event listener, while attached (only on a LoLalytics build page and only while view events are on). */
  inputListener: ((ev: Electron.Event, input: Electron.InputEvent) => void) | null;
};

export class ExternalViewManager {
  #win: BrowserWindow;
  #views = new Map<string, Entry>();
  /** Detached view ids, oldest first. */
  #cache: string[] = [];
  #onStatus: (s: ViewStatus) => void;
  /** Rune import (M-044): while null (the default) no input-event listener is attached to any view. */
  #events: ((viewId: string, kind: ViewEventKind) => void) | null = null;

  constructor(win: BrowserWindow, onStatus: (s: ViewStatus) => void) {
    this.#win = win;
    this.#onStatus = onStatus;
  }

  handle(cmd: ViewCommand): void {
    switch (cmd.type) {
      case "attach":
        return this.#attach(cmd.viewId, cmd.url, cmd.bounds, cmd.force === true);
      case "navigate":
        return this.#navigate(cmd.viewId, cmd.action);
      case "setBounds": {
        const e = this.#views.get(cmd.viewId);
        if (!e) return;
        e.bounds = cmd.bounds;
        e.view.setBounds(cmd.bounds);
        return;
      }
      case "setVisible": {
        const e = this.#views.get(cmd.viewId);
        if (!e) return;
        const was = this.#shown(e);
        e.visible = cmd.visible;
        e.view.setVisible(cmd.visible && e.attached);
        this.#visibilityChanged(cmd.viewId, was, this.#shown(e));
        return;
      }
      case "detach":
        return this.#detach(cmd.viewId);
    }
  }

  #shown(e: Entry): boolean {
    return e.attached && e.visible;
  }

  #visibilityChanged(viewId: string, was: boolean, now: boolean): void {
    if (was !== now) this.#events?.(viewId, now ? "shown" : "hidden");
  }

  /** Rune import (M-044): report view events. While null (the default) no input-event listener is attached to any view. */
  setViewEvents(listener: ((viewId: string, kind: ViewEventKind) => void) | null): void {
    this.#events = listener;
    for (const [viewId, e] of this.#views) this.#syncInput(viewId, e);
  }

  /** Attached, visible (not hidden by a panel, another page or clipping), not destroyed, and showing a LoLalytics build page now. */
  isScanTarget(viewId: string): boolean {
    const e = this.#views.get(viewId);
    if (!e || !this.#shown(e)) return false;
    const wc = e.view.webContents;
    return !wc.isDestroyed() && isLolalyticsBuildUrl(wc.getURL());
  }

  /** Every view id for which isScanTarget is true now (only when the setting turns on and the window is shown again). */
  scanTargets(): string[] {
    return [...this.#views.keys()].filter((id) => this.isScanTarget(id));
  }

  /**
   * Run the fixed LoLalytics read-only script in an isolated world of an attached view. Nothing else can be run, and nothing
   * runs unless the view's URL is a LoLalytics build page.
   */
  async scanLolalytics(viewId: string): Promise<ScanResult> {
    const e = this.#views.get(viewId);
    if (!e || !e.attached) return { error: "no-view" };
    const wc = e.view.webContents;
    if (wc.isDestroyed()) return { error: "no-view" };
    const url = wc.getURL();
    if (!isLolalyticsBuildUrl(url)) return { url, raw: null };
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const raw: unknown = await Promise.race([
        wc.executeJavaScriptInIsolatedWorld(SCAN_WORLD_ID, [{ code: LOLALYTICS_SCAN_SCRIPT }], false),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("timeout")), SCAN_TIMEOUT_MS);
        }),
      ]);
      if (wc.isDestroyed() || wc.getURL() !== url) return { error: "script-error", url }; // navigated while it ran
      return { url, raw };
    } catch (err) {
      return { error: err instanceof Error && err.message === "timeout" ? "timeout" : "script-error", url };
    } finally {
      clearTimeout(timer);
    }
  }

  /** Attach / remove the input listener: only while view events are on and the page is a LoLalytics build page. */
  #syncInput(viewId: string, e: Entry): void {
    const wc = e.view.webContents;
    if (wc.isDestroyed()) return;
    const want = this.#events !== null && isLolalyticsBuildUrl(wc.getURL());
    if (want && !e.inputListener) {
      e.inputListener = (_ev, input) => {
        if (input.type === "mouseUp" || input.type === "keyUp") this.#events?.(viewId, "input");
      };
      wc.on("input-event", e.inputListener);
    } else if (!want && e.inputListener) {
      wc.off("input-event", e.inputListener);
      e.inputListener = null;
    }
  }

  /** Snapshot for tests / diagnostics. */
  describe(): { viewId: string; url: string; attached: boolean; visible: boolean; bounds: Rect }[] {
    return [...this.#views].map(([viewId, e]) => ({
      viewId,
      url: e.url,
      attached: e.attached,
      visible: e.visible,
      bounds: e.bounds,
    }));
  }

  #attach(viewId: string, url: string, bounds: Rect, force: boolean): void {
    let e = this.#views.get(viewId);
    if (!e) {
      e = { view: this.#create(viewId), url: "", attached: false, visible: true, bounds, inputListener: null };
      this.#views.set(viewId, e);
    }
    this.#cache = this.#cache.filter((id) => id !== viewId);
    const was = this.#shown(e);
    if (!e.attached) {
      this.#win.contentView.addChildView(e.view);
      e.attached = true;
    }
    e.bounds = bounds;
    e.view.setBounds(bounds);
    e.view.setVisible(e.visible);
    this.#visibilityChanged(viewId, was, this.#shown(e));
    if (e.url !== url || force) {
      e.url = url;
      this.#onStatus({ ...this.#nav(e.view.webContents), viewId, status: "loading", url, title: "" });
      void e.view.webContents.loadURL(url).catch(() => {
        /* reported via did-fail-load */
      });
    }
  }

  #nav(wc: Electron.WebContents): { canGoBack: boolean; canGoForward: boolean } {
    const h = wc.navigationHistory;
    return { canGoBack: h.canGoBack(), canGoForward: h.canGoForward() };
  }

  #navigate(viewId: string, action: "back" | "forward" | "reload" | "openExternal"): void {
    const wc = this.#views.get(viewId)?.view.webContents;
    if (!wc || wc.isDestroyed()) return;
    switch (action) {
      case "back":
        if (wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
        return;
      case "forward":
        if (wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward();
        return;
      case "reload":
        wc.reload();
        return;
      case "openExternal": {
        const url = wc.getURL();
        if (url.startsWith("https://")) void shell.openExternal(url);
        return;
      }
    }
  }

  #detach(viewId: string): void {
    const e = this.#views.get(viewId);
    if (!e || !e.attached) return;
    const was = this.#shown(e);
    this.#win.contentView.removeChildView(e.view);
    e.attached = false;
    this.#visibilityChanged(viewId, was, this.#shown(e));
    this.#cache.push(viewId);
    while (this.#cache.length > MAX_CACHED) {
      const old = this.#cache.shift()!;
      const victim = this.#views.get(old);
      this.#views.delete(old);
      victim?.view.webContents.close();
      this.#events?.(old, "destroyed");
    }
  }

  #create(viewId: string): WebContentsView {
    const view = new WebContentsView({
      webPreferences: {
        partition: PARTITION,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        // no preload: third-party pages get nothing from us
      },
    });
    view.setBackgroundColor("#0d1117");
    const wc = view.webContents;

    // Popups and off-allowlist navigation go to the user's browser.
    wc.setWindowOpenHandler(({ url }) => {
      if (url.startsWith("https://")) void shell.openExternal(url);
      return { action: "deny" };
    });
    wc.on("will-navigate", (ev, url) => {
      if (isTrustedNavigation(this.#views.get(viewId)?.url ?? "", url)) return;
      ev.preventDefault();
      if (url.startsWith("https://")) void shell.openExternal(url);
    });

    const report = (status: ViewStatus["status"]) => {
      if (wc.isDestroyed()) return;
      this.#onStatus({ viewId, status, url: wc.getURL(), title: wc.getTitle(), ...this.#nav(wc) });
    };
    // ViewStatus follows the main frame only (M-045): ad iframes fire did-start-loading / did-stop-loading all the time, so
    // those events are not used for it. loading: from the start of a main-frame document navigation to its did-navigate or
    // failure; error: a failed main-frame load until the next main-frame navigation starts; otherwise ready.
    let failed = false;
    let navigating = false;
    const current = (): ViewStatus["status"] => (failed ? "error" : navigating ? "loading" : "ready");
    wc.on("did-start-navigation", (d) => {
      if (d.isMainFrame && !d.isSameDocument) {
        failed = false;
        navigating = true;
        report("loading");
      }
    });
    wc.on("did-fail-load", (_e, code, _d, _u, isMainFrame) => {
      if (isMainFrame && code !== -3 /* ABORTED */) {
        failed = true;
        navigating = false;
        report("error");
      }
    });
    wc.on("did-navigate", () => {
      navigating = false;
      report(current());
      const e = this.#views.get(viewId);
      if (e) this.#syncInput(viewId, e);
    });
    wc.on("did-navigate-in-page", (_e, _url, isMainFrame) => {
      if (!isMainFrame) return;
      report(current());
      const e = this.#views.get(viewId);
      if (e) this.#syncInput(viewId, e);
      this.#events?.(viewId, "navigated");
    });
    wc.on("page-title-updated", () => report(current()));
    // Rune import: the monitor still hears "loaded" here until the triggers are reworked (M-045 §17.3); it is not a ViewStatus input.
    wc.on("did-stop-loading", () => {
      const e = this.#views.get(viewId);
      if (e) this.#syncInput(viewId, e);
      if (!failed) this.#events?.(viewId, "loaded");
    });

    wc.on("context-menu", (_e, params) => {
      const items: Electron.MenuItemConstructorOptions[] = [
        { label: "Back", enabled: wc.navigationHistory.canGoBack(), click: () => wc.navigationHistory.goBack() },
        { label: "Forward", enabled: wc.navigationHistory.canGoForward(), click: () => wc.navigationHistory.goForward() },
        { label: "Reload", click: () => wc.reload() },
      ];
      if (params.linkURL) {
        items.push({ type: "separator" }, { label: "Copy link address", click: () => clipboard.writeText(params.linkURL) });
      }
      items.push(
        { type: "separator" },
        { label: "Open page in browser", enabled: wc.getURL().startsWith("https://"), click: () => this.#navigate(viewId, "openExternal") },
      );
      Menu.buildFromTemplate(items).popup({ window: this.#win });
    });
    return view;
  }
}
