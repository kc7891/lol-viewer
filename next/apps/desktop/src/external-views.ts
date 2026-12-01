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
 * Pages still get no preload / Node, and NO script of ours runs in a page (M-045). While Rune import is on, the build data a
 * LoLalytics view itself receives is read through CDP's Fetch domain (lolalytics-intercept.ts), and, only when there is none,
 * the current page URL is fetched once with the view's session.
 */
import { clipboard, Menu, session, shell, WebContentsView, type BrowserWindow } from "electron";
import { isLolalyticsBuildUrl, LOLALYTICS_LIMITS, normalizeLolalyticsUrl, type FetchPageResult, type RunesViewEvent } from "@lol-viewer/core";
import { isTrustedNavigation, type Rect, type ViewCommand, type ViewStatus } from "@lol-viewer/protocol";
import { LolalyticsInterceptor, type OnBody, type OnLost, type OnStatus } from "./lolalytics-intercept.ts";

const MAX_CACHED = 4;
/** The session of the external views; the hidden Counter picks view uses it too (M-048). */
export const PARTITION = "persist:external";
const FETCH_TIMEOUT_MS = 10_000;

export type ViewEventKind = RunesViewEvent;
/** What Rune import (M-045) hooks into: view events, and the interceptor's callbacks. */
export type RuneImportHooks = { event: (viewId: string, kind: ViewEventKind) => void; body: OnBody; status: OnStatus; lost: OnLost };

const isLolalyticsHost = (url: string): boolean => {
  try {
    const h = new URL(url);
    return h.protocol === "https:" && (h.hostname === "lolalytics.com" || h.hostname === "www.lolalytics.com");
  } catch {
    return false;
  }
};

type Entry = {
  view: WebContentsView;
  url: string;
  attached: boolean;
  visible: boolean;
  bounds: Rect;
  /** Bumped by every load the app starts: a load deferred until the debugger is attached only runs if it is still the latest. */
  loadSeq: number;
};

