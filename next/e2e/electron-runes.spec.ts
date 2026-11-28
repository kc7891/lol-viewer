/**
 * Rune import in the real app (M-044), against the fake LCU (writes accepted) and the synthetic scenarios/rune-import.jsonl.
 * The external views show the committed LoLalytics fixture, served by a test-side https handler on the views' session
 * (nothing in the app is changed for it, and nothing leaves the machine).
 *  - setting off (default): no Runes row, runes:apply is refused, nothing is scanned
 *  - setting on: the row becomes ready by itself, nothing is read while nothing happens, pressing writes DELETE -> POST -> PATCH
 *  - a real click on the Most Common tab (sendInputEvent) updates the row without polling
 *  - a page whose layout "changed" is explained (reason, popover above the page, diagnostics), the wrong champion stops
 *  - in game nothing is written, even when main is asked directly
 * LOL_LIVE_CLIENT_URL is not set: the game's port 2999 is closed here, which the write gate needs (packages/lcu).
 */
import { _electron as electron, expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "node:net";
import { LIVE_CLIENT_PORT_TIMEOUT_MS, liveClientPortState } from "../packages/lcu/src/index.ts";
import { parseScenario } from "../packages/core/src/index.ts";
import { PICK_MUTATION_SCRIPT, withoutSummary } from "../packages/core/src/runes/test-helpers.ts";
import { startFakeLcu, type FakeLcu } from "../tools/fake-lcu/src/server.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const shots = fileURLToPath(new URL("./screenshots/electron/", import.meta.url));
mkdirSync(shots, { recursive: true });

const lines = parseScenario(readFileSync(`${root}/scenarios/rune-import.jsonl`, "utf8"));
const winHtml = readFileSync(`${root}/packages/core/src/runes/fixtures/lolalytics-aatrox-build-win.html`, "utf8");
const pages = { aatrox: winHtml, darius: withoutSummary(winHtml) }; // Darius: a page whose layout "changed"

const userData = mkdtempSync(join(tmpdir(), "lol-viewer-e2e-"));
let app: ElectronApplication;
let page: Page;
let fake: FakeLcu;

function grabScreen(name: string) {
  try {
    if (process.platform === "linux") execFileSync("import", ["-window", "root", `${shots}${name}.png`]);
  } catch {
    /* no screen grabber available: skip */
  }
}

// One apply = up to 3 gated writes; on Windows each waits ~1-2 s for the refused Live Client port probe.
const APPLY_WAIT_MS = 20_000;
const tab = (name: string) => page.getByRole("button", { name, exact: true });
const runeSwitch = () => page.getByRole("region", { name: "Rune import" }).getByRole("switch", { name: "Show a Runes button on LoLalytics build pages" });
const pane = (champion: string) => page.locator(`article[aria-label="${champion} viewer"]`);
const row = (champion: string) => pane(champion).locator(".runes-row");
const scans = () => app.evaluate(() => (globalThis as any).__lolViewer.runes.stats.scans as number);
const toast = () => page.locator(".toast").last();
const apply = (viewId = "viewer-1") => page.evaluate((id) => (window as any).lolViewer.runes.apply({ viewId: id }) as Promise<any>, viewId);

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  fake = await startFakeLcu({ lines, autoplay: false, acceptWrites: true });
  fake.advanceTo(0); // Lobby, the rune pages
  const exe = process.env.LOL_VIEWER_EXE;
  const sandboxArgs = process.platform === "linux" ? ["--no-sandbox"] : [];
  app = await electron.launch({
    ...(exe ? { executablePath: exe, args: sandboxArgs } : { args: [...sandboxArgs, `${root}/apps/desktop`] }),
    env: { ...process.env, LOL_LCU_LOCKFILE: fake.lockfilePath, LOL_VIEWER_E2E: "1", LOL_VIEWER_USER_DATA_DIR: userData },
  });
  // Before any view opens: LoLalytics build pages come from the fixture, everything else is a 404.
  await app.evaluate(({ session }, pages) => {
    session.fromPartition("persist:external").protocol.handle("https", (req) => {
      const u = new URL(req.url);
      const m = /^\/lol\/([a-z0-9]+)\/build\/?$/.exec(u.pathname);
      const html = u.hostname === "lolalytics.com" && m ? (pages as Record<string, string>)[m[1]!] : undefined;
      if (html) return new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } });
      return new Response("", { status: 404 });
    });
  }, pages);
  page = await app.firstWindow();
  await page.setViewportSize({ width: 1500, height: 1000 });
});

test.afterAll(async () => {
  await app?.close();
  await fake?.close();
});

// Runs on Windows CI too (next-windows.yml runs every electron spec): a refused connect to a closed loopback port must
// come back as "closed" before the probe's timeout there (Windows takes ~1-2 s to refuse), or every write would be blocked.
test("the write gate sees a closed loopback port as closed within its timeout", async () => {
  const srv = createServer().listen(0, "127.0.0.1");
  await new Promise((r) => srv.once("listening", r));
  const port = (srv.address() as { port: number }).port;
  await new Promise((r) => srv.close(r));
  const t0 = Date.now();
  expect(await liveClientPortState(`https://127.0.0.1:${port}`)).toBe("closed");
  const ms = Date.now() - t0;
  test.info().annotations.push({ type: "refused-connect-ms", description: String(ms) });
  expect(ms).toBeLessThan(LIVE_CLIENT_PORT_TIMEOUT_MS);
});

