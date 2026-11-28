/**
 * Pressing Runes (M-043): read everything again (this is the source of truth, not the readiness row), then write.
 * Every write goes through deps.write, which packages/lcu gates (fresh phase GET, Live Client port, app-page check);
 * the phase check here is for a friendly message and for not scanning during a game.
 */
import type {
  LcuWrite,
  LcuWriteResult,
  ProbeResponse,
  ProbeRouteId,
  RuneApplyError,
  RuneApplyRequest,
  RuneApplyResult,
  RunesOutcome,
  SpellsOutcome,
} from "@lol-viewer/protocol";
import { RUNE_WRITE_PHASES } from "@lol-viewer/protocol";
import { arrangeSpells, mySelection, planRunePage } from "./plan.ts";
import { readLolalyticsBuild, type ScanResult } from "./scan.ts";
import { parseLolalyticsBuildUrl } from "./url.ts";

export type RuneApplyDeps = {
  scan(): Promise<ScanResult>;
  /** connector.probe (GET only) */
  get(path: string): Promise<ProbeResponse>;
  /** connector.write (gated in packages/lcu) */
  write(w: LcuWrite): Promise<LcuWriteResult>;
  /** buildProbePath (core does not import packages/lcu) */
  buildPath(id: ProbeRouteId): string;
};

export const PHASE_PATH = "/lol-gameflow/v1/gameflow-phase";
export const CHAMP_SELECT_PATH = "/lol-champ-select/v1/session";

type WriteFailure = Extract<LcuWriteResult, { ok: false }>;
type MappedFailure = { error: "game-in-progress" | "lcu-rejected" | "lcu-unavailable" | "not-connected"; httpStatus?: number; noAnswer?: boolean };

function mapFailure(f: WriteFailure): MappedFailure {
  switch (f.reason) {
    case "phase":
    case "phase-unknown":
    case "game-running":
      return { error: "game-in-progress" };
    case "http":
      return { error: "lcu-rejected", ...(f.status !== undefined ? { httpStatus: f.status } : {}) };
    case "not-app-page":
    case "invalid":
      return { error: "lcu-rejected" };
    case "not-connected":
      return { error: "not-connected" };
    case "network":
    case "timeout":
      // These two come only from the request itself, after it was sent: the client may have done it anyway.
      return { error: "lcu-unavailable", noAnswer: true };
  }
}

export async function applyLolalyticsBuild(deps: RuneApplyDeps, _req: RuneApplyRequest): Promise<RuneApplyResult> {
  const err = (error: RuneApplyError, extra: Partial<Extract<RuneApplyResult, { status: "error" }>> = {}): RuneApplyResult => ({
    status: "error",
    error,
    ...extra,
  });

  // 1. phase
  const phaseRes = await deps.get(PHASE_PATH);
  if (phaseRes.status === 0) return err("not-connected");
  const phase = phaseRes.body;
  if (phaseRes.status !== 200 || typeof phase !== "string") return err("lcu-unavailable");
  if (!(RUNE_WRITE_PHASES as readonly string[]).includes(phase)) return err("game-in-progress");

  // 2. the page
  const scan = await deps.scan();
  if ("error" in scan) return scan.error === "no-view" ? err("no-view") : err("page-not-ready", { pageReason: "scan-failed" });
  const target = parseLolalyticsBuildUrl(scan.url);
  if (!target || scan.raw === null) return err("not-build-page");
  if (target.championId === null) return err("page-not-ready", { pageReason: "unknown-champion" });
  const read = readLolalyticsBuild(scan.raw);
  if (!read.ok) return err("page-not-ready", { pageReason: read.reason, ...(read.part ? { part: read.part } : {}) });
  const { build } = read;
  const championId = target.championId;

  // 3. champ select: my champion must be the page's champion
  let currentSpells: [number, number] | null = null;
  let spellsReadable = false;
  if (phase === "ChampSelect") {
    const sel = await deps.get(CHAMP_SELECT_PATH);
    const mine = sel.status === 200 ? mySelection(sel.body) : null;
    if (mine) {
      if (mine.championId !== null && mine.championId !== championId) {
        return err("champion-mismatch", { pageChampionId: championId, myChampionId: mine.championId });
      }
      spellsReadable = true;
      currentSpells = mine.spells;
    }
  }

  // 4. pages
  const pagesRes = await deps.get(deps.buildPath("perkPages"));
  if (pagesRes.status !== 200) return err("lcu-unavailable");
  const invRes = await deps.get(deps.buildPath("perkInventory"));
  const plan = planRunePage(pagesRes.body, invRes.status === 200 ? invRes.body : null, {
    primaryStyleId: build.primaryStyleId,
    subStyleId: build.subStyleId,
    perkIds: build.perkIds,
  });
  if (plan.kind === "full") return err("pages-full");
  if (plan.kind === "bad-pages") return err("lcu-unavailable");

  // 5. runes
  const runes: RunesOutcome = {
    status: plan.kind === "unchanged" ? "unchanged" : "written",
    replaced: plan.kind === "replace",
    keystoneId: build.perkIds[0]!,
    primaryStyleId: build.primaryStyleId,
    subStyleId: build.subStyleId,
  };
  let deleted = false;
  if (plan.kind === "replace") {
    const d = await deps.write({ route: "deletePerkPage", pageId: plan.deleteId });
    if (!d.ok) {
      const m = mapFailure(d);
      return err(m.error, { ...(m.httpStatus !== undefined ? { httpStatus: m.httpStatus } : {}), ...(m.noAnswer ? { noAnswer: true } : {}) });
    }
    deleted = true;
  }
  if (plan.kind === "replace" || plan.kind === "create") {
    const c = await deps.write({ route: "createPerkPage", body: plan.body });
    if (!c.ok) {
      const m = mapFailure(c);
      return err(m.error, {
        ...(m.httpStatus !== undefined ? { httpStatus: m.httpStatus } : {}),
        ...(m.noAnswer ? { noAnswer: true } : {}),
        ...(deleted ? { afterDelete: true } : {}),
      });
    }
  }

  // 6. spells (champ select only)
  let spells: SpellsOutcome;
  if (phase !== "ChampSelect" || !spellsReadable) {
    spells = { status: "skipped", reason: "not-in-champ-select" };
  } else {
    const arranged = arrangeSpells(build.spellIds, currentSpells);
    if (currentSpells && arranged[0] === currentSpells[0] && arranged[1] === currentSpells[1]) {
      spells = { status: "unchanged", spellIds: arranged };
    } else {
      const w = await deps.write({ route: "setSummonerSpells", body: { spell1Id: arranged[0], spell2Id: arranged[1] } });
      if (w.ok) spells = { status: "written", spellIds: arranged };
      else {
        const m = mapFailure(w);
        spells = {
          status: "failed",
          error: m.error === "not-connected" ? "lcu-unavailable" : m.error,
          ...(m.httpStatus !== undefined ? { httpStatus: m.httpStatus } : {}),
          ...(m.noAnswer ? { noAnswer: true } : {}),
        };
      }
    }
  }

  return { status: "applied", build: build.build, championId, runes, spells };
}
