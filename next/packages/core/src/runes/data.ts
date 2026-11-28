/**
 * Rune and summoner spell tables (M-044). Generated from Data Dragon by tools/champion-data
 * (`pnpm champion-data`); ../../data/runes.json and spells.json are never edited by hand.
 */
import { RuneDataSchema, SpellDataSchema } from "@lol-viewer/protocol";
import runesRaw from "../../data/runes.json" with { type: "json" };
import spellsRaw from "../../data/spells.json" with { type: "json" };

/** Validated once at load: a broken data file fails tests and app start loudly. */
export const RUNE_DATA = RuneDataSchema.parse(runesRaw);
export const SPELL_DATA = SpellDataSchema.parse(spellsRaw);

export const FLASH_ID = 4;

const slotById = new Map<number, { styleId: number; slot: number }>();
for (const style of RUNE_DATA.styles) style.slots.forEach((ids, slot) => ids.forEach((id) => slotById.set(id, { styleId: style.id, slot })));

/** The style and slot (0 = keystone, 1-3 = the rows below) of a perk; null for stat shards and unknown ids. */
export function perkSlot(id: number): { styleId: number; slot: number } | null {
  return slotById.get(id) ?? null;
}
/** The perks of one slot of a style (empty for an unknown style or slot). */
export function styleSlotPerks(styleId: number, slot: number): readonly number[] {
  return RUNE_DATA.styles.find((s) => s.id === styleId)?.slots[slot] ?? [];
}
export function perkName(id: number): string {
  return RUNE_DATA.names[String(id)] ?? `#${id}`;
}
export function styleName(id: number): string {
  return RUNE_DATA.styles.find((s) => s.id === id)?.name ?? `#${id}`;
}
export function spellName(id: number): string {
  return SPELL_DATA.spells[String(id)] ?? `#${id}`;
}
export function isSpellId(id: number): boolean {
  return String(id) in SPELL_DATA.spells;
}
/** Stat shards (5001-5099) belong to no style; the League Client checks the details. */
export function isStatShardId(id: number): boolean {
  return Number.isInteger(id) && id >= 5001 && id <= 5099;
}
