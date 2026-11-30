import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";

vi.mock("./log.ts", () => ({ log: { info: () => {}, warn: () => {}, error: () => {} } }));
const { LolalyticsInterceptor, ALLOWED_COMMANDS, COUNTERS_PATTERNS, INTERCEPT_PATTERNS } = await import("./lolalytics-intercept.ts");

type Deferred<T> = { promise: Promise<T>; resolve: (v: T) => void };
const deferred = <T>(): Deferred<T> => {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
};
const tick = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

/** A fake WebContents whose debugger records every command; `hold` delays chosen commands until the test releases them. */
function fakeWc() {
  const ee = new EventEmitter();
  const sent: string[] = [];
  const enableParams: unknown[] = [];
  const holds = new Map<string, Deferred<unknown>>();
  let attached = false;
  let destroyed = false;
  const dbg = {
    isAttached: () => attached,
    attach: () => {
      if (attached) throw new Error("Debugger is already attached to the target");
      attached = true;
    },
    detach: () => {
      attached = false;
      ee.emit("detach", {}, "target closed");
    },
    on: (e: string, f: (...a: any[]) => void) => ee.on(e, f),
    off: (e: string, f: (...a: any[]) => void) => ee.off(e, f),
    sendCommand: async (method: string, params?: Record<string, unknown>) => {
      sent.push(method);
      if (method === "Fetch.enable") enableParams.push(params);
      const h = holds.get(method);
      if (h) await h.promise;
      if (method === "Target.getTargetInfo") return { targetInfo: { targetId: "MAIN" } };
      if (method === "Fetch.getResponseBody") return { body: Buffer.from("hello").toString("base64"), base64Encoded: true, ...params };
      return {};
    },
  };
  const wc = { debugger: dbg, isDestroyed: () => destroyed } as unknown as Electron.WebContents;
  return {
    wc,
    ee,
    sent,
    enableParams,
    isAttached: () => attached,
    hold: (m: string) => {
      const d = deferred<unknown>();
      holds.set(m, d);
      return d;
    },
    paused: (over: Record<string, unknown> = {}) =>
      ee.emit("message", {}, "Fetch.requestPaused", {
        requestId: "r1",
        request: { url: "https://lolalytics.com/lol/aatrox/build/?lane=top" },
        resourceType: "Document",
        frameId: "MAIN",
        responseStatusCode: 200,
        responseHeaders: [{ name: "content-type", value: "text/html" }],
        ...over,
      }),
    destroy: () => (destroyed = true),
  };
}
const make = () => {
  const bodies: Promise<string | null>[] = [];
  const lost: string[] = [];
  const i = new LolalyticsInterceptor((_v, _k, _u, b) => void bodies.push(b), () => {}, (v) => void lost.push(v));
  return { i, bodies, lost };
};

