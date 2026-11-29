import { describe, expect, it } from "vitest";
import type { RuneApplyResult } from "@lol-viewer/protocol";
import { runeResultMessage } from "./message.ts";

const runes = { status: "written", replaced: true, keystoneId: 8010, primaryStyleId: 8000, subStyleId: 8400 } as const;
const applied = (over: Partial<Extract<RuneApplyResult, { status: "applied" }>> = {}): RuneApplyResult => ({
  status: "applied", build: "win", championId: 266, runes, spells: { status: "written", spellIds: [14, 4] }, ...over,
});
const error = (e: Extract<RuneApplyResult, { status: "error" }>["error"], over: Record<string, unknown> = {}): RuneApplyResult => ({ status: "error", error: e, ...over }) as RuneApplyResult;
const m = (r: RuneApplyResult) => runeResultMessage(r);

describe("runeResultMessage", () => {
  it("applied", () => {
    expect(m(applied())).toEqual({ kind: "success", text: "Applied Highest Win Build: Conqueror + Resolve, Ignite + Flash" });
    expect(m(applied({ build: "pick", spells: { status: "unchanged", spellIds: [12, 4] } }))).toEqual({ kind: "success", text: "Applied Most Common Build: Conqueror + Resolve, Teleport + Flash" });
  });
  it("already set", () => {
    expect(m(applied({ runes: { ...runes, status: "unchanged", replaced: false }, spells: { status: "unchanged", spellIds: [14, 4] } }))).toEqual({
      kind: "info", text: "Already set: Conqueror + Resolve, Ignite + Flash",
    });
  });
  it("spells skipped", () => {
    expect(m(applied({ spells: { status: "skipped", reason: "not-in-champ-select" } }))).toEqual({
      kind: "success", text: "Applied Highest Win Build runes: Conqueror + Resolve. Summoner spells can only be set in champ select.",
    });
    expect(m(applied({ runes: { ...runes, status: "unchanged", replaced: false }, spells: { status: "skipped", reason: "not-in-champ-select" } }))).toEqual({
      kind: "info", text: "Already set: Conqueror + Resolve. Summoner spells can only be set in champ select.",
    });
  });
  it("spells failed", () => {
    const f = (error: "game-in-progress" | "lcu-rejected" | "lcu-unavailable", httpStatus?: number, noAnswer?: boolean) =>
      m(applied({ spells: { status: "failed", error, ...(httpStatus ? { httpStatus } : {}), ...(noAnswer ? { noAnswer } : {}) } }));
    expect(f("lcu-unavailable", undefined, true).text).toBe("Applied Highest Win Build runes: Conqueror + Resolve. Summoner spells were not set: the League Client did not answer in time (they may have been set, check the game).");
    expect(f("game-in-progress")).toEqual({ kind: "warn", text: "Applied Highest Win Build runes: Conqueror + Resolve. Summoner spells were not set: a game is starting." });
    expect(f("lcu-rejected", 400).text).toBe("Applied Highest Win Build runes: Conqueror + Resolve. Summoner spells were not set: the League Client refused (HTTP 400).");
    expect(f("lcu-unavailable").text).toBe("Applied Highest Win Build runes: Conqueror + Resolve. Summoner spells were not set: the League Client did not answer.");
  });
  it("errors", () => {
    const w = (text: string) => ({ kind: "warn", text });
    expect(m(error("disabled"))).toEqual(w("Rune import is off. Turn it on in Settings > Rune import."));
    expect(m(error("busy"))).toEqual(w("Already applying runes. Wait a moment."));
    expect(m(error("not-connected"))).toEqual(w("Connect to the League Client first."));
    expect(m(error("no-view"))).toEqual(w("The page is not open any more."));
    expect(m(error("not-build-page"))).toEqual(w("Open a LoLalytics build page first."));
    expect(m(error("page-not-ready", { pageReason: "state-not-found", detail: "no-script" }))).toEqual(w("Couldn't find the build data in this LoLalytics page (the site may have changed). Update LoL Viewer. Nothing was changed."));
    expect(m(error("page-not-ready", { pageReason: "validation-failed", part: "secondary", build: "pick" }))).toEqual(w("The Most Common runes on this page don't make a valid rune page (the site or the rune data may have changed). Nothing was changed."));
    expect(m(error("page-not-ready", { pageReason: "fetch-failed", detail: "http-503" }))).toEqual(w("Couldn't load this LoLalytics page's data (HTTP 503). Press Reload to try again. Nothing was changed."));
    expect(m(error("page-not-ready", { pageReason: "url-mismatch", detail: "lane" }))).toEqual(w("The page's data is for a different lane than its address. Press Reload. Nothing was changed."));
    expect(m(error("champion-mismatch", { pageChampionId: 266, myChampionId: 122 }))).toEqual(w("This page is for Aatrox, but your champion is Darius. Nothing was changed."));
    expect(m(error("game-in-progress"))).toEqual(w("Not available during a game. Nothing was changed."));
    expect(m(error("game-in-progress", { afterDelete: true }))).toEqual(w("A game started while applying: the LoL Viewer rune page was removed and not created again. It will be created on the next apply."));
    expect(m(error("pages-full"))).toEqual(w("Rune pages are full. Delete one page in the League Client — LoL Viewer will then create its own page and reuse it from then on."));
    expect(m(error("lcu-rejected", { httpStatus: 400 }))).toEqual(w("The League Client refused the rune page (HTTP 400). Nothing was changed."));
    expect(m(error("lcu-rejected", { httpStatus: 400, afterDelete: true }))).toEqual(w("The League Client refused the rune page (HTTP 400). The LoL Viewer page was removed; it will be created on the next apply."));
    expect(m(error("lcu-unavailable"))).toEqual(w("The League Client did not answer. Nothing was changed."));
    expect(m(error("lcu-unavailable", { afterDelete: true }))).toEqual(w("The League Client did not answer. The LoL Viewer page was removed; it will be created on the next apply."));
    expect(m(error("lcu-unavailable", { noAnswer: true }))).toEqual(w("The League Client did not answer in time. The change may have been applied. Check your rune page."));
    expect(m(error("lcu-unavailable", { noAnswer: true, afterDelete: true }))).toEqual(
      w("The League Client did not answer in time. The LoL Viewer page was removed and the new one may or may not have been created. Check your rune page."),
    );
  });
});
