import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { ProbeResponse, RunesStatus } from "@lol-viewer/protocol";
import { createRunesMonitor, RUNES_FOLLOW_UP_MS, RUNES_PAGES_FOCUS_MIN_MS, RUNES_SCAN_DEBOUNCE_MS } from "./monitor.ts";
import type { ScanResult } from "./scan.ts";
import { scanHtml, toPickVariant } from "./test-helpers.ts";

const html = readFileSync(new URL("./fixtures/lolalytics-aatrox-build-win.html", import.meta.url), "utf8");
const U = "https://lolalytics.com/lol/aatrox/build/";
const winScan: ScanResult = { url: U, raw: scanHtml(html, U) };
const pickScan: ScanResult = { url: U, raw: scanHtml(toPickVariant(html), U) };
const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

function setup(opts: { targets?: string[]; scan?: (id: string) => Promise<ScanResult> | ScanResult; pages?: () => ProbeResponse | Promise<ProbeResponse> } = {}) {
  let now = 1_000_000;
  let nextId = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const pushed: RunesStatus[] = [];
  const logs: string[] = [];
  const state = { targets: opts.targets ?? ["viewer-1"], hidden: new Set<string>(), scanResult: winScan as ScanResult, pagesBody: [] as unknown, inventory: { ownedPageCount: 3 } as unknown };
  const gets: string[] = [];
  let scans = 0;
  const m = createRunesMonitor({
    isTarget: (id) => state.targets.includes(id) && !state.hidden.has(id),
    targets: () => state.targets.filter((id) => !state.hidden.has(id)),
    scan: async (id) => {
      scans++;
      return opts.scan ? opts.scan(id) : state.scanResult;
    },
    get: async (path) => {
      gets.push(path);
      if (opts.pages) return opts.pages();
      return { status: 200, ms: 1, body: path.endsWith("inventory") ? state.inventory : state.pagesBody };
    },
    buildPath: (id) => (id === "perkPages" ? "/lol-perks/v1/pages" : "/lol-perks/v1/inventory"),
    push: (s) => pushed.push(s),
    log: (level, msg) => logs.push(`${level} ${msg}`),
    setTimeout: (fn, ms) => {
      const id = nextId++;
      timers.set(id, { at: now + ms, fn });
      return id;
    },
    clearTimeout: (h) => void timers.delete(h as number),
    now: () => now,
  });
  const advance = async (ms: number) => {
    const end = now + ms;
    for (;;) {
      const due = [...timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      timers.delete(due[0]);
      now = due[1].at;
      due[1].fn();
      await flush();
    }
    now = end;
    await flush();
  };
  return { m, state, timers, pushed, logs, gets, advance, scans: () => scans };
}

describe("createRunesMonitor", () => {
  it("reads nothing without an event: after enabling it scans a target once, then stays silent with no timers", async () => {
    const h = setup();
    h.m.setEnabled(true);
    expect(h.timers.size).toBe(1);
    await h.advance(RUNES_SCAN_DEBOUNCE_MS);
    expect(h.m.stats.scans).toBe(1);
    expect(h.m.status.views["viewer-1"]).toMatchObject({ state: "ready", build: "win" });
    await h.advance(60_000);
    expect(h.m.stats.scans).toBe(1);
    expect(h.timers.size).toBe(0);
  });
  it("no targets: nothing is scanned", async () => {
    const h = setup({ targets: [] });
    h.m.setEnabled(true);
    await h.advance(10_000);
    expect(h.scans()).toBe(0);
    expect(h.timers.size).toBe(0);
  });
  it("windowShown scans every target once", async () => {
    const h = setup({ targets: ["viewer-1", "viewer-2"] });
    h.m.setEnabled(true);
    await h.advance(1000);
    expect(h.scans()).toBe(2);
    h.m.windowShown();
    await h.advance(5000);
    expect(h.scans()).toBe(4);
    expect(h.timers.size).toBe(0);
  });
  it.each(["loaded", "navigated", "shown"] as const)("%s: one scan after 250 ms", async (kind) => {
    const h = setup();
    h.m.setEnabled(true);
    await h.advance(1000);
    const before = h.scans();
    h.m.viewEvent("viewer-1", kind);
    await h.advance(RUNES_SCAN_DEBOUNCE_MS - 1);
    expect(h.scans()).toBe(before);
    await h.advance(1);
    expect(h.scans()).toBe(before + 1);
  });
  it("five events within 250 ms make one scan (and one timer at most)", async () => {
    const h = setup();
    h.m.setEnabled(true);
    await h.advance(1000);
    const before = h.scans();
    for (let i = 0; i < 5; i++) {
      h.m.viewEvent("viewer-1", "loaded");
      expect(h.timers.size).toBe(1);
      await h.advance(50);
    }
    await h.advance(1000);
    expect(h.scans()).toBe(before + 1);
  });
  it("input: scans 250 ms after the last input; a changed result ends it", async () => {
    const h = setup();
    h.m.setEnabled(true);
    await h.advance(1000);
    const before = h.scans();
    h.state.scanResult = pickScan;
    h.m.viewEvent("viewer-1", "input");
    await h.advance(200);
    h.m.viewEvent("viewer-1", "input");
    await h.advance(RUNES_SCAN_DEBOUNCE_MS);
    expect(h.scans()).toBe(before + 1);
    expect(h.m.status.views["viewer-1"]).toMatchObject({ build: "pick" });
    await h.advance(10_000);
    expect(h.scans()).toBe(before + 1);
    expect(h.timers.size).toBe(0);
  });
  it("input: an unchanged result is read once more after 1 s, and then never again", async () => {
    const h = setup();
    h.m.setEnabled(true);
    await h.advance(1000);
    const before = h.scans();
    h.m.viewEvent("viewer-1", "input");
    await h.advance(RUNES_SCAN_DEBOUNCE_MS);
    expect(h.scans()).toBe(before + 1);
    expect(h.timers.size).toBe(1);
    await h.advance(RUNES_FOLLOW_UP_MS);
    expect(h.scans()).toBe(before + 2);
    await h.advance(10_000);
    expect(h.scans()).toBe(before + 2);
    expect(h.timers.size).toBe(0);
  });
  it("input: the follow-up picks up a late redraw", async () => {
    const h = setup();
    h.m.setEnabled(true);
    await h.advance(1000);
    h.m.viewEvent("viewer-1", "input");
    await h.advance(RUNES_SCAN_DEBOUNCE_MS);
    h.state.scanResult = pickScan;
    await h.advance(RUNES_FOLLOW_UP_MS);
    expect(h.m.status.views["viewer-1"]).toMatchObject({ build: "pick" });
    expect(h.timers.size).toBe(0);
  });
  it("never two scans of one view at the same time; a due scan runs once after the running one", async () => {
    let release!: () => void;
    let running = 0;
    let maxRunning = 0;
    const h = setup({
      scan: async () => {
        running++;
        maxRunning = Math.max(maxRunning, running);
        await new Promise<void>((r) => (release = r));
        running--;
        return winScan;
      },
    });
    h.m.setEnabled(true);
    await h.advance(RUNES_SCAN_DEBOUNCE_MS); // scan 1 starts and hangs
    h.m.viewEvent("viewer-1", "loaded");
    await h.advance(RUNES_SCAN_DEBOUNCE_MS); // due while scan 1 runs
    h.m.viewEvent("viewer-1", "loaded");
    await h.advance(RUNES_SCAN_DEBOUNCE_MS); // due again: still only one mark
    expect(h.m.stats.scans).toBe(1);
    release();
    await flush();
    await flush();
    expect(h.m.stats.scans).toBe(2);
    release();
    await h.advance(5000);
    expect(h.m.stats.scans).toBe(2);
    expect(maxRunning).toBe(1);
  });
  it("hidden cancels the schedule and keeps the state; destroyed also removes the view and tells the renderer", async () => {
    const h = setup();
    h.m.setEnabled(true);
    await h.advance(1000);
    h.m.viewEvent("viewer-1", "input");
    expect(h.timers.size).toBe(1);
    h.m.viewEvent("viewer-1", "hidden");
    expect(h.timers.size).toBe(0);
    await h.advance(5000);
    expect(h.m.stats.scans).toBe(1);
    expect(h.m.status.views["viewer-1"]).toBeDefined();
    h.m.viewEvent("viewer-1", "loaded");
    h.m.viewEvent("viewer-1", "destroyed");
    expect(h.timers.size).toBe(0);
    expect(h.m.status.views).toEqual({});
    expect(h.pushed.at(-1)?.views).toEqual({});
    await h.advance(5000);
    expect(h.m.stats.scans).toBe(1);
  });
  it("does not scan a view that is no longer a target when the timer is due", async () => {
    const h = setup();
    h.m.setEnabled(true);
    await h.advance(1000);
    h.m.viewEvent("viewer-1", "loaded");
    h.state.hidden.add("viewer-1");
    await h.advance(1000);
    expect(h.m.stats.scans).toBe(1);
  });
  it("setting off: empty state pushed, timers gone, later events ignored; a scan in flight is dropped", async () => {
    let release!: (r: ScanResult) => void;
    const h = setup({ scan: () => new Promise<ScanResult>((r) => (release = r)) });
    h.m.setEnabled(true);
    await h.advance(RUNES_SCAN_DEBOUNCE_MS);
    h.m.viewEvent("viewer-1", "input");
    h.m.setEnabled(false);
    expect(h.timers.size).toBe(0);
    expect(h.pushed.at(-1)).toEqual({ enabled: false, pages: "unknown", views: {} });
    release(winScan);
    await flush();
    expect(h.m.status).toEqual({ enabled: false, pages: "unknown", views: {} });
    h.m.viewEvent("viewer-1", "loaded");
    h.m.windowShown();
    h.m.lcuChanged();
    h.m.windowFocused();
    h.m.afterApply("viewer-1");
    await h.advance(10_000);
    expect(h.timers.size).toBe(0);
    expect(h.m.stats.scans).toBe(1);
    expect(h.m.stats.pageReads).toBe(1);
  });
  it("setting off then on again: a scan left over from before does not clear the new scan's in-flight flag", async () => {
    const pending: ((r: ScanResult) => void)[] = [];
    const h = setup({ scan: () => new Promise<ScanResult>((r) => pending.push(r)) });
    h.m.setEnabled(true);
    await h.advance(RUNES_SCAN_DEBOUNCE_MS);
    expect(h.scans()).toBe(1); // A, in flight
    h.m.setEnabled(false);
    h.m.setEnabled(true);
    await h.advance(RUNES_SCAN_DEBOUNCE_MS);
    expect(h.scans()).toBe(2); // B, in flight
    pending[0]!(winScan); // A settles late: it is dropped and must not free B's slot
    await flush();
    h.m.viewEvent("viewer-1", "loaded");
    await h.advance(RUNES_SCAN_DEBOUNCE_MS);
    expect(h.scans()).toBe(2); // still one at a time: the due scan waits for B
    pending[1]!(winScan);
    await flush();
    expect(h.scans()).toBe(3); // and runs once B is done
    expect(h.m.status.views["viewer-1"]).toMatchObject({ state: "ready" });
  });
  it("setting off then on again: a pages read left over from before does not clear the new read's in-flight flag", async () => {
    const pending: ((r: ProbeResponse) => void)[] = [];
    const h = setup({ pages: () => new Promise<ProbeResponse>((r) => pending.push(r)) });
    h.m.setEnabled(true);
    await flush();
    expect(h.m.stats.pageReads).toBe(1); // A
    h.m.setEnabled(false);
    h.m.setEnabled(true);
    await flush();
    expect(h.m.stats.pageReads).toBe(2); // B
    pending[0]!({ status: 500, ms: 1, body: null }); // A settles (no second read): dropped
    await flush();
    h.m.lcuChanged();
    await flush();
    expect(h.m.stats.pageReads).toBe(2); // waits for B instead of running beside it
  });
  it("a view destroyed and re-created under the same id while a scan runs keeps the new view's rescan", async () => {
    const pending: ((r: ScanResult) => void)[] = [];
    const h = setup({ scan: () => new Promise<ScanResult>((r) => pending.push(r)) });
    h.m.setEnabled(true);
    await h.advance(RUNES_SCAN_DEBOUNCE_MS);
    expect(h.scans()).toBe(1); // old view
    h.m.viewEvent("viewer-1", "destroyed");
    h.m.viewEvent("viewer-1", "loaded"); // the new view with the same id
    await h.advance(RUNES_SCAN_DEBOUNCE_MS);
    expect(h.scans()).toBe(2); // not lost behind the old view's scan
    pending[0]!(winScan); // the old view's answer is dropped
    await flush();
    expect(h.m.status.views["viewer-1"]).toBeUndefined();
    pending[1]!(pickScan);
    await flush();
    expect(h.m.status.views["viewer-1"]).toMatchObject({ state: "ready", build: "pick" });
  });
  it("a due rescan queued behind a running scan of the same generation still runs", async () => {
    const pending: ((r: ScanResult) => void)[] = [];
    const h = setup({ scan: () => new Promise<ScanResult>((r) => pending.push(r)) });
    h.m.setEnabled(true);
    await h.advance(RUNES_SCAN_DEBOUNCE_MS);
    h.m.viewEvent("viewer-1", "loaded");
    await h.advance(RUNES_SCAN_DEBOUNCE_MS);
    expect(h.scans()).toBe(1);
    pending[0]!(winScan);
    await flush();
    expect(h.scans()).toBe(2);
  });
  it("navigated: one scan after 250 ms and, always, one follow-up after 1 s that picks up a late redraw", async () => {
    const h = setup();
    h.m.setEnabled(true);
    await h.advance(1000);
    const before = h.scans();
    h.state.scanResult = winScan; // Qwik has not redrawn yet: the old champion's runes
    h.m.viewEvent("viewer-1", "navigated");
    await h.advance(RUNES_SCAN_DEBOUNCE_MS);
    expect(h.scans()).toBe(before + 1);
    expect(h.timers.size).toBe(1);
    h.state.scanResult = pickScan; // the redraw
    await h.advance(RUNES_FOLLOW_UP_MS);
    expect(h.scans()).toBe(before + 2);
    expect(h.m.status.views["viewer-1"]).toMatchObject({ build: "pick" });
    await h.advance(60_000);
    expect(h.scans()).toBe(before + 2); // once, never a loop
    expect(h.timers.size).toBe(0);
  });
  it.each(["loaded", "navigated", "input", "shown"] as const)("%s on a hidden view or a minimized window sets no timer", async (kind) => {
    const h = setup();
    h.m.setEnabled(true);
    await h.advance(1000);
    h.state.hidden.add("viewer-1"); // not a target: hidden, cached, or the window is minimized
    h.m.viewEvent("viewer-1", kind);
    expect(h.timers.size).toBe(0);
    h.state.hidden.delete("viewer-1");
    h.m.viewEvent("viewer-1", "loaded");
    expect(h.timers.size).toBe(1);
    h.state.hidden.add("viewer-1");
    h.m.viewEvent("viewer-1", kind); // a pending timer from before goes too
    expect(h.timers.size).toBe(0);
    await h.advance(5000);
    expect(h.scans()).toBe(1);
  });
  it("dispose cancels everything", async () => {
    const h = setup();
    h.m.setEnabled(true);
    h.m.viewEvent("viewer-1", "input");
    h.m.dispose();
    expect(h.timers.size).toBe(0);
  });
  it("sends and logs only on a change", async () => {
    const h = setup();
    h.m.setEnabled(true);
    await h.advance(1000);
    const pushes = h.pushed.length;
    const logs = h.logs.length;
    h.m.viewEvent("viewer-1", "loaded");
    await h.advance(1000);
    expect(h.pushed.length).toBe(pushes);
    expect(h.logs.length).toBe(logs);
    expect(h.logs).toContain("info viewer-1 ready build=win champion=266");
    h.state.scanResult = { url: U, raw: { ...(winScan as { raw: object }).raw, blocks: [] } };
    h.m.viewEvent("viewer-1", "loaded");
    await h.advance(1000);
    expect(h.pushed.length).toBe(pushes + 1);
    expect(h.m.status.views["viewer-1"]).toMatchObject({ state: "unavailable", reason: "summary-not-found" });
    const line = h.logs.at(-1)!;
    expect(line.startsWith("warn viewer-1 /lol/aatrox/build/ summary-not-found markers=win")).toBe(true);
  });
  it("a page that is no longer a build page removes the view", async () => {
    const h = setup();
    h.m.setEnabled(true);
    await h.advance(1000);
    h.state.scanResult = { url: "https://lolalytics.com/lol/aatrox/counters/", raw: null };
    h.m.viewEvent("viewer-1", "navigated");
    await h.advance(1000);
    expect(h.m.status.views).toEqual({});
  });
  it("a scan that throws is a failed scan, not a crash", async () => {
    const h = setup({ scan: () => Promise.reject(new Error("boom")) });
    h.m.setEnabled(true);
    await h.advance(1000);
    expect(h.m.status.views).toEqual({}); // no URL known: nothing to say about it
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
      expect(h.m.stats.scans).toBe(2);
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
