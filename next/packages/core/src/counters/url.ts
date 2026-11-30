import { LaneSchema, type Lane } from "@lol-viewer/protocol";
import { getChampionBySlug } from "../champions.ts";

const COUNTERS_PATH_RE = /^\/lol\/([a-z0-9]+)\/counters\/?$/;

/** The one URL shape the Counter picks feature opens (M-047): fixed host, fixed path, two lanes. Nothing else is ever built. */
export function counterPageUrl(slug: string, lane: Lane, vsLane: Lane): string {
  return `https://lolalytics.com/lol/${slug}/counters/?lane=${lane}&vslane=${vsLane}`;
}

export type CounterPageTarget = { slug: string; championId: number; lane: Lane; vsLane: Lane };

/**
 * A LoLalytics counters page of this feature: https, lolalytics.com (or www.), `/lol/<champ>/counters/`, with `lane` and `vslane`
 * both valid lanes (other query parameters and the hash are ignored). null = anything else, or a slug not in the champion data.
 */
export function parseCounterPageUrl(url: string): CounterPageTarget | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" || (u.hostname !== "lolalytics.com" && u.hostname !== "www.lolalytics.com")) return null;
  const m = COUNTERS_PATH_RE.exec(u.pathname.toLowerCase());
  if (!m) return null;
  const champion = getChampionBySlug(m[1]!);
  const lane = LaneSchema.safeParse(u.searchParams.get("lane"));
  const vsLane = LaneSchema.safeParse(u.searchParams.get("vslane"));
  if (!champion || !lane.success || !vsLane.success) return null;
  return { slug: champion.slug, championId: champion.id, lane: lane.data, vsLane: vsLane.data };
}

/** The canonical form of a counters page URL (www. dropped, only lane and vslane kept); null unless parseCounterPageUrl accepts it. */
export function normalizeCounterPageUrl(url: string): string | null {
  const t = parseCounterPageUrl(url);
  return t ? counterPageUrl(t.slug, t.lane, t.vsLane) : null;
}
