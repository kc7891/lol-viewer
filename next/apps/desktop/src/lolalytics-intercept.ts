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
import { classifyPaused, type PausedInfo } from "@lol-viewer/core";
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

const ATTACH_TIMEOUT_MS = 1000;
const BODY_TIMEOUT_MS = 5000;

export type OnBody = (viewId: string, kind: "document" | "q-data", pageUrl: string, body: Promise<string | null>) => void;
export type OnStatus = (viewId: string, pageUrl: string, http: number) => void;
export type OnLost = (viewId: string, reason: string) => void;

type ViewState = {
  wc: Electron.WebContents;
  mainFrameId: string;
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
  #warned = new Set<string>();
  #onBody: OnBody;
  #onStatus: OnStatus;
  #onLost: OnLost;

  constructor(onBody: OnBody, onStatus: OnStatus, onLost: OnLost) {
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

  /** Attach and enable the Fetch patterns (once per view; gives up after 1 s). false: not available (logged once per view). */
  ensure(viewId: string, wc: Electron.WebContents): Promise<boolean> {
    if (this.#views.has(viewId)) return Promise.resolve(true);
    const running = this.#pending.get(viewId);
    if (running) return running;
    const p = this.#attach(viewId, wc).finally(() => this.#pending.delete(viewId));
    this.#pending.set(viewId, p);
    return p;
  }

  async #attach(viewId: string, wc: Electron.WebContents): Promise<boolean> {
    if (wc.isDestroyed()) return false;
    let attachedHere = false;
    try {
      if (wc.debugger.isAttached()) throw new Error("already attached");
      wc.debugger.attach("1.3");
      attachedHere = true;
      const info = await withTimeout(this.#send(wc, "Target.getTargetInfo"), ATTACH_TIMEOUT_MS);
      const mainFrameId = String(info?.targetInfo?.targetId ?? "");
      if (!mainFrameId) throw new Error("no target");
      await withTimeout(this.#send(wc, "Fetch.enable", { patterns: INTERCEPT_PATTERNS }), ATTACH_TIMEOUT_MS);
      const state: ViewState = {
        wc,
        mainFrameId,
        onMessage: (_e, method, params) => {
          if (method === "Fetch.requestPaused") this.#paused(viewId, state, params as Record<string, any>);
        },
        onDetach: (_e, reason) => {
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
      if (attachedHere) {
        try {
          wc.debugger.detach();
        } catch {
          /* already gone */
        }
      }
      if (!this.#warned.has(viewId)) {
        this.#warned.add(viewId);
        log.info("runes", `intercept ${viewId} unavailable`);
      }
      return false;
    }
  }

  /** Stop: Fetch.disable and detach (only what we attached). */
  release(viewId: string, wc: Electron.WebContents): void {
    const state = this.#views.get(viewId);
    this.#warned.delete(viewId);
    if (!state) return;
    this.#views.delete(viewId);
    state.wc.debugger.off("message", state.onMessage);
    state.wc.debugger.off("detach", state.onDetach);
    if (wc.isDestroyed()) return;
    void this.#send(wc, "Fetch.disable").catch(() => {});
    try {
      wc.debugger.detach();
    } catch {
      /* already gone */
    }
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
    const a = classifyPaused(info, state.mainFrameId);
    if (a.action !== "read") {
      this.stats.continued++;
      void cont();
      if (a.action === "status") this.#onStatus(viewId, a.pageUrl, a.http);
      return;
    }
    const body: Promise<string | null> = (async () => {
      try {
        const r = await withTimeout(this.#send(state.wc, "Fetch.getResponseBody", { requestId }), BODY_TIMEOUT_MS); // never hold the page longer
        const raw = String(r.body ?? "");
        if (raw.length > Math.ceil((a.maxChars * 4) / 3) + 4) return null; // the base64 size, before decoding
        const text = r.base64Encoded ? Buffer.from(raw, "base64").toString("utf8") : raw;
        if (text.length > a.maxChars) return null;
        this.stats.read++;
        return text;
      } catch {
        return null;
      } finally {
        this.stats.continued++;
        await cont();
      }
    })();
    this.#onBody(viewId, a.kind, a.pageUrl, body);
  }
}
