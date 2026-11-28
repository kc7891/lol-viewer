/**
 * Planning a rune apply (M-044): which of the user's rune pages is the app's page, what has to be written, and how to
 * arrange the summoner spells. Pure functions over what the League Client answered (untrusted JSON).
 */
import { z } from "zod";
import { RUNE_PAGE_NAME, RUNE_PAGE_NAME_PREFIX, type PerkPageBody, type RunesStatus } from "@lol-viewer/protocol";
import { FLASH_ID } from "./data.ts";

export const PerkPageSchema = z.looseObject({
  id: z.number().int(),
  name: z.string(),
  isEditable: z.boolean(),
  isDeletable: z.boolean(),
  current: z.boolean().default(false),
  primaryStyleId: z.number().optional(),
  subStyleId: z.number().optional(),
  selectedPerkIds: z.array(z.number()).optional(),
});
export type PerkPage = z.infer<typeof PerkPageSchema>;

const PerkPagesSchema = z.array(PerkPageSchema);

/** The app's page: name starts with RUNE_PAGE_NAME_PREFIX, editable and deletable; the lowest id when several. extras = the other matches. */
export function findAppPage(pages: PerkPage[]): { page: PerkPage | null; extras: number } {
  const mine = pages
    .filter((p) => p.name.startsWith(RUNE_PAGE_NAME_PREFIX) && p.isEditable && p.isDeletable)
    .sort((a, b) => a.id - b.id);
  return { page: mine[0] ?? null, extras: Math.max(0, mine.length - 1) };
}

const InventorySchema = z.looseObject({ ownedPageCount: z.number() });

/** Without the app's page: are all the pages that can be deleted already used up? null when the inventory is unreadable. */
function isFull(pages: PerkPage[], inventory: unknown | null): boolean | null {
  const inv = InventorySchema.safeParse(inventory);
  if (!inv.success) return null;
  return pages.filter((p) => p.isDeletable).length >= inv.data.ownedPageCount;
}

/** For the readiness row: has-app-page / free-slot / full; unknown when the pages (or, without an app page, the inventory) could not be read. */
export function pagesState(pages: unknown, inventory: unknown | null): RunesStatus["pages"] {
  const parsed = PerkPagesSchema.safeParse(pages);
  if (!parsed.success) return "unknown";
  if (findAppPage(parsed.data).page) return "has-app-page";
  const full = isFull(parsed.data, inventory);
  return full === null ? "unknown" : full ? "full" : "free-slot";
}

export type RunePlan =
  | { kind: "unchanged"; extras: number }
  | { kind: "create"; body: PerkPageBody; extras: number }
  | { kind: "replace"; deleteId: number; body: PerkPageBody; extras: number }
  | { kind: "full" }
  | { kind: "bad-pages" };

export function planRunePage(
  pages: unknown,
  inventory: unknown | null,
  want: { primaryStyleId: number; subStyleId: number; perkIds: number[] },
): RunePlan {
  const parsed = PerkPagesSchema.safeParse(pages);
  if (!parsed.success) return { kind: "bad-pages" };
  const body: PerkPageBody = {
    name: RUNE_PAGE_NAME,
    primaryStyleId: want.primaryStyleId,
    subStyleId: want.subStyleId,
    selectedPerkIds: want.perkIds,
    current: true,
  };
  const { page, extras } = findAppPage(parsed.data);
  if (page) {
    const same =
      page.current &&
      page.primaryStyleId === want.primaryStyleId &&
      page.subStyleId === want.subStyleId &&
      page.selectedPerkIds?.length === want.perkIds.length &&
      page.selectedPerkIds.every((id, i) => id === want.perkIds[i]);
    return same ? { kind: "unchanged", extras } : { kind: "replace", deleteId: page.id, body, extras };
  }
  // Unreadable inventory: let the League Client decide (a refusal comes back as lcu-rejected).
  if (isFull(parsed.data, inventory) === true) return { kind: "full" };
  return { kind: "create", body, extras: 0 };
}

const SelectionSessionSchema = z.looseObject({
  localPlayerCellId: z.number(),
  myTeam: z
    .array(z.looseObject({ cellId: z.number(), championId: z.number().optional(), spell1Id: z.unknown().optional(), spell2Id: z.unknown().optional() }))
    .default([]),
});

const positive = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;

/**
 * From GET /lol-champ-select/v1/session: my champion (championId > 0, hover included; the same rule as MatchState.self) and
 * my spells. null when the body is not a session. No names or PUUIDs are read.
 */
export function mySelection(session: unknown): { championId: number | null; spells: [number, number] | null } | null {
  const parsed = SelectionSessionSchema.safeParse(session);
  if (!parsed.success) return null;
  const me = parsed.data.myTeam.find((p) => p.cellId === parsed.data.localPlayerCellId);
  if (!me) return { championId: null, spells: null };
  return {
    championId: positive(me.championId) ? me.championId : null,
    spells: positive(me.spell1Id) && positive(me.spell2Id) ? [me.spell1Id, me.spell2Id] : null,
  };
}

/** Order the page's two spells for [D, F]: keep a spell the user already has in the same slot; Flash counts double. Tie: the page's order. */
export function arrangeSpells(page: [number, number], current: [number, number] | null): [number, number] {
  const x: [number, number] = [page[0], page[1]];
  const y: [number, number] = [page[1], page[0]];
  if (!current) return x;
  const score = (c: [number, number]) =>
    c.reduce((sum, id, i) => sum + (id === current[i] ? (id === FLASH_ID ? 2 : 1) : 0), 0);
  return score(y) > score(x) ? y : x;
}