describe("LolalyticsInterceptor", () => {
  it("only the five documented commands exist", () => {
    expect([...ALLOWED_COMMANDS]).toEqual(["Target.getTargetInfo", "Fetch.enable", "Fetch.disable", "Fetch.getResponseBody", "Fetch.continueRequest"]);
  });

  it("attaches, enables Fetch, reads a build document and continues it unchanged", async () => {
    const f = fakeWc();
    const { i, bodies } = make();
    expect(await i.ensure("viewer-1", f.wc)).toBe(true);
    expect(i.active("viewer-1")).toBe(true);
    f.paused();
    await tick();
    expect(await bodies[0]).toBe("hello");
    expect(f.sent).toEqual(["Target.getTargetInfo", "Fetch.enable", "Fetch.getResponseBody", "Fetch.continueRequest"]);
    expect(i.stats).toEqual({ paused: 1, read: 1, continued: 1 });
  });

  it("1. turning the setting off while an attach is waiting: the attach cleans up (Fetch disabled, detached) and a later attach works", async () => {
    const f = fakeWc();
    const { i } = make();
    const gate = f.hold("Fetch.enable");
    const pending = i.ensure("viewer-1", f.wc);
    await tick();
    expect(f.isAttached()).toBe(true);
    i.dispose([["viewer-1", f.wc]]); // the setting went off
    gate.resolve(undefined);
    expect(await pending).toBe(false);
    await tick();
    expect(f.isAttached()).toBe(false);
    expect(f.sent).toContain("Fetch.disable");
    expect(i.active("viewer-1")).toBe(false);
    // setting on again with a new interceptor on the same view: not "already attached"
    const again = make().i;
    expect(await again.ensure("viewer-1", f.wc)).toBe(true);
  });

  it("1b. release() of a view with an attach in progress cancels that attach", async () => {
    const f = fakeWc();
    const { i } = make();
    const gate = f.hold("Target.getTargetInfo");
    const pending = i.ensure("viewer-1", f.wc);
    await tick();
    i.release("viewer-1", f.wc);
    gate.resolve(undefined);
    expect(await pending).toBe(false);
    expect(f.isAttached()).toBe(false);
  });

  it("4. a slow body is never continued before it was read; the monitor gets null after 5 s; release waits for the read", async () => {
    vi.useFakeTimers();
    try {
      const f = fakeWc();
      const { i, bodies } = make();
      const ready = i.ensure("viewer-1", f.wc);
      await vi.advanceTimersByTimeAsync(0);
      await ready;
      const gate = f.hold("Fetch.getResponseBody");
      f.paused();
      i.release("viewer-1", f.wc);
      await vi.advanceTimersByTimeAsync(6000);
      expect(await bodies[0]).toBeNull(); // the monitor did not wait
      expect(f.sent).not.toContain("Fetch.continueRequest"); // ... but the page is still held, not truncated
      expect(f.sent).not.toContain("Fetch.disable"); // and the debugger stays until the read ends
      expect(f.isAttached()).toBe(true);
      gate.resolve(undefined);
      await vi.advanceTimersByTimeAsync(0);
      expect(f.sent.indexOf("Fetch.continueRequest")).toBeGreaterThan(f.sent.indexOf("Fetch.getResponseBody"));
      expect(f.sent.indexOf("Fetch.disable")).toBeGreaterThan(f.sent.indexOf("Fetch.continueRequest"));
      expect(f.isAttached()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("5. after a detach and a new attach each paused request is handled once", async () => {
    const f = fakeWc();
    const { i, bodies, lost } = make();
    await i.ensure("viewer-1", f.wc);
    f.wc.debugger.detach(); // the debugger went away (not by us)
    await tick();
    expect(lost).toEqual(["viewer-1"]);
    expect(i.active("viewer-1")).toBe(false);
    expect(await i.ensure("viewer-1", f.wc)).toBe(true);
    f.paused();
    await tick();
    expect(bodies).toHaveLength(1);
    expect(f.sent.filter((m) => m === "Fetch.getResponseBody")).toHaveLength(1);
    expect(f.sent.filter((m) => m === "Fetch.continueRequest")).toHaveLength(1);
  });

  it("anything that is not ours is continued at once, unread", async () => {
    const f = fakeWc();
    const { i, bodies } = make();
    await i.ensure("viewer-1", f.wc);
    f.paused({ frameId: "CHILD" });
    await tick();
    expect(bodies).toHaveLength(0);
    expect(f.sent.at(-1)).toBe("Fetch.continueRequest");
    expect(f.sent).not.toContain("Fetch.getResponseBody");
  });

  it("a view watched for counters gets only the main-frame build-page document patterns, and reads only enemy pages", async () => {
    const f = fakeWc();
    const docs: string[] = [];
    const bodies: Promise<string | null>[] = [];
    const builds: string[] = [];
    const i = new LolalyticsInterceptor((_v, kind, url) => void builds.push(`${kind} ${url}`), () => {}, () => {}, (_v, url, b) => void (docs.push(url), bodies.push(b)));
    expect(await i.ensure("counters-bg", f.wc, "counters")).toBe(true);
    expect(f.enableParams).toEqual([{ patterns: COUNTERS_PATTERNS }]);
    expect(JSON.stringify(COUNTERS_PATTERNS)).toContain("/build/");
    expect(JSON.stringify(COUNTERS_PATTERNS)).not.toContain("counters/");
    expect(JSON.stringify(COUNTERS_PATTERNS)).not.toContain("q-data");
    expect(COUNTERS_PATTERNS.every((p) => p.resourceType === "Document")).toBe(true);
    f.paused({ request: { url: "https://lolalytics.com/lol/ahri/build/?lane=middle" } });
    await tick();
    expect(docs).toEqual(["https://lolalytics.com/lol/ahri/build/?lane=middle"]);
    expect(await bodies[0]).toBe("hello");
    // a build page without a lane (not one this feature opens), a q-data.json and a counters page are continued unread
    for (const [n, url] of [["r2", "https://lolalytics.com/lol/ahri/build/"], ["r3", "https://lolalytics.com/lol/ahri/build/q-data.json?lane=middle"], ["r4", "https://lolalytics.com/lol/ahri/counters/?lane=middle&vslane=top"]] as const) {
      f.paused({ requestId: n, request: { url } });
      await tick();
    }
    expect(bodies).toHaveLength(1);
    expect(builds).toEqual([]); // never to the rune parsing
    expect(f.sent.filter((m) => m === "Fetch.getResponseBody")).toHaveLength(1);
    expect(f.sent.filter((m) => m === "Fetch.continueRequest")).toHaveLength(4);
  });

  it("a normal view keeps reading builds for runes and never routes them to the counters parser", async () => {
    const f = fakeWc();
    const counters: string[] = [];
    const builds: string[] = [];
    const i = new LolalyticsInterceptor((_v, kind, url) => void builds.push(`${kind} ${url}`), () => {}, () => {}, (_v, url) => void counters.push(url));
    await i.ensure("viewer-1", f.wc);
    f.paused({ request: { url: "https://lolalytics.com/lol/ahri/build/?lane=middle" } });
    await tick();
    expect(builds).toEqual(["document https://lolalytics.com/lol/ahri/build/?lane=middle"]);
    expect(counters).toEqual([]);
  });

  it("a normal view keeps the build patterns (no counters)", async () => {
    const f = fakeWc();
    const { i } = make();
    await i.ensure("viewer-1", f.wc);
    expect(f.enableParams).toEqual([{ patterns: INTERCEPT_PATTERNS }]);
    expect(JSON.stringify(INTERCEPT_PATTERNS)).not.toContain("counters");
  });
});