test("setting off (default): no Runes row, runes:apply is refused, nothing is scanned", async () => {
  await expect(page.locator(".conn")).toHaveAttribute("data-status", "connected", { timeout: 15_000 });
  fake.advanceTo(1000); // ChampSelect, my pick is Aatrox: its viewer opens
  await expect(pane("Aatrox")).toBeVisible({ timeout: 15_000 });
  await expect(page.locator(".runes-row")).toHaveCount(0);
  expect(await apply()).toEqual({ status: "error", error: "disabled" });
  await page.waitForTimeout(1500);
  expect(await scans()).toBe(0);
  expect(fake.acceptedWrites).toEqual([]);
  expect(fake.rejectedWrites).toEqual([]);
});

test("setting on: the row becomes ready by itself and then nothing is read", async () => {
  await tab("Settings").click();
  await runeSwitch().click();
  await expect(runeSwitch()).toBeChecked();
  await tab("Viewers").click();
  const r = row("Aatrox");
  await expect(r).toHaveAttribute("data-ready", "true", { timeout: 15_000 });
  await expect(r.getByRole("button", { name: "Apply runes: Highest Win" })).toHaveText("Runes · Highest Win");
  await expect(r.locator(".runes-detail")).toHaveText("Conqueror + Resolve · Flash + Ignite");
  await expect(r.locator(".runes-status")).toHaveCount(0);
  const before = await scans();
  await page.waitForTimeout(3000);
  expect(await scans()).toBe(before); // no polling
});

test("pressing Runes writes DELETE, POST and PATCH; pressing again changes nothing", async () => {
  await row("Aatrox").getByRole("button", { name: "Apply runes: Highest Win" }).click();
  await expect(toast()).toHaveText("Applied Highest Win Build: Conqueror + Resolve, Ignite + Flash", { timeout: APPLY_WAIT_MS });
  expect(fake.acceptedWrites.map((w) => [w.method, w.path, w.body])).toEqual([
    ["DELETE", "/lol-perks/v1/pages/51", null],
    ["POST", "/lol-perks/v1/pages", { name: "LoL Viewer", primaryStyleId: 8000, subStyleId: 8400, selectedPerkIds: [8010, 9111, 9104, 8299, 8444, 8451, 5008, 5008, 5013], current: true }],
    ["PATCH", "/lol-champ-select/v1/session/my-selection", { spell1Id: 14, spell2Id: 4 }],
  ]);
  expect(fake.rejectedWrites).toEqual([]);
  await expect(row("Aatrox")).toHaveAttribute("data-ready", "true");
  grabScreen("runes-ready");
  await row("Aatrox").getByRole("button", { name: "Apply runes: Highest Win" }).click();
  await expect(toast()).toHaveText("Already set: Conqueror + Resolve, Ignite + Flash", { timeout: APPLY_WAIT_MS });
  expect(fake.acceptedWrites).toHaveLength(3);
});

test("a real click on the Most Common tab updates the row without polling", async () => {
  // The fixture has no JS: this listener stands in for what the page does on a click.
  await app.evaluate(({ webContents }, code) => {
    const lv = webContents.getAllWebContents().find((w) => w.getURL().startsWith("https://lolalytics.com/lol/aatrox/build"))!;
    return lv.executeJavaScript(`document.querySelector('[data-type="pick"]').addEventListener('click', () => { ${code} })`);
  }, PICK_MUTATION_SCRIPT);
  const rect = JSON.parse(
    await app.evaluate(({ webContents }) => {
      const lv = webContents.getAllWebContents().find((w) => w.getURL().startsWith("https://lolalytics.com/lol/aatrox/build"))!;
      return lv.executeJavaScript(`JSON.stringify(document.querySelector('[data-type="pick"]').getBoundingClientRect())`) as Promise<string>;
    }),
  ) as { x: number; y: number; width: number; height: number };
  const x = Math.round(rect.x + rect.width / 2);
  const y = Math.round(rect.y + rect.height / 2);
  const before = await scans();
  await app.evaluate(({ webContents }, p) => {
    const lv = webContents.getAllWebContents().find((w) => w.getURL().startsWith("https://lolalytics.com/lol/aatrox/build"))!;
    lv.sendInputEvent({ type: "mouseDown", x: p.x, y: p.y, button: "left", clickCount: 1 });
    lv.sendInputEvent({ type: "mouseUp", x: p.x, y: p.y, button: "left", clickCount: 1 });
  }, { x, y });
  const r = row("Aatrox");
  await expect(r.getByRole("button", { name: "Apply runes: Most Common" })).toHaveText("Runes · Most Common", { timeout: 2000 });
  await expect(r.locator(".runes-detail")).toHaveText("Conqueror + Resolve · Flash + Teleport");
  await page.waitForTimeout(3000);
  const grew = (await scans()) - before;
  expect(grew).toBeGreaterThanOrEqual(1);
  expect(grew).toBeLessThanOrEqual(2);
  const settled = await scans();
  await page.waitForTimeout(3000);
  expect(await scans()).toBe(settled);

  const writes = fake.acceptedWrites.length;
  await r.getByRole("button", { name: "Apply runes: Most Common" }).click();
  await expect(toast()).toHaveText("Applied Most Common Build: Conqueror + Resolve, Teleport + Flash", { timeout: APPLY_WAIT_MS });
  const fresh = fake.acceptedWrites.slice(writes);
  expect(fresh.map((w) => w.method)).toEqual(["DELETE", "POST", "PATCH"]);
  expect(fresh[1]!.body).toMatchObject({ selectedPerkIds: [8010, 9101, 9104, 8299, 8444, 8451, 5008, 5008, 5013] });
  expect(fresh[2]!.body).toEqual({ spell1Id: 12, spell2Id: 4 });
  const live = (await (await fetch(`http://127.0.0.1:${fake.port}/lol-perks/v1/pages`, { headers: { Authorization: "Basic " + Buffer.from(`riot:${fake.password}`).toString("base64") } })).json()) as { name: string }[];
  expect(live.filter((p) => p.name === "LoL Viewer")).toHaveLength(1);
});

