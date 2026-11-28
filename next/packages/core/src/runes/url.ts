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
