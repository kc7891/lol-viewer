/**
 * Counter picks, the part of main that does not touch Electron (M-048, design counter-picks-design.md 3.3 and 11.2): the cache (12 h, at most
 * COUNTER_CACHE_MAX tables, failures never cached), joining of identical requests, the one-at-a-time queue (cap 10, the oldest is dropped as `superseded`),
 * the pacing (the next page is opened 1.5 s after the previous one finished loading, or 15 s after it was opened), the timeouts
 * and the switch-off. The view itself (open a URL, close it, what it received) is injected: see counters.ts.
 * Nothing here fetches anything: a table can only come from the document the hidden view itself received.
 */
import { counterKey, enemyPageUrl, getChampion, parseEnemyPage } from "@lol-viewer/core";
import type { CounterFailure, CounterPeriod, CounterRequest, CounterResult } from "@lol-viewer/protocol";
import { CounterRequestSchema } from "@lol-viewer/protocol";

/** The tables change slowly (a patch's games add up over days): 12 h (M-051). */
export const COUNTER_CACHE_MS = 12 * 60 * 60_000;
/** At most this many tables are kept (the oldest is dropped first). */
export const COUNTER_CACHE_MAX = 100;
export const COUNTER_QUEUE_MAX = 10;
/** The document must arrive (and be read) within this time of the page being opened. */
export const COUNTER_DOCUMENT_TIMEOUT_MS = 10_000;
/** The next page is opened this long after the previous one finished loading... */
export const COUNTER_GAP_MS = 1_500;
/** ...or, if it never reports that, this long after it was opened. */
export const COUNTER_LOAD_TIMEOUT_MS = 15_000;
/** The hidden view is closed when no request came for this long. */
export const COUNTER_IDLE_MS = 30_000;

export type CountersDeps = {
  /** Make sure the hidden view exists and is being watched (debugger attached). false: not possible. */
  ensureView(): Promise<boolean>;
  /** Start loading this URL in the hidden view. */
  open(url: string): void;
  /** Close the hidden view (and detach the debugger). */
  closeView(): void;
  now(): number;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
  log(msg: string): void;
};

type Job = {
  key: string;
  req: { championId: number; lane: CounterRequest["lane"]; period: CounterPeriod };
  slug: string;
  url: string;
  resolve: (r: CounterResult) => void;
  promise: Promise<CounterResult>;
};
type Current = {
  job: Job;
  /** Bumped per job: an event or a timer of an earlier job does nothing. */
  id: number;
  documentSeen: boolean;
  resultDone: boolean;
  finished: boolean;
  timers: unknown[];
};

export class CountersController {
  readonly stats = { opened: 0, hits: 0, failures: 0 };
  #deps: CountersDeps;
  #enabled = false;
  #cache = new Map<string, { at: number; result: Extract<CounterResult, { ok: true }> }>();
  /** Every job that is queued or running, by key (joined requests share it). */
  #inflight = new Map<string, Job>();
  #queue: Job[] = [];
  #cur: Current | null = null;
  #seq = 0;
  #idle: unknown = null;
  #viewOpen = false;

  constructor(deps: CountersDeps) {
    this.#deps = deps;
  }

  get enabled(): boolean {
    return this.#enabled;
  }
  get viewOpen(): boolean {
    return this.#viewOpen;
  }
  get queued(): number {
    return this.#queue.length;
  }

