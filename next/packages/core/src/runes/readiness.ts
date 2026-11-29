/**
 * The Runes row's state (M-044): every reason the button is blocked (or worth a note), in a fixed order, with fixed wording.
 * Pure: the renderer feeds it the MatchState, the view's status and what main pushed (RunesStatus).
 */
import {
  IN_GAME_PHASES,
  RUNE_WRITE_PHASES,
  type ConnectionStatus,
  type RuneBuildTab,
  type RunePageReason,
  type RunesStatus,
} from "@lol-viewer/protocol";
import { getChampion } from "../champions.ts";
import { perkName, spellName, styleName } from "./data.ts";
import { parseLolalyticsBuildUrl } from "./url.ts";

export type RuneReasonCode =
  | "not-connected"
  | "in-game"
  | "phase-not-allowed"
  | "not-build-page"
  | "page-failed"
  | RunePageReason
  | "wrong-champion"
  | "pages-full"
  | "spells-skipped";

export type RuneReasonItem = {
  code: RuneReasonCode;
  kind: "block" | "note";
  label: string;
  text: string;
  /** Shown after the text: the code (with /part) for page and DOM reasons. */
  codeText: string | null;
};

/** `{phase}`, `{Page}` and `{Mine}` are filled in by runeReadiness. `code`: the code is shown after the text. */
export const RUNE_REASON_TEXT: Record<RuneReasonCode, { label: string; text: string; code: boolean }> = {
  "not-connected": { label: "No League Client", text: "Connect to the League Client first.", code: false },
  "in-game": {
    label: "In game",
    text: "Not available during a game. LoL Viewer never changes runes or summoner spells while a game is running.",
    code: false,
  },
  "phase-not-allowed": { label: "Not available now", text: "Not available in the current League Client state ({phase}).", code: false },
  "not-build-page": {
    label: "Not a build page",
    text: "Open a LoLalytics build page (lolalytics.com/lol/<champion>/build/) in this viewer to use its runes.",
    code: false,
  },
  "page-failed": { label: "Page didn't load", text: "The LoLalytics page didn't load. Reopen it (⟳) to try again.", code: false },
  "unknown-champion": {
    label: "Unknown champion",
    text: "This champion is not in LoL Viewer's data yet. Update LoL Viewer.",
    code: true,
  },
  "scan-failed": { label: "Page did not answer", text: "Couldn't read this LoLalytics page (it did not answer).", code: true },
  "tab-not-found": {
    label: "Build tabs not found",
    text: "Couldn't find the Highest Win / Most Common tabs on this LoLalytics page (the layout may have changed).",
    code: true,
  },
  "tab-ambiguous": {
    label: "Build tab unclear",
    text: "Couldn't tell whether Highest Win or Most Common is open (the layout may have changed).",
    code: true,
  },
  "summary-not-found": {
    label: "Rune summary not found",
    text: "Rune summary not found on this LoLalytics page (the layout may have changed).",
    code: true,
  },
  "summary-hidden": {
    label: "Rune summary hidden",
    text: "The rune summary on this page is hidden. Make the viewer wider or scroll to it.",
    code: true,
  },
  "runes-incomplete": {
    label: "Runes incomplete",
    text: "Couldn't read a full rune page (primary, secondary, stat shards) on this page (the layout may have changed).",
    code: true,
  },
  "spells-incomplete": {
    label: "Spells incomplete",
    text: "Couldn't read two summoner spells on this page (the layout may have changed).",
    code: true,
  },
  "validation-failed": {
    label: "Invalid rune page",
    text: "The runes on this page don't make a valid rune page (the layout or the rune data may have changed).",
    code: true,
  },
  "wrong-champion": {
    label: "Wrong champion",
    text: "This page is for {Page}, but your champion is {Mine}. Open {Mine}'s build page.",
    code: false,
  },
  "pages-full": {
    label: "Rune pages full",
    text: "Rune pages are full. Delete one page in the League Client — LoL Viewer will then create its own page and reuse it from then on.",
    code: false,
  },
  "spells-skipped": {
    label: "Spells skipped",
    text: "Outside champ select: summoner spells will be skipped (only the runes are set).",
    code: false,
  },
};

/** The order of the list (and of the table in the design). */
const ORDER = Object.keys(RUNE_REASON_TEXT) as RuneReasonCode[];

export type RuneReadinessInput = {
  connection: ConnectionStatus;
  phase: string;
  /** MatchState.self?.championId (hover included) */
  myChampionId: number | null;
  /** The view's URL and whether its last main-frame load failed (ViewStatus.status === "error"). "loading" is not an input (M-045). */
  view: { url: string; failed: boolean } | null;
  /** viewerUrl() when there is no ViewStatus yet. */
  fallbackUrl: string | null;
  runes: RunesStatus | null;
  viewId: string;
  applying: boolean;
};

export type RuneRowMode = "ready" | "reading" | "blocked";

