/**
 * The Runes row's state (M-044, revised by M-045 design 17.9): every reason a button is blocked (or worth a note), in a fixed
 * order with fixed wording, and the two buttons (Highest Win / Most Common). Pure: the renderer feeds it the MatchState, the
 * view's status and what main pushed (RunesStatus). Page loading is not an input: the page's data is read when the URL changes.
 */
import {
  IN_GAME_PHASES,
  RUNE_WRITE_PHASES,
  type ConnectionStatus,
  type RuneBuildStatus,
  type RuneBuildTab,
  type RunesStatus,
} from "@lol-viewer/protocol";
import { getChampion } from "../champions.ts";
import { perkName, spellName, styleName } from "./data.ts";
import { normalizeLolalyticsUrl, parseLolalyticsBuildUrl } from "./url.ts";

export type RuneReasonCode =
  | "not-connected"
  | "in-game"
  | "phase-not-allowed"
  | "not-build-page"
  | "page-failed"
  | "unknown-champion"
  | "fetch-failed"
  | "state-not-found"
  | "url-mismatch"
  | "build-not-found"
  | "validation-failed"
  | "wrong-champion"
  | "pages-full"
  | "spells-skipped";

export type RuneReasonItem = {
  code: RuneReasonCode;
  kind: "block" | "note";
  /** Set for the reasons of one build (build-not-found, validation-failed). */
  build?: RuneBuildTab;
  label: string;
  text: string;
  /** Shown after the text: the code (with /detail) for page and data reasons. */
  codeText: string | null;
};

/** `{phase}`, `{Page}`, `{Mine}`, `{why}`, `{what}` and `{Build}` are filled in by runeReadiness. */
export const RUNE_REASON_TEXT: Record<RuneReasonCode, { label: string; text: string }> = {
  "not-connected": { label: "No League Client", text: "Connect to the League Client first." },
  "in-game": {
    label: "In game",
    text: "Not available during a game. LoL Viewer never changes runes or summoner spells while a game is running.",
  },
  "phase-not-allowed": { label: "Not available now", text: "Not available in the current League Client state ({phase})." },
  "not-build-page": {
    label: "Not a build page",
    text: "Open a LoLalytics build page (lolalytics.com/lol/<champion>/build/) in this viewer to use its runes.",
  },
  "page-failed": { label: "Page didn't load", text: "The LoLalytics page didn't load. Press Reload to try again." },
  "unknown-champion": { label: "Unknown champion", text: "This champion is not in LoL Viewer's data yet. Update LoL Viewer." },
  "fetch-failed": { label: "Page data not loaded", text: "Couldn't load this LoLalytics page's data ({why}). Press Reload to try again." },
  "state-not-found": {
    label: "Build data not found",
    text: "Couldn't find the build data in this LoLalytics page (the site may have changed). Update LoL Viewer.",
  },
  "url-mismatch": { label: "Data for another page", text: "The page's data is for a different {what} than its address. Press Reload." },
  "build-not-found": { label: "{Build}: not found", text: "The {Build} build is not in this page's data (the site may have changed)." },
  "validation-failed": {
    label: "{Build}: invalid rune page",
    text: "The {Build} runes on this page don't make a valid rune page (the site or the rune data may have changed).",
  },
  "wrong-champion": {
    label: "Wrong champion",
    text: "This page is for {Page}, but your champion is {Mine}. Open {Mine}'s build page.",
  },
  "pages-full": {
    label: "Rune pages full",
    text: "Rune pages are full. Delete one page in the League Client — LoL Viewer will then create its own page and reuse it from then on.",
  },
  "spells-skipped": {
    label: "Spells skipped",
    text: "Outside champ select: summoner spells will be skipped (only the runes are set).",
  },
};

/** The order of the list (and of the table in the design). */
const ORDER = Object.keys(RUNE_REASON_TEXT) as RuneReasonCode[];
/** Reasons that mean the page's data is not usable at all: Reload may help. */
const RELOAD_REASONS: readonly RuneReasonCode[] = ["page-failed", "fetch-failed", "state-not-found", "url-mismatch"];
export const BUILD_LABEL: Record<RuneBuildTab, "Highest Win" | "Most Common"> = { win: "Highest Win", pick: "Most Common" };

export type RuneReadinessInput = {
  connection: ConnectionStatus;
  phase: string;
  /** MatchState.self?.championId (hover included) */
  myChampionId: number | null;
  /** The view's URL and whether its last main-frame load failed (ViewStatus.status === "error"). "loading" is not an input. */
  view: { url: string; failed: boolean } | null;
  /** viewerUrl() when there is no ViewStatus yet. */
  fallbackUrl: string | null;
  runes: RunesStatus | null;
  viewId: string;
  applying: RuneBuildTab | null;
  reloading: boolean;
  /** The button under the pointer / focus (the detail text then describes that build). */
  hover?: RuneBuildTab | null;
};

