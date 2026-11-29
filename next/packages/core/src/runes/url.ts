import { getChampionBySlug } from "../champions.ts";

const BUILD_PATH_RE = /^\/lol\/([a-z0-9]+)\/build\/?$/;
const VS_BUILD_PATH_RE = /^\/lol\/([a-z0-9]+)\/vs\/[a-z0-9]+\/build\/?$/;

/**
 * A LoLalytics build page: https, lolalytics.com (or www.), `/lol/<champ>/build/` or `/lol/<champ>/vs/<champ2>/build/`
 * (query and hash are ignored). null = not a build page; `championId: null` = a slug that is not in the champion data.
 */
export function parseLolalyticsBuildUrl(url: string): { slug: string; championId: number | null } | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" || (u.hostname !== "lolalytics.com" && u.hostname !== "www.lolalytics.com")) return null;
  const m = BUILD_PATH_RE.exec(u.pathname) ?? VS_BUILD_PATH_RE.exec(u.pathname);
  if (!m) return null;
  const slug = m[1]!;
  return { slug, championId: getChampionBySlug(slug)?.id ?? null };
}

export function isLolalyticsBuildUrl(url: string): boolean {
  return parseLolalyticsBuildUrl(url) !== null;
}

const DROPPED_PARAMS = new Set(["qaction", "qfunc", "qdata"]);

/**
 * The cache key of a LoLalytics build page (M-045): https, lolalytics.com (www. dropped), a build path with a trailing slash,
 * the query kept (the data depends on it) in key order, without utm_*, Qwik's internal params and the hash. null unless
 * parseLolalyticsBuildUrl accepts the URL.
 */
export function normalizeLolalyticsUrl(url: string): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  u.pathname = u.pathname.toLowerCase(); // slugs are lower case
  if (!parseLolalyticsBuildUrl(u.toString())) return null;
  const params = [...u.searchParams.entries()].filter(([k]) => !k.startsWith("utm_") && !DROPPED_PARAMS.has(k));
  params.sort(([a, av], [b, bv]) => (a < b ? -1 : a > b ? 1 : av < bv ? -1 : av > bv ? 1 : 0));
  const path = u.pathname.endsWith("/") ? u.pathname : `${u.pathname}/`;
  const qs = new URLSearchParams(params).toString();
  return `https://lolalytics.com${path}${qs ? `?${qs}` : ""}`;
}

/** "https://lolalytics.com/lol/darius/build/q-data.json?lane=top" -> the page URL "https://lolalytics.com/lol/darius/build/?lane=top" (null otherwise). */
export function pageUrlOfQData(url: string): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (!u.pathname.endsWith("/q-data.json")) return null;
  u.pathname = u.pathname.slice(0, -"q-data.json".length);
  u.hash = "";
  return normalizeLolalyticsUrl(u.toString());
}
