import { describe, expect, it } from "vitest";
import type { LcuWrite, LcuWriteResult, ProbeResponse, RuneApplyResult } from "@lol-viewer/protocol";
import { applyLolalyticsBuild, type RuneApplyDeps } from "./apply.ts";
import { readLolalyticsState } from "./lolalytics-state.ts";
import type { CurrentResult } from "./monitor.ts";
import { PICK_PERKS, stateHtml, WIN_PERKS } from "./test-helpers.ts";

const URL_BUILD = "https://lolalytics.com/lol/aatrox/build/?lane=top";
const fromHtml = (html: string): CurrentResult => {
  const r = readLolalyticsState(html, "document", URL_BUILD);
  if (!r.ok) return { error: r.reason === "url-mismatch" ? "url-mismatch" : "state-not-found", detail: r.detail };
  return { url: URL_BUILD, championId: r.championId, source: "page", win: r.win, pick: r.pick };
};
const okBuilds = fromHtml(stateHtml());
const PERKS = WIN_PERKS;

const pageRow = (id: number, name: string, over: Record<string, unknown> = {}) => ({
  id, name, isEditable: true, isDeletable: true, current: false, primaryStyleId: 8100, subStyleId: 8300, selectedPerkIds: [1, 2, 3, 4, 5, 6, 7, 8, 9], ...over,
});
const session = (championId: number, spells: [number, number] = [12, 4]) => ({
  localPlayerCellId: 0,
  myTeam: [{ cellId: 0, championId, spell1Id: spells[0], spell2Id: spells[1] }],
  theirTeam: [],
});

type Setup = {
  phase?: unknown;
  phaseStatus?: number;
  builds?: CurrentResult;
  session?: unknown;
  pages?: unknown;
  pagesStatus?: number;
  inventory?: unknown;
  write?: (w: LcuWrite, n: number) => LcuWriteResult;
};
function deps(s: Setup = {}) {
  const calls: string[] = [];
  const writes: LcuWrite[] = [];
  const d: RuneApplyDeps = {
    builds: async () => (calls.push("builds"), s.builds === undefined ? okBuilds : s.builds),
    get: async (path): Promise<ProbeResponse> => {
      calls.push(`GET ${path}`);
      const r = (status: number, body: unknown): ProbeResponse => ({ status, ms: 1, body });
      if (path === "/lol-gameflow/v1/gameflow-phase") return r(s.phaseStatus ?? 200, s.phase ?? "ChampSelect");
      if (path === "/lol-champ-select/v1/session") return r(200, s.session ?? session(266));
      if (path === "/lol-perks/v1/pages")
        return r(s.pagesStatus ?? 200, s.pages ?? [pageRow(1, "Preset", { isEditable: false, isDeletable: false }), pageRow(50, "Page A", { current: true }), pageRow(51, "LoL Viewer")]);
      if (path === "/lol-perks/v1/inventory") return r(200, s.inventory ?? { ownedPageCount: 2 });
      throw new Error(`unexpected GET ${path}`);
    },
    write: async (w) => {
      writes.push(w);
      calls.push(`WRITE ${w.route}`);
      return s.write ? s.write(w, writes.length) : { ok: true, status: 200 };
    },
    buildPath: (id) => (id === "perkPages" ? "/lol-perks/v1/pages" : id === "perkInventory" ? "/lol-perks/v1/inventory" : `/x/${id}`),
  };
  return { d, calls, writes };
}
const run = (s: Setup = {}, build: "win" | "pick" = "win") => {
  const x = deps(s);
  return applyLolalyticsBuild(x.d, { viewId: "viewer-1", build }).then((r) => ({ r, ...x }));
};
const err = (r: RuneApplyResult) => (r.status === "error" ? r : (() => { throw new Error("expected an error"); })());

