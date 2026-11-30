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
import { enemyStateHtml, type EnemyRowSpec } from "../packages/core/src/counters/test-helpers.ts";
import { LANES, LaneSchema, type Lane } from "../packages/protocol/src/index.ts";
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
  /** Every enemy build page that was requested (any slug but aatrox / darius), as `/lol/<slug>/build/?<query>` in order (M-047). */
  counterHits: string[];
  /** Every counters page (the old `/counters/` path) that was requested: the app must never ask for one (M-047). */
  oldCounterHits: string[];
  /** Slugs whose enemy build page answers 503 (M-047). */
  counterFail: Set<string>;
  /** Slugs whose page of THIS PATCH (no `patch=7`) has only a few games, as right after a new patch (design 12). */
  counterThin: Set<string>;
  close(): Promise<void>;
};

/** Enemies and allies the E2E uses: never offered as counters, so never picked as a lane's synthetic best counter. */
const E2E_PEOPLE = new Set(["aatrox", "ahri", "zed", "jinx", "darius", "ashe"]);
/** The best counter of each lane in the synthetic data: a champion that plays that lane (lane suitability 5) and is none of the E2E's enemies. */
export const LANE_COUNTER: Record<Lane, number> = Object.fromEntries(
  LANES.map((lane) => [lane, CHAMPIONS.find((c) => c.lanes[lane] >= 5 && !E2E_PEOPLE.has(c.slug))!.id]),
) as Record<Lane, number>;
/** Few rows with 100 games each: a page of a patch that is only a few hours old (under 20,000 games in all). */
const THIN_ROWS_PER_LANE = 30;

/**
 * The synthetic `enemy` rows of an enemy build page (M-047): `wr` is the PAGE champion's win rate against the row's champion.
 * Only champions that play the lane (suitability >= 1) have a row, each with at least 100 games. LANE_COUNTER[lane] beats every
 * page champion (wr 36 = it wins 64); the rest follow from a fixed formula. `thin`: a new patch's few games.
 */
function enemyRows(pageId: number, thin: boolean): Partial<Record<Lane, EnemyRowSpec[]>> {
  const rows: Partial<Record<Lane, EnemyRowSpec[]>> = {};
  LANES.forEach((lane, li) => {
    const list = CHAMPIONS.filter((c) => c.id !== pageId && c.lanes[lane] >= 1)
      .sort((x, y) => Number(y.id === LANE_COUNTER[lane]) - Number(x.id === LANE_COUNTER[lane]))
      .map((c) => ({
        id: c.id,
        wr: c.id === LANE_COUNTER[lane] ? 36 : 100 - (44 + ((c.id * 7 + pageId + li * 3) % 16)),
        n: thin ? 100 : c.id === LANE_COUNTER[lane] ? 500 : 120 + ((c.id * 13) % 300),
      }));
    rows[lane] = thin ? list.slice(0, THIN_ROWS_PER_LANE) : list;
  });
  return rows;
}

export async function startLolalyticsServer(): Promise<LolalyticsServer> {
  const hits = new Map<string, number>();
  const counterHits: string[] = [];
  const oldCounterHits: string[] = [];
  const counterFail = new Set<string>();
  const counterThin = new Set<string>();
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
    if (/^\/lol\/[a-z0-9]+\/counters\/$/.test(u.pathname)) {
      oldCounterHits.push(u.pathname + u.search);
      return send("text/plain", "not found", 404);
    }
    // Any other champion's build page: the enemy build page of the Counter picks hidden view (and of a viewer opened for it).
    const enemy = /^\/lol\/([a-z0-9]+)\/build\/$/.exec(u.pathname);
    if (enemy) {
      counterHits.push(u.pathname + u.search);
      const champion = getChampionBySlug(enemy[1]!);
      const lane = LaneSchema.safeParse(u.searchParams.get("lane"));
      if (counterFail.has(enemy[1]!)) return send("text/html; charset=utf-8", "unavailable", 503);
      if (!champion || !lane.success) return send("text/plain", "not found", 404);
      const patch = u.searchParams.get("patch");
      if (patch !== null && patch !== "7") return send("text/plain", "not found", 404);
      const thin = patch === null && counterThin.has(enemy[1]!);
      return send("text/html; charset=utf-8", enemyStateHtml({ championId: champion.id, lane: lane.data, rows: enemyRows(champion.id, thin), patch: patch === "7" ? "7" : "16.23" }));
    }
    return send("text/plain", "not found", 404);
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  return {
    port: (srv.address() as { port: number }).port,
    pages,
    hits,
    counterHits,
    oldCounterHits,
    counterFail,
    counterThin,
    close: () => new Promise((r) => srv.close(() => r())),
  };
}