  setEnabled(on: boolean): void {
    if (on === this.#enabled) return;
    this.#enabled = on;
    if (on) return;
    this.#seq++; // late events of the running job do nothing
    const jobs = [...this.#queue, ...(this.#cur ? [this.#cur.job] : [])];
    this.#queue = [];
    this.#clearTimers();
    this.#cur = null;
    this.#inflight.clear();
    this.#cache.clear();
    for (const j of jobs) j.resolve({ ok: false, reason: "disabled" });
    this.#closeView();
  }

  /** Close everything (app quit). */
  dispose(): void {
    this.setEnabled(false);
  }

  get(raw: unknown): Promise<CounterResult> {
    if (!this.#enabled) return Promise.resolve({ ok: false, reason: "disabled" });
    const parsed = CounterRequestSchema.safeParse(raw);
    const champion = parsed.success ? getChampion(parsed.data.championId) : undefined;
    if (!parsed.success || !champion) return Promise.resolve({ ok: false, reason: "invalid" });
    const { lane, period, force } = parsed.data;
    const key = counterKey(champion.id, lane, period);
    const joined = this.#inflight.get(key);
    if (joined) return joined.promise; // a fetch for this key is already coming (force included: it is fresh anyway)
    if (!force) {
      const hit = this.#cache.get(key);
      if (hit && this.#deps.now() - hit.at < COUNTER_CACHE_MS) {
        this.stats.hits++;
        return Promise.resolve(hit.result);
      }
    }
    let resolve!: (r: CounterResult) => void;
    const promise = new Promise<CounterResult>((r) => (resolve = r));
    const job: Job = { key, req: { championId: champion.id, lane, period }, slug: champion.slug, url: enemyPageUrl(champion.slug, lane, period), resolve, promise };
    this.#inflight.set(key, job);
    this.#queue.push(job);
    while (this.#queue.length > COUNTER_QUEUE_MAX) {
      const old = this.#queue.shift()!;
      this.#inflight.delete(old.key);
      old.resolve({ ok: false, reason: "superseded" });
    }
    this.#clearIdle();
    this.#pump();
    return promise;
  }

  // ── what the hidden view reports ──

  /** The view received the enemy's build-page document of `pageUrl`; `body` is its text (null: could not be read). */
  onDocument(pageUrl: string, body: Promise<string | null>): void {
    const c = this.#cur;
    if (!c || c.resultDone || pageUrl !== c.job.url) return;
    c.documentSeen = true;
    const id = c.id;
    void body.then((text) => {
      if (this.#cur?.id !== id || this.#cur.resultDone) return;
      if (text === null) return this.#fail(c, "timeout");
      const r = parseEnemyPage(text, c.job.req);
      if (!r.ok) return this.#fail(c, r.reason);
      this.#succeed(c, { ok: true, table: r.table });
    });
  }

  /** The enemy's build-page document came back with an HTTP status other than 200. */
  onStatus(pageUrl: string, _http: number): void {
    const c = this.#cur;
    if (!c || c.resultDone || pageUrl !== c.job.url) return;
    this.#fail(c, "http");
  }

  /** The page finished loading (or failed to). */
  onFinished(): void {
    const c = this.#cur;
    if (!c || c.finished) return;
    c.finished = true;
    // Loaded without the document having been read yet: the 10 s document timer decides. Otherwise the gap starts now.
    if (c.resultDone) this.#settle(c);
  }

  /** The debugger was detached from the view. */
  onLost(): void {
    const c = this.#cur;
    if (c && !c.resultDone) this.#fail(c, "intercept-unavailable");
  }

  // ── internals ──

  #pump(): void {
    if (this.#cur || !this.#enabled) return;
    const job = this.#queue.shift();
    if (!job) {
      this.#armIdle();
      return;
    }
    const c: Current = { job, id: ++this.#seq, documentSeen: false, resultDone: false, finished: false, timers: [] };
    this.#cur = c;
    void this.#start(c);
  }

  async #start(c: Current): Promise<void> {
    let ok = false;
    try {
      this.#viewOpen = true;
      ok = await this.#deps.ensureView();
    } catch {
      ok = false;
    }
    if (this.#cur?.id !== c.id) return; // switched off meanwhile
    if (!ok) {
      this.#fail(c, "intercept-unavailable");
      this.#settle(c, true); // nothing was opened: only the gap before the next try
      return;
    }
    this.stats.opened++;
    c.timers.push(this.#deps.setTimer(() => this.#fail(c, "timeout"), COUNTER_DOCUMENT_TIMEOUT_MS));
    c.timers.push(this.#deps.setTimer(() => this.#settle(c, true), COUNTER_LOAD_TIMEOUT_MS));
    this.#deps.open(c.job.url);
  }

  #succeed(c: Current, r: Extract<CounterResult, { ok: true }>): void {
    if (c.resultDone) return;
    const now = this.#deps.now();
    for (const [k, v] of this.#cache) if (now - v.at >= COUNTER_CACHE_MS) this.#cache.delete(k); // expired ones are never served
    this.#cache.delete(c.job.key); // a refreshed table goes to the end (the newest)
    this.#cache.set(c.job.key, { at: now, result: r });
    while (this.#cache.size > COUNTER_CACHE_MAX) this.#cache.delete(this.#cache.keys().next().value!);
    this.#done(c, r);
  }

  #fail(c: Current, reason: CounterFailure): void {
    if (c.resultDone) return;
    this.stats.failures++;
    this.#deps.log(`counters: failed ${reason} ${c.job.slug} ${c.job.req.lane} ${c.job.req.period}`);
    this.#done(c, { ok: false, reason });
  }

  #done(c: Current, r: CounterResult): void {
    c.resultDone = true;
    this.#inflight.delete(c.job.key);
    c.job.resolve(r);
    if (c.finished) this.#settle(c);
  }

  /** Wait the gap (the page finished loading, or its time ran out), then let the next request open its page. */
  #settle(c: Current, byTimeout = false): void {
    if (this.#cur?.id !== c.id || !c.resultDone && !byTimeout) return;
    if (byTimeout && !c.resultDone) this.#fail(c, "timeout");
    this.#clearTimers();
    const id = c.id;
    c.timers.push(
      this.#deps.setTimer(() => {
        if (this.#cur?.id !== id) return;
        this.#cur = null;
        this.#pump();
      }, COUNTER_GAP_MS),
    );
  }

  #clearTimers(): void {
    if (!this.#cur) return;
    for (const t of this.#cur.timers) this.#deps.clearTimer(t);
    this.#cur.timers = [];
  }

  #armIdle(): void {
    this.#clearIdle();
    if (!this.#viewOpen) return;
    this.#idle = this.#deps.setTimer(() => {
      this.#idle = null;
      if (!this.#cur && this.#queue.length === 0) this.#closeView();
    }, COUNTER_IDLE_MS);
  }

  #clearIdle(): void {
    if (this.#idle !== null) this.#deps.clearTimer(this.#idle);
    this.#idle = null;
  }

  #closeView(): void {
    this.#clearIdle();
    if (!this.#viewOpen) return;
    this.#viewOpen = false;
    this.#deps.closeView();
  }
}
