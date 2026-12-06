import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHAMPIONS, enemyPageUrl } from "@lol-viewer/core";
import { enemyStateHtml } from "../../../packages/core/src/counters/test-helpers.ts";
import { COUNTER_CACHE_MAX, COUNTER_CACHE_MS, COUNTER_GAP_MS, COUNTER_IDLE_MS, COUNTER_LOAD_TIMEOUT_MS, COUNTER_QUEUE_MAX, CountersController } from "./counters-core.ts";

const AHRI = 103;
const ZED = 238;
const SLUG: Record<number, string> = { 103: "ahri", 238: "zed", 266: "aatrox", 9: "fiddlesticks", 1: "annie", 2: "olaf", 3: "galio", 4: "twistedfate", 5: "xinzhao", 6: "urgot", 7: "leblanc", 8: "vladimir", 10: "kayle", 11: "masteryi", 12: "alistar" };

function setup(opts: { ensure?: boolean } = {}) {
  const opened: string[] = [];
  let viewClosed = 0;
  const logs: string[] = [];
  let ensureOk = opts.ensure ?? true;
  const c = new CountersController({
    ensureView: async () => ensureOk,
    open: (u) => void opened.push(u),
    closeView: () => void viewClosed++,
    now: () => Date.now(),
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
    log: (m) => void logs.push(m),
  });
  c.setEnabled(true);
  const page = (championId: number, lane: "middle" | "top" = "middle") => enemyStateHtml({ championId, lane, rows: { top: [{ id: 9, wr: 40, n: 100 }], middle: [{ id: 9, wr: 41, n: 90 }] } });
  /** What the hidden view does for the page that was opened last. */
  const serve = async (championId: number, lane: "middle" | "top" = "middle", text: string | null = page(championId, lane)) => {
    await vi.advanceTimersByTimeAsync(0);
    c.onDocument(enemyPageUrl(SLUG[championId]!, lane), Promise.resolve(text));
    await vi.advanceTimersByTimeAsync(0);
    c.onFinished();
  };
  return { c, opened, logs, closed: () => viewClosed, serve, setEnsure: (v: boolean) => (ensureOk = v) };
}
const req = (championId: number, extra: object = {}) => ({ championId, lane: "middle", ...extra });

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("CountersController", () => {
  it("opens the enemy's build page in the hidden view and returns the table (every lane) read from its document", async () => {
    const t = setup();
    const p = t.c.get(req(AHRI));
    await t.serve(AHRI);
    expect(await p).toMatchObject({ ok: true, table: { championId: AHRI, lane: "middle", rows: { top: [{ championId: 9, vsWr: 60, n: 100 }], middle: [{ championId: 9, vsWr: 59, n: 90 }], jungle: [] } } });
    expect(t.opened).toEqual(["https://lolalytics.com/lol/ahri/build/?lane=middle"]);
  });

  it("the key is the enemy and the enemy's lane: another lane of the same enemy asks again, nothing else does", async () => {
    const t = setup();
    const a = t.c.get(req(AHRI));
    await t.serve(AHRI);
    await a;
    await vi.advanceTimersByTimeAsync(COUNTER_GAP_MS);
    expect((await t.c.get(req(AHRI))).ok).toBe(true); // cached: my own lane is not part of the request at all
    expect(t.opened).toHaveLength(1);
    const moved = t.c.get(req(AHRI, { lane: "top" })); // the enemy moved to another row
    await t.serve(AHRI, "top");
    expect((await moved).ok).toBe(true);
    expect(t.opened).toEqual(["https://lolalytics.com/lol/ahri/build/?lane=middle", "https://lolalytics.com/lol/ahri/build/?lane=top"]);
  });

  it("the period is part of the key: 7d opens its own page (&patch=7), going back to patch uses the cache, a page of the wrong period is refused", async () => {
    const t = setup();
    const rows = { top: [{ id: 9, wr: 40, n: 100 }] };
    const patch = t.c.get(req(AHRI));
    await t.serve(AHRI);
    expect((await patch).ok).toBe(true);
    await vi.advanceTimersByTimeAsync(COUNTER_GAP_MS);
    const seven = t.c.get(req(AHRI, { period: "7d" }));
    await vi.advanceTimersByTimeAsync(0);
    t.c.onDocument(enemyPageUrl("ahri", "middle", "7d"), Promise.resolve(enemyStateHtml({ championId: AHRI, lane: "middle", rows, patch: "7" })));
    await vi.advanceTimersByTimeAsync(0);
    t.c.onFinished();
    expect(await seven).toMatchObject({ ok: true, table: { patch: "7" } });
    await vi.advanceTimersByTimeAsync(COUNTER_GAP_MS);
    expect((await t.c.get(req(AHRI, { period: "patch" }))).ok).toBe(true);
    expect((await t.c.get(req(AHRI, { period: "7d" }))).ok).toBe(true);
    expect(t.opened).toEqual(["https://lolalytics.com/lol/ahri/build/?lane=middle", "https://lolalytics.com/lol/ahri/build/?lane=middle&patch=7"]);
    expect(t.c.stats.hits).toBe(2);
    // A page whose header says "16.23" for a 7d request (or "7" for a patch one) is the wrong page.
    await vi.advanceTimersByTimeAsync(COUNTER_CACHE_MS);
    const wrong = t.c.get(req(ZED, { period: "7d" }));
    await vi.advanceTimersByTimeAsync(0);
    t.c.onDocument(enemyPageUrl("zed", "middle", "7d"), Promise.resolve(enemyStateHtml({ championId: ZED, lane: "middle", rows })));
    await vi.advanceTimersByTimeAsync(0);
    expect(await wrong).toEqual({ ok: false, reason: "header-mismatch" });
  });

  it("caches for 12 hours without opening again, then asks again", async () => {
    const t = setup();
    const p = t.c.get(req(AHRI));
    await t.serve(AHRI);
    await p;
    await vi.advanceTimersByTimeAsync(COUNTER_GAP_MS);
    expect((await t.c.get(req(AHRI))).ok).toBe(true);
    expect(t.opened).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(COUNTER_CACHE_MS);
    const again = t.c.get(req(AHRI));
    await t.serve(AHRI);
    await again;
    expect(t.opened).toHaveLength(2);
  });

  it("keeps at most COUNTER_CACHE_MAX tables, dropping the oldest first", async () => {
    const t = setup();
    const champs = CHAMPIONS.slice(0, COUNTER_CACHE_MAX + 1);
    expect(champs).toHaveLength(COUNTER_CACHE_MAX + 1);
    for (const ch of champs) {
      const p = t.c.get(req(ch.id));
      await vi.advanceTimersByTimeAsync(0);
      t.c.onDocument(enemyPageUrl(ch.slug, "middle"), Promise.resolve(enemyStateHtml({ championId: ch.id, lane: "middle", rows: { middle: [{ id: 9, wr: 41, n: 90 }] } })));
      await vi.advanceTimersByTimeAsync(0);
      t.c.onFinished();
      expect((await p).ok).toBe(true);
      await vi.advanceTimersByTimeAsync(COUNTER_GAP_MS);
    }
    expect(t.opened).toHaveLength(COUNTER_CACHE_MAX + 1);
    // The newest ones are still cached; the first one was dropped and is opened again.
    expect((await t.c.get(req(champs[COUNTER_CACHE_MAX]!.id))).ok).toBe(true);
    expect((await t.c.get(req(champs[1]!.id))).ok).toBe(true);
    expect(t.opened).toHaveLength(COUNTER_CACHE_MAX + 1);
    void t.c.get(req(champs[0]!.id));
    await vi.advanceTimersByTimeAsync(0);
    expect(t.opened).toHaveLength(COUNTER_CACHE_MAX + 2);
    expect(t.opened.at(-1)).toBe(enemyPageUrl(champs[0]!.slug, "middle"));
  });

  it("force ignores the cache", async () => {
    const t = setup();
    const p = t.c.get(req(AHRI));
    await t.serve(AHRI);
    await p;
    await vi.advanceTimersByTimeAsync(COUNTER_GAP_MS);
    const f = t.c.get(req(AHRI, { force: true }));
    await t.serve(AHRI);
    await f;
    expect(t.opened).toHaveLength(2);
  });

  it("joins identical requests that are queued or running", async () => {
    const t = setup();
    const a = t.c.get(req(AHRI));
    const b = t.c.get(req(AHRI));
    const c2 = t.c.get(req(AHRI, { force: true }));
    expect(b).toBe(a);
    expect(c2).toBe(a);
    await t.serve(AHRI);
    expect((await a).ok).toBe(true);
    expect(t.opened).toHaveLength(1);
  });

  it("opens one page at a time: the next one 1.5 s after the previous finished loading", async () => {
    const t = setup();
    const a = t.c.get(req(AHRI));
    const b = t.c.get(req(ZED));
    await vi.advanceTimersByTimeAsync(0);
    expect(t.opened).toHaveLength(1);
    await t.serve(AHRI);
    await a;
    await vi.advanceTimersByTimeAsync(COUNTER_GAP_MS - 1);
    expect(t.opened).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(t.opened).toHaveLength(2);
    await t.serve(ZED);
    expect((await b).ok).toBe(true);
  });

  it("goes on 15 s after opening when the page never reports that it finished", async () => {
    const t = setup();
    const a = t.c.get(req(AHRI));
    const b = t.c.get(req(ZED));
    await vi.advanceTimersByTimeAsync(0);
    t.c.onDocument(enemyPageUrl("ahri", "middle"), Promise.resolve(enemyStateHtml({ championId: AHRI, lane: "middle", rows: {} })));
    expect((await a).ok).toBe(true);
    await vi.advanceTimersByTimeAsync(COUNTER_LOAD_TIMEOUT_MS - 1000);
    expect(t.opened).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1000 + COUNTER_GAP_MS);
    expect(t.opened).toHaveLength(2);
    void b;
  });

  it("does not cache a failure: the next request opens the page again", async () => {
    const t = setup();
    const a = t.c.get(req(AHRI));
    await t.serve(AHRI, "middle", "<html>no state</html>");
    expect(await a).toEqual({ ok: false, reason: "no-script" });
    expect(t.logs).toEqual(["counters: failed no-script ahri middle patch"]);
    await vi.advanceTimersByTimeAsync(COUNTER_GAP_MS);
    const b = t.c.get(req(AHRI));
    await t.serve(AHRI);
    expect((await b).ok).toBe(true);
    expect(t.opened).toHaveLength(2);
  });

  it("a header that is for another page is refused", async () => {
    const t = setup();
    const a = t.c.get(req(AHRI));
    await t.serve(AHRI, "middle", enemyStateHtml({ championId: ZED, lane: "middle", rows: {} }));
    expect(await a).toEqual({ ok: false, reason: "header-mismatch" });
  });

  it("times out when no document is read in 10 s, when the body is unreadable, and on a non-200 document", async () => {
    const t = setup();
    const a = t.c.get(req(AHRI));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await a).toEqual({ ok: false, reason: "timeout" });
    await vi.advanceTimersByTimeAsync(COUNTER_LOAD_TIMEOUT_MS);
    const b = t.c.get(req(ZED));
    await t.serve(ZED, "middle", null);
    expect(await b).toEqual({ ok: false, reason: "timeout" });
    await vi.advanceTimersByTimeAsync(COUNTER_GAP_MS);
    const c3 = t.c.get(req(AHRI, { lane: "top" }));
    await vi.advanceTimersByTimeAsync(0);
    t.c.onStatus(enemyPageUrl("ahri", "top"), 503);
    expect(await c3).toEqual({ ok: false, reason: "http" });
  });

  it("intercept-unavailable when the view cannot be watched, or the debugger is lost; the queue goes on", async () => {
    const t = setup({ ensure: false });
    const a = t.c.get(req(AHRI));
    expect(await a).toEqual({ ok: false, reason: "intercept-unavailable" });
    expect(t.opened).toEqual([]);
    t.setEnsure(true);
    await vi.advanceTimersByTimeAsync(COUNTER_GAP_MS);
    const b = t.c.get(req(ZED));
    await vi.advanceTimersByTimeAsync(0);
    t.c.onLost();
    expect(await b).toEqual({ ok: false, reason: "intercept-unavailable" });
  });

  it("keeps at most 10 waiting: the oldest are dropped as superseded", async () => {
    const t = setup();
    const ids = [AHRI, ZED, 266, 9, 1, 2, 3, 4, 5, 6, 7, 8, 10, 11];
    const ps = ids.map((id) => t.c.get(req(id)));
    await vi.advanceTimersByTimeAsync(0);
    expect(t.c.queued).toBe(COUNTER_QUEUE_MAX);
    const results = await Promise.all(ps.slice(1, 4));
    expect(results).toEqual([{ ok: false, reason: "superseded" }, { ok: false, reason: "superseded" }, { ok: false, reason: "superseded" }]);
    expect(t.c.queued).toBe(10);
  });

  it("disabled: refuses, answers what was waiting, closes the view and forgets the cache", async () => {
    const t = setup();
    const a = t.c.get(req(AHRI));
    const b = t.c.get(req(ZED));
    await t.serve(AHRI);
    await a;
    t.c.setEnabled(false);
    expect(await b).toEqual({ ok: false, reason: "disabled" });
    expect(await t.c.get(req(AHRI))).toEqual({ ok: false, reason: "disabled" });
    expect(t.closed()).toBe(1);
    t.c.setEnabled(true);
    const again = t.c.get(req(AHRI));
    await t.serve(AHRI);
    await again;
    expect(t.opened).toHaveLength(2); // the cache did not survive
  });

  it("refuses a bad request without opening anything", async () => {
    const t = setup();
    for (const bad of [null, {}, { championId: 999999, lane: "top" }, { championId: AHRI, lane: "mid" }, { championId: AHRI, lane: "top", vsLane: "top" }, { ...req(AHRI), extra: 1 }]) {
      expect(await t.c.get(bad)).toEqual({ ok: false, reason: "invalid" });
    }
    expect(t.opened).toEqual([]);
  });

  it("closes the hidden view after 30 s without requests", async () => {
    const t = setup();
    const a = t.c.get(req(AHRI));
    await t.serve(AHRI);
    await a;
    await vi.advanceTimersByTimeAsync(COUNTER_GAP_MS + COUNTER_IDLE_MS - 1);
    expect(t.closed()).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(t.closed()).toBe(1);
    expect(t.c.viewOpen).toBe(false);
  });

  it("ignores a document for a page it did not ask for", async () => {
    const t = setup();
    const a = t.c.get(req(AHRI));
    await vi.advanceTimersByTimeAsync(0);
    t.c.onDocument(enemyPageUrl("zed", "middle"), Promise.resolve(enemyStateHtml({ championId: ZED, lane: "middle", rows: {} })));
    await vi.advanceTimersByTimeAsync(0);
    t.c.onDocument(enemyPageUrl("ahri", "middle"), Promise.resolve(enemyStateHtml({ championId: AHRI, lane: "middle", rows: {} })));
    expect((await a).ok).toBe(true);
  });
});
