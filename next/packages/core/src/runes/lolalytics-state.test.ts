import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { extractQwikJson, LOLALYTICS_LIMITS, pageStatusOf, readLolalyticsState, type StateRead } from "./lolalytics-state.ts";
import { PICK_PERKS, qData, stateHtml, WIN_PERKS, withoutState } from "./test-helpers.ts";

const URL_TOP = "https://lolalytics.com/lol/aatrox/build/?lane=top";
const URL_JUNGLE = "https://lolalytics.com/lol/aatrox/build/?lane=jungle";
const ok = (r: StateRead) => {
  if (!r.ok) throw new Error(`not ok: ${r.reason}/${r.detail}`);
  return r;
};
const parse = (html: string, url = URL_TOP) => readLolalyticsState(html, "document", url);
const q = (a: number) => a.toString(36);

describe("readLolalyticsState: the fixtures", () => {
  it("the page: both builds, checked by the header; secondary runes in slot order", () => {
    const r = ok(parse(stateHtml()));
    expect(r).toMatchObject({ championId: 266, lane: "top", patch: "16.23", checked: "header" });
    expect(r.win).toEqual({ ok: true, build: { build: "win", primaryStyleId: 8000, subStyleId: 8400, perkIds: WIN_PERKS, spellIds: [4, 14] } });
    expect(r.pick).toEqual({ ok: true, build: { build: "pick", primaryStyleId: 8000, subStyleId: 8400, perkIds: PICK_PERKS, spellIds: [4, 14] } });
  });
  it("q-data: the same parser through _objs (lane jungle, builds swapped)", () => {
    const r = ok(readLolalyticsState(qData(), "q-data", URL_JUNGLE));
    expect(r.lane).toBe("jungle");
    expect(r.win.ok && r.win.build.perkIds).toEqual(PICK_PERKS);
    expect(r.pick.ok && r.pick.build.perkIds).toEqual(WIN_PERKS);
  });
  it("a q-data without a header: the single candidate is used", () => {
    const r = ok(readLolalyticsState(qData({ mutate: (o) => { const i = o.findIndex((x) => typeof x === "object" && x !== null && "header" in x); (o[i] as Record<string, unknown>).header = "zzzz"; } }), "q-data", URL_JUNGLE));
    expect(r.checked).toBe("single");
    expect(r.championId).toBe(266);
  });
  it("a real saved page gives the same values (only when LOLALYTICS_SAVED_PAGE points at one)", () => {
    const p = process.env.LOLALYTICS_SAVED_PAGE;
    if (!p || !existsSync(p)) return;
    const r = ok(parse(readFileSync(p, "utf8"), "https://lolalytics.com/lol/aatrox/build/"));
    expect(r.win.ok && r.win.build.perkIds).toEqual(WIN_PERKS);
    expect(r.pick.ok && r.pick.build.perkIds).toEqual(PICK_PERKS);
  });
});

describe("readLolalyticsState: broken input", () => {
  it("no state, bad JSON, wrong shape", () => {
    expect(parse(withoutState(stateHtml()))).toEqual({ ok: false, reason: "state-not-found", detail: "no-script" });
    expect(parse('<script type="qwik/json">{oops</script>')).toEqual({ ok: false, reason: "state-not-found", detail: "bad-json" });
    expect(parse('<script type="qwik/json">{"objs": 5}</script>')).toEqual({ ok: false, reason: "state-not-found", detail: "bad-shape" });
    expect(parse('<script type="qwik/json">[1]</script>')).toEqual({ ok: false, reason: "state-not-found", detail: "bad-shape" });
    expect(parse('<script type="qwik/json">{"objs": [1,2]}</script>')).toEqual({ ok: false, reason: "state-not-found", detail: "no-builds" });
  });
  it("one build broken, the other fine (checked independently)", () => {
    // pick's runes: drop the `set` of its runes object
    const r = ok(parse(stateHtml({ mutate: (o) => { const i = o.findIndex((x) => typeof x === "object" && x !== null && !Array.isArray(x) && "set" in x && (x as { set: string }).set === "z"); (o[i] as Record<string, unknown>).set = "zzzz"; } })));
    expect(r.win.ok).toBe(true);
    expect(r.pick).toEqual({ ok: false, reason: "build-not-found" });
  });
  it("pick's secondary runes in the primary style: validation-failed/secondary (win is fine)", () => {
    const r = ok(parse(stateHtml({ mutate: (o) => { o[at(o, "s")] = 8014; o[at(o, "t")] = 8009; /* both Precision, like the primary style */ } })));
    expect(r.win.ok).toBe(true);
    expect(r.pick).toEqual({ ok: false, reason: "validation-failed", part: "secondary" });
  });
  it("a special string where a number is needed counts as not found", () => {
    const r = ok(parse(stateHtml({ mutate: (o) => { o[at(o, "4")] = "\u0001"; } })));
    expect(r.win).toEqual({ ok: false, reason: "build-not-found" });
  });
  it("validation: shards, spells, keystone", () => {
    const set = (idx: string, v: unknown) => (o: unknown[]) => { o[at(o, idx)] = v; };
    expect(ok(parse(stateHtml({ mutate: set("c", 4999) }))).win).toEqual({ ok: false, reason: "validation-failed", part: "shards" });
    expect(ok(parse(stateHtml({ mutate: set("1", 4) }))).win).toEqual({ ok: false, reason: "validation-failed", part: "spells" });
    expect(ok(parse(stateHtml({ mutate: set("1", 99999) }))).win).toEqual({ ok: false, reason: "validation-failed", part: "spells" });
    expect(ok(parse(stateHtml({ mutate: set("5", 8112) }))).win).toEqual({ ok: false, reason: "validation-failed", part: "primary" });
  });
});
const at = (_o: unknown[], ref: string) => Number.parseInt(ref, 36);

