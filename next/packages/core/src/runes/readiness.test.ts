import { describe, expect, it } from "vitest";
import type { RunesPageStatus, RunesStatus } from "@lol-viewer/protocol";
import { RUNE_REASON_TEXT, runeReadiness, type RuneReadinessInput, type RuneReasonCode } from "./readiness.ts";

const AATROX = "https://lolalytics.com/lol/aatrox/build/?lane=top";
const readyPage = (over: Partial<Extract<RunesPageStatus, { state: "ready" }>> = {}): RunesPageStatus => ({
  state: "ready", url: AATROX, build: "win", championId: 266, keystoneId: 8010, primaryStyleId: 8000, subStyleId: 8400, spellIds: [4, 14], ...over,
});
const unavailable = (reason: Extract<RunesPageStatus, { state: "unavailable" }>["reason"], part?: "primary", url = AATROX): RunesPageStatus => ({
  state: "unavailable", url, reason, ...(part ? { part } : {}), diag: "/lol/aatrox/build/ x",
});
const status = (page: RunesPageStatus | null, pages: RunesStatus["pages"] = "has-app-page"): RunesStatus => ({
  enabled: true, pages, views: page ? { "viewer-1": page } : {},
});
function input(over: Partial<RuneReadinessInput> = {}): RuneReadinessInput {
  return {
    connection: "connected", phase: "ChampSelect", myChampionId: 266, view: { url: AATROX, status: "ready" }, fallbackUrl: null,
    runes: status(readyPage()), viewId: "viewer-1", applying: false, ...over,
  };
}
const codes = (i: RuneReadinessInput) => runeReadiness(i).reasons.map((r) => r.code);

describe("runeReadiness: ready", () => {
  it("ChampSelect, ready: no reason, the build in the button, the rune summary beside it", () => {
    const r = runeReadiness(input());
    expect(r).toMatchObject({
      reasons: [], disabled: false, icon: null, label: "Runes · Highest Win", detail: "Conqueror + Resolve · Flash + Ignite", summary: "", diag: null,
      ready: { build: "win", keystoneId: 8010, subStyleId: 8400, spellIds: [4, 14] },
    });
  });
  it("Most Common", () => {
    const r = runeReadiness(input({ runes: status(readyPage({ build: "pick", spellIds: [4, 12] })) }));
    expect(r.label).toBe("Runes · Most Common");
    expect(r.detail).toBe("Conqueror + Resolve · Flash + Teleport");
  });
  it("pages unknown does not block", () => expect(runeReadiness(input({ runes: status(readyPage(), "unknown") })).disabled).toBe(false));
  it("a hovering champion that is the page's champion is fine; no pick yet is fine", () => {
    expect(codes(input({ myChampionId: null }))).toEqual([]);
  });
  it("a note only (Lobby): not disabled, info icon, spells-skipped", () => {
    const r = runeReadiness(input({ phase: "Lobby" }));
    expect(r.reasons).toEqual([
      { code: "spells-skipped", kind: "note", label: "Spells skipped", text: "Outside champ select: summoner spells will be skipped (only the runes are set).", codeText: null },
    ]);
    expect(r).toMatchObject({ disabled: false, icon: "info", label: "Runes · Highest Win", summary: "Note: Spells skipped" });
  });
});

