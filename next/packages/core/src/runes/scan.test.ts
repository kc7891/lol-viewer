import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { LolalyticsScanSchema, pageReadiness, readLolalyticsBuild, scanDiagnostics, type LolalyticsScan } from "./scan.ts";
import { LOLALYTICS_SCAN_SCRIPT } from "./scan-script.ts";
import { PICK_MUTATION_SCRIPT, scanHtml, toPickVariant, withoutSummary } from "./test-helpers.ts";

const URL_WIN = "https://lolalytics.com/lol/aatrox/build/";
const html = readFileSync(new URL("./fixtures/lolalytics-aatrox-build-win.html", import.meta.url), "utf8");
const scanJson = JSON.parse(readFileSync(new URL("./fixtures/lolalytics-aatrox-build-win.scan.json", import.meta.url), "utf8")) as unknown;

const PERKS = [8010, 9111, 9104, 8299, 8444, 8451, 5008, 5008, 5013];

/** Run the scan script on a page mutated by `fn` (a jsdom edit of the fixture). */
function scanMutated(fn: (doc: Document) => void, source = html): unknown {
  const dom = new JSDOM(source, { url: URL_WIN, runScripts: "outside-only" });
  fn(dom.window.document);
  return JSON.parse(JSON.stringify(dom.window.eval(LOLALYTICS_SCAN_SCRIPT)));
}
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const reasonOf = (raw: unknown) => {
  const r = readLolalyticsBuild(raw);
  return r.ok ? "ok" : r.part ? `${r.reason}/${r.part}` : r.reason;
};
const comments = (doc: Document): Comment[] => {
  const out: Comment[] = [];
  const w = doc.createTreeWalker(doc.body, 128);
  for (let n = w.nextNode(); n; n = w.nextNode()) out.push(n as Comment);
  return out;
};
const summaryComment = (doc: Document) => comments(doc).find((c) => /summary_(win|pick)/.test(c.data))!;
/** Rows of a column, by its heading. */
const column = (doc: Document, heading: string): Element =>
  Array.from(doc.querySelectorAll("div")).find((d) => Array.from(d.childNodes).filter((n) => n.nodeType === 3).map((n) => n.textContent).join("").trim() === heading)!.parentElement!;
const imgOf = (doc: Document, id: number): HTMLImageElement => doc.querySelector(`img[src*="/${id}.webp"]`)!;
const select = (img: Element, on: boolean) => {
  img.classList.toggle("grayscale", !on);
  img.classList.toggle("opacity-70", !on);
};

describe("the fixture", () => {
  it("has the committed scan result (rebuild it with pnpm lolalytics-fixture if this fails)", () => {
    expect(scanHtml(html, URL_WIN)).toEqual(scanJson);
  });
  it("is small and holds 33 rune / shard / spell icons", () => {
    expect(html.length).toBeLessThan(60_000);
    expect((html.match(/(?:rune|statmod|spell)\d+\/\d+\.webp/g) ?? []).length).toBe(33);
    expect(html).not.toMatch(/<script|<svg|srcset|on:/);
  });
  it("matches LolalyticsScanSchema", () => expect(LolalyticsScanSchema.safeParse(scanJson).success).toBe(true));
});

