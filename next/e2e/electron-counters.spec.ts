/**
 * Counter picks in the real app (M-047, design 11), against the fake LCU and a LOCAL https server that stands in for
 * lolalytics.com (e2e/lolalytics-server.ts, synthetic enemy build pages with the `enemy` table; the same harness as electron-runes.spec.ts).
 *  - no enemy in the table: no section, no hidden view, no page requested
 *  - Debug > Add enemy: the hidden view opens that enemy's BUILD page in the enemy's lane (one page per enemy, never a counters
 *    page, never q-data.json); the sidebar shows five lane rows; a second enemy opens a second page; nothing known is asked again
 *  - moving an enemy to another row asks again with the new lane
 *  - a failed page dims that enemy's icon in its row (retry asks for that enemy only) and the rows stay; Refresh asks for all
 *  - a page of this patch with few games switches to 7 days by itself (`&patch=7` for every enemy, a note), a manual choice sticks, and a
 *    period that was loaded is not asked for again (design 12)
 *  - clicking a counter opens a Build viewer; right-click makes it a favorite (frame), kept in Settings
 *  - setting off: the hidden view and its debugger are gone, the section is gone, counters:get is refused
 */
import { _electron as electron, expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseScenario } from "../packages/core/src/index.ts";
import { startFakeLcu, type FakeLcu } from "../tools/fake-lcu/src/server.ts";
import { LANE_COUNTER, startLolalyticsServer, TEST_CERT_FINGERPRINT, type LolalyticsServer } from "./lolalytics-server.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const shots = fileURLToPath(new URL("./screenshots/electron/", import.meta.url));
mkdirSync(shots, { recursive: true });

const lines = parseScenario(readFileSync(`${root}/scenarios/rune-import.jsonl`, "utf8"));
const userData = mkdtempSync(join(tmpdir(), "lol-viewer-e2e-counters-"));
let app: ElectronApplication;
let page: Page;
let fake: FakeLcu;
let site: LolalyticsServer;

function grabScreen(name: string) {
  try {
    if (process.platform === "linux") execFileSync("import", ["-window", "root", `${shots}${name}.png`]);
  } catch {
    /* no screen grabber available: skip */
  }
}

type Diag = { enabled: boolean; hasView: boolean; debugger: boolean; opened: number; cacheHits: number; failures: number; viewUrl: string | null };
const diag = () => app.evaluate(() => (globalThis as any).__lolViewer.counters.diagnostics() as Diag);
const windowViews = () => app.evaluate(() => (globalThis as any).__lolViewer.views.describe().map((v: { viewId: string }) => v.viewId) as string[]);
const tab = (name: string) => page.getByRole("button", { name, exact: true });
const section = () => page.getByRole("region", { name: "Counter", exact: true });
const debugAddEnemy = async (name: string) => {
  await tab("Settings").click();
  const debug = page.getByRole("region", { name: "Debug" });
  await debug.getByLabel("Debug champion").fill(name);
  await debug.getByRole("option").first().click();
  await debug.getByRole("button", { name: "Add enemy" }).click();
  await tab("Viewers").click();
};
const row = (lane: string) => section().locator(`.cp-row[data-lane="${lane}"]`);
/** The lane opponents' icons (at the left of each row): failed ones are dim with a warning (and a button); loaded ones have no status. */
const enemyIcons = (status: "failed" | "loading" | "ok") => section().locator(status === "ok" ? ".cp-row .cp-enemy[data-enemy]:not([data-status])" : `.cp-row .cp-enemy[data-status="${status}"]`);
const periodBtn = (name: "Patch" | "7d") => section().getByRole("button", { name, exact: true });

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  site = await startLolalyticsServer();
  fake = await startFakeLcu({ lines, autoplay: false, acceptWrites: true });
  fake.advanceTo(0);
  const exe = process.env.LOL_VIEWER_EXE;
  const sandboxArgs = process.platform === "linux" ? ["--no-sandbox"] : [];
  const hostRules = `--host-resolver-rules=MAP lolalytics.com 127.0.0.1:${site.port}, MAP www.lolalytics.com 127.0.0.1:${site.port}, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost`;
  app = await electron.launch({
    ...(exe ? { executablePath: exe, args: [...sandboxArgs, hostRules] } : { args: [...sandboxArgs, hostRules, `${root}/apps/desktop`] }),
    env: { ...process.env, LOL_LCU_LOCKFILE: fake.lockfilePath, LOL_VIEWER_E2E: "1", LOL_VIEWER_USER_DATA_DIR: userData },
  });
  await app.evaluate(async ({ session }, fingerprint) => {
    const s = session.fromPartition("persist:external");
    await s.setProxy({ mode: "direct" });
    s.setCertificateVerifyProc((req, cb) => cb(req.hostname.endsWith("lolalytics.com") && req.certificate.fingerprint === fingerprint ? 0 : -3));
  }, TEST_CERT_FINGERPRINT);
  page = await app.firstWindow();
  await page.setViewportSize({ width: 1500, height: 1000 });
});

