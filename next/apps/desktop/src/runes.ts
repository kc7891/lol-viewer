/**
 * Rune import in the main process (🔴 zone, M-044, M-045): the IPC and the wiring of core's readiness monitor and apply flow to
 * the League Client connector and the external views. Every IPC call comes from our own window only and is checked with the
 * protocol's zod schemas. The setting runeImport (default off): while off, no debugger is attached to any view, no view event
 * is listened to, nothing is read from pages or the client, and runes:apply / runes:reload are refused. Writes only go through
 * connector.write (gated in packages/lcu).
 * Logs: codes and counts only (no names, no PUUIDs, no URL queries).
 */
import { ipcMain } from "electron";
import { applyLolalyticsBuild, createRunesMonitor } from "@lol-viewer/core";
import { buildProbePath, type LcuConnector } from "@lol-viewer/lcu";
import { RuneApplyRequestSchema, RuneReloadRequestSchema, type MatchState, type RuneApplyResult, type RunesStatus } from "@lol-viewer/protocol";
import type { ExternalViewManager } from "./external-views.ts";
import { log } from "./log.ts";

export type RunesSetup = {
  connector: Pick<LcuConnector, "probe" | "write">;
  views: Pick<ExternalViewManager, "isScanTarget" | "scanTargets" | "setRuneImport" | "intercept" | "url" | "intercepting" | "fetchPage" | "reloadView">;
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
    url: (id) => views.url(id),
    intercepting: (id) => views.intercepting(id),
    fetchPage: (url) => views.fetchPage(url),
    reloadView: (id) => views.reloadView(id),
    get: (path) => connector.probe(path),
    buildPath: (id) => buildProbePath(id),
    push,
    log: (level, msg) => (level === "warn" ? log.warn("runes", msg) : log.info("runes", msg)),
    now: () => Date.now(),
  });

  ipcMain.on("runes:set-enabled", (e, v: unknown) => {
    if (!fromApp(e) || typeof v !== "boolean" || v === enabled) return;
    enabled = v;
    // Order matters: the debugger is detached before the monitor forgets everything, and attached before the monitor reads.
    if (!v) views.setRuneImport(null);
    monitor.setEnabled(false);
    if (v) {
      views.setRuneImport({
        event: (id, kind) => monitor.viewEvent(id, kind),
        body: (id, kind, pageUrl, body) => monitor.intercepted(id, kind, pageUrl, body),
        status: (id, pageUrl, http) => monitor.documentStatus(id, pageUrl, http),
        lost: (id) => monitor.interceptionLost(id),
      });
      monitor.setEnabled(true);
    }
    log.info("runes", v ? "on" : "off");
  });
  ipcMain.handle("runes:get-status", (e) => (fromApp(e) ? monitor.status : null));
  ipcMain.handle("runes:reload", async (e, raw: unknown): Promise<void> => {
    if (!fromApp(e)) return;
    const req = RuneReloadRequestSchema.safeParse(raw);
    if (!req.success || !enabled) return;
    log.info("runes", `reload ${req.data.viewId}`);
    await monitor.reload(req.data.viewId);
  });

  const logResult = (viewId: string, r: RuneApplyResult) => {
    if (r.status === "applied") {
      const s = r.spells.status === "failed" ? `failed(${r.spells.error})` : r.spells.status;
      log.info("runes", `applied build=${r.build} champion=${r.championId} runes=${r.runes.status} replaced=${r.runes.replaced} styles=${r.runes.primaryStyleId}/${r.runes.subStyleId} spells=${s}`);
      return;
    }
    const detail =
      r.error === "page-not-ready" ? `/${r.pageReason ?? "?"}${r.build ? `/${r.build}` : ""}${r.part ? `/${r.part}` : ""}${r.detail ? `/${r.detail}` : ""}`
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
          builds: () => monitor.current(viewId),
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
    /** The interceptor's counters and attachment (null while the setting is off). */
    get intercept() {
      return views.intercept();
    },
    dispose(): void {
      views.setRuneImport(null);
      monitor.dispose();
    },
  };
}