describe("readLolalyticsBuild", () => {
  it("reads the Highest Win page of Aatrox", () => {
    const r = readLolalyticsBuild(scanHtml(html, URL_WIN));
    expect(r).toEqual({ ok: true, build: { build: "win", primaryStyleId: 8000, subStyleId: 8400, perkIds: PERKS, spellIds: [4, 14] } });
  });
  it("reads the Most Common variant", () => {
    const r = readLolalyticsBuild(scanHtml(toPickVariant(html), URL_WIN));
    expect(r).toEqual({
      ok: true,
      build: { build: "pick", primaryStyleId: 8000, subStyleId: 8400, perkIds: [8010, 9101, 9104, 8299, 8444, 8451, 5008, 5008, 5013], spellIds: [4, 12] },
    });
  });
  it("the pick mutation script is the one the E2E clicks run", () => {
    expect(PICK_MUTATION_SCRIPT).toContain("summary_pick");
  });

  // one case (or more) for each row of the table in the design (8.3)
  it("scan-failed: not the schema", () => {
    expect(reasonOf(null)).toBe("scan-failed");
    expect(reasonOf({ ...clone(scanJson as object), v: 2 })).toBe("scan-failed");
    const badId = clone(scanJson as LolalyticsScan);
    (badId.blocks[0]!.primary![0]![0] as { id: unknown }).id = "8005";
    expect(reasonOf(badId)).toBe("scan-failed");
    const wide = clone(scanJson as LolalyticsScan);
    wide.blocks[0]!.primary![0] = Array.from({ length: 9 }, () => wide.blocks[0]!.primary![0]![0]!);
    expect(reasonOf(wide)).toBe("scan-failed");
    expect(reasonOf({ ...clone(scanJson as object), extra: 1 })).toBe("scan-failed");
  });
  it("without the summary comment the tab decides", () => {
    const raw = scanMutated((d) => summaryComment(d).remove());
    expect((raw as LolalyticsScan).markers).toEqual([]);
    const r = readLolalyticsBuild(raw);
    expect(r.ok && r.build.build).toBe("win");
  });
  it("tab-not-found: no comment and no active tab class", () => {
    const raw = scanMutated((d) => {
      summaryComment(d).remove();
      d.querySelector('[data-type="win"]')!.classList.remove("bg-[#3a7e93]");
    });
    expect(reasonOf(raw)).toBe("tab-not-found");
  });
  it("tab-ambiguous: two summary comments, both tabs active, or comment and tab disagree", () => {
    expect(reasonOf(scanMutated((d) => summaryComment(d).after(d.createComment("qv q:id=9 q:key=AT8n:summary_pick"))))).toBe("tab-ambiguous");
    expect(reasonOf(scanMutated((d) => d.querySelector('[data-type="pick"]')!.classList.add("bg-[#3a7e93]")))).toBe("tab-ambiguous");
    expect(reasonOf(scanMutated((d) => (summaryComment(d).data = summaryComment(d).data.replace("summary_win", "summary_pick"))))).toBe("tab-ambiguous");
  });
  it("summary-not-found", () => {
    expect(reasonOf(scanHtml(withoutSummary(html), URL_WIN))).toBe("summary-not-found");
  });
  it("summary-hidden", () => {
    const raw = clone(scanJson as LolalyticsScan);
    raw.blocks[0]!.visible = false;
    expect(reasonOf(raw)).toBe("summary-hidden");
  });
  it("runes-incomplete/shards: the Stat Mods heading changed", () => {
    expect(reasonOf(scanMutated((d) => ([...d.querySelectorAll("div")].find((x) => x.textContent === "Stat Mods")!.textContent = "Shards")))).toBe("runes-incomplete/shards");
  });
  it("runes-incomplete/primary: two selected in a row", () => {
    expect(reasonOf(scanMutated((d) => select(imgOf(d, 8008), true)))).toBe("runes-incomplete/primary");
  });
  it("runes-incomplete/secondary: three selected", () => {
    expect(reasonOf(scanMutated((d) => select(imgOf(d, 8463), true)))).toBe("runes-incomplete/secondary");
  });
  it("runes-incomplete/shards: a row with none selected", () => {
    expect(reasonOf(scanMutated((d) => select(imgOf(d, 5013), false)))).toBe("runes-incomplete/shards");
  });
  it("spells-incomplete: one spell", () => {
    expect(reasonOf(scanMutated((d) => select(imgOf(d, 14), false)))).toBe("spells-incomplete");
    expect(reasonOf(scanMutated((d) => column(d, "Summoner Spells").remove()))).toBe("spells-incomplete");
  });
  it("validation-failed/primary: a keystone of another style", () => {
    const raw = clone(scanJson as LolalyticsScan);
    raw.blocks[0]!.primary![0]![3]!.id = 8112; // Domination keystone in a Precision column
    expect(reasonOf(raw)).toBe("validation-failed/primary");
  });
  it("validation-failed/secondary: the secondary style equals the primary one", () => {
    const raw = clone(scanJson as LolalyticsScan);
    raw.blocks[0]!.secondary![1]![1]!.id = 9103; // a Precision rune
    raw.blocks[0]!.secondary![2]![0]!.id = 8014;
    expect(reasonOf(raw)).toBe("validation-failed/secondary");
  });
  it("validation-failed/shards: 4999 is no stat shard", () => {
    const raw = clone(scanJson as LolalyticsScan);
    raw.blocks[0]!.shards![0]![0]!.id = 4999;
    expect(reasonOf(raw)).toBe("validation-failed/shards");
  });
  it("validation-failed/spells: an unknown spell id", () => {
    const raw = clone(scanJson as LolalyticsScan);
    raw.blocks[0]!.spells![0]![1]!.id = 99;
    expect(reasonOf(raw)).toBe("validation-failed/spells");
  });
  it("a gray or semi-transparent icon is not selected", () => {
    const raw = clone(scanJson as LolalyticsScan);
    raw.blocks[0]!.primary![0]![3]!.opacity = 0.5;
    expect(reasonOf(raw)).toBe("runes-incomplete/primary");
    const raw2 = clone(scanJson as LolalyticsScan);
    raw2.blocks[0]!.primary![0]![3]!.filterGray = true;
    expect(reasonOf(raw2)).toBe("runes-incomplete/primary");
  });
  it("is not confused by the Highest Win Rune Page table further down the page", () => {
    // Overview / Highest Win Rune Page / Most Picked Rune Page: a 3-tab bar that reuses data-type win and pick
    const extra = `<div class="grid grid-cols-3"><div>Overview</div><div data-type="win" class="bg-[#3a7e93]">Highest Win Rune Page</div><div data-type="pick" class="bg-[#214753]">Most Picked Rune Page</div></div>`;
    const withTable = html.replace("</div></body>", `${extra}</div></body>`);
    expect(withTable).not.toBe(html);
    expect(scanHtml(withTable, URL_WIN)).toEqual(scanJson);
  });
});

