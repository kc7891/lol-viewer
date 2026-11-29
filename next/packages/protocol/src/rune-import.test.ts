import { describe, expect, it } from "vitest";
import {
  LcuWriteSchema,
  PerkPageBodySchema,
  RUNE_WRITE_PHASES,
  RuneApplyRequestSchema,
  RuneReloadRequestSchema,
  RunesPageStatusSchema,
  RunesStatusSchema,
  SPELL_WRITE_PHASES,
  SummonerSpellsBodySchema,
  writeAllowedInPhase,
  type LcuWriteRoute,
} from "./index.ts";

const PHASES: unknown[] = [
  "None", "Lobby", "Matchmaking", "ReadyCheck", "ChampSelect", "GameStart", "InProgress", "Reconnect", "WaitingForStats",
  "PreEndOfGame", "EndOfGame", "CheckedIntoTournament", "TerminatedInError", "", "champselect", null, 1,
];
const ROUTES: LcuWriteRoute[] = ["createPerkPage", "deletePerkPage", "setSummonerSpells"];

describe("writeAllowedInPhase (default deny)", () => {
  for (const route of ROUTES) {
    for (const phase of PHASES) {
      const allowed = route === "setSummonerSpells" ? phase === "ChampSelect" : ["None", "Lobby", "Matchmaking", "ReadyCheck", "ChampSelect"].includes(phase as string);
      it(`${route} in ${JSON.stringify(phase)}: ${allowed}`, () => expect(writeAllowedInPhase(route, phase)).toBe(allowed));
    }
  }
  it("lists", () => {
    expect([...RUNE_WRITE_PHASES]).toEqual(["None", "Lobby", "Matchmaking", "ReadyCheck", "ChampSelect"]);
    expect([...SPELL_WRITE_PHASES]).toEqual(["ChampSelect"]);
  });
  it("denies an unknown route", () => expect(writeAllowedInPhase("other" as LcuWriteRoute, "Lobby")).toBe(false));
});

const body = { name: "LoL Viewer", primaryStyleId: 8000, subStyleId: 8400, selectedPerkIds: [8010, 9111, 9104, 8299, 8444, 8451, 5008, 5008, 5013], current: true };

describe("PerkPageBodySchema", () => {
  it("accepts the app's page", () => expect(PerkPageBodySchema.safeParse(body).success).toBe(true));
  it.each([
    ["8 perks", { ...body, selectedPerkIds: body.selectedPerkIds.slice(1) }],
    ["10 perks", { ...body, selectedPerkIds: [...body.selectedPerkIds, 1] }],
    ["another name", { ...body, name: "Mine" }],
    ["a suffixed name", { ...body, name: "LoL Viewer: Aatrox" }],
    ["same styles", { ...body, subStyleId: 8000 }],
    ["an extra key", { ...body, isDeletable: true }],
    ["current false", { ...body, current: false }],
    ["a float", { ...body, selectedPerkIds: [8010.5, 9111, 9104, 8299, 8444, 8451, 5008, 5008, 5013] }],
    ["a style out of range", { ...body, primaryStyleId: 7999 }],
  ])("rejects %s", (_n, b) => expect(PerkPageBodySchema.safeParse(b).success).toBe(false));
});

describe("SummonerSpellsBodySchema", () => {
  it("accepts two spells", () => expect(SummonerSpellsBodySchema.safeParse({ spell1Id: 14, spell2Id: 4 }).success).toBe(true));
  it("rejects the same spell and extra keys", () => {
    expect(SummonerSpellsBodySchema.safeParse({ spell1Id: 4, spell2Id: 4 }).success).toBe(false);
    expect(SummonerSpellsBodySchema.safeParse({ spell1Id: 14, spell2Id: 4, extra: 1 }).success).toBe(false);
  });
});