test.afterAll(async () => {
  await app?.close();
  await fake?.close();
  await site?.close();
});

test("no enemy in the table: no section, no hidden view, no counters page requested", async () => {
  await expect(page.locator(".conn")).toHaveAttribute("data-status", "connected", { timeout: 15_000 });
  fake.advanceTo(1000); // ChampSelect, my pick Aatrox on top, no enemies yet
  await expect(page.locator('article[aria-label="Aatrox viewer"]')).toBeVisible({ timeout: 15_000 });
  await page.waitForTimeout(1500);
  await expect(section()).toHaveCount(0);
  expect(site.counterHits).toEqual([]);
  expect(await diag()).toMatchObject({ enabled: true, hasView: false, opened: 0 });
});

test("a Debug enemy: the hidden view opens that enemy's build page in the enemy's lane, and the sidebar shows five lane rows", async () => {
  await debugAddEnemy("ahri"); // the first empty enemy row: Top (Aatrox is assigned top: my lane)
  await expect(row("top").locator(".cp-icon").first()).toBeVisible({ timeout: 20_000 });
  expect(site.counterHits).toEqual(["/lol/ahri/build/?lane=top"]);
  const d = await diag();
  expect(d).toMatchObject({ enabled: true, hasView: true, debugger: true, opened: 1, failures: 0 });
  expect(d.viewUrl).toBe("https://lolalytics.com/lol/ahri/build/?lane=top");
  // The hidden view is not one of the window's views.
  expect(await windowViews()).not.toContain("counters-bg");
  // Five rows, TOP to SUP, my predicted lane emphasized; the synthetic best counter of each lane (LANE_COUNTER: a champion that plays the lane) leads its row.
  await expect(section().locator(".cp-row")).toHaveCount(5);
  await expect(section().locator(".cp-row[data-mine]")).toHaveAttribute("data-lane", "top");
  await expect(row("top").locator(".you")).toHaveText("YOU");
  for (const lane of ["top", "jungle", "middle", "bottom", "support"] as const) await expect(row(lane).locator(".cp-icon").first()).toHaveAttribute("data-cp-id", String(LANE_COUNTER[lane]));
  await expect(section().getByRole("heading", { name: "Counter", exact: true })).toBeVisible();
  await expect(section().getByTestId("cp-vs")).toHaveCount(0); // no VS strip
  await expect(periodBtn("Patch")).toHaveAttribute("aria-pressed", "true");
  await expect(section().getByTestId("cp-thin")).toHaveCount(0);
  await expect(row("jungle").locator(".cp-enemy-none")).toHaveCount(1); // no enemy there yet
  await expect(enemyIcons("ok")).toHaveCount(1);
  await expect(section().getByLabel("Lane for counter picks")).toHaveCount(0); // my lane is only the prediction
});