describe("pageReadiness", () => {
  it("no view or no build page: null", () => {
    expect(pageReadiness(URL_WIN, { error: "no-view" })).toBeNull();
    expect(pageReadiness("https://u.gg/lol", { url: "https://u.gg/lol", raw: null })).toBeNull();
    expect(pageReadiness("", { url: "https://lolalytics.com/lol/aatrox/counters/", raw: null })).toBeNull();
    expect(pageReadiness("https://u.gg/", { error: "timeout" })).toBeNull();
  });
  it("unknown slug: unknown-champion", () => {
    const r = pageReadiness("", { url: "https://lolalytics.com/lol/newchamp/build/", raw: scanJson });
    expect(r).toMatchObject({ state: "unavailable", reason: "unknown-champion" });
  });
  it("timeout and script errors: scan-failed", () => {
    expect(pageReadiness(URL_WIN, { error: "timeout" })).toMatchObject({ state: "unavailable", reason: "scan-failed", url: URL_WIN });
    expect(pageReadiness("", { error: "script-error", url: URL_WIN })).toMatchObject({ state: "unavailable", reason: "scan-failed" });
  });
  it("success: ready", () => {
    expect(pageReadiness(URL_WIN, { url: URL_WIN + "?lane=top", raw: scanJson })).toEqual({
      state: "ready",
      url: URL_WIN + "?lane=top",
      build: "win",
      championId: 266,
      keystoneId: 8010,
      primaryStyleId: 8000,
      subStyleId: 8400,
      spellIds: [4, 14],
    });
  });
  it("a failure carries reason, part and diag", () => {
    const raw = clone(scanJson as LolalyticsScan);
    raw.blocks[0]!.shards![0]![0]!.id = 4999;
    const r = pageReadiness("", { url: URL_WIN, raw });
    expect(r).toMatchObject({ state: "unavailable", reason: "validation-failed", part: "shards" });
    expect(r?.state === "unavailable" && r.diag).toContain("validation-failed/shards");
  });
});

describe("scanDiagnostics", () => {
  it("is one short line of counts: no query, no ids, no names", () => {
    const d = scanDiagnostics("https://lolalytics.com/lol/aatrox/build/?lane=top&tier=emerald", scanJson, "validation-failed/shards");
    expect(d).toBe("/lol/aatrox/build/ validation-failed/shards markers=win activeTabs=win tabsFound=yes blocks=1 rows=4,3,3,3/3,3,3/3,3,3/2 selected=1,1,1,1/0,1,1/1,1,1/2");
    expect(d).not.toMatch(/lane|tier|8010|Aatrox/);
  });
  it("copes with garbage and stays within 600 characters", () => {
    expect(scanDiagnostics("not a url", { x: 1 }, "scan-failed")).toBe("- scan-failed scan=unreadable");
    expect(scanDiagnostics("https://lolalytics.com/" + "a".repeat(1000), null, "x").length).toBeLessThanOrEqual(600);
    expect(scanDiagnostics(URL_WIN, { ...(scanJson as object), blocks: [], markers: [] } as unknown, "summary-not-found")).toContain("blocks=0 rows=-/-/-/- selected=-/-/-/-");
  });
});
