import { LaneSchema, type CounterPeriod, type Lane } from "@lol-viewer/protocol";
import { parseLolalyticsBuildUrl } from "../runes/url.ts";

/**
 * The URL shapes the Counter picks feature opens (M-048, design 11.2 and 12.2): the enemy's own build page in the enemy's lane,
 * with `&patch=7` added only for the last 7 days. Fixed host, fixed path. Nothing else is ever built.
 */
export function enemyPageUrl(slug: string, lane: Lane, period: CounterPeriod = "patch"): string {
  return `https://lolalytics.com/lol/${slug}/build/?lane=${lane}${period === "7d" ? "&patch=7" : ""}`;
}

export type EnemyPageTarget = { slug: string; championId: number; lane: Lane; period: CounterPeriod };

/**
 * An enemy page of this feature: https, lolalytics.com (or www.), `/lol/<champ>/build/` (not a `/vs/` page) with `lane` a valid
 * lane and `patch` absent or exactly `7` (any other `patch` is refused; other query parameters and the hash are ignored).
 * null = anything else, or a slug not in the champion data.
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
  const patches = u.searchParams.getAll("patch");
  if (patches.length > 1 || (patches.length === 1 && patches[0] !== "7")) return null;
  return { slug: b.slug, championId: b.championId, lane: lane.data, period: patches.length === 1 ? "7d" : "patch" };
}

/** The canonical form of an enemy page URL (www. dropped, only lane and `patch=7` kept); null unless parseEnemyPageUrl accepts it. */
export function normalizeEnemyPageUrl(url: string): string | null {
  const t = parseEnemyPageUrl(url);
  return t ? enemyPageUrl(t.slug, t.lane, t.period) : null;
}
