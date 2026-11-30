/**
 * Reading the bodies a LoLalytics view itself receives (🔴, M-045, design 17.6). While Rune import is ON and the view shows
 * lolalytics.com, `webContents.debugger` is attached and ONLY the CDP Fetch domain is used, for the build page's main-frame
 * document and for q-data.json, at the response stage. The body is read with Fetch.getResponseBody and the response is always
 * let through unchanged with Fetch.continueRequest (nothing is modified, no extra request is made). No script runs in the page.
 *
 * The only commands that can be sent are in ALLOWED_COMMANDS (the type of `send` is that list). The decision what to read
 * is core's classifyPaused. Parsing happens elsewhere (the monitor), after the page went on.
 */
import { Buffer } from "node:buffer";
import { classifyPaused, type PausedInfo, type PausedScope } from "@lol-viewer/core";
import { log } from "./log.ts";

/** The whole CDP surface this app uses on a page. */
export const ALLOWED_COMMANDS = ["Target.getTargetInfo", "Fetch.enable", "Fetch.disable", "Fetch.getResponseBody", "Fetch.continueRequest"] as const;
type AllowedCommand = (typeof ALLOWED_COMMANDS)[number];

/** `?` is a one-character wildcard in CDP patterns, so none is used. */
export const INTERCEPT_PATTERNS = [
  { urlPattern: "https://lolalytics.com/lol/*/build/*", resourceType: "Document", requestStage: "Response" },
  { urlPattern: "https://www.lolalytics.com/lol/*/build/*", resourceType: "Document", requestStage: "Response" },
  { urlPattern: "https://lolalytics.com/lol/*/build/q-data.json*", requestStage: "Response" },
  { urlPattern: "https://www.lolalytics.com/lol/*/build/q-data.json*", requestStage: "Response" },
] as const;

/**
 * What the hidden Counter picks view gets (M-047): only the main-frame build-page Document, at the response stage (its body goes
 * to the counters parser, never to rune parsing). No q-data.json (the page is opened as a whole; no JSON is asked for).
 */
export const COUNTERS_PATTERNS = [
  { urlPattern: "https://lolalytics.com/lol/*/build/*", resourceType: "Document", requestStage: "Response" },
  { urlPattern: "https://www.lolalytics.com/lol/*/build/*", resourceType: "Document", requestStage: "Response" },
] as const;

const ATTACH_TIMEOUT_MS = 1000;
const BODY_TIMEOUT_MS = 5000;

export type OnBody = (viewId: string, kind: "document" | "q-data", pageUrl: string, body: Promise<string | null>) => void;
/** The body of the enemy build-page document a hidden Counter picks view received (M-047). */
export type OnCounters = (viewId: string, pageUrl: string, body: Promise<string | null>) => void;
export type OnStatus = (viewId: string, pageUrl: string, http: number) => void;
export type OnLost = (viewId: string, reason: string) => void;

type ViewState = {
  wc: Electron.WebContents;
  scope: PausedScope;
  mainFrameId: string;
  /** Reads of response bodies in progress: the debugger is not detached (and Fetch not disabled) before they settle. */
  reads: Set<Promise<void>>;
  onMessage: (e: Electron.Event, method: string, params: unknown) => void;
  onDetach: (e: Electron.Event, reason: string) => void;
};

const withTimeout = <T>(p: Promise<T>, ms: number): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("timeout")), ms);
    p.then(
      (v) => (clearTimeout(t), resolve(v)),
      (e) => (clearTimeout(t), reject(e)),
    );
  });

export class LolalyticsInterceptor {
  readonly stats = { paused: 0, read: 0, continued: 0 };
  #views = new Map<string, ViewState>();
  #pending = new Map<string, Promise<boolean>>();
  /** A release in progress (waiting for reads to settle): a new attach waits for it. */
  #releasing = new Map<string, Promise<void>>();
  /** Bumped by release / dispose: an attach that started earlier gives up (and cleans up) after its next await. */
  #gen = new Map<string, number>();
  #disposed = false;
  #warned = new Set<string>();
  #onBody: OnBody;
  #onStatus: OnStatus;
  #onLost: OnLost;
  #onCounters: OnCounters;

  constructor(onBody: OnBody, onStatus: OnStatus, onLost: OnLost, onCounters: OnCounters = () => {}) {
    this.#onCounters = onCounters;
    this.#onBody = onBody;
    this.#onStatus = onStatus;
    this.#onLost = onLost;
  }

