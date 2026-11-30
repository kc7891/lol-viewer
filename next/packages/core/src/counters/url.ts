import { LaneSchema, type Lane } from "@lol-viewer/protocol";
import { parseLolalyticsBuildUrl } from "../runes/url.ts";

/**
 * The one URL shape the Counter picks feature opens (M-047, design 11.2): the enemy's own build page in the enemy's lane.
 * Fixed host, fixed path. Nothing else is ever built.
 */
export function enemyPageUrl(slug: string, lane: Lane): string {
  return `https://lolalytics.com/lol/${slug}/build/?lane=${lane}`;
}

export type EnemyPageTarget = { slug: string; championId: number; lane: Lane };

/**
 * An enemy page of this feature: https, lolalytics.com (or www.), `/lol/<champ>/build/` (not a `/vs/` page) with `lane` a valid
 * lane (other query parameters and the hash are ignored). null = anything else, or a slug not in the champion data.
 */
export function parseEnemyPageUrl(url: string): EnemyPageTarget | null {
  const b = parseLolalyticsBuildUrl(url);
  if (!b || b.championId === null) return null;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.pathname.includes("/vs/")) return null;
  const lane = LaneSchema.safeParse(u.searchParams.get("lane"));
  if (!lane.success) return null;
  return { slug: b.slug, championId: b.championId, lane: lane.data };
}

/** The canonical form of an enemy page URL (www. dropped, only lane kept); null unless parseEnemyPageUrl accepts it. */
export function normalizeEnemyPageUrl(url: string): string | null {
  const t = parseEnemyPageUrl(url);
  return t ? enemyPageUrl(t.slug, t.lane) : null;
}
