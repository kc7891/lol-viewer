import { describe, expect, it } from "vitest";
import type { CounterTable } from "@lol-viewer/protocol";
import { COUNTER_MIN_GAMES, rankCounterPicks } from "./rank.ts";
import { COUNTER_SAVED_MAX, COUNTER_THIN_GAMES, COUNTER_THIN_MIN_GAMES, chooseCounterTable, counterTableGames, isThinCounterTable, pruneSavedTables, trimCounterTable, type SavedCounterTable } from "./choose.ts";

const table = (games: number, patch = "16.24", championId = 103): CounterTable => ({
  championId,
  lane: "middle",
  patch,
  rows: { top: [{ championId: 266, vsWr: 55, n: games }], jungle: [], middle: [], bottom: [], support: [] },
});
const saved = (games: number, patch = "16.23", savedAt = 1): SavedCounterTable => ({ patch, savedAt, table: table(games, patch) });

describe("thin tables", () => {
  it("add the games of all lanes and compare with the exported constant", () => {
    expect(COUNTER_THIN_GAMES).toBe(20_000);
    const t = table(10_000);
    t.rows.middle = [{ championId: 1, vsWr: 50, n: 9_999 }];
    expect(counterTableGames(t)).toBe(19_999);
    expect(isThinCounterTable(t)).toBe(true);
    t.rows.middle = [{ championId: 1, vsWr: 50, n: 10_000 }];
    expect(isThinCounterTable(t)).toBe(false);
  });
});

describe("chooseCounterTable", () => {
  it("uses a fresh table with enough games, saved or not", () => {
    const fresh = table(30_000);
    for (const s of [null, saved(50_000)]) {
      expect(chooseCounterTable({ fresh, saved: s })).toEqual({ table: fresh, source: "fresh", minGames: COUNTER_MIN_GAMES, freshPatch: "16.24" });
    }
  });
  it("uses the saved table when the fresh one is thin", () => {
    const s = saved(50_000);
    const r = chooseCounterTable({ fresh: table(500), saved: s })!;
    expect(r).toMatchObject({ table: s.table, source: "saved-thin", minGames: COUNTER_MIN_GAMES, freshPatch: "16.24" });
  });
  it("uses the thin table with the lower floor when nothing usable is saved", () => {
    const fresh = table(500);
    for (const s of [null, saved(100)]) {
      expect(chooseCounterTable({ fresh, saved: s })).toEqual({ table: fresh, source: "thin", minGames: COUNTER_THIN_MIN_GAMES, freshPatch: "16.24" });
    }
    expect(COUNTER_THIN_MIN_GAMES).toBe(30);
  });
  it("uses the saved table when reading failed, and nothing without one", () => {
    const s = saved(50_000);
    expect(chooseCounterTable({ fresh: null, saved: s })).toMatchObject({ table: s.table, source: "saved-failed", freshPatch: null });
    expect(chooseCounterTable({ fresh: null, saved: null })).toBeNull();
  });
});

describe("saved tables", () => {
  it("keeps only the rows with at least 30 games", () => {
    const t = table(100);
    t.rows.top = [{ championId: 1, vsWr: 50, n: 29 }, { championId: 2, vsWr: 50, n: 30 }];
    expect(trimCounterTable(t).rows.top.map((r) => r.championId)).toEqual([2]);
  });
  it("prunes to the newest 40 entries", () => {
    const m = new Map<string, SavedCounterTable>();
    for (let i = 0; i < 45; i++) m.set(`${i}|middle`, saved(50_000, "16.23", i));
    const p = pruneSavedTables(m);
    expect(COUNTER_SAVED_MAX).toBe(40);
    expect(p.size).toBe(40);
    expect(p.has("44|middle")).toBe(true);
    expect(p.has("4|middle")).toBe(false);
    expect(p.has("5|middle")).toBe(true);
    expect(pruneSavedTables(m, 2).size).toBe(2);
  });
});

describe("rankCounterPicks with a lower floor for one enemy", () => {
  const t: CounterTable = { championId: 103, lane: "middle", patch: "16.24", rows: { top: [{ championId: 266, vsWr: 60, n: 50 }, { championId: 24, vsWr: 40, n: 50 }], jungle: [], middle: [], bottom: [], support: [] } };
  const input = { lane: "top" as const, tables: [t], laneOpponentId: null, favorites: [], enemyIds: [103], allyIds: [] };
  it("drops rows under the default floor", () => {
    expect(rankCounterPicks(input).top).toEqual([]);
  });
  it("offers them with the enemy's own floor", () => {
    expect(rankCounterPicks({ ...input, minGames: { 103: COUNTER_THIN_MIN_GAMES } }).top.map((c) => c.championId)).toEqual([266]);
  });
});
