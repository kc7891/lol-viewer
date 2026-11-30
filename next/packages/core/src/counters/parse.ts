/**
 * Reading a LoLalytics counters table out of the page's own Qwik state (M-047, design counter-picks-design.md 2 and 4). Pure.
 * The text is what a hidden view received (an HTML document: `<script type="qwik/json">` -> `objs`; or the q-data.json body:
 * `_objs`). It is untrusted: parsed with JSON.parse only, walked within fixed limits, every value checked.
 */
import type { CounterFailure, CounterRow, CounterTable, Lane } from "@lol-viewer/protocol";
import { COUNTER_ROWS_MAX } from "@lol-viewer/protocol";
import { getChampion } from "../champions.ts";
import { extractQwikJson } from "../runes/lolalytics-state.ts";

export const COUNTER_LIMITS = { documentChars: 4_000_000, qDataChars: 1_000_000, documentObjs: 100_000, qDataObjs: 50_000, members: 1_000_000 } as const;

export type CounterExpect = { championId: number; lane: Lane; vsLane: Lane };
export type CounterReadReason = Extract<CounterFailure, "too-large" | "no-script" | "bad-json" | "bad-shape" | "header-mismatch">;
export type CounterRead = { ok: true; table: CounterTable } | { ok: false; reason: CounterReadReason };

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const REF_RE = /^[0-9a-z]{1,6}$/;
const ROW_KEYS = ["cid", "vsWr", "n", "d1", "d2", "allWr", "defaultLane"];
const HEADER_KEYS = ["counters", "lane", "vsLane", "cid"];

const isRow = (o: Obj): boolean => {
  const keys = Object.keys(o);
  return keys.length === ROW_KEYS.length && ROW_KEYS.every((k) => Object.hasOwn(o, k));
};
const isHeader = (o: Obj): boolean => HEADER_KEYS.every((k) => Object.hasOwn(o, k));

export function parseCounterPage(text: string, kind: "document" | "q-data", expect: CounterExpect): CounterRead {
  let json: string;
  if (kind === "document") {
    if (text.length > COUNTER_LIMITS.documentChars) return { ok: false, reason: "too-large" };
    const x = extractQwikJson(text);
    if (x === null) return { ok: false, reason: "no-script" };
    json = x;
  } else json = text;
  if (json.length > (kind === "document" ? COUNTER_LIMITS.documentChars : COUNTER_LIMITS.qDataChars)) return { ok: false, reason: "too-large" };
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    return { ok: false, reason: "bad-json" };
  }
  const objs = isObj(data) ? data[kind === "document" ? "objs" : "_objs"] : undefined;
  if (!Array.isArray(objs) || objs.length > (kind === "document" ? COUNTER_LIMITS.documentObjs : COUNTER_LIMITS.qDataObjs)) return { ok: false, reason: "bad-shape" };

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
  const rowObjs: Obj[] = [];
  for (const o of objs) {
    if (Array.isArray(o)) members += o.length;
    else if (isObj(o)) members += Object.keys(o).length;
    if (members > COUNTER_LIMITS.members) return { ok: false, reason: "too-large" };
    if (!isObj(o)) continue;
    if (isRow(o)) rowObjs.push(o);
    else if (isHeader(o)) headers.push(o);
  }
  if (headers.length !== 1) return { ok: false, reason: "bad-shape" };
  const header = headers[0]!;
  const cid = num(header.cid);
  const lane = deref(header.lane);
  const vsLane = deref(header.vsLane);
  if (cid !== expect.championId || lane !== expect.lane || vsLane !== expect.vsLane) return { ok: false, reason: "header-mismatch" };
  const patchRaw = Object.hasOwn(header, "patch") ? deref(header.patch) : null;
  const patch = typeof patchRaw === "string" && /^[0-9][0-9.]{0,15}$/.test(patchRaw) ? patchRaw : null;

  const rows: CounterRow[] = [];
  const seen = new Set<number>();
  for (const o of rowObjs) {
    const championId = num(o.cid);
    const vsWr = num(o.vsWr);
    const n = num(o.n);
    const allWr = num(o.allWr);
    if (championId === undefined || !Number.isInteger(championId) || !getChampion(championId) || seen.has(championId)) continue;
    if (vsWr === undefined || vsWr < 0 || vsWr > 100 || allWr === undefined || allWr < 0 || allWr > 100) continue;
    if (n === undefined || !Number.isInteger(n) || n < 0) continue;
    seen.add(championId);
    rows.push({ championId, vsWr, n, allWr });
    if (rows.length >= COUNTER_ROWS_MAX) break;
  }
  return { ok: true, table: { championId: expect.championId, lane: expect.lane, vsLane: expect.vsLane, patch, rows } };
}
