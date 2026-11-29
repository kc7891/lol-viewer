import { describe, expect, it } from "vitest";
import type { ProbeResponse, RunesStatus } from "@lol-viewer/protocol";
import {
  createRunesMonitor,
  RUNES_CACHE_SIZE,
  RUNES_CACHE_TTL_MS,
  RUNES_FETCH_MIN_INTERVAL_MS,
  RUNES_PAGES_FOCUS_MIN_MS,
  type FetchPageResult,
  type RunesViewEvent,
} from "./monitor.ts";
import { PICK_PERKS, qData, stateHtml, WIN_PERKS } from "./test-helpers.ts";

const U = "https://lolalytics.com/lol/aatrox/build/?lane=top";
const U_JUNGLE = "https://lolalytics.com/lol/aatrox/build/?lane=jungle";
const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};

/** The monitor has no timers: the only clock is `now`. Intercepted bodies and fetches resolve when the test says so. */
function setup(opts: { targets?: string[]; manual?: boolean; pages?: () => ProbeResponse | Promise<ProbeResponse> } = {}) {
  let now = 1_000_000;
  const pushed: RunesStatus[] = [];
  const logs: string[] = [];
  const state = {
    targets: opts.targets ?? ["viewer-1"],
    hidden: new Set<string>(),
    urls: new Map<string, string>([["viewer-1", U], ["viewer-2", U]]),
    intercepting: new Set<string>(),
    pagesBody: [] as unknown,
    inventory: { ownedPageCount: 3 } as unknown,
    fetchResult: undefined as FetchPageResult | undefined,
  };
  const fetched: string[] = [];
  const pendingFetch: ((r: FetchPageResult) => void)[] = [];
  const reloaded: string[] = [];
  const m = createRunesMonitor({
    isTarget: (id) => state.targets.includes(id) && !state.hidden.has(id),
    targets: () => state.targets.filter((id) => !state.hidden.has(id)),
    url: (id) => state.urls.get(id) ?? null,
    intercepting: (id) => state.intercepting.has(id),
    fetchPage: (url) => {
      fetched.push(url);
      if (opts.manual) return new Promise<FetchPageResult>((r) => pendingFetch.push(r));
      return Promise.resolve(state.fetchResult ?? { status: 200, text: stateHtml({ lane: url.includes("lane=jungle") ? "jungle" : "top" }) });
    },
    reloadView: (id) => void reloaded.push(id),
    get: async (path) => {
      if (opts.pages) return opts.pages();
      return { status: 200, ms: 1, body: path.endsWith("inventory") ? state.inventory : state.pagesBody };
    },
    buildPath: (id) => (id === "perkPages" ? "/lol-perks/v1/pages" : "/lol-perks/v1/inventory"),
    push: (s) => pushed.push(s),
    log: (level, msg) => logs.push(`${level} ${msg}`),
    now: () => now,
  });
  return {
    m, state, pushed, logs, fetched, pendingFetch, reloaded,
    tick: (ms: number) => void (now += ms),
    advance: async (ms: number) => {
      now += ms;
      await flush();
    },
  };
}
const view = (h: ReturnType<typeof setup>, id = "viewer-1") => h.m.status.views[id];
const winKeystone = (h: ReturnType<typeof setup>, id = "viewer-1") => {
  const v = view(h, id);
  return v?.state === "read" && v.win.ok ? v.win.keystoneId : null;
};
/** An intercepted body that resolves now. */
const body = (text: string | null) => Promise.resolve(text);