describe("applyLolalyticsBuild", () => {
  it("replaces the app's page and sets the spells, reading in the documented order", async () => {
    const { r, calls, writes } = await run();
    expect(r).toEqual({
      status: "applied",
      build: "win",
      championId: 266,
      runes: { status: "written", replaced: true, keystoneId: 8010, primaryStyleId: 8000, subStyleId: 8400 },
      spells: { status: "written", spellIds: [14, 4] },
    });
    expect(writes).toEqual([
      { route: "deletePerkPage", pageId: 51 },
      { route: "createPerkPage", body: { name: "LoL Viewer", primaryStyleId: 8000, subStyleId: 8400, selectedPerkIds: PERKS, current: true } },
      { route: "setSummonerSpells", body: { spell1Id: 14, spell2Id: 4 } },
    ]);
    expect(calls).toEqual([
      "GET /lol-gameflow/v1/gameflow-phase",
      "builds",
      "GET /lol-champ-select/v1/session",
      "GET /lol-perks/v1/pages",
      "GET /lol-perks/v1/inventory",
      "WRITE deletePerkPage",
      "WRITE createPerkPage",
      "WRITE setSummonerSpells",
    ]);
  });
  it("writes nothing when everything is already set", async () => {
    const pages = [pageRow(51, "LoL Viewer", { current: true, primaryStyleId: 8000, subStyleId: 8400, selectedPerkIds: PERKS })];
    const { r, writes } = await run({ pages, session: session(266, [14, 4]) });
    expect(writes).toEqual([]);
    expect(r).toMatchObject({ status: "applied", runes: { status: "unchanged", replaced: false }, spells: { status: "unchanged", spellIds: [14, 4] } });
  });
  it("creates the page when there is a free slot and no app page", async () => {
    const { r, writes } = await run({ pages: [pageRow(50, "Page A")], inventory: { ownedPageCount: 3 } });
    expect(writes.map((w) => w.route)).toEqual(["createPerkPage", "setSummonerSpells"]);
    expect(r).toMatchObject({ status: "applied", runes: { status: "written", replaced: false } });
  });
  it("does nothing in a game: the page is not even read, no write", async () => {
    const { r, calls } = await run({ phase: "InProgress" });
    expect(r).toEqual({ status: "error", error: "game-in-progress" });
    expect(calls).toEqual(["GET /lol-gameflow/v1/gameflow-phase"]);
  });
  it("answers not-connected and lcu-unavailable for the phase", async () => {
    expect(err((await run({ phaseStatus: 0 })).r).error).toBe("not-connected");
    expect(err((await run({ phaseStatus: 404 })).r).error).toBe("lcu-unavailable");
    expect(err((await run({ phase: 3 })).r).error).toBe("lcu-unavailable");
  });
  it("champion-mismatch: nothing is written and the pages are not even read", async () => {
    const { r, calls, writes } = await run({ session: session(122) });
    expect(r).toEqual({ status: "error", error: "champion-mismatch", pageChampionId: 266, myChampionId: 122 });
    expect(writes).toEqual([]);
    expect(calls).not.toContain("GET /lol-perks/v1/pages");
  });
  it("an unpicked champion (hover 0) does not stop it", async () => {
    expect((await run({ session: session(0) })).r.status).toBe("applied");
  });
  it("outside champ select only the runes are set, and the session is not read", async () => {
    const { r, calls, writes } = await run({ phase: "Lobby" });
    expect(r).toMatchObject({ status: "applied", spells: { status: "skipped", reason: "not-in-champ-select" } });
    expect(writes.map((w) => w.route)).toEqual(["deletePerkPage", "createPerkPage"]);
    expect(calls).not.toContain("GET /lol-champ-select/v1/session");
  });
  it("an unreadable session skips the spells but still sets the runes", async () => {
    const { r } = await run({ session: { nope: 1 } });
    expect(r).toMatchObject({ status: "applied", spells: { status: "skipped" } });
  });
  it("a phase change after the delete: game-in-progress with afterDelete, no further write", async () => {
    const { r, writes } = await run({ write: (w) => (w.route === "createPerkPage" ? { ok: false, reason: "phase", phase: "GameStart" } : { ok: true, status: 204 }) });
    expect(r).toEqual({ status: "error", error: "game-in-progress", afterDelete: true });
    expect(writes.map((w) => w.route)).toEqual(["deletePerkPage", "createPerkPage"]);
  });
  it("a phase change before the delete leaves everything as it was", async () => {
    const { r, writes } = await run({ write: () => ({ ok: false, reason: "game-running" }) });
    expect(r).toEqual({ status: "error", error: "game-in-progress" });
    expect(writes).toHaveLength(1);
  });
  it("a phase change after the runes: applied, spells failed", async () => {
    const { r } = await run({ write: (w) => (w.route === "setSummonerSpells" ? { ok: false, reason: "phase-unknown" } : { ok: true, status: 200 }) });
    expect(r).toMatchObject({ status: "applied", spells: { status: "failed", error: "game-in-progress" } });
  });
  it("the spell PATCH answered 400: applied, spells failed with the status", async () => {
    const { r } = await run({ write: (w) => (w.route === "setSummonerSpells" ? { ok: false, reason: "http", status: 400 } : { ok: true, status: 200 }) });
    expect(r).toMatchObject({ status: "applied", spells: { status: "failed", error: "lcu-rejected", httpStatus: 400 } });
  });
  it("a refused POST after the delete: lcu-rejected with afterDelete", async () => {
    const { r } = await run({ write: (w) => (w.route === "createPerkPage" ? { ok: false, reason: "http", status: 400 } : { ok: true, status: 204 }) });
    expect(r).toEqual({ status: "error", error: "lcu-rejected", httpStatus: 400, afterDelete: true });
  });
  it("maps the other write failures", async () => {
    const fail = (reason: Extract<LcuWriteResult, { ok: false }>["reason"]) => ({ write: () => ({ ok: false, reason }) as LcuWriteResult });
    expect(err((await run(fail("not-connected"))).r).error).toBe("not-connected");
    expect(err((await run(fail("network"))).r).error).toBe("lcu-unavailable");
    expect(err((await run(fail("timeout"))).r).error).toBe("lcu-unavailable");
    expect(err((await run(fail("not-connected"))).r).noAnswer).toBeUndefined();
    expect(err((await run(fail("not-app-page"))).r).error).toBe("lcu-rejected");
    expect(err((await run(fail("invalid"))).r).error).toBe("lcu-rejected");
  });
  it("a write that timed out or lost the connection after it was sent says there was no answer; reads and gate refusals do not", async () => {
    const fail = (reason: "network" | "timeout", route?: string) => ({
      write: (w: LcuWrite) => ((route ? w.route === route : true) ? ({ ok: false, reason } as LcuWriteResult) : ({ ok: true, status: 204 } as LcuWriteResult)),
    });
    expect((await run(fail("timeout"))).r).toEqual({ status: "error", error: "lcu-unavailable", noAnswer: true });
    expect((await run(fail("network", "createPerkPage"))).r).toEqual({ status: "error", error: "lcu-unavailable", noAnswer: true, afterDelete: true });
    expect((await run(fail("timeout", "setSummonerSpells"))).r).toMatchObject({ status: "applied", spells: { status: "failed", error: "lcu-unavailable", noAnswer: true } });
    expect((await run({ phaseStatus: 404 })).r).toEqual({ status: "error", error: "lcu-unavailable" });
    expect((await run({ pagesStatus: 500 })).r).toEqual({ status: "error", error: "lcu-unavailable" });
  });
  it("pages-full writes nothing", async () => {
    const { r, writes } = await run({ pages: [pageRow(50, "Page A"), pageRow(52, "Page B")], inventory: { ownedPageCount: 2 } });
    expect(r).toEqual({ status: "error", error: "pages-full" });
    expect(writes).toEqual([]);
  });
  it("unreadable pages are lcu-unavailable", async () => {
    expect(err((await run({ pagesStatus: 500 })).r).error).toBe("lcu-unavailable");
    expect(err((await run({ pages: { nope: 1 } })).r).error).toBe("lcu-unavailable");
  });
  it("Most Common writes the pick build's runes and spells", async () => {
    const { r, writes } = await run({ pages: [pageRow(50, "Page A")], inventory: { ownedPageCount: 3 } }, "pick");
    expect(r).toMatchObject({ status: "applied", build: "pick" });
    expect(writes[0]).toEqual({ route: "createPerkPage", body: { name: "LoL Viewer", primaryStyleId: 8000, subStyleId: 8400, selectedPerkIds: PICK_PERKS, current: true } });
  });
  it("outcomes of the page", async () => {
    expect(await run({ builds: null }).then((x) => x.r)).toEqual({ status: "error", error: "no-view" });
    expect(await run({ builds: { error: "not-build-page" } }).then((x) => x.r)).toEqual({ status: "error", error: "not-build-page" });
    expect(await run({ builds: { error: "fetch-failed", detail: "http-503" } }).then((x) => x.r)).toEqual({
      status: "error", error: "page-not-ready", pageReason: "fetch-failed", detail: "http-503",
    });
    expect(await run({ builds: { error: "unknown-champion" } }).then((x) => x.r)).toEqual({ status: "error", error: "page-not-ready", pageReason: "unknown-champion" });
  });
  it("a broken build is page-not-ready with its part and nothing is written; the other build still works", async () => {
    const html = stateHtml({ mutate: (o) => { o[Number.parseInt("s", 36)] = 8014; o[Number.parseInt("t", 36)] = 8009; } });
    const builds = fromHtml(html);
    const pick = await run({ builds }, "pick");
    expect(pick.r).toEqual({ status: "error", error: "page-not-ready", pageReason: "validation-failed", part: "secondary", build: "pick" });
    expect(pick.writes).toEqual([]);
    expect((await run({ builds }, "win")).r.status).toBe("applied");
  });
  it("a build that does not pass the check again is refused (the data is checked right before writing)", async () => {
    const cur = fromHtml(stateHtml());
    if (!cur || "error" in cur || !cur.win.ok) throw new Error("fixture");
    const forged = { ...cur, win: { ok: true as const, build: { ...cur.win.build, perkIds: cur.win.build.perkIds.map((p, i) => (i === 4 ? 4999 : p)) } } };
    const { r, writes } = await run({ builds: forged });
    expect(r).toMatchObject({ status: "error", error: "page-not-ready", pageReason: "validation-failed", build: "win" });
    expect(writes).toEqual([]);
  });
});