export type RuneReadiness = {
  /** ready: the button applies; reading: no result for this URL yet (neutral, no warning); blocked: a reason stops it. */
  mode: RuneRowMode;
  /** Every current reason, blocks first in the order of RUNE_REASON_TEXT, then notes. */
  reasons: RuneReasonItem[];
  /** Any block, or applying. */
  disabled: boolean;
  /** warn: at least one block; info: notes only; null: nothing to say. */
  icon: "warn" | "info" | null;
  /** "Runes" | "Runes · Highest Win" | "Runes · Most Common" | "Runes…" */
  label: string;
  /** The text next to the button: the first block (label, and its code for page / DOM reasons) and "+N" for more; or the rune summary when ready. */
  detail: string;
  /** For the aria-label of the status icon: "2 problems: Wrong champion; Rune pages full". */
  summary: string;
  ready: { build: RuneBuildTab; keystoneId: number; subStyleId: number; spellIds: [number, number] } | null;
  diag: string | null;
};

const championName = (id: number): string => getChampion(id)?.name ?? `#${id}`;

export function runeReadiness(i: RuneReadinessInput): RuneReadiness {
  const found = new Map<RuneReasonCode, RuneReasonItem>();
  const add = (code: RuneReasonCode, kind: "block" | "note", vars: { part?: string; phase?: string; page?: string; mine?: string } = {}) => {
    if (found.has(code)) return;
    const t = RUNE_REASON_TEXT[code];
    found.set(code, {
      code,
      kind,
      label: t.label,
      text: t.text.replace("{phase}", vars.phase ?? "").replaceAll("{Page}", vars.page ?? "").replaceAll("{Mine}", vars.mine ?? ""),
      codeText: t.code ? (vars.part ? `${code}/${vars.part}` : code) : null,
    });
  };

  const connected = i.connection === "connected";
  const url = i.view?.url ?? i.fallbackUrl;
  const target = url ? parseLolalyticsBuildUrl(url) : null;

  if (!connected) add("not-connected", "block");
  if (connected) {
    if ((IN_GAME_PHASES as readonly string[]).includes(i.phase)) add("in-game", "block");
    else if (!(RUNE_WRITE_PHASES as readonly string[]).includes(i.phase)) add("phase-not-allowed", "block", { phase: i.phase || "unknown" });
    if (!target) add("not-build-page", "block");
    else if (target.championId === null) add("unknown-champion", "block");
    else if (i.phase === "ChampSelect" && i.myChampionId !== null && i.myChampionId !== target.championId) {
      add("wrong-champion", "block", { page: championName(target.championId), mine: championName(i.myChampionId) });
    }
  }

  let ready: RuneReadiness["ready"] = null;
  let diag: string | null = null;
  let reading = false;
  if (target && url) {
    const st = i.runes?.views[i.viewId];
    if (i.view?.failed) {
      if (target.championId !== null) add("page-failed", "block");
    } else if (!st || st.url !== url) {
      // No result for this URL yet: neutral "reading". A result for the same URL stays (no flicker while it is read again).
      reading = target.championId !== null;
    } else if (st.state === "unavailable") {
      add(st.reason, "block", st.part ? { part: st.part } : {});
      diag = st.diag;
    } else ready = { build: st.build, keystoneId: st.keystoneId, subStyleId: st.subStyleId, spellIds: st.spellIds };
  }
  if (connected && i.runes?.pages === "full") add("pages-full", "block");
  const hasBlock = [...found.values()].some((r) => r.kind === "block");
  if (!hasBlock && ready && i.phase !== "ChampSelect") add("spells-skipped", "note");

  const sorted = [...found.values()].sort((a, b) => ORDER.indexOf(a.code) - ORDER.indexOf(b.code));
  const blocks = sorted.filter((r) => r.kind === "block");
  const notes = sorted.filter((r) => r.kind === "note");
  const reasons = [...blocks, ...notes];

  let label = "Runes";
  if (i.applying) label = "Runes…";
  else if (blocks.length === 0 && ready) label = ready.build === "win" ? "Runes · Highest Win" : "Runes · Most Common";

  let detail = "";
  if (blocks.length > 0) {
    const first = blocks[0]!;
    detail = first.codeText ? `${first.label} · ${first.codeText}` : first.label;
    if (blocks.length > 1) detail += ` +${blocks.length - 1}`;
  } else if (reading) {
    detail = "Reading the page…";
  } else if (ready) {
    detail = `${perkName(ready.keystoneId)} + ${styleName(ready.subStyleId)} · ${spellName(ready.spellIds[0])} + ${spellName(ready.spellIds[1])}`;
  }

  let summary = "";
  if (blocks.length > 0) summary = `${blocks.length} ${blocks.length === 1 ? "problem" : "problems"}: ${blocks.map((b) => b.label).join("; ")}`;
  else if (notes.length > 0) summary = `Note: ${notes.map((n) => n.label).join("; ")}`;

  return {
    mode: blocks.length > 0 ? "blocked" : reading ? "reading" : "ready",
    reasons,
    disabled: blocks.length > 0 || reading || i.applying,
    icon: blocks.length > 0 ? "warn" : notes.length > 0 ? "info" : null,
    label,
    detail,
    summary,
    ready,
    diag,
  };
}