describe("createRunesMonitor", () => {
  it("1. an intercepted document shown by navigated: published, no fetch", async () => {
    const h = setup();
    h.m.setEnabled(true);
    await flush();
    h.fetched.length = 0;
    const f0 = h.m.stats.fetches;
    h.state.intercepting.add("viewer-1");
    h.m.intercepted("viewer-1", "document", U, body(stateHtml()));
    h.m.viewEvent("viewer-1", "navigated");
    await flush();
    expect(view(h)).toMatchObject({ state: "read", source: "page", championId: 266 });
    expect(h.m.stats.fetches).toBe(f0);
    expect(h.m.stats.intercepted).toBe(1);
  });
  it("2. an URL with no data: exactly one fallback fetch (no-intercept when intercepting, no-debugger when not)", async () => {
    const h = setup();
    h.m.setEnabled(true);
    await flush();
    expect(h.fetched).toEqual([U]); // attached-late
    expect(h.logs).toContain("info fallback reason=attached-late");
    h.state.urls.set("viewer-1", U_JUNGLE);
    h.state.intercepting.add("viewer-1");
    h.m.viewEvent("viewer-1", "navigated");
    await flush();
    expect(h.fetched).toEqual([U, U_JUNGLE]);
    expect(h.logs).toContain("info fallback reason=no-intercept");
    h.state.intercepting.delete("viewer-1");
    h.state.urls.set("viewer-1", "https://lolalytics.com/lol/aatrox/build/?lane=top&tier=gold");
    h.m.viewEvent("viewer-1", "in-page");
    await flush();
    expect(h.logs).toContain("info fallback reason=no-debugger");
    expect(h.m.stats.fetches).toBe(3);
  });
  it("3. a body still being read: navigated waits for it (no fetch)", async () => {
    const h = setup();
    h.m.setEnabled(true);
    await flush();
    const f0 = h.m.stats.fetches;
    h.state.urls.set("viewer-1", U_JUNGLE);
    let release!: (t: string | null) => void;
    h.m.intercepted("viewer-1", "document", U_JUNGLE, new Promise<string | null>((r) => (release = r)));
    h.m.viewEvent("viewer-1", "navigated");
    await flush();
    expect(view(h)?.url).toBe(U); // still the old page's data
    release(stateHtml({ lane: "jungle" }));
    await flush();
    expect(view(h)?.url).toBe(U_JUNGLE);
    expect(h.m.stats.fetches).toBe(f0);
  });
  it("3b. an intercepted body that could not be read (null): the fallback is used", async () => {
    const h = setup();
    h.m.setEnabled(true);
    await flush();
    h.state.urls.set("viewer-1", U_JUNGLE);
    h.state.intercepting.add("viewer-1");
    h.m.intercepted("viewer-1", "document", U_JUNGLE, body(null));
    h.m.viewEvent("viewer-1", "navigated");
    await flush();
    expect(h.fetched).toContain(U_JUNGLE);
    expect(h.logs).toContain("info fallback reason=no-intercept");
  });
  it("4. a q-data prefetch of another URL does not change the view; the later in-page move uses it (no fetch)", async () => {
    const h = setup();
    h.m.setEnabled(true);
    await flush();
    const f0 = h.m.stats.fetches;
    const before = JSON.stringify(view(h));
    h.m.intercepted("viewer-1", "q-data", U_JUNGLE, body(qData()));
    await flush();
    expect(JSON.stringify(view(h))).toBe(before);
    h.state.urls.set("viewer-1", U_JUNGLE);
    h.m.viewEvent("viewer-1", "in-page");
    await flush();
    expect(view(h)).toMatchObject({ url: U_JUNGLE, state: "read" });
    expect(winKeystone(h)).toBe(8010);
    const v = view(h);
    expect(v?.state === "read" && v.win.ok && v.win.keystoneId).toBe(8010);
    expect(h.m.stats.fetches).toBe(f0);
  });
  it("5. an in-page move to the same normalized URL does nothing", async () => {
    const h = setup();
    h.m.setEnabled(true);
    await flush();
    const f0 = h.m.stats.fetches;
    const pushes = h.pushed.length;
    h.state.urls.set("viewer-1", `${U}&utm_source=x#top`);
    h.m.viewEvent("viewer-1", "in-page");
    await flush();
    expect(h.m.stats.fetches).toBe(f0);
    expect(h.pushed.length).toBe(pushes);
  });
  it("6. a view that is not shown is not fetched; shown does it once, and only when needed", async () => {
    const h = setup();
    h.state.hidden.add("viewer-1");
    h.m.setEnabled(true);
    await flush();
    expect(h.fetched).toEqual([]);
    h.state.urls.set("viewer-1", U_JUNGLE);
    h.m.viewEvent("viewer-1", "navigated");
    h.m.viewEvent("viewer-1", "in-page");
    await flush();
    expect(h.fetched).toEqual([]);
    h.state.hidden.delete("viewer-1");
    h.m.viewEvent("viewer-1", "shown");
    await flush();
    expect(h.fetched).toEqual([U_JUNGLE]);
    h.m.viewEvent("viewer-1", "shown");
    h.m.windowShown();
    await flush();
    expect(h.fetched).toEqual([U_JUNGLE]); // it has a result: used as is
  });
  it("6c. a view that was hidden when the setting turned on is read when shown: reason attached-late; one that navigated while hidden: not", async () => {
    const h = setup({ targets: ["viewer-1", "viewer-2"] });
    h.state.hidden.add("viewer-1");
    h.state.hidden.add("viewer-2");
    h.m.setEnabled(true);
    h.state.urls.set("viewer-2", U_JUNGLE);
    h.state.intercepting.add("viewer-2");
    h.m.viewEvent("viewer-2", "navigated"); // navigated while hidden: remembered
    h.state.hidden.delete("viewer-1");
    h.state.hidden.delete("viewer-2");
    h.m.viewEvent("viewer-1", "shown");
    h.m.viewEvent("viewer-2", "shown");
    await flush();
    expect(h.logs).toContain("info fallback reason=attached-late");
    expect(h.logs).toContain("info fallback reason=no-intercept");
    expect(h.fetched).toEqual([U, U_JUNGLE]);
  });
  it("7. setting off: events and bodies are ignored, nothing is fetched; on: one fetch per shown view (attached-late)", async () => {
    const h = setup({ targets: ["viewer-1", "viewer-2"] });
    h.m.viewEvent("viewer-1", "navigated");
    h.m.intercepted("viewer-1", "document", U, body(stateHtml()));
    await h.m.reload("viewer-1");
    expect(await h.m.current("viewer-1")).toBeNull();
    await flush();
    expect(h.fetched).toEqual([]);
    expect(h.m.stats.intercepted).toBe(0);
    h.m.setEnabled(true);
    await flush();
    expect(h.fetched).toEqual([U]); // the same URL: one in-flight fetch shared by both views
    expect(view(h, "viewer-1")).toBeDefined();
    expect(view(h, "viewer-2")).toBeDefined();
    h.m.setEnabled(false);
    expect(h.pushed.at(-1)).toEqual({ enabled: false, pages: "unknown", views: {} });
    h.m.viewEvent("viewer-1", "navigated");
    h.m.windowShown();
    await flush();
    expect(h.fetched).toEqual([U]);
  });
  it("8. interceptionLost: the next URL change without data uses the fallback (no-debugger)", async () => {
    const h = setup();
    h.m.setEnabled(true);
    await flush();
    h.state.intercepting.add("viewer-1");
    h.m.interceptionLost("viewer-1");
    h.state.urls.set("viewer-1", U_JUNGLE);
    h.m.viewEvent("viewer-1", "in-page");
    await flush();
    expect(h.logs).toContain("info fallback reason=no-debugger");
  });
  it("9. reload: intercepting -> the page is reloaded, no fetch, the state is cleared (reading)", async () => {
    const h = setup();
    h.m.setEnabled(true);
    await flush();
    const f0 = h.m.stats.fetches;
    h.state.intercepting.add("viewer-1");
    await h.m.reload("viewer-1");
    expect(h.reloaded).toEqual(["viewer-1"]);
    expect(h.m.stats.fetches).toBe(f0);
    expect(view(h)).toBeUndefined();
    h.m.intercepted("viewer-1", "document", U, body(stateHtml()));
    h.m.viewEvent("viewer-1", "navigated");
    await flush();
    expect(view(h)).toMatchObject({ state: "read", source: "page" });
  });
  it("9b. reload: not intercepting -> the view is reloaded too (that clears a failed load) and the data fetched once, whatever the 10 s limit", async () => {
    const h = setup();
    h.m.setEnabled(true);
    await flush();
    await h.m.reload("viewer-1");
    await h.m.reload("viewer-1");
    expect(h.m.stats.fetches).toBe(3);
    expect(h.logs.filter((l) => l.includes("reason=reload"))).toHaveLength(2);
    expect(h.reloaded).toEqual(["viewer-1", "viewer-1"]);
  });
  it("10. documentStatus: the failure is shown, nothing is fetched", async () => {
    const h = setup();
    h.m.setEnabled(true);
    await flush();
    const f0 = h.m.stats.fetches;
    h.state.urls.set("viewer-1", U_JUNGLE);
    h.m.documentStatus("viewer-1", U_JUNGLE, 503);
    h.m.viewEvent("viewer-1", "navigated");
    await flush();
    expect(view(h)).toMatchObject({ state: "unavailable", reason: "fetch-failed", detail: "http-503", url: U_JUNGLE });
    expect(h.m.stats.fetches).toBe(f0);
  });
  it("11. the fetch limit (10 s per URL), the LRU of 16 and the 10 minute age", async () => {
    const h = setup();
    h.m.setEnabled(true);
    await flush();
    // a failed fetch answers the same URL again within 10 s from the cache
    h.state.fetchResult = { status: 503, text: "" };
    h.state.urls.set("viewer-1", U_JUNGLE);
    h.m.viewEvent("viewer-1", "navigated");
    await flush();
    expect(view(h)).toMatchObject({ reason: "fetch-failed", detail: "http-503" });
    // 10 minutes later the data is stale: the page is fetched again (reason stale)
    h.state.fetchResult = undefined;
    h.tick(RUNES_CACHE_TTL_MS + 1);
    h.m.viewEvent("viewer-1", "navigated");
    await flush();
    expect(h.logs).toContain("info fallback reason=stale");
    expect(view(h)).toMatchObject({ state: "read" });
    // LRU: more than 16 URLs push the oldest out
    for (let i = 0; i < RUNES_CACHE_SIZE + 2; i++) h.m.intercepted("viewer-1", "q-data", `https://lolalytics.com/lol/aatrox/build/?lane=top&patch=${i}`, body(qData()));
    await flush();
    const f = h.m.stats.fetches;
    h.state.urls.set("viewer-1", U_JUNGLE);
    h.m.viewEvent("viewer-1", "navigated");
    await flush();
    expect(h.m.stats.fetches).toBe(f); // evicted, but fetched less than 10 s ago: not again
    expect(view(h)).toMatchObject({ state: "read" }); // throttled: the view keeps what it had, no made-up failure is stored
    h.tick(RUNES_FETCH_MIN_INTERVAL_MS + 1);
    h.m.viewEvent("viewer-1", "navigated"); // the same URL again: it was never given a made-up failure, so it is fetched now
    await flush();
    expect(h.m.stats.fetches).toBe(f + 1);
    expect(view(h)).toMatchObject({ state: "read", url: U_JUNGLE });
    expect(RUNES_FETCH_MIN_INTERVAL_MS).toBe(10_000);
  });
  it("12. current: what the page delivered is used however old; without data it fetches once (apply)", async () => {
    const h = setup();
    h.m.setEnabled(true);
    await flush();
    h.m.intercepted("viewer-1", "document", U, body(stateHtml()));
    await flush();
    h.tick(60 * 60_000);
    const f0 = h.m.stats.fetches;
    const cur = await h.m.current("viewer-1");
    expect(cur).toMatchObject({ source: "page", championId: 266 });
    expect(h.m.stats.fetches).toBe(f0);
    h.state.urls.set("viewer-1", U_JUNGLE);
    const cur2 = await h.m.current("viewer-1");
    expect(cur2).toMatchObject({ source: "fetch", url: U_JUNGLE });
    expect(h.m.stats.fetches).toBe(f0 + 1);
    expect(h.logs).toContain("info fallback reason=apply");
    h.state.urls.set("viewer-1", "https://u.gg/");
    expect(await h.m.current("viewer-1")).toEqual({ error: "not-build-page" });
    h.state.urls.set("viewer-1", "https://lolalytics.com/lol/newchamp/build/");
    expect(await h.m.current("viewer-1")).toEqual({ error: "unknown-champion" });
    h.state.urls.delete("viewer-1");
    expect(await h.m.current("viewer-1")).toBeNull();
  });
  it("12b. an unknown champion is a reason from the URL: nothing is fetched", async () => {
    const h = setup();
    h.state.urls.set("viewer-1", "https://lolalytics.com/lol/newchamp/build/");
    h.m.setEnabled(true);
    await flush();
    expect(h.fetched).toEqual([]);
    expect(view(h)).toMatchObject({ state: "unavailable", reason: "unknown-champion" });
  });
  it("13. one fetch per URL at a time", async () => {
    const h = setup({ manual: true, targets: ["viewer-1", "viewer-2"] });
    h.m.setEnabled(true);
    await flush();
    expect(h.fetched).toEqual([U]);
    h.pendingFetch[0]!({ status: 200, text: stateHtml() });
    await flush();
    expect(view(h, "viewer-1")).toMatchObject({ state: "read", source: "fetch" });
    expect(view(h, "viewer-2")).toMatchObject({ state: "read", source: "fetch" });
  });
  it("a read that finishes after the setting was switched off is dropped", async () => {
    const h = setup({ manual: true });
    h.m.setEnabled(true);
    await flush();
    h.m.setEnabled(false);
    h.pendingFetch[0]!({ status: 200, text: stateHtml() });
    await flush();
    expect(h.m.status).toEqual({ enabled: false, pages: "unknown", views: {} });
  });
  it("loading events do not exist for the monitor", async () => {
    const h = setup();
    h.m.setEnabled(true);
    await flush();
    const f0 = h.m.stats.fetches;
    const pushes = h.pushed.length;
    for (const kind of ["loaded", "input", "did-start-loading"]) h.m.viewEvent("viewer-1", kind as RunesViewEvent);
    await flush();
    expect(h.m.stats.fetches).toBe(f0);
    expect(h.pushed.length).toBe(pushes);
  });
  it("no timers, no polling: time passing reads nothing", async () => {
    const h = setup();
    h.m.setEnabled(true);
    await flush();
    const f0 = h.m.stats.fetches;
    for (let i = 0; i < 5; i++) {
      h.tick(10 * 60_000);
      await flush();
    }
    expect(h.m.stats.fetches).toBe(f0);
    expect(h.m.stats.pageReads).toBe(1);
  });
  it("destroyed removes the view and tells the renderer; hidden keeps the state", async () => {
    const h = setup();
    h.m.setEnabled(true);
    await flush();
    h.m.viewEvent("viewer-1", "hidden");
    expect(view(h)).toBeDefined();
    h.m.viewEvent("viewer-1", "destroyed");
    expect(h.m.status.views).toEqual({});
    expect(h.pushed.at(-1)?.views).toEqual({});
  });
  it("a page that is no longer a build page removes the view", async () => {
    const h = setup();
    h.m.setEnabled(true);
    await flush();
    h.state.urls.set("viewer-1", "https://lolalytics.com/lol/aatrox/counters/");
    h.m.viewEvent("viewer-1", "navigated");
    await flush();
    expect(h.m.status.views).toEqual({});
  });
  it("sends and logs only on a change, codes and counts only", async () => {
    const h = setup();
    h.m.setEnabled(true);
    await flush();
    const pushes = h.pushed.length;
    h.m.intercepted("viewer-1", "document", U, body(stateHtml()));
    await flush();
    expect(h.pushed.length).toBe(pushes + 1); // fetch -> page: the source changed
    h.m.intercepted("viewer-1", "document", U, body(stateHtml()));
    await flush();
    expect(h.pushed.length).toBe(pushes + 1);
    for (const l of h.logs) expect(l).not.toMatch(/\?lane|8010|Aatrox/);
    expect(h.logs.some((l) => l.includes("source=page objs=48 candidates=1 checked=header win=ok pick=ok"))).toBe(true);
  });
  it("the builds are the fixture's values", async () => {
    const h = setup();
    h.m.setEnabled(true);
    await flush();
    const cur = await h.m.current("viewer-1");
    if (!cur || "error" in cur) throw new Error("expected builds");
    expect(cur.win.ok && cur.win.build.perkIds).toEqual(WIN_PERKS);
    expect(cur.pick.ok && cur.pick.build.perkIds).toEqual(PICK_PERKS);
  });

  describe("the pages state", () => {
    const appPage = { id: 51, name: "LoL Viewer", isEditable: true, isDeletable: true, current: false };
    it("is read on enable, lcuChanged and afterApply only", async () => {
      const h = setup();
      h.state.pagesBody = [appPage];
      h.m.setEnabled(true);
      await h.advance(1000);
      expect(h.m.stats.pageReads).toBe(1);
      expect(h.m.status.pages).toBe("has-app-page");
      await h.advance(120_000);
      expect(h.m.stats.pageReads).toBe(1);
      h.m.lcuChanged();
      await flush();
      expect(h.m.stats.pageReads).toBe(2);
      h.m.afterApply("viewer-1");
      await h.advance(1000);
      expect(h.m.stats.pageReads).toBe(3);
    });
    it("windowFocused re-reads only while full, at most every 5 s", async () => {
      const h = setup();
      h.state.pagesBody = [{ ...appPage, name: "Page A" }, { ...appPage, id: 52, name: "Page B" }];
      h.state.inventory = { ownedPageCount: 2 };
      h.m.setEnabled(true);
      await h.advance(1000);
      expect(h.m.status.pages).toBe("full");
      h.m.windowFocused();
      await flush();
      expect(h.m.stats.pageReads).toBe(1); // too soon
      await h.advance(RUNES_PAGES_FOCUS_MIN_MS);
      h.state.pagesBody = [{ ...appPage, name: "Page A" }];
      h.m.windowFocused();
      await flush();
      expect(h.m.stats.pageReads).toBe(2);
      expect(h.m.status.pages).toBe("free-slot");
      h.m.windowFocused(); // not full any more
      await h.advance(RUNES_PAGES_FOCUS_MIN_MS * 2);
      h.m.windowFocused();
      await flush();
      expect(h.m.stats.pageReads).toBe(2);
    });
    it("is unknown when the client does not answer, and logs the change", async () => {
      const h = setup({ pages: () => ({ status: 0, ms: 0, body: null, error: "network" }) });
      h.m.setEnabled(true);
      await h.advance(1000);
      expect(h.m.status.pages).toBe("unknown");
      expect(h.logs.filter((l) => l.includes("pages"))).toEqual([]);
    });
    it("logs the pages state when it changes", async () => {
      const h = setup();
      h.state.pagesBody = [{ ...appPage, name: "Page A" }];
      h.state.inventory = { ownedPageCount: 1 };
      h.m.setEnabled(true);
      await h.advance(1000);
      expect(h.logs).toContain("info pages full");
    });
  });
});
