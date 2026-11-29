/**
 * Reading the builds out of a LoLalytics build page's own data (M-045, design 17.5). Pure.
 * The page (an HTML document, or the q-data.json the site loads for in-site navigation) carries a Qwik state with BOTH
 * builds (Highest Win and Most Common): `objs` (HTML: `<script type="qwik/json">`) / `_objs` (q-data.json), an array whose
 * object and array members are strings holding base-36 indexes into it. Nothing here runs anything from the page: the text is
 * parsed with JSON.parse and walked only where needed, within fixed limits. The text comes from a third-party site, so it is
 * untrusted: every value is checked, and anything unexpected is "not found".
 */
import type { RuneBuildReason, RuneBuildTab, RunePageReason, RunePart, RunesPageStatus, RuneReadDetail } from "@lol-viewer/protocol";
import { isSpellId, isStatShardId, perkSlot } from "./data.ts";
import { parseLolalyticsBuildUrl } from "./url.ts";

export const LOLALYTICS_LIMITS = { htmlChars: 4_000_000, jsonChars: 3_000_000, objs: 100_000, members: 1_000_000, depth: 8 } as const;

export type PageBuild = {
  build: RuneBuildTab;
  primaryStyleId: number;
  subStyleId: number;
  /** [keystone, primary 1-3, secondary a, secondary b (slot order), shard 1-3] */
  perkIds: number[];
  /** As the page lists them. */
  spellIds: [number, number];
};

export type BuildRead = { ok: true; build: PageBuild } | { ok: false; reason: RuneBuildReason; part?: RunePart };
export type StateRead =
  | { ok: true; championId: number; lane: string | null; patch: string | null; win: BuildRead; pick: BuildRead; checked: "header" | "single"; stats: { objs: number; candidates: number } }
  | { ok: false; reason: "state-not-found"; detail: "no-script" | "too-large" | "bad-json" | "bad-shape" | "no-builds" | "ambiguous" }
  | { ok: false; reason: "url-mismatch"; detail: "champion" | "lane" };
/** What the monitor stores when the page's data could not be loaded at all. */
export type FetchFailure = { ok: false; reason: "fetch-failed"; detail: string };

/** The text of the first `<script type="qwik/json">` (attributes in any order), or null. indexOf only: no regex over the page. */
export function extractQwikJson(html: string): string | null {
  const t = html.indexOf('type="qwik/json"');
  if (t < 0) return null;
  const open = html.lastIndexOf("<script", t);
  if (open < 0) return null;
  const gt = html.indexOf(">", t);
  if (gt < 0) return null;
  const close = html.indexOf("</script>", gt + 1);
  if (close < 0) return null;
  return html.slice(gt + 1, close);
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const has = (o: Obj, k: string) => Object.hasOwn(o, k);
const REF_RE = /^[0-9a-z]{1,6}$/;

type Parsed = { objs: unknown[] };

function parseContainer(text: string, kind: "document" | "q-data"): Parsed | Extract<StateRead, { ok: false }> {
  let json: string;
  if (kind === "document") {
    if (text.length > LOLALYTICS_LIMITS.htmlChars) return { ok: false, reason: "state-not-found", detail: "too-large" };
    const x = extractQwikJson(text);
    if (x === null) return { ok: false, reason: "state-not-found", detail: "no-script" };
    json = x;
  } else json = text;
  if (json.length > LOLALYTICS_LIMITS.jsonChars) return { ok: false, reason: "state-not-found", detail: "too-large" };
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    return { ok: false, reason: "state-not-found", detail: "bad-json" };
  }
  const objs = isObj(data) ? data[kind === "document" ? "objs" : "_objs"] : undefined;
  if (!Array.isArray(objs) || objs.length > LOLALYTICS_LIMITS.objs) return { ok: false, reason: "state-not-found", detail: "bad-shape" };
  return { objs };
}