describe("runeReadiness: one reason at a time (every row of the table)", () => {
  const cases: [RuneReasonCode, Partial<RuneReadinessInput>, { label: string; text: string; codeText: string | null }, string][] = [
    ["not-connected", { connection: "disconnected" }, { label: "No League Client", text: "Connect to the League Client first.", codeText: null }, "No League Client"],
    ["in-game", { phase: "InProgress" }, { label: "In game", text: "Not available during a game. LoL Viewer never changes runes or summoner spells while a game is running.", codeText: null }, "In game"],
    ["phase-not-allowed", { phase: "CheckedIntoTournament" }, { label: "Not available now", text: "Not available in the current League Client state (CheckedIntoTournament).", codeText: null }, "Not available now"],
    ["not-build-page", { view: { url: "https://u.gg/lol/aatrox", status: "ready" } }, { label: "Not a build page", text: "Open a LoLalytics build page (lolalytics.com/lol/<champion>/build/) in this viewer to use its runes.", codeText: null }, "Not a build page"],
    ["loading", { view: { url: AATROX, status: "loading" } }, { label: "Loading…", text: "Waiting for the LoLalytics page to load.", codeText: null }, "Loading…"],
    ["unknown-champion", { view: { url: "https://lolalytics.com/lol/newchamp/build/", status: "ready" } }, { label: "Unknown champion", text: "This champion is not in LoL Viewer's data yet. Update LoL Viewer.", codeText: "unknown-champion" }, "Unknown champion · unknown-champion"],
    ["scan-failed", { runes: status(unavailable("scan-failed")) }, { label: "Page did not answer", text: "Couldn't read this LoLalytics page (it did not answer).", codeText: "scan-failed" }, "Page did not answer · scan-failed"],
    ["tab-not-found", { runes: status(unavailable("tab-not-found")) }, { label: "Build tabs not found", text: "Couldn't find the Highest Win / Most Common tabs on this LoLalytics page (the layout may have changed).", codeText: "tab-not-found" }, "Build tabs not found · tab-not-found"],
    ["tab-ambiguous", { runes: status(unavailable("tab-ambiguous")) }, { label: "Build tab unclear", text: "Couldn't tell whether Highest Win or Most Common is open (the layout may have changed).", codeText: "tab-ambiguous" }, "Build tab unclear · tab-ambiguous"],
    ["summary-not-found", { runes: status(unavailable("summary-not-found")) }, { label: "Rune summary not found", text: "Rune summary not found on this LoLalytics page (the layout may have changed).", codeText: "summary-not-found" }, "Rune summary not found · summary-not-found"],
    ["summary-hidden", { runes: status(unavailable("summary-hidden")) }, { label: "Rune summary hidden", text: "The rune summary on this page is hidden. Make the viewer wider or scroll to it.", codeText: "summary-hidden" }, "Rune summary hidden · summary-hidden"],
    ["runes-incomplete", { runes: status(unavailable("runes-incomplete", "primary")) }, { label: "Runes incomplete", text: "Couldn't read a full rune page (primary, secondary, stat shards) on this page (the layout may have changed).", codeText: "runes-incomplete/primary" }, "Runes incomplete · runes-incomplete/primary"],
    ["spells-incomplete", { runes: status(unavailable("spells-incomplete")) }, { label: "Spells incomplete", text: "Couldn't read two summoner spells on this page (the layout may have changed).", codeText: "spells-incomplete" }, "Spells incomplete · spells-incomplete"],
    ["validation-failed", { runes: status(unavailable("validation-failed", "primary")) }, { label: "Invalid rune page", text: "The runes on this page don't make a valid rune page (the layout or the rune data may have changed).", codeText: "validation-failed/primary" }, "Invalid rune page · validation-failed/primary"],
    ["wrong-champion", { myChampionId: 122 }, { label: "Wrong champion", text: "This page is for Aatrox, but your champion is Darius. Open Darius's build page.", codeText: null }, "Wrong champion"],
    ["pages-full", { runes: status(readyPage(), "full") }, { label: "Rune pages full", text: "Rune pages are full. Delete one page in the League Client — LoL Viewer will then create its own page and reuse it from then on.", codeText: null }, "Rune pages full"],
  ];
  for (const [code, over, item, detail] of cases) {
    it(code, () => {
      const r = runeReadiness(input(over));
      expect(r.reasons).toEqual([{ code, kind: "block", ...item }]);
      expect(r).toMatchObject({ disabled: true, icon: "warn", label: "Runes", detail, summary: `1 problem: ${item.label}` });
    });
  }
  it("has a wording for every code", () => {
    expect(Object.keys(RUNE_REASON_TEXT)).toHaveLength(17);
    expect(cases.length + 1).toBe(17); // the 17th, spells-skipped, is the note above
  });
  it("diag is given for the page reasons only", () => {
    expect(runeReadiness(input({ runes: status(unavailable("tab-not-found")) })).diag).toBe("/lol/aatrox/build/ x");
    expect(runeReadiness(input({ runes: status(unavailable("scan-failed")) })).diag).toBe("/lol/aatrox/build/ x");
    expect(runeReadiness(input({ myChampionId: 122 })).diag).toBeNull();
    expect(runeReadiness(input({ phase: "InProgress", runes: status(unavailable("tab-not-found")) })).diag).toBe("/lol/aatrox/build/ x");
  });
});

