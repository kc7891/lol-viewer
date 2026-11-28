/**
 * Champion table: numeric LCU id -> names, URL slug, icon, spell cooldowns.
 *
 * Generated from Data Dragon by tools/champion-data (`pnpm champion-data`) and
 * refreshed weekly by .github/workflows/next-champion-data.yml. Never edit
 * ../data/champions.json by hand.
 */
import { ChampionDataSchema, type ChampionEntry } from "@lol-viewer/protocol";
import raw from "../data/champions.json" with { type: "json" };

export type Champion = ChampionEntry;

/** Validated once at load: a broken data file fails tests and app start loudly. */
export const CHAMPION_DATA = ChampionDataSchema.parse(raw);
export const CHAMPIONS: readonly Champion[] = CHAMPION_DATA.champions;

const byId = new Map(CHAMPIONS.map((c) => [c.id, c]));

export function getChampion(id: number | null | undefined): Champion | undefined {
  return id == null ? undefined : byId.get(id);
}

const byDdragonId = new Map(CHAMPIONS.map((c) => [c.ddragonId, c]));
const byDdragonIdLower = new Map(CHAMPIONS.map((c) => [c.ddragonId.toLowerCase(), c]));

/** Data Dragon id ("MonkeyKing"); falls back to a case-insensitive match. */
export function getChampionByDdragonId(id: string): Champion | undefined {
  return byDdragonId.get(id) ?? byDdragonIdLower.get(id.toLowerCase());
}

export function championIconUrl(c: Champion): string {
  return `https://ddragon.leagueoflegends.com/cdn/${CHAMPION_DATA.patch}/img/champion/${c.ddragonId}.png`;
}

const bySlug = new Map(CHAMPIONS.map((c) => [c.slug, c]));

/** URL name used by lolalytics / u.gg ("wukong"); undefined for a slug that is not in the data. */
export function getChampionBySlug(slug: string): Champion | undefined {
  return bySlug.get(slug);
}
