/**
 * Counter picks in the real app (M-047, design 11), against the fake LCU and a LOCAL https server that stands in for
 * lolalytics.com (e2e/lolalytics-server.ts, synthetic enemy build pages with the `enemy` table; the same harness as electron-runes.spec.ts).
 *  - no enemy in the table: no section, no hidden view, no page requested
 *  - Debug > Add enemy: the hidden view opens that enemy's BUILD page in the enemy's lane (one page per enemy, never a counters
 *    page, never q-data.json); the sidebar shows five lane rows; a second enemy opens a second page; nothing known is asked again
 *  - a lane change moves the YOU emphasis and requests nothing; moving an enemy to another row asks again with the new lane
 *  - a failed page dims that enemy in the `vs` strip (retry asks for that enemy only) and the rows stay; Refresh asks for all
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
import { startLolalyticsServer, TEST_CERT_FINGERPRINT, type LolalyticsServer } from "./lolalytics-server.ts";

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
const section = () => page.getByRole("region", { name: "Counter picks" });
const debugAddEnemy = async (name: string) => {
  await tab("Settings").click();
  const debug = page.getByRole("region", { name: "Debug" });
  await debug.getByLabel("Debug champion").fill(name);
  await debug.getByRole("option").first().click();
  await debug.getByRole("button", { name: "Add enemy" }).click();
  await tab("Viewers").click();
};
const row = (lane: string) => section().locator(`.cp-row[data-lane="${lane}"]`);
const chip = (status: string) => section().locator(`.cp-vs-chip[data-status="${status}"]`);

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
  // Five rows, TOP to SUP, my predicted lane emphasized; Fiddlesticks (9) is the best counter in every lane of the synthetic data.
  await expect(section().locator(".cp-row")).toHaveCount(5);
  await expect(section().locator(".cp-row[data-mine]")).toHaveAttribute("data-lane", "top");
  await expect(row("top").locator(".you")).toHaveText("YOU");
  for (const lane of ["top", "jungle", "middle", "bottom", "support"]) await expect(row(lane).locator(".cp-icon").first()).toHaveAttribute("data-cp-id", "9");
  await expect(row("jungle").locator(".cp-enemy-none")).toHaveCount(1); // no enemy there yet
  await expect(section().locator(".cp-vs-chip")).toHaveCount(1);
  await expect(section().getByLabel("Lane for counter picks")).toHaveValue("auto");
  await expect(section().getByLabel("Lane for counter picks").locator("option").first()).toHaveText("Auto (Top)");
});

test("a second enemy opens a second page; nothing already known is requested again; no q-data.json and no counters page is ever requested", async () => {
  await debugAddEnemy("zed"); // Jungle row
  await expect(section().locator(".cp-vs-chip")).toHaveCount(2);
  await expect.poll(() => site.counterHits.length, { timeout: 20_000 }).toBe(2);
  expect(site.counterHits[1]).toBe("/lol/zed/build/?lane=jungle");
  await expect(chip("ok")).toHaveCount(2, { timeout: 20_000 });
  await expect(row("jungle").locator(".cp-icon").first()).toBeVisible();
  await page.waitForTimeout(2500);
  expect(site.counterHits).toHaveLength(2); // ahri was served from the renderer's results / main's cache
  expect([...site.hits.keys()].filter((k) => k.includes("q-data"))).toEqual([]);
  expect(site.oldCounterHits).toEqual([]);
  grabScreen("counter-picks-two-enemies");
});

test("a failed page dims that enemy in the vs strip and the rows stay; its retry asks for that enemy only; Refresh asks for every enemy", async () => {
  site.counterFail.add("jinx");
  await debugAddEnemy("jinx"); // Mid row
  await expect(chip("failed")).toHaveCount(1, { timeout: 25_000 });
  await expect(chip("failed")).toHaveAttribute("title", /Jinx/);
  await expect(row("top").locator(".cp-icon").first()).toBeVisible();
  await expect(section().locator(".cp-row")).toHaveCount(5);
  expect((await diag()).failures).toBeGreaterThanOrEqual(1);
  await page.screenshot({ path: `${shots}counter-picks-one-failed.png` });
  const one = site.counterHits.length;
  await chip("failed").click();
  await expect.poll(() => site.counterHits.length, { timeout: 30_000 }).toBe(one + 1);
  expect(site.counterHits[one]).toBe("/lol/jinx/build/?lane=middle");
  await expect(chip("failed")).toHaveCount(1, { timeout: 25_000 });
  site.counterFail.delete("jinx");
  const before = site.counterHits.length;
  await section().getByRole("button", { name: "Refresh counter picks" }).click();
  await expect.poll(() => site.counterHits.length, { timeout: 30_000 }).toBe(before + 3); // forced: all three enemies
  await expect(chip("ok")).toHaveCount(3, { timeout: 25_000 });
});

test("choosing another lane moves the YOU emphasis and requests nothing", async () => {
  const before = site.counterHits.length;
  await section().getByLabel("Lane for counter picks").selectOption("middle");
  await expect(section().locator(".cp-row[data-mine]")).toHaveAttribute("data-lane", "middle");
  await expect(section().locator(".cp-row .you")).toHaveCount(1);
  await page.waitForTimeout(2500);
  expect(site.counterHits).toHaveLength(before);
  await section().getByLabel("Lane for counter picks").selectOption("auto");
  await expect(section().locator(".cp-row[data-mine]")).toHaveAttribute("data-lane", "top");
  await page.waitForTimeout(1000);
  expect(site.counterHits).toHaveLength(before);
});

test("an enemy moved to another row is asked for again with the new lane", async () => {
  const before = site.counterHits.length;
  await page.locator('.matchup-row[data-lane="top"] .side.enemy .champ-btn').dragTo(page.locator('.matchup-row[data-lane="bottom"] .side.enemy'));
  await expect.poll(() => site.counterHits.length, { timeout: 30_000 }).toBe(before + 1);
  expect(site.counterHits[before]).toBe("/lol/ahri/build/?lane=bottom");
  await expect(row("bottom").locator(".cp-enemy")).toHaveAttribute("title", /Ahri/);
  await expect(chip("ok")).toHaveCount(3, { timeout: 25_000 });
  expect(site.oldCounterHits).toEqual([]);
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
  // On again: the hidden view comes back when asked.
  await tab("Settings").click();
  await page.getByRole("region", { name: "Counter picks" }).getByRole("switch").click();
  await tab("Viewers").click();
  // The renderer still holds the tables it had (30 min): they show at once. Main forgot its cache, so a refresh opens the view again.
  await expect(row("top").locator(".cp-icon").first()).toBeVisible({ timeout: 25_000 });
  await section().getByRole("button", { name: "Refresh counter picks" }).click();
  await expect.poll(async () => (await diag()).hasView, { timeout: 25_000 }).toBe(true);
  expect(await diag()).toMatchObject({ enabled: true, debugger: true });
});