describe("LcuWriteSchema", () => {
  it("accepts the three routes", () => {
    expect(LcuWriteSchema.safeParse({ route: "createPerkPage", body }).success).toBe(true);
    expect(LcuWriteSchema.safeParse({ route: "deletePerkPage", pageId: 51 }).success).toBe(true);
    expect(LcuWriteSchema.safeParse({ route: "setSummonerSpells", body: { spell1Id: 14, spell2Id: 4 } }).success).toBe(true);
  });
  it("rejects anything else", () => {
    expect(LcuWriteSchema.safeParse({ route: "putCurrentPage", pageId: 1 }).success).toBe(false);
    expect(LcuWriteSchema.safeParse({ route: "deletePerkPage", pageId: 0 }).success).toBe(false);
    expect(LcuWriteSchema.safeParse({ route: "deletePerkPage", pageId: 1.5 }).success).toBe(false);
    expect(LcuWriteSchema.safeParse({ route: "deletePerkPage", pageId: 1, body: {} }).success).toBe(false);
    expect(LcuWriteSchema.safeParse({ route: "createPerkPage" }).success).toBe(false);
  });
});

describe("RuneApplyRequestSchema", () => {
  it("accepts a view id and a build", () => {
    expect(RuneApplyRequestSchema.safeParse({ viewId: "viewer-1", build: "win" }).success).toBe(true);
    expect(RuneApplyRequestSchema.safeParse({ viewId: "viewer-1", build: "pick" }).success).toBe(true);
    expect(RuneApplyRequestSchema.safeParse({ viewId: "viewer-1" }).success).toBe(false);
    expect(RuneApplyRequestSchema.safeParse({ viewId: "viewer-1", build: "other" }).success).toBe(false);
    expect(RuneApplyRequestSchema.safeParse({ viewId: "viewer-1", build: "win", confirmChampionId: 1 }).success).toBe(false);
    expect(RuneApplyRequestSchema.safeParse({ viewId: "Not Valid", build: "win" }).success).toBe(false);
  });
  it("Reload takes a view id only", () => {
    expect(RuneReloadRequestSchema.safeParse({ viewId: "viewer-1" }).success).toBe(true);
    expect(RuneReloadRequestSchema.safeParse({ viewId: "viewer-1", build: "win" }).success).toBe(false);
    expect(RuneReloadRequestSchema.safeParse({ viewId: "x y" }).success).toBe(false);
  });
});

describe("RunesStatusSchema", () => {
  const okBuild = { ok: true, keystoneId: 8010, primaryStyleId: 8000, subStyleId: 8400, spellIds: [4, 14] };
  const read = { state: "read", url: "https://lolalytics.com/lol/aatrox/build/", championId: 266, source: "page", win: okBuild, pick: { ok: false, reason: "validation-failed", part: "secondary" }, diag: "x" };
  const unavailable = { state: "unavailable", url: "https://lolalytics.com/lol/aatrox/build/", reason: "state-not-found", detail: "no-script", diag: "x" };
  it("accepts read and unavailable pages", () => {
    expect(RunesPageStatusSchema.safeParse(read).success).toBe(true);
    expect(RunesPageStatusSchema.safeParse({ ...unavailable, reason: "fetch-failed", detail: "http-503" }).success).toBe(true);
    expect(RunesPageStatusSchema.safeParse({ ...unavailable, detail: undefined }).success).toBe(true);
    expect(RunesStatusSchema.safeParse({ enabled: true, pages: "full", views: { "viewer-1": read, "viewer-2": unavailable } }).success).toBe(true);
  });
  it("rejects bad pushes", () => {
    expect(RunesPageStatusSchema.safeParse({ ...read, win: { ...okBuild, spellIds: [4] } }).success).toBe(false);
    expect(RunesPageStatusSchema.safeParse({ ...read, source: "cache" }).success).toBe(false);
    expect(RunesPageStatusSchema.safeParse({ ...read, pick: { ok: false, reason: "summary-not-found" } }).success).toBe(false);
    expect(RunesPageStatusSchema.safeParse({ ...unavailable, reason: "other" }).success).toBe(false);
    expect(RunesPageStatusSchema.safeParse({ ...unavailable, reason: "scan-failed" }).success).toBe(false);
    expect(RunesPageStatusSchema.safeParse({ ...unavailable, detail: "http-99" }).success).toBe(false);
    expect(RunesPageStatusSchema.safeParse({ ...unavailable, detail: "whatever" }).success).toBe(false);
    expect(RunesPageStatusSchema.safeParse({ ...unavailable, diag: "x".repeat(601) }).success).toBe(false);
    expect(RunesStatusSchema.safeParse({ enabled: true, pages: "maybe", views: {} }).success).toBe(false);
    expect(RunesStatusSchema.safeParse({ enabled: true, pages: "full", views: { "Bad Id": read } }).success).toBe(false);
  });
});