describe("readLolalyticsState: limits (never hangs)", () => {
  const timed = (f: () => StateRead) => {
    const t = Date.now();
    const r = f();
    expect(Date.now() - t).toBeLessThan(500);
    return r;
  };
  const page = (objs: unknown[]) => `<script type="qwik/json">${JSON.stringify({ objs })}</script>`;
  it("a self-referencing object, deep nesting", () => {
    expect(timed(() => parse(page([{ win: "0", pick: "0" }])))).toMatchObject({ ok: false, detail: "no-builds" });
    const deep: unknown[] = Array.from({ length: 10_000 }, (_, i) => ({ win: q(i + 1), pick: q(i + 1) }));
    expect(timed(() => parse(page(deep)))).toMatchObject({ ok: false, detail: "no-builds" });
  });
  it("too many objs, too big a page or JSON", () => {
    expect(timed(() => parse(page(new Array(LOLALYTICS_LIMITS.objs + 1).fill(0))))).toMatchObject({ detail: "bad-shape" });
    expect(timed(() => parse("x".repeat(LOLALYTICS_LIMITS.htmlChars + 1)))).toEqual({ ok: false, reason: "state-not-found", detail: "too-large" });
    expect(timed(() => readLolalyticsState("y".repeat(LOLALYTICS_LIMITS.jsonChars + 1), "q-data", URL_TOP))).toEqual({ ok: false, reason: "state-not-found", detail: "too-large" });
    expect(timed(() => parse('<script type="qwik/json">' + "<".repeat(3_900_000)))).toMatchObject({ reason: "state-not-found", detail: "no-script" });
  });
  it("too many members", () => {
    const big = Array.from({ length: 3 }, () => new Array(500_000).fill("0"));
    expect(timed(() => parse(page(big)))).toMatchObject({ reason: "state-not-found", detail: "too-large" });
  });
});

describe("readLolalyticsState: matching the page to the URL", () => {
  it("another champion in the header", () => {
    expect(parse(stateHtml({ championId: 122 }))).toEqual({ ok: false, reason: "url-mismatch", detail: "champion" });
  });
  it("another lane in the header", () => {
    expect(parse(stateHtml(), URL_JUNGLE)).toEqual({ ok: false, reason: "url-mismatch", detail: "lane" });
    expect(ok(parse(stateHtml(), "https://lolalytics.com/lol/aatrox/build/")).lane).toBe("top"); // no lane in the URL: nothing to compare
  });
  it("two builds for the same champion that differ: ambiguous", () => {
    const html = stateHtml({
      mutate: (o) => {
        const parent = o.find((x) => typeof x === "object" && x !== null && "header" in x && "summary" in x) as Record<string, unknown>;
        const cand = JSON.parse(JSON.stringify(o[at(o, parent.summary as string)])) as Record<string, string>;
        const spare = o.length;
        o.push(cand);
        o.push({ header: parent.header, summary: q(spare) });
        // the copy's win points at the pick build: different content
        cand.win = cand.pick!;
      },
    });
    expect(parse(html)).toEqual({ ok: false, reason: "state-not-found", detail: "ambiguous" });
  });
  it("the label object {win: 'Highest Win Build', pick: ...} is not a candidate", () => {
    expect(ok(parse(stateHtml())).stats.candidates).toBe(1);
  });
});

describe("extractQwikJson", () => {
  it("finds the script whatever the attribute order, and takes the first", () => {
    expect(extractQwikJson('<script q:container="paused" type="qwik/json">{"a":1}</script><script type="qwik/json">{"b":2}</script>')).toBe('{"a":1}');
    expect(extractQwikJson('<script type="qwik/json" id=x>{"a":1}</script>')).toBe('{"a":1}');
    expect(extractQwikJson("<html></html>")).toBeNull();
    expect(extractQwikJson('type="qwik/json">{}</script>')).toBeNull(); // not inside a <script
    expect(extractQwikJson('<script type="qwik/json">{}')).toBeNull(); // not closed
  });
});

describe("pageStatusOf", () => {
  it("counts and codes only", () => {
    const r = ok(parse(stateHtml()));
    const s = pageStatusOf(r, "https://lolalytics.com/lol/aatrox/build/?lane=top", "page");
    expect(s).toMatchObject({ state: "read", championId: 266, source: "page", win: { ok: true, keystoneId: 8010, primaryStyleId: 8000, subStyleId: 8400, spellIds: [4, 14] } });
    if (s.state !== "read") throw new Error();
    expect(s.diag).toBe("/lol/aatrox/build/ source=page objs=48 candidates=1 checked=header win=ok pick=ok");
    expect(s.diag).not.toMatch(/lane|8010|Aatrox/);
  });
  it("a broken build and a failed page", () => {
    const r = ok(parse(stateHtml({ mutate: (o) => { o[at(o, "s")] = 8014; o[at(o, "t")] = 8009; } })));
    const s = pageStatusOf(r, URL_TOP, "fetch");
    expect(s.state === "read" && s.pick).toEqual({ ok: false, reason: "validation-failed", part: "secondary" });
    expect(s.diag).toContain("source=fetch");
    expect(s.diag).toContain("pick=validation-failed/secondary");
    expect(pageStatusOf({ ok: false, reason: "fetch-failed", detail: "http-503" }, URL_TOP, "fetch")).toEqual({
      state: "unavailable", url: URL_TOP, reason: "fetch-failed", detail: "http-503", diag: "/lol/aatrox/build/ source=fetch fetch-failed/http-503",
    });
    expect(pageStatusOf({ ok: false, reason: "state-not-found", detail: "no-script" }, URL_TOP, "page").diag.length).toBeLessThanOrEqual(600);
  });
});