/** Pri / sec / mod / spells in the order the page gives them -> a checked PageBuild (slot order for primary and secondary). */
export function validateBuild(
  build: RuneBuildTab,
  v: { pri: number[]; sec: number[]; mod: number[]; spells: number[] },
): { ok: true; build: PageBuild } | { ok: false; reason: "validation-failed"; part: RunePart } {
  const bad = (part: RunePart) => ({ ok: false as const, reason: "validation-failed" as const, part });
  if (v.pri.length !== 4) return bad("primary");
  const slots = v.pri.map((id) => perkSlot(id));
  const style = slots[0];
  if (!style || style.slot !== 0 || slots.some((s) => !s || s.styleId !== style.styleId)) return bad("primary");
  const primary = [v.pri[0]!];
  for (let slot = 1; slot <= 3; slot++) {
    const i = slots.findIndex((s, k) => k > 0 && s!.slot === slot);
    if (i < 0 || slots.filter((s, k) => k > 0 && s!.slot === slot).length !== 1) return bad("primary");
    primary.push(v.pri[i]!);
  }
  if (v.sec.length !== 2) return bad("secondary");
  const a = perkSlot(v.sec[0]!);
  const b = perkSlot(v.sec[1]!);
  if (!a || !b || a.styleId !== b.styleId || a.styleId === style.styleId || a.slot < 1 || a.slot > 3 || b.slot < 1 || b.slot > 3 || a.slot === b.slot) {
    return bad("secondary");
  }
  const secondary = a.slot < b.slot ? [v.sec[0]!, v.sec[1]!] : [v.sec[1]!, v.sec[0]!];
  if (v.mod.length !== 3 || !v.mod.every(isStatShardId)) return bad("shards");
  if (v.spells.length !== 2) return bad("spells");
  const [s1, s2] = v.spells as [number, number];
  if (s1 === s2 || !isSpellId(s1) || !isSpellId(s2)) return bad("spells");
  return {
    ok: true,
    build: { build, primaryStyleId: style.styleId, subStyleId: a.styleId, perkIds: [...primary, ...secondary, ...v.mod], spellIds: [s1, s2] },
  };
}

/** One parser for both containers: an HTML page (qwik/json `objs`) or a q-data.json body (`_objs`). */
export function readLolalyticsState(text: string, kind: "document" | "q-data", pageUrl: string): StateRead {
  const parsed = parseContainer(text, kind);
  if ("ok" in parsed) return parsed;
  const { objs } = parsed;
  const deref = (v: unknown): unknown => {
    if (typeof v !== "string" || !REF_RE.test(v)) return undefined;
    const i = Number.parseInt(v, 36);
    return i >= 0 && i < objs.length ? objs[i] : undefined;
  };
  const refNumbers = (v: unknown, n: number): number[] | null => {
    const arr = deref(v);
    if (!Array.isArray(arr) || arr.length !== n) return null;
    const out: number[] = [];
    for (const el of arr) {
      const x = deref(el);
      if (typeof x !== "number" || !Number.isInteger(x)) return null;
      out.push(x);
    }
    return out;
  };
  const member = (o: unknown, key: string): unknown => (isObj(o) && has(o, key) ? deref(o[key]) : undefined);
  const isBuild = (b: unknown): boolean => {
    if (!isObj(b)) return false;
    const sums = member(b, "sums");
    const set = member(member(b, "runes"), "set");
    return isObj(sums) && has(sums, "ids") && isObj(set) && has(set, "pri") && has(set, "sec") && has(set, "mod");
  };

  // One pass over objs: candidates (objects with win and pick, one of them a build) and parents (objects whose `summary` is a candidate).
  let members = 0;
  const candidates: Obj[] = [];
  const summaries: Obj[] = [];
  for (const o of objs) {
    if (Array.isArray(o)) members += o.length;
    else if (isObj(o)) members += Object.keys(o).length;
    if (members > LOLALYTICS_LIMITS.members) return { ok: false, reason: "state-not-found", detail: "too-large" };
    if (!isObj(o)) continue;
    if (has(o, "win") && has(o, "pick") && (isBuild(deref(o.win)) || isBuild(deref(o.pick)))) candidates.push(o);
    if (has(o, "summary")) summaries.push(o);
  }
  if (candidates.length === 0) return { ok: false, reason: "state-not-found", detail: "no-builds" };

  const target = parseLolalyticsBuildUrl(pageUrl);
  const urlChampion = target?.championId ?? null;
  let urlLane: string | null = null;
  try {
    urlLane = new URL(pageUrl).searchParams.get("lane");
  } catch {
    /* none */
  }

  const readBuild = (o: Obj, which: RuneBuildTab): BuildRead => {
    const b = deref(o[which]);
    if (!isBuild(b)) return { ok: false, reason: "build-not-found" };
    const set = member(member(b, "runes"), "set") as Obj;
    const pri = refNumbers(set.pri, 4);
    const sec = refNumbers(set.sec, 2);
    const mod = refNumbers(set.mod, 3);
    const spells = refNumbers((member(b, "sums") as Obj).ids, 2);
    if (!pri || !sec || !mod || !spells) return { ok: false, reason: "build-not-found" };
    return validateBuild(which, { pri, sec, mod, spells });
  };
  const finish = (o: Obj, championId: number, header: Obj | null, checked: "header" | "single"): StateRead => {
    const lane = header ? deref(header.lane) : null;
    const patch = header ? deref(header.patch) : null;
    if (checked === "header" && urlLane && typeof lane === "string" && lane.toLowerCase() !== urlLane.toLowerCase()) {
      return { ok: false, reason: "url-mismatch", detail: "lane" };
    }
    return {
      ok: true,
      championId,
      lane: typeof lane === "string" ? lane : null,
      patch: typeof patch === "string" ? patch : null,
      win: readBuild(o, "win"),
      pick: readBuild(o, "pick"),
      checked,
      stats: { objs: objs.length, candidates: candidates.length },
    };
  };

  // Which candidates have a header (through a parent), and which of them are for this page's champion.
  const withHeader: { cand: Obj; header: Obj; cid: number }[] = [];
  for (const p of summaries) {
    const cand = deref(p.summary);
    if (!isObj(cand) || !candidates.includes(cand)) continue;
    const header = deref(p.header);
    if (!isObj(header)) continue;
    const cid = deref(header.cid);
    if (typeof cid === "number" && Number.isInteger(cid) && cid > 0) withHeader.push({ cand, header, cid });
  }
  if (withHeader.length > 0) {
    const mine = withHeader.filter((h) => h.cid === urlChampion);
    if (mine.length === 0) return { ok: false, reason: "url-mismatch", detail: "champion" };
    const distinct = [...new Set(mine.map((m) => m.cand))];
    const first = mine[0]!;
    const result = finish(first.cand, first.cid, first.header, "header");
    if (distinct.length > 1) {
      const other = finish(distinct[1]!, first.cid, first.header, "header");
      if (JSON.stringify(result) !== JSON.stringify(other)) return { ok: false, reason: "state-not-found", detail: "ambiguous" };
    }
    return result;
  }
  if (candidates.length > 1) return { ok: false, reason: "state-not-found", detail: "ambiguous" };
  if (urlChampion === null) return { ok: false, reason: "url-mismatch", detail: "champion" };
  return finish(candidates[0]!, urlChampion, null, "single");
}

