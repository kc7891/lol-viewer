/**
 * Reading what LOLALYTICS_SCAN_SCRIPT returned (M-043). The result comes from a third-party page, so it is untrusted:
 * it is parsed with zod and checked structurally and against the generated rune data before anything is used.
 * Any failure gives a reason code and nothing is written.
 */
import { z } from "zod";
import type { RuneBuildTab, RunePageReason, RunePart, RunesPageStatus } from "@lol-viewer/protocol";
import { isSpellId, isStatShardId, perkSlot } from "./data.ts";
import { parseLolalyticsBuildUrl } from "./url.ts";

export type PageBuild = {
  build: RuneBuildTab;
  primaryStyleId: number;
  subStyleId: number;
  /** [keystone, primary 1-3, secondary a, secondary b, shard 1-3] */
  perkIds: number[];
  /** As the page lists them (left to right). */
  spellIds: [number, number];
};

const ScanCellSchema = z.strictObject({
  id: z.number().int().min(1).max(99_999),
  gray: z.boolean(),
  filterGray: z.boolean(),
  opacity: z.number().min(0).max(1),
});
const ScanRowsSchema = z.array(z.array(ScanCellSchema).max(8)).max(8);
const ScanBlockSchema = z.strictObject({
  via: z.enum(["marker", "after-tabs"]),
  build: z.enum(["win", "pick"]).nullable(),
  visible: z.boolean(),
  primary: ScanRowsSchema.nullable(),
  secondary: ScanRowsSchema.nullable(),
  shards: ScanRowsSchema.nullable(),
  spells: ScanRowsSchema.nullable(),
});
export const LolalyticsScanSchema = z.strictObject({
  v: z.literal(1),
  url: z.string().max(2048),
  markers: z.array(z.enum(["win", "pick"])).max(8),
  activeTabs: z.array(z.enum(["win", "pick"])).max(2),
  tabsFound: z.boolean(),
  blocks: z.array(ScanBlockSchema).max(4),
});
export type LolalyticsScan = z.infer<typeof LolalyticsScanSchema>;
type ScanCell = z.infer<typeof ScanCellSchema>;
type ScanBlock = z.infer<typeof ScanBlockSchema>;
type ScanRows = z.infer<typeof ScanRowsSchema>;

const selected = (c: ScanCell): boolean => !c.gray && !c.filterGray && c.opacity >= 0.9;
const pickedIn = (row: ScanCell[]): number[] => row.filter(selected).map((c) => c.id);

type Fail = { ok: false; reason: Exclude<RunePageReason, "unknown-champion">; part?: RunePart };
const fail = (reason: Fail["reason"], part?: RunePart): Fail => ({ ok: false, reason, ...(part ? { part } : {}) });

/** The block that holds the summary of the open tab (null when it is missing). */
function chosenBlock(scan: LolalyticsScan): ScanBlock | null {
  const via = scan.markers.length === 1 ? "marker" : "after-tabs";
  return scan.blocks.find((b) => b.via === via) ?? null;
}

/**
 * Validate a scan result against §8.3 of the design, top to bottom; the first check that fails is the reason.
 * A page that does not pass writes nothing (there is no partial write).
 */