test("a second enemy opens a second page; nothing already known is requested again; no q-data.json and no counters page is ever requested", async () => {
  await debugAddEnemy("zed"); // Jungle row
  await expect.poll(() => site.counterHits.length, { timeout: 20_000 }).toBe(2);
  expect(site.counterHits[1]).toBe("/lol/zed/build/?lane=jungle");
  await expect(enemyIcons("ok")).toHaveCount(2, { timeout: 20_000 });
  await expect(row("jungle").locator(".cp-icon").first()).toBeVisible();
  await page.waitForTimeout(2500);
  expect(site.counterHits).toHaveLength(2); // ahri was served from the renderer's results / main's cache
  expect([...site.hits.keys()].filter((k) => k.includes("q-data"))).toEqual([]);
  expect(site.oldCounterHits).toEqual([]);
  grabScreen("counter-picks-two-enemies");
});

test("a failed page dims that enemy's icon in its row and the rows stay; its retry asks for that enemy only; Refresh asks for every enemy", async () => {
  site.counterFail.add("jinx");
  await debugAddEnemy("jinx"); // Mid row
  await expect(enemyIcons("failed")).toHaveCount(1, { timeout: 25_000 });
  await expect(row("middle").locator('.cp-enemy[data-status="failed"]')).toHaveAttribute("title", "Could not load counters for Jinx. Click to retry.");
  await expect(row("top").locator(".cp-icon").first()).toBeVisible();
  await expect(section().locator(".cp-row")).toHaveCount(5);
  expect((await diag()).failures).toBeGreaterThanOrEqual(1);
  await page.screenshot({ path: `${shots}counter-picks-one-failed.png` });
  const one = site.counterHits.length;
  await enemyIcons("failed").click();
  await expect.poll(() => site.counterHits.length, { timeout: 30_000 }).toBe(one + 1);
  expect(site.counterHits[one]).toBe("/lol/jinx/build/?lane=middle");
  await expect(enemyIcons("failed")).toHaveCount(1, { timeout: 25_000 });
  site.counterFail.delete("jinx");
  const before = site.counterHits.length;
  await section().getByRole("button", { name: "Refresh counter picks" }).click();
  await expect.poll(() => site.counterHits.length, { timeout: 30_000 }).toBe(before + 3); // forced: all three enemies
  await expect(enemyIcons("ok")).toHaveCount(3, { timeout: 25_000 });
});

test("an enemy moved to another row is asked for again with the new lane", async () => {
  const before = site.counterHits.length;
  await page.locator('.matchup-row[data-lane="top"] .side.enemy .champ-btn').dragTo(page.locator('.matchup-row[data-lane="bottom"] .side.enemy'));
  await expect.poll(() => site.counterHits.length, { timeout: 30_000 }).toBe(before + 1);
  expect(site.counterHits[before]).toBe("/lol/ahri/build/?lane=bottom");
  await expect(row("bottom").locator(".cp-enemy")).toHaveAttribute("title", /Ahri/);
  await expect(enemyIcons("ok")).toHaveCount(3, { timeout: 25_000 });
  expect(site.oldCounterHits).toEqual([]);
});