test("a page whose layout changed is explained, and the wrong champion stops", async () => {
  fake.advanceTo(5000); // I hover Darius: his viewer opens on the page without a rune summary
  const d = row("Darius");
  await expect(d).toHaveAttribute("data-blocked", "summary-not-found", { timeout: 15_000 });
  await expect(d.getByRole("button", { name: "Apply runes" })).toHaveAttribute("aria-disabled", "true");
  await expect(d.locator(".runes-status")).toHaveAttribute("data-kind", "warn");
  await expect(d.locator(".runes-detail")).toHaveText("Rune summary not found · summary-not-found");
  await d.locator(".runes-status").focus();
  const tip = page.getByRole("tooltip");
  await expect(tip).toBeVisible();
  await expect(tip).toContainText("summary-not-found");
  await expect(tip).toContainText("Rune summary not found on this LoLalytics page");
  const t = (await tip.boundingBox())!;
  const rb = (await d.boundingBox())!;
  expect(t.y + t.height).toBeLessThanOrEqual(rb.y); // above the row: never over the external page
  await d.getByRole("button", { name: "Copy rune detection diagnostics" }).click();
  const readClip = () => app.evaluate(({ clipboard }) => clipboard.readText());
  await expect.poll(readClip, { timeout: 5000 }).toContain("summary-not-found");
  const clip = await readClip();
  expect(clip).toContain("summary-not-found");
  expect(clip).toContain("/lol/darius/build/");
  expect(clip).not.toContain("?lane");
  await expect(row("Aatrox")).toHaveAttribute("data-blocked", "wrong-champion");
  await expect(row("Aatrox").locator(".runes-detail")).toHaveText("Wrong champion");
  const writes = fake.acceptedWrites.length;
  expect(await apply("viewer-1")).toMatchObject({ status: "error", error: "champion-mismatch", pageChampionId: 266, myChampionId: 122 });
  expect(fake.acceptedWrites).toHaveLength(writes);
  await d.locator(".runes-status").focus();
  grabScreen("runes-not-detected");
});

test("in game nothing is written, even when main is asked directly", async () => {
  const writes = fake.acceptedWrites.length;
  fake.advanceTo(9000);
  await expect(row("Aatrox")).toHaveAttribute("data-blocked", "in-game", { timeout: 15_000 });
  await expect(row("Darius")).toHaveAttribute("data-blocked", "in-game");
  await row("Darius").locator(".runes-status").focus();
  const tip = page.getByRole("tooltip");
  await expect(tip.locator(".runes-reason")).toHaveText([/^In game/, /^Rune summary not found/]);
  grabScreen("runes-in-game");
  expect(await apply("viewer-1")).toEqual({ status: "error", error: "game-in-progress" });
  expect(fake.acceptedWrites).toHaveLength(writes);
  expect(fake.rejectedWrites).toEqual([]);
});

test("one scan takes a moment (measured, not asserted)", async () => {
  const ms = await app.evaluate(async () => {
    const views = (globalThis as any).__lolViewer.views;
    const v = views.describe().find((x: { url: string }) => x.url.startsWith("https://lolalytics.com/lol/aatrox/build"));
    const times: number[] = [];
    for (let i = 0; i < 10; i++) {
      const t0 = performance.now();
      await views.scanLolalytics(v.viewId);
      times.push(performance.now() - t0);
    }
    times.sort((a, b) => a - b);
    return times[5]!;
  });
  test.info().annotations.push({ type: "scan-median-ms", description: ms.toFixed(1) });
});
