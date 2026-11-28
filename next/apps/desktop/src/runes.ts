/**
 * Rune import in the main process (🔴 zone, M-043): the IPC and the wiring of core's readiness monitor and apply flow to the
 * League Client connector and the external views. Every IPC call comes from our own window only and is checked with the
 * protocol's zod schemas. The Feature Flag runeImport (default off): while off, no view events are listened to, nothing is
 * read from pages or the client, and runes:apply is refused. Writes only go through connector.write (gated in packages/lcu).
 * Logs: codes and counts only (no names, no PUUIDs, no URL queries).
 */
import { ipcMain } from "electron";
import { applyLolalyticsBuild, createRunesMonitor } from "@lol-viewer/core";
import { buildProbePath, type LcuConnector } from "@lol-viewer/lcu";
import { RuneApplyRequestSchema, type MatchState, type RuneApplyResult, type RunesStatus } from "@lol-viewer/protocol";
import type { ExternalViewManager } from "./external-views.ts";
import { log } from "./log.ts";

export type RunesSetup = {
  connector: Pick<LcuConnector, "probe" | "write">;
  views: Pick<ExternalViewManager, "scanLolalytics" | "isScanTarget" | "scanTargets" | "setViewEvents">;
  fromApp: (e: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) => boolean;
  /** The window is shown and not minimized (no scans otherwise). */
  windowVisible: () => boolean;
  push: (s: RunesStatus) => void;
};

export function setupRunes({ connector, views, fromApp, windowVisible, push }: RunesSetup) {
  let enabled = false;
  let busy = false;
  let lastConnection: string | null = null;
  let lastPhase: string | null = null;

  const monitor = createRunesMonitor({
    isTarget: (id) => windowVisible() && views.isScanTarget(id),
    targets: () => (windowVisible() ? views.scanTargets() : []),
    scan: (id) => views.scanLolalytics(id),
    get: (path) => connector.probe(path),
    buildPath: (id) => buildProbePath(id),
    push,
    log: (level, msg) => (level === "warn" ? log.warn("runes", msg) : log.info("runes", msg)),
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
    now: () => Date.now(),
  });

  ipcMain.on("runes:set-enabled", (e, v: unknown) => {
    if (!fromApp(e) || typeof v !== "boolean" || v === enabled) return;
    enabled = v;
    views.setViewEvents(v ? (id, kind) => monitor.viewEvent(id, kind) : null);
    monitor.setEnabled(v);
    log.info("runes", v ? "on" : "off");
  });
  ipcMain.handle("runes:get-status", (e) => (fromApp(e) ? monitor.status : null));

  const logResult = (viewId: string, r: RuneApplyResult) => {
    if (r.status === "applied") {
      const s = r.spells.status === "failed" ? `failed(${r.spells.error})` : r.spells.status;
      log.info("runes", `applied build=${r.build} champion=${r.championId} runes=${r.runes.status} replaced=${r.runes.replaced} styles=${r.runes.primaryStyleId}/${r.runes.subStyleId} spells=${s}`);
      return;
    }
    const detail =
      r.error === "page-not-ready" ? `/${r.pageReason ?? "?"}${r.part ? `/${r.part}` : ""}`
      : r.error === "champion-mismatch" ? ` page=${r.pageChampionId} mine=${r.myChampionId}`
      : r.error === "lcu-rejected" ? ` http=${r.httpStatus ?? 0} afterDelete=${r.afterDelete === true}`
      : r.afterDelete ? " afterDelete=true"
      : "";
    const noAnswer = r.noAnswer ? " noAnswer=true" : "";
    log.warn("runes", `error ${r.error}${detail}${noAnswer} (${viewId})`);
  };

  ipcMain.handle("runes:apply", async (e, raw: unknown): Promise<RuneApplyResult | null> => {
    if (!fromApp(e)) return null;
    const req = RuneApplyRequestSchema.safeParse(raw);
    if (!req.success) return { status: "error", error: "no-view" };
    if (!enabled) return { status: "error", error: "disabled" };
    if (busy) return { status: "error", error: "busy" };
    busy = true;
    const { viewId } = req.data;
    log.info("runes", `apply started ${viewId}`);
    let result: RuneApplyResult;
    try {
      result = await applyLolalyticsBuild(
        {
          scan: () => views.scanLolalytics(viewId),
          get: (path) => connector.probe(path),
          write: (w) => connector.write(w),
          buildPath: (id) => buildProbePath(id),
        },
        req.data,
      );
    } catch (err) {
      log.warn("runes", `unexpected error ${err instanceof Error ? err.name : "?"}`);
      result = { status: "error", error: "lcu-unavailable" };
    } finally {
      busy = false;
    }
    logResult(viewId, result);
    monitor.afterApply(viewId);
    return result;
  });

  return {
    /** Connection or phase changed: re-read the rune pages state. */
    matchChanged(s: MatchState): void {
      if (s.connection === lastConnection && s.phase === lastPhase) return;
      lastConnection = s.connection;
      lastPhase = s.phase;
      monitor.lcuChanged();
    },
    windowShown: () => monitor.windowShown(),
    windowFocused: () => monitor.windowFocused(),
    /** For the E2E diagnostics object (__lolViewer, LOL_VIEWER_E2E=1 only). */
    get stats() {
      return monitor.stats;
    },
    dispose(): void {
      views.setViewEvents(null);
      monitor.dispose();
    },
  };
}
