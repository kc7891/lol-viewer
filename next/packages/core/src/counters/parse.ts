/**
 * Reading an enemy's counters out of its LoLalytics build page's own Qwik state (M-047, design counter-picks-design.md 11.1).
 * Pure. The text is what a hidden view received (an HTML document: `<script type="qwik/json">` -> `objs`). It is untrusted:
 * parsed with JSON.parse only, walked within fixed limits, every value checked.
 *
 * The state has one object with `enemy_h` (the column names: id, wr, d1, d2, pr, n) and `enemy` (per lane, rows in that column order).
 * `wr` is the PAGE champion's (the enemy's) win rate against champion `id` in that lane, so `id` wins `100 - wr` against the enemy.
 */
import type { CounterFailure, CounterPeriod, CounterRow, CounterTable, Lane } from "@lol-viewer/protocol";
import { COUNTER_ROWS_MAX, LANES } from "@lol-viewer/protocol";
import { getChampion } from "../champions.ts";
import { extractQwikJson, LOLALYTICS_LIMITS } from "../runes/lolalytics-state.ts";

export const COUNTER_LIMITS = { documentChars: LOLALYTICS_LIMITS.htmlChars, objs: LOLALYTICS_LIMITS.objs, members: LOLALYTICS_LIMITS.members, rowsPerLane: 400 } as const;

export type CounterExpect = { championId: number; lane: Lane; period?: CounterPeriod };
export type CounterReadReason = Extract<CounterFailure, "too-large" | "no-script" | "bad-json" | "bad-shape" | "header-mismatch">;
export type CounterRead = { ok: true; table: CounterTable } | { ok: false; reason: CounterReadReason };

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const REF_RE = /^[0-9a-z]{1,6}$/;
const HEADER_KEYS = ["counters", "lane", "cid"];
/** Columns the parser needs, found by name in `enemy_h` (the real page lists id, wr, d1, d2, pr, n; checked 2026-11-30). */
const NEEDED_COLUMNS = ["id", "wr", "n"] as const;
const COLUMNS_MAX = 16;

const bad = (reason: CounterReadReason): CounterRead => ({ ok: false, reason });

export function parseEnemyPage(text: string, expect: CounterExpect): CounterRead {
  if (text.length > COUNTER_LIMITS.documentChars) return bad("too-large");
  const json = extractQwikJson(text);
  if (json === null) return bad("no-script");
  if (json.length > COUNTER_LIMITS.documentChars) return bad("too-large");
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    return bad("bad-json");
  }
  const objs = isObj(data) ? data.objs : undefined;
  if (!Array.isArray(objs) || objs.length > COUNTER_LIMITS.objs) return bad("bad-shape");

  /** A reference into objs (base-36 string) -> the value; anything else -> undefined. Never follows a chain. */
  const deref = (v: unknown): unknown => {
    if (typeof v !== "string" || !REF_RE.test(v)) return undefined;
    const i = Number.parseInt(v, 36);
    return i >= 0 && i < objs.length ? objs[i] : undefined;
  };
  /** A number that is inline or behind a reference. */
  const num = (v: unknown): number | undefined => {
    const x = typeof v === "number" ? v : deref(v);
    return typeof x === "number" && Number.isFinite(x) ? x : undefined;
  };

  let members = 0;
  const headers: Obj[] = [];
  const tables: Obj[] = [];
  for (const o of objs) {
    if (Array.isArray(o)) members += o.length;
    else if (isObj(o)) members += Object.keys(o).length;
    if (members > COUNTER_LIMITS.members) return bad("too-large");
    if (!isObj(o)) continue;
    if (Object.hasOwn(o, "enemy") && Object.hasOwn(o, "enemy_h")) tables.push(o);
    else if (HEADER_KEYS.every((k) => Object.hasOwn(o, k))) headers.push(o);
  }
  if (headers.length !== 1 || tables.length !== 1) return bad("bad-shape");
  const header = headers[0]!;
  const state = tables[0]!;
  if (num(header.cid) !== expect.championId || deref(header.lane) !== expect.lane) return bad("header-mismatch");
  const patchRaw = Object.hasOwn(header, "patch") ? deref(header.patch) : null;
  const patch = typeof patchRaw === "string" && /^[0-9][0-9.]{0,15}$/.test(patchRaw) ? patchRaw : null;

  // The page's period must be the one asked for: "7" is the last 7 days, anything else (a patch number, or none) is this patch.
  if ((patch === "7") !== (expect.period === "7d")) return bad("header-mismatch");

  // The columns: names behind references (as the real page writes them, 2026-11-30), unique; id, wr and n must be among them.
  // Rows are read by these positions. An inline name cannot be told from a reference ("wr" is also a base-36 index), so it is
  // not accepted: a page that wrote names inline would fail as bad-shape, not be read with the wrong columns.
  const cols = deref(state.enemy_h);
  if (!Array.isArray(cols) || cols.length === 0 || cols.length > COLUMNS_MAX) return bad("bad-shape");
  const names = cols.map((c) => deref(c));
  if (names.some((c) => typeof c !== "string") || new Set(names).size !== names.length) return bad("bad-shape");
  const col = Object.fromEntries(NEEDED_COLUMNS.map((c) => [c, names.indexOf(c)])) as Record<(typeof NEEDED_COLUMNS)[number], number>;
  if (NEEDED_COLUMNS.some((c) => col[c] < 0)) return bad("bad-shape");

  const enemy = deref(state.enemy);
  if (!isObj(enemy)) return bad("bad-shape");
  const keys = Object.keys(enemy);
  if (keys.length !== LANES.length || !LANES.every((l) => Object.hasOwn(enemy, l))) return bad("bad-shape");

  const rows = {} as Record<Lane, CounterRow[]>;
  let rowArrays = 0;
  let misfits = 0;
  for (const lane of LANES) {
    const list = deref(enemy[lane]);
    if (!Array.isArray(list) || list.length > COUNTER_LIMITS.rowsPerLane) return bad("bad-shape");
    const out: CounterRow[] = [];
    const seen = new Set<number>();
    for (const ref of list) {
      const r = deref(ref);
      if (!Array.isArray(r)) continue;
      rowArrays++;
      if (r.length !== cols.length) {
        misfits++;
        continue;
      }
      const championId = num(r[col.id]);
      const wr = num(r[col.wr]);
      const n = num(r[col.n]);
      if (championId === undefined || !Number.isInteger(championId) || !getChampion(championId) || seen.has(championId)) continue;
      if (wr === undefined || wr < 0 || wr > 100) continue;
      if (n === undefined || !Number.isInteger(n) || n < 0) continue;
      seen.add(championId);
      out.push({ championId, vsWr: Math.round((100 - wr) * 100) / 100, n });
      if (out.length >= COUNTER_ROWS_MAX) break;
    }
    rows[lane] = out;
  }
  // A stray row of the wrong length is dropped; when none follows the column list, the layout changed.
  if (rowArrays > 0 && misfits === rowArrays) return bad("bad-shape");
  return { ok: true, table: { championId: expect.championId, lane: expect.lane, patch, rows } };
}
