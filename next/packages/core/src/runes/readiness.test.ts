import { describe, expect, it } from "vitest";
import type { RuneBuildStatus, RunesPageStatus, RunesStatus } from "@lol-viewer/protocol";
import { RUNE_REASON_TEXT, runeReadiness, type RuneReadinessInput } from "./readiness.ts";

const AATROX = "https://lolalytics.com/lol/aatrox/build/?lane=top";
const OK_WIN: RuneBuildStatus = { ok: true, keystoneId: 8010, primaryStyleId: 8000, subStyleId: 8400, spellIds: [4, 14] };
const OK_PICK: RuneBuildStatus = { ok: true, keystoneId: 8010, primaryStyleId: 8000, subStyleId: 8400, spellIds: [4, 12] };
const read = (win: RuneBuildStatus = OK_WIN, pick: RuneBuildStatus = OK_PICK, url = AATROX): RunesPageStatus => ({
  state: "read", url, championId: 266, source: "page", win, pick, diag: "/lol/aatrox/build/ source=page objs=1 candidates=1 checked=header win=ok pick=ok",
});
const bad = (reason: "build-not-found" | "validation-failed", part?: "secondary"): RuneBuildStatus => ({ ok: false, reason, ...(part ? { part } : {}) });
const unavailable = (reason: Extract<RunesPageStatus, { state: "unavailable" }>["reason"], detail?: string): RunesPageStatus =>
  ({ state: "unavailable", url: AATROX, reason, ...(detail ? { detail } : {}), diag: "/lol/aatrox/build/ x" }) as RunesPageStatus;
const status = (page: RunesPageStatus | null, pages: RunesStatus["pages"] = "has-app-page"): RunesStatus => ({
  enabled: true, pages, views: page ? { "viewer-1": page } : {},
});
function input(over: Partial<RuneReadinessInput> = {}): RuneReadinessInput {
  return {
    connection: "connected", phase: "ChampSelect", myChampionId: 266, view: { url: AATROX, failed: false }, fallbackUrl: null,
    runes: status(read()), viewId: "viewer-1", applying: null, reloading: false, ...over,
  };
}
const codes = (i: RuneReadinessInput) => runeReadiness(i).reasons.map((r) => (r.build ? `${r.code}:${r.build}` : r.code));
const enabled = (r: ReturnType<typeof runeReadiness>) => r.buttons.map((b) => !b.disabled);

describe("runeReadiness: ready", () => {
  it("both builds ok: two enabled buttons, no reason, Highest Win's summary beside them (named)", () => {
    const r = runeReadiness(input());
    expect(r).toMatchObject({ mode: "ready", reasons: [], icon: null, showReload: false, summary: "", detail: "Highest Win: Conqueror + Resolve · Flash + Ignite" });
    expect(r.buttons.map((b) => [b.build, b.label, b.text, b.ariaLabel, b.disabled])).toEqual([
      ["win", "Highest Win", "Highest Win", "Apply runes: Highest Win", false],
      ["pick", "Most Common", "Most Common", "Apply runes: Most Common", false],
    ]);
    expect(r.buttons[1]!.line).toBe("Conqueror + Resolve · Flash + Teleport");
  });
  it("hovering Most Common: the detail describes it", () => {
    expect(runeReadiness(input({ hover: "pick" })).detail).toBe("Most Common: Conqueror + Resolve · Flash + Teleport");
    expect(runeReadiness(input({ hover: "win" })).detail).toBe("Highest Win: Conqueror + Resolve · Flash + Ignite");
  });
  it("outside champ select: ready; the spells-skipped note is kept in reasons but shows no icon", () => {
    const r = runeReadiness(input({ phase: "Lobby", myChampionId: 122 }));
    expect(r).toMatchObject({ mode: "ready", icon: null, summary: "" });
    expect(r.reasons.map((x) => x.code)).toEqual(["spells-skipped"]);
    expect(enabled(r)).toEqual([true, true]);
  });
  it("no flicker: the same normalized URL with data is always ready (there is no loading input)", () => {
    for (let i = 0; i < 3; i++) expect(runeReadiness(input()).mode).toBe("ready");
    // the view's URL differs only in what normalization drops
    expect(runeReadiness(input({ view: { url: "https://www.lolalytics.com/lol/Aatrox/build?utm_source=x&lane=top#a", failed: false } })).mode).toBe("ready");
  });
});