export type RuneBuildSummary = { keystoneId: number; subStyleId: number; spellIds: [number, number] };
export type RuneButton = {
  build: RuneBuildTab;
  label: "Highest Win" | "Most Common";
  /** What the button shows: the label, or "Applying…". */
  text: string;
  ariaLabel: string;
  disabled: boolean;
  ready: RuneBuildSummary | null;
  /** "Conqueror + Resolve · Flash + Ignite", or this build's reason label. For the title and the detail text. */
  line: string;
};
export type RuneReadiness = {
  /** Shared blocks, then the builds' blocks, in the order of RUNE_REASON_TEXT, then notes. */
  reasons: RuneReasonItem[];
  /** Always Highest Win, Most Common. */
  buttons: [RuneButton, RuneButton];
  mode: "ready" | "partial" | "reading" | "reload" | "blocked";
  showReload: boolean;
  reloadDisabled: boolean;
  /** warn: at least one block; info: notes only; null: nothing to say. */
  icon: "warn" | "info" | null;
  /** The text next to the buttons. */
  detail: string;
  /** For the aria-label of the status icon: "2 problems: Wrong champion; Rune pages full". */
  summary: string;
  diag: string | null;
};

const championName = (id: number): string => getChampion(id)?.name ?? `#${id}`;
const whyOf = (detail: string | undefined): string => {
  if (detail?.startsWith("http-")) return `HTTP ${detail.slice(5)}`;
  if (detail === "too-large") return "too large";
  if (detail === "not-html") return "not a web page";
  return "no answer";
};
const summaryLine = (b: Extract<RuneBuildStatus, { ok: true }>): string =>
  `${perkName(b.keystoneId)} + ${styleName(b.subStyleId)} · ${spellName(b.spellIds[0])} + ${spellName(b.spellIds[1])}`;

