import { describe, expect, it } from "vitest";
import { arrangeSpells, findAppPage, mySelection, pagesState, planRunePage } from "./plan.ts";

const want = { primaryStyleId: 8000, subStyleId: 8400, perkIds: [8010, 9111, 9104, 8299, 8444, 8451, 5008, 5008, 5013] };
const page = (id: number, name: string, over: Record<string, unknown> = {}) => ({
  id,
  name,
  isEditable: true,
  isDeletable: true,
  current: false,
  primaryStyleId: 8100,
  subStyleId: 8300,
  selectedPerkIds: [1, 2, 3, 4, 5, 6, 7, 8, 9],
  ...over,
});
const preset = page(1, "Preset 1", { isEditable: false, isDeletable: false });
const body = { name: "LoL Viewer", primaryStyleId: 8000, subStyleId: 8400, selectedPerkIds: want.perkIds, current: true };

describe("findAppPage", () => {
  it("uses the lowest id and counts the extras", () => {
    const r = findAppPage([page(60, "LoL Viewer"), page(51, "LoL Viewer"), page(50, "Mine")] as never);
    expect(r.page?.id).toBe(51);
    expect(r.extras).toBe(1);
  });
  it("matches a renamed page by prefix", () => expect(findAppPage([page(7, "LoL Viewer (old)")] as never).page?.id).toBe(7));
  it("ignores a preset that is named like the app's page", () => {
    expect(findAppPage([page(1, "LoL Viewer preset", { isEditable: false, isDeletable: false })] as never)).toEqual({ page: null, extras: 0 });
  });
  it("is case sensitive and needs the prefix at the start", () => {
    expect(findAppPage([page(1, "lol viewer"), page(2, "My LoL Viewer")] as never).page).toBeNull();
  });
});

describe("planRunePage / pagesState", () => {
  it("replaces the app's page", () => {
    const pages = [preset, page(50, "Page A", { current: true }), page(51, "LoL Viewer")];
    expect(planRunePage(pages, { ownedPageCount: 2 }, want)).toEqual({ kind: "replace", deleteId: 51, body, extras: 0 });
    expect(pagesState(pages, { ownedPageCount: 2 })).toBe("has-app-page");
  });
  it("reuses the lowest id when two pages match, and leaves the rest", () => {
    const plan = planRunePage([page(60, "LoL Viewer"), page(51, "LoL Viewer (2)")], null, want);
    expect(plan).toMatchObject({ kind: "replace", deleteId: 51, extras: 1 });
  });
  it("is unchanged for the same content when it is the current page", () => {
    const same = page(51, "LoL Viewer", { current: true, primaryStyleId: 8000, subStyleId: 8400, selectedPerkIds: want.perkIds });
    expect(planRunePage([same], null, want)).toEqual({ kind: "unchanged", extras: 0 });
    expect(planRunePage([{ ...same, name: "LoL Viewer (old)" }], null, want)).toEqual({ kind: "unchanged", extras: 0 });
  });
  it("replaces the same content when it is not current, or in another order", () => {
    const same = page(51, "LoL Viewer", { primaryStyleId: 8000, subStyleId: 8400, selectedPerkIds: want.perkIds });
    expect(planRunePage([same], null, want).kind).toBe("replace");
    expect(planRunePage([{ ...same, current: true, selectedPerkIds: [...want.perkIds].reverse() }], null, want).kind).toBe("replace");
  });
  it("creates in a free slot", () => {
    const pages = [preset, page(50, "Page A")];
    expect(planRunePage(pages, { ownedPageCount: 3 }, want)).toEqual({ kind: "create", body, extras: 0 });
    expect(pagesState(pages, { ownedPageCount: 3 })).toBe("free-slot");
  });
  it("is full when every deletable page is used and none is the app's", () => {
    const pages = [preset, page(50, "Page A"), page(51, "Page B")];
    expect(planRunePage(pages, { ownedPageCount: 2 }, want)).toEqual({ kind: "full" });
    expect(pagesState(pages, { ownedPageCount: 2 })).toBe("full");
  });
  it("without an inventory it creates and lets the client decide; the state is unknown", () => {
    const pages = [page(50, "Page A")];
    expect(planRunePage(pages, null, want).kind).toBe("create");
    expect(pagesState(pages, null)).toBe("unknown");
    expect(pagesState(pages, { nope: 1 })).toBe("unknown");
  });
  it("a broken list is bad-pages / unknown", () => {
    for (const bad of [null, {}, "x", [page(1, "a"), { id: "x" }]]) {
      expect(planRunePage(bad, { ownedPageCount: 1 }, want)).toEqual({ kind: "bad-pages" });
      expect(pagesState(bad, { ownedPageCount: 1 })).toBe("unknown");
    }
  });
});

describe("arrangeSpells (design 9.6)", () => {
  it.each([
    [[4, 14], [12, 4], [14, 4]],
    [[4, 14], [4, 12], [4, 14]],
    [[4, 14], [14, 4], [14, 4]],
    [[4, 14], [7, 3], [4, 14]],
    [[4, 12], [14, 4], [12, 4]],
    [[4, 14], null, [4, 14]],
  ] as const)("page %j with %j gives %j", (p, cur, expected) => {
    expect(arrangeSpells([...p] as [number, number], cur ? ([...cur] as [number, number]) : null)).toEqual(expected);
  });
});

describe("mySelection", () => {
  const session = (me: Record<string, unknown>) => ({ localPlayerCellId: 2, myTeam: [{ cellId: 0, championId: 1 }, { cellId: 2, ...me }], theirTeam: [] });
  it("reads my champion (hover included) and spells", () => {
    expect(mySelection(session({ championId: 266, spell1Id: 12, spell2Id: 4 }))).toEqual({ championId: 266, spells: [12, 4] });
  });
  it("an unpicked champion is null; championPickIntent alone does not count", () => {
    expect(mySelection(session({ championId: 0, championPickIntent: 266, spell1Id: 12, spell2Id: 4 }))).toEqual({ championId: null, spells: [12, 4] });
  });
  it("missing spells", () => {
    expect(mySelection(session({ championId: 266 }))).toEqual({ championId: 266, spells: null });
    expect(mySelection(session({ championId: 266, spell1Id: 0, spell2Id: 4 }))?.spells).toBeNull();
  });
  it("a body that is not a session", () => {
    expect(mySelection(null)).toBeNull();
    expect(mySelection({ foo: 1 })).toBeNull();
    expect(mySelection("x")).toBeNull();
  });
  it("I am not in myTeam", () => expect(mySelection({ localPlayerCellId: 9, myTeam: [] })).toEqual({ championId: null, spells: null }));
});