describe("runeReadiness: reading", () => {
  const READING = { mode: "reading", reasons: [], icon: null, detail: "Reading the page…", showReload: false };
  it("no status, an old URL, or no push yet: neutral, both disabled, no reload", () => {
    for (const over of [
      { runes: status(null) },
      { runes: null },
      { view: { url: "https://lolalytics.com/lol/aatrox/build/?lane=jungle", failed: false } },
      { view: null, fallbackUrl: AATROX, runes: null },
    ]) {
      const r = runeReadiness(input(over));
      expect(r, JSON.stringify(over)).toMatchObject(READING);
      expect(enabled(r)).toEqual([false, false]);
    }
  });
});

describe("runeReadiness: one build broken", () => {
  it("Most Common invalid: partial, only Highest Win is enabled, the detail names the other", () => {
    const r = runeReadiness(input({ runes: status(read(OK_WIN, bad("validation-failed", "secondary"))) }));
    expect(r).toMatchObject({ mode: "partial", icon: "warn", detail: "Most Common: invalid rune page", showReload: false });
    expect(enabled(r)).toEqual([true, false]);
    expect(r.reasons).toMatchObject([{ code: "validation-failed", build: "pick", codeText: "validation-failed/pick/secondary", kind: "block" }]);
    expect(r.buttons[1]!.line).toBe("Most Common: invalid rune page");
  });
  it("Highest Win not found: its own reason", () => {
    const r = runeReadiness(input({ runes: status(read(bad("build-not-found"))) }));
    expect(r.reasons[0]).toMatchObject({ code: "build-not-found", build: "win", label: "Highest Win: not found", codeText: "build-not-found/win" });
    expect(enabled(r)).toEqual([false, true]);
  });
  it("both broken: reload mode with Reload", () => {
    const r = runeReadiness(input({ runes: status(read(bad("build-not-found"), bad("validation-failed", "secondary"))) }));
    expect(r).toMatchObject({ mode: "reload", showReload: true, reloadDisabled: false });
    expect(enabled(r)).toEqual([false, false]);
    expect(codes(input({ runes: status(read(bad("build-not-found"), bad("validation-failed", "secondary"))) }))).toEqual(["build-not-found:win", "validation-failed:pick"]);
  });
});