test("few games on this patch: it switches to 7 days by itself (&patch=7 for every enemy) with a note; a manual choice sticks; a loaded period is never asked for again", async () => {
  site.counterThin.add("ashe");
  const before = site.counterHits.length;
  await debugAddEnemy("ashe"); // the first empty enemy row (Top, Ahri moved away)
  // Ashe's page of this patch is thin: the 7-day pages of all four enemies follow, with no pause in between.
  await expect.poll(() => site.counterHits.length, { timeout: 60_000 }).toBe(before + 5);
  const added = site.counterHits.slice(before);
  expect(added[0]).toBe("/lol/ashe/build/?lane=top");
  expect(added.slice(1).sort()).toEqual(["/lol/ahri/build/?lane=bottom&patch=7", "/lol/ashe/build/?lane=top&patch=7", "/lol/jinx/build/?lane=middle&patch=7", "/lol/zed/build/?lane=jungle&patch=7"]);
  await expect(periodBtn("7d")).toHaveAttribute("aria-pressed", "true");
  await expect(section().getByTestId("cp-thin")).toHaveText("New patch, few games: showing 7d.");
  await expect(enemyIcons("ok")).toHaveCount(4, { timeout: 25_000 });
  await expect(section().locator(".cp-row")).toHaveCount(5);
  await expect(row("top").locator(".cp-icon").first()).toBeVisible();
  await page.screenshot({ path: `${shots}counter-picks-auto-7d.png` });
  // The user chooses Patch: that wins for the rest of the match (still thin, nothing switches), and the note is gone.
  await periodBtn("Patch").click();
  await expect(periodBtn("Patch")).toHaveAttribute("aria-pressed", "true");
  await expect(section().getByTestId("cp-thin")).toHaveCount(0);
  await page.waitForTimeout(2500);
  await expect(periodBtn("Patch")).toHaveAttribute("aria-pressed", "true");
  // Both periods are held: going back and forth asks for nothing.
  await periodBtn("7d").click();
  await expect(periodBtn("7d")).toHaveAttribute("aria-pressed", "true");
  await expect(section().getByTestId("cp-thin")).toHaveCount(0); // chosen by hand: no note
  await periodBtn("Patch").click();
  await page.waitForTimeout(2500);
  expect(site.counterHits).toHaveLength(before + 5);
  expect([...site.hits.keys()].filter((k) => k.includes("q-data"))).toEqual([]);
  site.counterThin.delete("ashe");
});

test("click opens a Build viewer; right-click makes a favorite (frame) that is kept in Settings", async () => {
  const target = row("top").locator(".cp-icon").nth(2);
  const id = await target.getAttribute("data-cp-id");
  const viewers = page.locator(".viewers .row");
  const n = await viewers.count();
  await target.click();
  await expect(viewers).toHaveCount(n + 1);
  await row("top").locator(`.cp-icon[data-cp-id="${id}"]`).click({ button: "right" });
  await expect(row("top").locator(`.cp-icon[data-cp-id="${id}"][data-fav]`)).toHaveCount(1);
  grabScreen("counter-picks-favorite");
  await page.screenshot({ path: `${shots}counter-picks-sidebar.png` });
  await tab("Settings").click();
  await expect(page.getByRole("region", { name: "Counter picks" }).locator('.fav-lane[data-lane="top"] .fav-chip')).toHaveCount(1);
  await tab("Viewers").click();
});

test("setting off: no hidden view, no debugger, no section, and counters:get is refused", async () => {
  await tab("Settings").click();
  await page.getByRole("region", { name: "Counter picks" }).getByRole("switch").click();
  await expect.poll(async () => (await diag()).hasView, { timeout: 10_000 }).toBe(false);
  expect(await diag()).toMatchObject({ enabled: false, hasView: false, debugger: false });
  const refused = await page.evaluate(() => (window as any).lolViewer.counters.get({ championId: 103, lane: "top", force: true }));
  expect(refused).toEqual({ ok: false, reason: "disabled" });
  await tab("Viewers").click();
  await expect(section()).toHaveCount(0);
  const hits = site.counterHits.length;
  await page.waitForTimeout(2000);
  expect(site.counterHits).toHaveLength(hits);
  // An enemy that came while it was off: nothing is held for it in the renderer.
  await debugAddEnemy("leona");
  expect(site.counterHits.filter((h) => h.startsWith("/lol/leona/"))).toHaveLength(0);
  // On again: the new enemy's page is opened at once, with no Refresh. (The renderer's requests used to reach main before the
  // "on" message and were answered "disabled", showing every enemy as failed.)
  await tab("Settings").click();
  await page.getByRole("region", { name: "Counter picks" }).getByRole("switch").click();
  await tab("Viewers").click();
  await expect.poll(() => site.counterHits.filter((h) => h.startsWith("/lol/leona/build/")).length, { timeout: 25_000 }).toBe(1);
  await expect(section().locator('.cp-enemy[data-status="failed"]')).toHaveCount(0);
  // The tables the renderer still holds (30 min) show at once.
  await expect(row("top").locator(".cp-icon").first()).toBeVisible({ timeout: 25_000 });
  expect(await diag()).toMatchObject({ enabled: true, hasView: true, debugger: true });
});