export class ExternalViewManager {
  #win: BrowserWindow;
  #views = new Map<string, Entry>();
  /** Detached view ids, oldest first. */
  #cache: string[] = [];
  #onStatus: (s: ViewStatus) => void;
  /** Rune import (M-044, M-045): while null (the default, the setting is off) nothing is attached to any view or read from any page. */
  #hooks: RuneImportHooks | null = null;
  #interceptor: LolalyticsInterceptor | null = null;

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
    if (was !== now) this.#hooks?.event(viewId, now ? "shown" : "hidden");
  }

  /**
   * Rune import (M-044, M-045): turn it on with hooks, or off with null. On: the debugger is attached to every LoLalytics view
   * (Fetch domain only, see lolalytics-intercept.ts). Off: it is detached from all of them and nothing is read.
   */
  setRuneImport(hooks: RuneImportHooks | null): void {
    if (hooks === null) {
      // dispose also cancels attaches that are still waiting for the debugger (they would otherwise finish after the switch-off)
      this.#interceptor?.dispose([...this.#views].map(([viewId, e]) => [viewId, e.view.webContents] as [string, Electron.WebContents]));
      this.#interceptor = null;
      this.#hooks = null;
      return;
    }
    this.#hooks = hooks;
    this.#interceptor = new LolalyticsInterceptor(hooks.body, hooks.status, hooks.lost);
    for (const [viewId, e] of this.#views) {
      const wc = e.view.webContents;
      // A view that is on LoLalytics, or on its way there (its pending URL): its next documents must be seen.
      if (!wc.isDestroyed() && (isLolalyticsHost(wc.getURL()) || isLolalyticsHost(e.url))) void this.#interceptor.ensure(viewId, wc);
    }
  }

  /** E2E diagnostics (LOL_VIEWER_E2E only): the interceptor's counters and whether it is attached to a view. */
  intercept(): { stats: { paused: number; read: number; continued: number }; active: (viewId: string) => boolean } | null {
    const i = this.#interceptor;
    return i ? { stats: i.stats, active: (id) => i.active(id) } : null;
  }

  /** The view's current URL (null: no such view). */
  url(viewId: string): string | null {
    const e = this.#views.get(viewId);
    return e && !e.view.webContents.isDestroyed() ? e.view.webContents.getURL() : null;
  }

  /** The interceptor is attached to the view and working. */
  intercepting(viewId: string): boolean {
    return this.#interceptor?.active(viewId) === true;
  }

  /** The Reload button: the page loads again (the interceptor reads the new document). */
  reloadView(viewId: string): void {
    const wc = this.#views.get(viewId)?.view.webContents;
    if (wc && !wc.isDestroyed()) wc.reload();
  }

  /**
   * The one extra request (design 17.6): the build page URL, fetched once with the view's own session, only when no data
   * was seen for it. Nothing else can be fetched: the URL must be a LoLalytics build page.
   */
  async fetchPage(url: string): Promise<FetchPageResult> {
    const key = normalizeLolalyticsUrl(url);
    if (!key) return { error: "network" };
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), FETCH_TIMEOUT_MS);
    try {
      const res = await session.fromPartition(PARTITION).fetch(key, { headers: { accept: "text/html" }, signal: ctl.signal });
      if (res.redirected && normalizeLolalyticsUrl(res.url) !== key) return { error: "network" }; // redirected somewhere else
      if (!(res.headers.get("content-type") ?? "").toLowerCase().startsWith("text/html")) return res.status === 200 ? { error: "not-html" } : { status: res.status, text: "" };
      if (res.status !== 200 || !res.body) return { status: res.status, text: "" };
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let text = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        text += decoder.decode(value, { stream: true });
        if (text.length > LOLALYTICS_LIMITS.htmlChars) {
          ctl.abort();
          return { error: "too-large" };
        }
      }
      return { status: 200, text: text + decoder.decode() };
    } catch {
      return { error: ctl.signal.aborted ? "timeout" : "network" };
    } finally {
      clearTimeout(timer);
    }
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
      e = { view: this.#create(viewId), url: "", attached: false, visible: true, bounds, loadSeq: 0 };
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
      const wc = e.view.webContents;
      const seq = ++e.loadSeq;
      const entry = e;
      const load = () =>
        !wc.isDestroyed() &&
        entry.loadSeq === seq && // a newer attach to another URL may have loaded while this one waited for the debugger
        void wc.loadURL(url).catch(() => {
          /* reported via did-fail-load */
        });
      // With Rune import on, a LoLalytics page is opened only once the interceptor is attached (at most 1 s), so the first document is seen.
      if (this.#interceptor && isLolalyticsHost(url)) void this.#interceptor.ensure(viewId, wc).finally(load);
      else load();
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
      if (victim) {
        this.#interceptor?.release(old, victim.view.webContents); // before the view is closed
        victim.view.webContents.close();
      }
      this.#hooks?.event(old, "destroyed");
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
        // A new document that goes to LoLalytics: make sure its responses are seen (a no-op when already attached).
        if (this.#interceptor && isLolalyticsHost(d.url)) void this.#interceptor.ensure(viewId, wc);
      }
    });
    wc.on("did-fail-load", (_e, code, _d, _u, isMainFrame) => {
      if (!isMainFrame) return;
      navigating = false;
      if (code !== -3 /* ABORTED */) failed = true;
      // An aborted navigation (a blocked will-navigate, a download, a 204) ends without a commit: do not stay "loading".
      report(current());
    });
    // Rune import (M-045): the only triggers are a change of the view's URL: a new document (did-navigate: its data was paused
    // and read before it was committed) and an in-page move of the main frame. Loading events are not listened to at all.
    wc.on("did-navigate", () => {
      navigating = false;
      report(current());
      if (this.#interceptor) {
        if (!isLolalyticsHost(wc.getURL())) this.#interceptor.release(viewId, wc);
        else if (!this.#interceptor.active(viewId)) void this.#interceptor.ensure(viewId, wc); // for the in-site requests that follow
      }
      this.#hooks?.event(viewId, "navigated");
    });
    wc.on("did-navigate-in-page", (_e, _url, isMainFrame) => {
      if (!isMainFrame) return;
      report(current());
      this.#hooks?.event(viewId, "in-page");
    });
    wc.on("page-title-updated", () => report(current()));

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