  /** The only way a command leaves this file. */
  #send(wc: Electron.WebContents, method: AllowedCommand, params?: Record<string, unknown>): Promise<any> {
    return wc.debugger.sendCommand(method, params);
  }

  active(viewId: string): boolean {
    return this.#views.has(viewId);
  }

  /**
   * Attach and enable the Fetch patterns (once per view; gives up after 1 s). false: not available (logged once per view).
   * `scope` is fixed per view: "build" (a normal view: the build page and its q-data.json) or "counters" (the hidden Counter
   * picks view: only the main-frame build-page document, read for counters).
   */
  ensure(viewId: string, wc: Electron.WebContents, scope: PausedScope = "build"): Promise<boolean> {
    if (this.#disposed) return Promise.resolve(false);
    if (this.#views.has(viewId)) return Promise.resolve(true);
    const running = this.#pending.get(viewId);
    if (running) return running;
    const p = (async () => {
      await this.#releasing.get(viewId);
      return this.#attach(viewId, wc, scope);
    })().finally(() => this.#pending.delete(viewId));
    this.#pending.set(viewId, p);
    return p;
  }

  async #attach(viewId: string, wc: Electron.WebContents, scope: PausedScope): Promise<boolean> {
    if (wc.isDestroyed()) return false;
    const gen = this.#gen.get(viewId) ?? 0;
    const cancelled = () => this.#disposed || (this.#gen.get(viewId) ?? 0) !== gen || wc.isDestroyed();
    let attachedHere = false;
    const undo = () => {
      if (!attachedHere || wc.isDestroyed()) return;
      void this.#send(wc, "Fetch.disable").catch(() => {});
      try {
        wc.debugger.detach();
      } catch {
        /* already gone */
      }
    };
    try {
      if (wc.debugger.isAttached()) throw new Error("already attached");
      wc.debugger.attach("1.3");
      attachedHere = true;
      const info = await withTimeout(this.#send(wc, "Target.getTargetInfo"), ATTACH_TIMEOUT_MS);
      if (cancelled()) return undo(), false;
      const mainFrameId = String(info?.targetInfo?.targetId ?? "");
      if (!mainFrameId) throw new Error("no target");
      await withTimeout(this.#send(wc, "Fetch.enable", { patterns: scope === "counters" ? COUNTERS_PATTERNS : INTERCEPT_PATTERNS }), ATTACH_TIMEOUT_MS);
      if (cancelled()) return undo(), false; // the setting was turned off (or the view released) while attaching
      const state: ViewState = {
        wc,
        scope,
        mainFrameId,
        reads: new Set(),
        onMessage: (_e, method, params) => {
          if (this.#views.get(viewId) === state && method === "Fetch.requestPaused") this.#paused(viewId, state, params as Record<string, any>);
        },
        onDetach: (_e, reason) => {
          wc.debugger.off("message", state.onMessage); // a later attach must not be handled twice
          wc.debugger.off("detach", state.onDetach);
          if (this.#views.get(viewId) !== state) return;
          this.#views.delete(viewId);
          log.warn("runes", `intercept ${viewId} detached`);
          this.#onLost(viewId, String(reason).slice(0, 40));
        },
      };
      wc.debugger.on("message", state.onMessage);
      wc.debugger.on("detach", state.onDetach);
      this.#views.set(viewId, state);
      return true;
    } catch {
      undo();
      if (!cancelled() && !this.#warned.has(viewId)) {
        this.#warned.add(viewId);
        log.info("runes", `intercept ${viewId} unavailable`);
      }
      return false;
    }
  }

  /** Stop: no new reads; once the reads in progress have settled, Fetch.disable and detach (only what we attached). Also cancels an attach in progress. */
  release(viewId: string, wc: Electron.WebContents): void {
    this.#gen.set(viewId, (this.#gen.get(viewId) ?? 0) + 1);
    this.#warned.delete(viewId);
    const state = this.#views.get(viewId);
    if (!state) return;
    this.#views.delete(viewId);
    state.wc.debugger.off("message", state.onMessage);
    state.wc.debugger.off("detach", state.onDetach);
    const done = (async () => {
      await Promise.allSettled([...state.reads]); // never take the debugger away while a body is being read (the page would be held or broken)
      if (wc.isDestroyed()) return;
      await this.#send(wc, "Fetch.disable").catch(() => {});
      try {
        wc.debugger.detach();
      } catch {
        /* already gone */
      }
    })().finally(() => this.#releasing.delete(viewId));
    this.#releasing.set(viewId, done);
  }

  /** The setting turned off: every attach in progress gives up, and everything attached is released. */
  dispose(views: Iterable<[string, Electron.WebContents]>): void {
    this.#disposed = true;
    for (const [id, wc] of views) this.release(id, wc);
  }

  #paused(viewId: string, state: ViewState, p: Record<string, any>): void {
    this.stats.paused++;
    const requestId = String(p.requestId);
    const cont = () => this.#send(state.wc, "Fetch.continueRequest", { requestId }).catch(() => {}); // unchanged, always
    const info: PausedInfo = {
      url: String(p.request?.url ?? ""),
      resourceType: String(p.resourceType ?? ""),
      frameId: String(p.frameId ?? ""),
      ...(typeof p.responseStatusCode === "number" ? { status: p.responseStatusCode } : {}),
      ...(Array.isArray(p.responseHeaders) ? { headers: p.responseHeaders as { name: string; value: string }[] } : {}),
      ...(typeof p.responseErrorReason === "string" ? { errorReason: p.responseErrorReason } : {}),
    };
    const a = classifyPaused(info, state.mainFrameId, state.scope);
    if (a.action !== "read") {
      this.stats.continued++;
      void cont();
      if (a.action === "status") this.#onStatus(viewId, a.pageUrl, a.http);
      return;
    }
    // The read is never abandoned: continueRequest is sent only after getResponseBody has settled (sending it while the
    // body is still being read is undefined in CDP and could truncate the page). The monitor, which must not wait for a
    // slow body, gets null after 5 s; the late text is dropped.
    const read: Promise<string | null> = (async () => {
      try {
        const r = await this.#send(state.wc, "Fetch.getResponseBody", { requestId });
        const raw = String(r.body ?? "");
        if (raw.length > Math.ceil((a.maxChars * 4) / 3) + 4) return null; // the base64 size, before decoding
        const text = r.base64Encoded ? Buffer.from(raw, "base64").toString("utf8") : raw;
        if (text.length > a.maxChars) return null;
        this.stats.read++;
        return text;
      } catch {
        return null;
      }
    })();
    const settled: Promise<void> = read.then(async () => {
      this.stats.continued++;
      await cont();
    });
    state.reads.add(settled);
    void settled.finally(() => state.reads.delete(settled));
    const body = withTimeout(read, BODY_TIMEOUT_MS).catch(() => null);
    if (a.kind === "counters") this.#onCounters(viewId, a.pageUrl, body);
    else this.#onBody(viewId, a.kind, a.pageUrl, body);
  }
}