const buildDiag = (b: BuildRead): string => (b.ok ? "ok" : b.part ? `${b.reason}/${b.part}` : b.reason);
const pathOf = (url: string): string => {
  try {
    return new URL(url).pathname;
  } catch {
    return "-";
  }
};

/**
 * The renderer's view of a read (counts and codes only; no names, ids or query). `url` is the normalized URL the data belongs to.
 * A page whose champion is not in the data is `unknown-champion` (decided by the caller from the URL; no data is read for it).
 */
export function pageStatusOf(read: StateRead | FetchFailure, url: string, source: "page" | "fetch"): RunesPageStatus {
  const head = `${pathOf(url)} source=${source}`;
  if (!read.ok) {
    const code = `${read.reason}/${read.detail}`;
    return { state: "unavailable", url, reason: read.reason as RunePageReason, detail: read.detail as RuneReadDetail, diag: `${head} ${code}`.slice(0, 600) };
  }
  const status = (b: BuildRead) =>
    b.ok
      ? ({ ok: true, keystoneId: b.build.perkIds[0]!, primaryStyleId: b.build.primaryStyleId, subStyleId: b.build.subStyleId, spellIds: b.build.spellIds } as const)
      : ({ ok: false, reason: b.reason, ...(b.part ? { part: b.part } : {}) } as const);
  return {
    state: "read",
    url,
    championId: read.championId,
    source,
    win: status(read.win),
    pick: status(read.pick),
    diag: `${head} objs=${read.stats.objs} candidates=${read.stats.candidates} checked=${read.checked} win=${buildDiag(read.win)} pick=${buildDiag(read.pick)}`.slice(0, 600),
  };
}

export function unknownChampionStatus(url: string): RunesPageStatus {
  return { state: "unavailable", url, reason: "unknown-champion", diag: `${pathOf(url)} unknown-champion` };
}