describe("runeReadiness: several reasons and what is left out", () => {
  it("lists every problem, in the fixed order", () => {
    const r = runeReadiness(input({ myChampionId: 122, runes: status(unavailable("summary-not-found"), "full") }));
    expect(r.reasons.map((x) => x.code)).toEqual(["summary-not-found", "wrong-champion", "pages-full"]);
    expect(r.detail).toBe("Rune summary not found · summary-not-found +2");
    expect(r.summary).toBe("3 problems: Rune summary not found; Wrong champion; Rune pages full");
    expect(r.icon).toBe("warn");
  });
  it("in-game + not-build-page: both, in-game first", () => {
    expect(codes(input({ phase: "InProgress", view: { url: "https://u.gg/x", status: "ready" } }))).toEqual(["in-game", "not-build-page"]);
  });
  it("not-connected leaves out the phase, the champion and the pages", () => {
    const i = input({ connection: "disconnected", phase: "InProgress", myChampionId: 122, runes: status(readyPage(), "full") });
    expect(codes(i)).toEqual(["not-connected"]);
  });
  it("not-build-page leaves out the page and champion reasons", () => {
    expect(codes(input({ view: { url: "https://lolalytics.com/lol/aatrox/counters/", status: "ready" }, myChampionId: 122, runes: status(unavailable("tab-not-found")) }))).toEqual(["not-build-page"]);
  });
  it("the champion is only compared in champ select", () => {
    expect(codes(input({ phase: "Lobby", myChampionId: 122 }))).toEqual(["spells-skipped"]);
  });
  it("unknown-champion is shown once, even when the scan also says so", () => {
    const url = "https://lolalytics.com/lol/newchamp/build/";
    expect(codes(input({ view: { url, status: "ready" }, runes: status(unavailable("unknown-champion", undefined, url)) }))).toEqual(["unknown-champion"]);
  });
  it("a status for an older URL counts as loading", () => {
    expect(codes(input({ view: { url: "https://lolalytics.com/lol/aatrox/build/?lane=jungle", status: "ready" } }))).toEqual(["loading"]);
  });
  it("without a push yet, or without a status for this view: loading", () => {
    expect(codes(input({ runes: null }))).toEqual(["loading"]);
    expect(codes(input({ runes: status(null) }))).toEqual(["loading"]);
  });
  it("uses the fallback URL while there is no ViewStatus (and is loading then)", () => {
    expect(codes(input({ view: null, fallbackUrl: AATROX }))).toEqual(["loading"]);
    expect(codes(input({ view: null, fallbackUrl: "https://u.gg/" }))).toEqual(["not-build-page"]);
  });
  it("blocks come before notes, notes do not appear next to a block", () => {
    expect(codes(input({ phase: "Lobby", runes: status(readyPage(), "full") }))).toEqual(["pages-full"]);
  });
  it("applying: Runes…, disabled, the reasons stay", () => {
    expect(runeReadiness(input({ applying: true }))).toMatchObject({ label: "Runes…", disabled: true, reasons: [], icon: null });
    expect(runeReadiness(input({ applying: true, myChampionId: 122 })).reasons.map((r) => r.code)).toEqual(["wrong-champion"]);
  });
  it("an empty phase string is not available now", () => {
    expect(runeReadiness(input({ phase: "" })).reasons[0]?.code).toBe("phase-not-allowed");
  });
});