describe("runeReadiness: shared reasons", () => {
  const reasonRows: [string, Partial<RuneReadinessInput>, { label: string; text: string; codeText: string | null }][] = [
    ["not-connected", { connection: "disconnected" }, { label: "No League Client", text: "Connect to the League Client first.", codeText: null }],
    ["in-game", { phase: "InProgress" }, { label: "In game", text: "Not available during a game. LoL Viewer never changes runes or summoner spells while a game is running.", codeText: null }],
    ["phase-not-allowed", { phase: "CheckedIntoTournament" }, { label: "Not available now", text: "Not available in the current League Client state (CheckedIntoTournament).", codeText: null }],
    ["not-build-page", { view: { url: "https://u.gg/lol/aatrox", failed: false } }, { label: "Not a build page", text: "Open a LoLalytics build page (lolalytics.com/lol/<champion>/build/) in this viewer to use its runes.", codeText: null }],
    ["page-failed", { view: { url: AATROX, failed: true } }, { label: "Page didn't load", text: "The LoLalytics page didn't load. Press Reload to try again.", codeText: null }],
    ["unknown-champion", { view: { url: "https://lolalytics.com/lol/newchamp/build/", failed: false } }, { label: "Unknown champion", text: "This champion is not in LoL Viewer's data yet. Update LoL Viewer.", codeText: "unknown-champion" }],
    ["fetch-failed", { runes: status(unavailable("fetch-failed", "http-503")) }, { label: "Page data not loaded", text: "Couldn't load this LoLalytics page's data (HTTP 503). Press Reload to try again.", codeText: "fetch-failed/http-503" }],
    ["fetch-failed", { runes: status(unavailable("fetch-failed", "timeout")) }, { label: "Page data not loaded", text: "Couldn't load this LoLalytics page's data (no answer). Press Reload to try again.", codeText: "fetch-failed/timeout" }],
    ["fetch-failed", { runes: status(unavailable("fetch-failed", "too-large")) }, { label: "Page data not loaded", text: "Couldn't load this LoLalytics page's data (too large). Press Reload to try again.", codeText: "fetch-failed/too-large" }],
    ["fetch-failed", { runes: status(unavailable("fetch-failed", "not-html")) }, { label: "Page data not loaded", text: "Couldn't load this LoLalytics page's data (not a web page). Press Reload to try again.", codeText: "fetch-failed/not-html" }],
    ["state-not-found", { runes: status(unavailable("state-not-found", "no-script")) }, { label: "Build data not found", text: "Couldn't find the build data in this LoLalytics page (the site may have changed). Update LoL Viewer.", codeText: "state-not-found/no-script" }],
    ["url-mismatch", { runes: status(unavailable("url-mismatch", "lane")) }, { label: "Data for another page", text: "The page's data is for a different lane than its address. Press Reload.", codeText: "url-mismatch/lane" }],
    ["url-mismatch", { runes: status(unavailable("url-mismatch", "champion")) }, { label: "Data for another page", text: "The page's data is for a different champion than its address. Press Reload.", codeText: "url-mismatch/champion" }],
    ["wrong-champion", { myChampionId: 122 }, { label: "Wrong champion", text: "This page is for Aatrox, but your champion is Darius. Open Darius's build page.", codeText: null }],
    ["pages-full", { runes: status(read(), "full") }, { label: "Rune pages full", text: "Rune pages are full. Delete one page in the League Client — LoL Viewer will then create its own page and reuse it from then on.", codeText: null }],
  ];
  it.each(reasonRows)("%s", (code, over, expected) => {
    const r = runeReadiness(input(over));
    const item = r.reasons.find((x) => x.code === code)!;
    expect(item).toMatchObject({ ...expected, kind: "block" });
    expect(enabled(r)).toEqual([false, false]); // shared: both buttons stop
  });
  it("the table has the 14 reasons in order", () => {
    expect(Object.keys(RUNE_REASON_TEXT)).toEqual([
      "not-connected", "in-game", "phase-not-allowed", "not-build-page", "page-failed", "unknown-champion", "fetch-failed", "state-not-found", "url-mismatch",
      "build-not-found", "validation-failed", "wrong-champion", "pages-full", "spells-skipped",
    ]);
  });
  it("in game plus one broken build: both disabled, both reasons, the detail is the first with +1", () => {
    const r = runeReadiness(input({ phase: "InProgress", runes: status(read(OK_WIN, bad("validation-failed", "secondary"))) }));
    expect(codes(input({ phase: "InProgress", runes: status(read(OK_WIN, bad("validation-failed", "secondary"))) }))).toEqual(["in-game", "validation-failed:pick"]);
    expect(r).toMatchObject({ mode: "blocked", detail: "In game +1", showReload: false });
    expect(enabled(r)).toEqual([false, false]);
  });
  it("the page's data failing shows Reload (also in game: it only reloads the page), and page-failed does not look at the data", () => {
    const r = runeReadiness(input({ phase: "InProgress", runes: status(unavailable("state-not-found", "no-script")) }));
    expect(r).toMatchObject({ mode: "reload", showReload: true, reloadDisabled: false });
    const f = runeReadiness(input({ view: { url: AATROX, failed: true }, runes: status(unavailable("state-not-found")) }));
    expect(f.reasons.map((x) => x.code)).toEqual(["page-failed"]);
    expect(f).toMatchObject({ mode: "reload", showReload: true });
  });
  it("not connected and a read page: still reasons from the connection; the detail is the first", () => {
    expect(runeReadiness(input({ connection: "disconnected" })).detail).toBe("No League Client");
  });
  it("a champion that is not in the data needs no data and no connection to be explained", () => {
    expect(codes(input({ connection: "disconnected", view: { url: "https://lolalytics.com/lol/newchamp/build/", failed: false } }))).toEqual(["not-connected", "unknown-champion"]);
  });
  it("blocks come before notes; notes do not appear next to a block", () => {
    expect(codes(input({ phase: "Lobby", runes: status(read(), "full") }))).toEqual(["pages-full"]);
  });
});

describe("runeReadiness: applying and reloading", () => {
  it("applying Most Common: its text is Applying…, both disabled, Reload disabled", () => {
    const r = runeReadiness(input({ applying: "pick" }));
    expect(r.buttons.map((b) => [b.text, b.ariaLabel, b.disabled])).toEqual([["Highest Win", "Apply runes: Highest Win", true], ["Applying…", "Applying runes", true]]);
    expect(r.reloadDisabled).toBe(true);
    expect(r.mode).toBe("ready");
  });
  it("reloading: Reload is disabled", () => {
    const r = runeReadiness(input({ reloading: true, runes: status(unavailable("state-not-found")) }));
    expect(r.reloadDisabled).toBe(true);
    expect(r.showReload).toBe(true);
  });
  it("an empty phase string is not available now", () => {
    expect(runeReadiness(input({ phase: "" })).reasons[0]?.code).toBe("phase-not-allowed");
  });
});
