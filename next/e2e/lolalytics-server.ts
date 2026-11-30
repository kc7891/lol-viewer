/**
 * A local HTTPS server that stands in for lolalytics.com in the Electron E2E (M-045). Test-only: the app is not changed for it.
 * The browser is pointed at it with `--host-resolver-rules=MAP lolalytics.com 127.0.0.1:<port>`, and the external views'
 * session accepts only this server's test certificate (e2e/fixtures/tls). Nothing leaves the machine.
 * (CDP's Fetch domain does not see responses served by `protocol.handle`, so the fixtures must come over a real connection.)
 */
import { createServer, type Server } from "node:https";
import { X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { CHAMPIONS, getChampionBySlug } from "../packages/core/src/index.ts";
import { counterStateHtml } from "../packages/core/src/counters/test-helpers.ts";
import { LaneSchema } from "../packages/protocol/src/index.ts";
import { AD_FRAME_HTML, qData, stateHtml, withAdFrame, withoutState } from "../packages/core/src/runes/test-helpers.ts";

const tls = (name: string) => readFileSync(fileURLToPath(new URL(`./fixtures/tls/${name}`, import.meta.url)));
const cert = tls("lolalytics-test.crt");
const key = tls("lolalytics-test.key");

/** Electron's `certificate.fingerprint` for the test certificate ("sha256/<base64>"). */
export const TEST_CERT_FINGERPRINT = `sha256/${Buffer.from(new X509Certificate(cert).fingerprint256.replaceAll(":", ""), "hex").toString("base64")}`;

export type LolalyticsServer = {
  port: number;
  /** What the server answers for each page; change it while the test runs. */
  pages: { aatrox: () => string; darius: () => string };
  /** How many times each path was requested (without the query). */
  hits: Map<string, number>;
  /** Every counters document that was requested, as `/lol/<slug>/counters/?<query>` in order (M-047). */
  counterHits: string[];
  /** Slugs whose counters page answers 503 (M-047). */
  counterFail: Set<string>;
  close(): Promise<void>;
};

/** The synthetic counters rows of the E2E: Fiddlesticks (9) is the best counter to everything, the rest follow from a fixed formula. */
function counterRows(pageId: number) {
  return CHAMPIONS.filter((c) => c.id !== pageId).map((c) => ({
    cid: c.id,
    vsWr: c.id === 9 ? 64 : 44 + ((c.id * 7 + pageId) % 16),
    n: c.id === 9 ? 500 : 60 + ((c.id * 13) % 300),
    allWr: 50,
  }));
}

export async function startLolalyticsServer(): Promise<LolalyticsServer> {
  const hits = new Map<string, number>();
  const counterHits: string[] = [];
  const counterFail = new Set<string>();
  const pages = {
    /** With an ad iframe that reloads itself every second: it must not move the Runes row. */
    aatrox: () => withAdFrame(stateHtml()),
    /** The "layout changed" page at first: no state in it. */
    darius: () => withoutState(stateHtml({ championId: 122 })),
  };
  const srv: Server = createServer({ cert, key }, (req, res) => {
    const u = new URL(req.url ?? "/", "https://lolalytics.com");
    hits.set(u.pathname, (hits.get(u.pathname) ?? 0) + 1);
    const send = (type: string, body: string, status = 200) => {
      res.writeHead(status, { "content-type": type, "cache-control": "no-store" });
      res.end(body);
    };
    if (u.pathname === "/ad-frame.html") return send("text/html; charset=utf-8", AD_FRAME_HTML);
    if (u.pathname === "/lol/aatrox/build/") return send("text/html; charset=utf-8", pages.aatrox());
    if (u.pathname === "/lol/darius/build/") return send("text/html; charset=utf-8", pages.darius());
    if (u.pathname === "/lol/aatrox/build/q-data.json") {
      // Most Common (which is Highest Win here) uses Teleport, so a read of it shows in the summary.
      const lane = u.searchParams.get("lane") ?? "jungle";
      return send("application/json", qData({ lane, mutate: (o) => void (o[Number.parseInt("k", 36)] = 12) }));
    }
    const counters = /^\/lol\/([a-z0-9]+)\/counters\/$/.exec(u.pathname);
    if (counters) {
      counterHits.push(u.pathname + u.search);
      const champion = getChampionBySlug(counters[1]!);
      const lane = LaneSchema.safeParse(u.searchParams.get("lane"));
      const vsLane = LaneSchema.safeParse(u.searchParams.get("vslane"));
      if (counterFail.has(counters[1]!)) return send("text/html; charset=utf-8", "unavailable", 503);
      if (!champion || !lane.success || !vsLane.success) return send("text/plain", "not found", 404);
      return send("text/html; charset=utf-8", counterStateHtml({ championId: champion.id, lane: lane.data, vsLane: vsLane.data, rows: counterRows(champion.id) }));
    }
    return send("text/plain", "not found", 404);
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  return {
    port: (srv.address() as { port: number }).port,
    pages,
    hits,
    counterHits,
    counterFail,
    close: () => new Promise((r) => srv.close(() => r())),
  };
}