export function readLolalyticsBuild(raw: unknown): { ok: true; build: PageBuild } | Fail {
  const parsed = LolalyticsScanSchema.safeParse(raw);
  if (!parsed.success) return fail("scan-failed");
  const scan = parsed.data;

  if (scan.markers.length === 0 && scan.activeTabs.length === 0) return fail("tab-not-found");
  if (
    scan.markers.length >= 2 ||
    scan.activeTabs.length === 2 ||
    (scan.markers.length === 1 && scan.activeTabs.length === 1 && scan.markers[0] !== scan.activeTabs[0])
  ) {
    return fail("tab-ambiguous");
  }
  const build: RuneBuildTab = scan.markers[0] ?? scan.activeTabs[0]!;

  const block = chosenBlock(scan);
  if (!block) return fail("summary-not-found");
  if (!block.visible) return fail("summary-hidden");

  // Shape of the runes: primary 4 rows (1 each), secondary 3 rows (2 in total, at most 1 a row), shards 3 rows (1 each).
  const columns: { part: Exclude<RunePart, "spells">; rows: ScanRows | null }[] = [
    { part: "primary", rows: block.primary },
    { part: "secondary", rows: block.secondary },
    { part: "shards", rows: block.shards },
  ];
  const expectedRows = { primary: 4, secondary: 3, shards: 3 } as const;
  for (const { part, rows } of columns) {
    if (!rows || rows.length !== expectedRows[part]) return fail("runes-incomplete", part);
    const counts = rows.map((r) => pickedIn(r).length);
    if (part === "secondary") {
      if (counts.some((n) => n > 1) || counts.reduce((a, b) => a + b, 0) !== 2) return fail("runes-incomplete", part);
    } else if (counts.some((n) => n !== 1)) return fail("runes-incomplete", part);
  }
  const spellPicks = (block.spells ?? []).flatMap(pickedIn);
  if (!block.spells || spellPicks.length !== 2) return fail("spells-incomplete");

  const primary = block.primary!.map((r) => pickedIn(r)[0]!);
  const secondary = block.secondary!.flatMap((r) => pickedIn(r));
  const shards = block.shards!.map((r) => pickedIn(r)[0]!);

  // Data: the primary column is one style, slots 0-3 in row order.
  const keystone = perkSlot(primary[0]!);
  if (!keystone || keystone.slot !== 0) return fail("validation-failed", "primary");
  const primaryStyleId = keystone.styleId;
  for (let i = 1; i < 4; i++) {
    const s = perkSlot(primary[i]!);
    if (!s || s.styleId !== primaryStyleId || s.slot !== i) return fail("validation-failed", "primary");
  }
  // The two secondary runes: one other style, different rows of slots 1-3, in row order.
  const a = perkSlot(secondary[0]!);
  const b = perkSlot(secondary[1]!);
  if (
    !a || !b || a.styleId !== b.styleId || a.styleId === primaryStyleId ||
    a.slot < 1 || a.slot > 3 || b.slot < 1 || b.slot > 3 || a.slot >= b.slot
  ) {
    return fail("validation-failed", "secondary");
  }
  if (!shards.every(isStatShardId)) return fail("validation-failed", "shards");
  const [s1, s2] = spellPicks as [number, number];
  if (s1 === s2 || !isSpellId(s1) || !isSpellId(s2)) return fail("validation-failed", "spells");

  return { ok: true, build: { build, primaryStyleId, subStyleId: a.styleId, perkIds: [...primary, ...secondary, ...shards], spellIds: [s1, s2] } };
}

/** What views.scanLolalytics returns. An error may carry the URL the view was showing (so the status can say which page failed). */
export type ScanResult = { url: string; raw: unknown } | { error: "no-view" | "timeout" | "script-error"; url?: string };

/** One line, counts only (no ids, no names, no query): what "Copy diagnostics" copies and what the log gets. At most 600 characters. */
export function scanDiagnostics(url: string, raw: unknown, reason?: string): string {
  let path = "-";
  try {
    path = new URL(url).pathname;
  } catch {
    /* keep "-" */
  }
  const head = reason ? `${path} ${reason}` : path;
  const parsed = LolalyticsScanSchema.safeParse(raw);
  if (!parsed.success) return `${head} scan=unreadable`.slice(0, 600);
  const s = parsed.data;
  const block = chosenBlock(s) ?? s.blocks[0] ?? null;
  const cols = (f: (rows: ScanRows) => string) =>
    [block?.primary, block?.secondary, block?.shards, block?.spells].map((rows) => (rows ? f(rows) : "-")).join("/");
  const rowsText = cols((rows) => rows.map((r) => r.length).join(",") || "0");
  const selectedText = cols((rows) => rows.map((r) => pickedIn(r).length).join(",") || "0");
  const list = (x: string[]) => (x.length ? x.join(",") : "-");
  return `${head} markers=${list(s.markers)} activeTabs=${list(s.activeTabs)} tabsFound=${s.tabsFound ? "yes" : "no"} blocks=${s.blocks.length} rows=${rowsText} selected=${selectedText}`.slice(0, 600);
}

/** What the monitor / apply learn from one scan of one view. null = the view shows no LoLalytics build page (any more). */
export function pageReadiness(viewUrl: string, scanResult: ScanResult): RunesPageStatus | null {
  if ("error" in scanResult) {
    const url = scanResult.url ?? viewUrl;
    if (scanResult.error === "no-view" || !parseLolalyticsBuildUrl(url)) return null;
    return { state: "unavailable", url, reason: "scan-failed", diag: scanDiagnostics(url, null, "scan-failed") };
  }
  const { url, raw } = scanResult;
  const target = parseLolalyticsBuildUrl(url);
  if (!target || raw === null) return null;
  if (target.championId === null) {
    return { state: "unavailable", url, reason: "unknown-champion", diag: scanDiagnostics(url, raw, "unknown-champion") };
  }
  const r = readLolalyticsBuild(raw);
  if (!r.ok) {
    const code = r.part ? `${r.reason}/${r.part}` : r.reason;
    return { state: "unavailable", url, reason: r.reason, ...(r.part ? { part: r.part } : {}), diag: scanDiagnostics(url, raw, code) };
  }
  const { build } = r;
  return {
    state: "ready",
    url,
    build: build.build,
    championId: target.championId,
    keystoneId: build.perkIds[0]!,
    primaryStyleId: build.primaryStyleId,
    subStyleId: build.subStyleId,
    spellIds: build.spellIds,
  };
}
