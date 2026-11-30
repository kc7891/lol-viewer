/** Counter picks: which table an enemy's rows are made from: the fresh one, or one saved earlier (M-047, design 12). Pure. */
import type { CounterTable } from "@lol-viewer/protocol";
import { COUNTER_MIN_GAMES } from "./rank.ts";

/** A table whose games over all lanes add up to less than this is "thin" (the first days of a patch). Real data mid-patch: Ekko Mid is about 136,000. */
export const COUNTER_THIN_GAMES = 20_000;
/** A thin table with nothing saved to replace it is used with this lower floor per row (instead of COUNTER_MIN_GAMES). */
export const COUNTER_THIN_MIN_GAMES = 30;
/** A saved row keeps only rows with at least this many games (keeps the stored value small). */
export const COUNTER_SAVE_MIN_GAMES = 30;
/** At most this many saved tables are kept, newest first. */
export const COUNTER_SAVED_MAX = 40;

/** A table as it was kept on this device. */
export type SavedCounterTable = { patch: string | null; savedAt: number; table: CounterTable };

export type CounterTableSource =
  /** The table just read, with enough games. */
  | "fresh"
  /** The fresh table is thin: the saved one is used. */
  | "saved-thin"
  /** Reading failed: the saved one is used. */
  | "saved-failed"
  /** The fresh table is thin and nothing is saved: it is used with a lower floor. */
  | "thin";

export type ChosenCounterTable = {
  table: CounterTable;
  source: CounterTableSource;
  /** The per-row floor for this enemy's table. */
  minGames: number;
  /** The patch of the table that was not used (the fresh thin one) when a saved table replaces it. */
  freshPatch: string | null;
};

export const counterTableGames = (t: CounterTable): number => {
  let games = 0;
  for (const rows of Object.values(t.rows)) for (const r of rows) games += r.n;
  return games;
};
export const isThinCounterTable = (t: CounterTable): boolean => counterTableGames(t) < COUNTER_THIN_GAMES;

/**
 * Which table to rank for one enemy. `fresh`: the table just read (null: not read, failed). `saved`: what is kept for that enemy.
 * Returns null when there is nothing at all (the caller shows loading / failed).
 */
export function chooseCounterTable(input: { fresh: CounterTable | null; saved: SavedCounterTable | null }): ChosenCounterTable | null {
  const { fresh, saved } = input;
  const usable = saved && !isThinCounterTable(saved.table) ? saved : null;
  if (fresh && !isThinCounterTable(fresh)) return { table: fresh, source: "fresh", minGames: COUNTER_MIN_GAMES, freshPatch: fresh.patch };
  if (fresh) {
    if (usable) return { table: usable.table, source: "saved-thin", minGames: COUNTER_MIN_GAMES, freshPatch: fresh.patch };
    return { table: fresh, source: "thin", minGames: COUNTER_THIN_MIN_GAMES, freshPatch: fresh.patch };
  }
  if (saved) return { table: saved.table, source: "saved-failed", minGames: COUNTER_MIN_GAMES, freshPatch: null };
  return null;
}

/** The table to keep: only the rows with enough games. */
export function trimCounterTable(t: CounterTable): CounterTable {
  const rows = {} as CounterTable["rows"];
  for (const lane of Object.keys(t.rows) as (keyof CounterTable["rows"])[]) rows[lane] = t.rows[lane].filter((r) => r.n >= COUNTER_SAVE_MIN_GAMES);
  return { ...t, rows };
}

/** The newest `max` saved tables (by savedAt; ties keep the later key), as a new map. */
export function pruneSavedTables<T extends { savedAt: number }>(saved: ReadonlyMap<string, T>, max: number = COUNTER_SAVED_MAX): Map<string, T> {
  const entries = [...saved.entries()].sort((a, b) => b[1].savedAt - a[1].savedAt);
  return new Map(entries.slice(0, max));
}
