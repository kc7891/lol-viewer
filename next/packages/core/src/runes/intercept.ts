/**
 * What to do with a request the desktop app paused through CDP's Fetch domain (M-045, design 17.6). Pure: main passes what the
 * event says, this decides. Everything that is not the main frame's LoLalytics build document, or a LoLalytics q-data.json,
 * is continued at once, unread.
 */
import { COUNTER_LIMITS } from "../counters/parse.ts";
import { normalizeEnemyPageUrl } from "../counters/url.ts";
import { LOLALYTICS_LIMITS } from "./lolalytics-state.ts";
import { normalizeLolalyticsUrl, pageUrlOfQData } from "./url.ts";

export type PausedInfo = {
  url: string;
  resourceType: string;
  frameId: string;
  /** responseStatusCode */
  status?: number;
  headers?: { name: string; value: string }[];
  errorReason?: string;
};
export type PausedAction =
  | { action: "continue" } // not ours: continue at once, read nothing
  | { action: "status"; kind: "document"; pageUrl: string; http: number } // our main-frame document, not 200: record it, read nothing
  | { action: "read"; kind: "document" | "q-data"; pageUrl: string; maxChars: number }
  // Counter picks' hidden view (M-048): only an enemy's build-page document of the main frame (read for counters, never for runes).
  | { action: "status"; kind: "counters"; pageUrl: string; http: number }
  | { action: "read"; kind: "counters"; pageUrl: string; maxChars: number };

/** Which pages a view may have read: a normal view the build page (for runes) and its q-data.json; the hidden Counter picks view only the build-page document (for counters). */
export type PausedScope = "build" | "counters";

const header = (p: PausedInfo, name: string): string | undefined => p.headers?.find((h) => h.name.toLowerCase() === name)?.value;

export function classifyPaused(p: PausedInfo, mainFrameId: string, scope: PausedScope = "build"): PausedAction {
  const CONTINUE: PausedAction = { action: "continue" };
  if (p.errorReason || p.status === undefined || (p.status >= 300 && p.status < 400)) return CONTINUE;
  const type = (header(p, "content-type") ?? "").toLowerCase();
  const length = Number(header(p, "content-length"));
  if (scope === "counters") {
    if (p.resourceType !== "Document" || p.frameId !== mainFrameId) return CONTINUE;
    const pageUrl = normalizeEnemyPageUrl(p.url);
    if (!pageUrl) return CONTINUE;
    if (p.status !== 200) return { action: "status", kind: "counters", pageUrl, http: p.status };
    if (!type.startsWith("text/html")) return CONTINUE;
    if (Number.isFinite(length) && length > COUNTER_LIMITS.documentChars * 4) return CONTINUE;
    return { action: "read", kind: "counters", pageUrl, maxChars: COUNTER_LIMITS.documentChars };
  }
  if (p.resourceType === "Document") {
    if (p.frameId !== mainFrameId) return CONTINUE;
    const pageUrl = normalizeLolalyticsUrl(p.url);
    if (!pageUrl) return CONTINUE;
    if (p.status !== 200) return { action: "status", kind: "document", pageUrl, http: p.status };
    if (!type.startsWith("text/html")) return CONTINUE;
    if (Number.isFinite(length) && length > LOLALYTICS_LIMITS.htmlChars * 4) return CONTINUE; // bytes: a generous bound
    return { action: "read", kind: "document", pageUrl, maxChars: LOLALYTICS_LIMITS.htmlChars };
  }
  const pageUrl = pageUrlOfQData(p.url);
  if (!pageUrl || p.status !== 200 || !type.startsWith("application/json")) return CONTINUE;
  if (Number.isFinite(length) && length > LOLALYTICS_LIMITS.jsonChars * 4) return CONTINUE;
  return { action: "read", kind: "q-data", pageUrl, maxChars: LOLALYTICS_LIMITS.jsonChars };
}