export function runeReadiness(i: RuneReadinessInput): RuneReadiness {
  const found = new Map<string, RuneReasonItem>();
  const add = (
    code: RuneReasonCode,
    kind: "block" | "note",
    vars: { phase?: string; page?: string; mine?: string; detail?: string; build?: RuneBuildTab; part?: string } = {},
  ) => {
    const key = `${code}/${vars.build ?? ""}`;
    if (found.has(key)) return;
    const t = RUNE_REASON_TEXT[code];
    const build = vars.build ? BUILD_LABEL[vars.build] : "";
    const fill = (s: string) =>
      s
        .replace("{phase}", vars.phase ?? "")
        .replaceAll("{Page}", vars.page ?? "")
        .replaceAll("{Mine}", vars.mine ?? "")
        .replaceAll("{Build}", build)
        .replace("{why}", whyOf(vars.detail))
        .replace("{what}", vars.detail === "lane" ? "lane" : vars.detail === "champion" ? "champion" : "page");
    let codeText: string | null = null;
    if (code === "unknown-champion") codeText = code;
    else if (code === "fetch-failed" || code === "state-not-found" || code === "url-mismatch") codeText = vars.detail ? `${code}/${vars.detail}` : code;
    else if (code === "build-not-found") codeText = `${code}/${vars.build}`;
    else if (code === "validation-failed") codeText = `${code}/${vars.build}${vars.part ? `/${vars.part}` : ""}`;
    found.set(key, { code, kind, ...(vars.build ? { build: vars.build } : {}), label: fill(t.label), text: fill(t.text), codeText });
  };

  const connected = i.connection === "connected";
  const url = i.view?.url ?? i.fallbackUrl;
  const key = url ? normalizeLolalyticsUrl(url) : null;
  const target = key ? parseLolalyticsBuildUrl(key) : null;

  if (!connected) add("not-connected", "block");
  if (connected) {
    if ((IN_GAME_PHASES as readonly string[]).includes(i.phase)) add("in-game", "block");
    else if (!(RUNE_WRITE_PHASES as readonly string[]).includes(i.phase)) add("phase-not-allowed", "block", { phase: i.phase || "unknown" });
    if (!target) add("not-build-page", "block");
    else if (i.phase === "ChampSelect" && target.championId !== null && i.myChampionId !== null && i.myChampionId !== target.championId) {
      add("wrong-champion", "block", { page: championName(target.championId), mine: championName(i.myChampionId) });
    }
  }

  let reading = false;
  let diag: string | null = null;
  const builds: Record<RuneBuildTab, RuneBuildStatus | null> = { win: null, pick: null };
  if (target && key) {
    if (target.championId === null) add("unknown-champion", "block");
    else if (i.view?.failed) add("page-failed", "block");
    else {
      const st = i.runes?.views[i.viewId];
      if (!st || st.url !== key) reading = true; // no data for this URL yet: neutral. Data for the same URL stays (no flicker).
      else if (st.state === "unavailable") {
        add(st.reason, "block", st.detail ? { detail: st.detail } : {});
        diag = st.diag;
      } else {
        for (const b of ["win", "pick"] as const) {
          const s = st[b];
          builds[b] = s;
          if (!s.ok) add(s.reason, "block", { build: b, ...(s.part ? { part: s.part } : {}) });
        }
        if (!st.win.ok || !st.pick.ok) diag = st.diag; // diagnostics only when there is a problem to report
      }
    }
  }
  if (connected && i.runes?.pages === "full") add("pages-full", "block");
  const anyOk = builds.win?.ok === true || builds.pick?.ok === true;
  const hasBlock = [...found.values()].some((r) => r.kind === "block");
  if (!hasBlock && anyOk && i.phase !== "ChampSelect") add("spells-skipped", "note");

  const order = (r: RuneReasonItem) => ORDER.indexOf(r.code) * 3 + (r.build === "pick" ? 1 : 0);
  const sorted = [...found.values()].sort((a, b) => order(a) - order(b));
  const blocks = sorted.filter((r) => r.kind === "block");
  const notes = sorted.filter((r) => r.kind === "note");
  const reasons = [...blocks, ...notes];
  const shared = blocks.filter((r) => r.build === undefined);
  const buildBlocks = blocks.filter((r) => r.build !== undefined);

  const mk = (build: RuneBuildTab): RuneButton => {
    const s = builds[build];
    const label = BUILD_LABEL[build];
    const reason = buildBlocks.find((r) => r.build === build);
    const ready = s?.ok ? { keystoneId: s.keystoneId, subStyleId: s.subStyleId, spellIds: s.spellIds } : null;
    const busy = i.applying !== null;
    return {
      build,
      label,
      text: i.applying === build ? "Applying…" : label,
      ariaLabel: i.applying === build ? "Applying runes" : `Apply runes: ${label}`,
      disabled: shared.length > 0 || reading || busy || !s?.ok,
      ready,
      line: s?.ok ? summaryLine(s) : (reason?.label ?? (reading ? "Reading the page…" : (shared[0]?.label ?? label))),
    };
  };
  const buttons: [RuneButton, RuneButton] = [mk("win"), mk("pick")];

  const bothBad = builds.win !== null && builds.pick !== null && !builds.win.ok && !builds.pick.ok;
  const showReload = shared.some((r) => RELOAD_REASONS.includes(r.code)) || bothBad;
  let mode: RuneReadiness["mode"];
  if (shared.length > 0) mode = showReload ? "reload" : "blocked";
  else if (reading) mode = "reading";
  else if (buildBlocks.length === 0) mode = "ready";
  else mode = bothBad ? "reload" : "partial";

  let detail = "";
  if (shared.length > 0) {
    const first = blocks[0]!;
    detail = first.codeText ? `${first.label} · ${first.codeText}` : first.label;
    if (blocks.length > 1) detail += ` +${blocks.length - 1}`;
  } else if (reading) detail = "Reading the page…";
  else if (buildBlocks.length > 0) {
    const first = buildBlocks[0]!;
    detail = bothBad && first.codeText ? `${first.label} · ${first.codeText}` : first.label;
    if (bothBad) detail += ` +${buildBlocks.length - 1}`;
  } else {
    // The summary of the pointed-at build (Highest Win by default), named so it is clear which build it describes.
    const b = buttons.find((x) => x.build === (i.hover ?? "win"))!;
    detail = `${b.label}: ${b.line}`;
  }

  let summary = "";
  if (blocks.length > 0) summary = `${blocks.length} ${blocks.length === 1 ? "problem" : "problems"}: ${blocks.map((b) => b.label).join("; ")}`;
  else if (notes.length > 0) summary = `Note: ${notes.map((n) => n.label).join("; ")}`;

  return {
    reasons,
    buttons,
    mode,
    showReload,
    reloadDisabled: i.reloading || i.applying !== null,
    icon: blocks.length > 0 ? "warn" : notes.length > 0 ? "info" : null,
    detail,
    summary,
    diag,
  };
}
