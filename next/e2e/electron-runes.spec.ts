/**
 * Rune import in the real app (M-044, M-045), against the fake LCU (writes accepted) and the synthetic scenarios/rune-import.jsonl.
 * The external views load the committed LoLalytics state fixtures from a LOCAL https server (e2e/lolalytics-server.ts) that
 * stands in for lolalytics.com: the browser is pointed at it with --host-resolver-rules, the views' session accepts only its
 * test certificate and goes direct (no proxy), and every other host is unresolvable. Nothing leaves the machine and CI needs no
 * network. The app is not changed for any of this (only this harness adds launch flags and session settings).
 *  - setting off (default): no debugger is attached, nothing is read, runes:apply / runes:reload are refused
 *  - setting on: the debugger is attached (Fetch domain only); the data of a page the view loaded before is fetched once;
 *    pages loaded afterwards are read from the view's own response (no extra request); ads and time change nothing
 *  - pressing Highest Win / Most Common writes DELETE -> POST -> PATCH of that build
 *  - in-site navigation (history.pushState after a q-data.json fetch) is read without an extra request
 *  - a page without build data is explained, Reload reads it again; a lost debugger falls back to one fetch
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
import { parseScenario, readLolalyticsState } from "../packages/core/src/index.ts";
import { stateHtml } from "../packages/core/src/runes/test-helpers.ts";
import { startFakeLcu, type FakeLcu } from "../tools/fake-lcu/src/server.ts";
import { startLolalyticsServer, TEST_CERT_FINGERPRINT, type LolalyticsServer } from "./lolalytics-server.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const shots = fileURLToPath(new URL("./screenshots/electron/", import.meta.url));
mkdirSync(shots, { recursive: true });

const lines = parseScenario(readFileSync(`${root}/scenarios/rune-import.jsonl`, "utf8"));
const userData = mkdtempSync(join(tmpdir(), "lol-viewer-e2e-"));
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

// One apply = up to 3 gated writes; on Windows each waits ~1-2 s for the refused Live Client port probe.
const APPLY_WAIT_MS = 20_000;
const tab = (name: string) => page.getByRole("button", { name, exact: true });
const runeSwitch = () => page.getByRole("region", { name: "Rune import" }).getByRole("switch", { name: "Show a Runes button on LoLalytics build pages" });
const pane = (champion: string) => page.locator(`article[aria-label="${champion} viewer"]`);
const row = (champion: string) => pane(champion).locator(".runes-row");
const winBtn = (champion: string) => row(champion).getByRole("button", { name: "Apply runes: Highest Win" });
const pickBtn = (champion: string) => row(champion).getByRole("button", { name: "Apply runes: Most Common" });
const reloadBtn = (champion: string) => row(champion).getByRole("button", { name: "Reload the LoLalytics page" });
const toast = () => page.locator(".toast").last();
const apply = (build: "win" | "pick", viewId = "viewer-1") =>
  page.evaluate((a) => (window as any).lolViewer.runes.apply({ viewId: a.viewId, build: a.build }) as Promise<any>, { viewId, build });

type Counters = { intercepted: number; fetches: number; pageReads: number; paused: number; read: number; continued: number };
/** The monitor's and the interceptor's counters (LOL_VIEWER_E2E diagnostics). */
const counters = () =>
  app.evaluate(() => {
    const r = (globalThis as any).__lolViewer.runes;
    const i = r.intercept?.stats ?? { paused: 0, read: 0, continued: 0 };
    return { ...r.stats, ...i } as Counters;
  });
const hasIntercept = () => app.evaluate(() => (globalThis as any).__lolViewer.runes.intercept !== null);
/** Which LoLalytics views have the debugger attached (by URL path). */
const attached = () =>
  app.evaluate(({ webContents }) =>
    webContents
      .getAllWebContents()
      .filter((w) => w.getURL().startsWith("https://lolalytics.com/"))
      .map((w) => [new URL(w.getURL()).pathname, w.debugger.isAttached()] as [string, boolean]),
  );
/** Run code in the page's main world (the E2E only: the app never does this). */
const inPage = (path: string, code: string) =>
  app.evaluate(({ webContents }, a) => {
    const wc = webContents.getAllWebContents().find((w) => w.getURL().startsWith(`https://lolalytics.com${a.path}`))!;
    return wc.executeJavaScript(a.code);
  }, { path, code });
/** Records every attribute change of the Runes rows from now on (the row must not flicker). */
const startRecording = () =>
  page.evaluate(() => {
    const w = window as any;
    w.__rowChanges = [];
    w.__rowObserver?.disconnect();
    w.__rowObserver = new MutationObserver((list) => list.forEach((m) => w.__rowChanges.push(`${m.attributeName}`)));
    document.querySelectorAll(".runes-row").forEach((el) => w.__rowObserver.observe(el, { attributes: true }));
  });
const changes = () => page.evaluate(() => (window as any).__rowChanges as string[]);

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  site = await startLolalyticsServer();
  fake = await startFakeLcu({ lines, autoplay: false, acceptWrites: true });
  fake.advanceTo(0); // Lobby, the rune pages
  const exe = process.env.LOL_VIEWER_EXE;
  const sandboxArgs = process.platform === "linux" ? ["--no-sandbox"] : [];
  // lolalytics.com is the local server; every other host cannot be resolved (nothing leaves the machine).
  const hostRules = `--host-resolver-rules=MAP lolalytics.com 127.0.0.1:${site.port}, MAP www.lolalytics.com 127.0.0.1:${site.port}, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost`;
  app = await electron.launch({
    ...(exe ? { executablePath: exe, args: [...sandboxArgs, hostRules] } : { args: [...sandboxArgs, hostRules, `${root}/apps/desktop`] }),
    env: { ...process.env, LOL_LCU_LOCKFILE: fake.lockfilePath, LOL_VIEWER_E2E: "1", LOL_VIEWER_USER_DATA_DIR: userData },
  });
  // Before any view opens: the external views' session goes direct and accepts only the test server's certificate.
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

test("setting off (default): no Runes row, nothing attached or read, apply and reload are refused", async () => {
  await expect(page.locator(".conn")).toHaveAttribute("data-status", "connected", { timeout: 15_000 });
  fake.advanceTo(1000); // ChampSelect, my pick is Aatrox: its viewer opens
  await expect(pane("Aatrox")).toBeVisible({ timeout: 15_000 });
  await expect.poll(() => site.hits.get("/lol/aatrox/build/") ?? 0, { timeout: 15_000 }).toBeGreaterThanOrEqual(1);
  await expect(page.locator(".runes-row")).toHaveCount(0);
  expect(await apply("win")).toEqual({ status: "error", error: "disabled" });
  expect(await page.evaluate(() => (window as any).lolViewer.runes.reload({ viewId: "viewer-1" }))).toBeUndefined();
  await page.waitForTimeout(1500);
  expect(await hasIntercept()).toBe(false);
  expect((await attached()).every(([, on]) => !on)).toBe(true);
  expect(await counters()).toMatchObject({ intercepted: 0, fetches: 0, paused: 0 });
  expect(fake.acceptedWrites).toEqual([]);
  expect(fake.rejectedWrites).toEqual([]);
});

test("setting on: the debugger is attached, the page loaded before is fetched once, both buttons are ready", async () => {
  const before = site.hits.get("/lol/aatrox/build/") ?? 0;
  await tab("Settings").click();
  await runeSwitch().click();
  await expect(runeSwitch()).toBeChecked();
  await tab("Viewers").click();
  const r = row("Aatrox");
  await expect(r).toHaveAttribute("data-mode", "ready", { timeout: 15_000 });
  await expect(winBtn("Aatrox")).toHaveText("Highest Win");
  await expect(pickBtn("Aatrox")).toHaveText("Most Common");
  await expect(winBtn("Aatrox")).toHaveAttribute("aria-disabled", "false");
  await expect(pickBtn("Aatrox")).toHaveAttribute("aria-disabled", "false");
  await expect(r.locator(".runes-detail")).toHaveText("Highest Win: Conqueror + Resolve · Flash + Ignite");
  await expect(r.locator(".runes-status")).toHaveCount(0);
  expect(await attached()).toEqual([["/lol/aatrox/build/", true]]);
  expect(await counters()).toMatchObject({ fetches: 1, intercepted: 0 });
  expect(site.hits.get("/lol/aatrox/build/")).toBe(before + 1);
  grabScreen("runes-ready");
  // reading the fixture is fast (measured, not asserted)
  const t0 = performance.now();
  for (let i = 0; i < 10; i++) readLolalyticsState(stateHtml(), "document", "https://lolalytics.com/lol/aatrox/build/?lane=top");
  test.info().annotations.push({ type: "parse-ms-per-read", description: ((performance.now() - t0) / 10).toFixed(2) });
});

test("Reopen reads the page from the view's own response: no extra request, no flicker", async () => {
  await startRecording();
  const before = await counters();
  const hits = site.hits.get("/lol/aatrox/build/") ?? 0;
  await pane("Aatrox").getByRole("button", { name: "Reopen page" }).click();
  await expect.poll(async () => (await counters()).intercepted, { timeout: 10_000 }).toBe(before.intercepted + 1);
  await expect.poll(() => site.hits.get("/lol/aatrox/build/") ?? 0).toBe(hits + 1); // the page itself, once
  await page.waitForTimeout(1000);
  const after = await counters();
  expect(after.fetches).toBe(before.fetches);
  expect(after.paused).toBeGreaterThan(before.paused);
  expect(await changes()).toEqual([]); // the last result stayed in place the whole time
  await expect(row("Aatrox")).toHaveAttribute("data-mode", "ready");
});

test("ads change nothing: the ad frame reloads, nothing is paused, read or fetched, the row never changes", async () => {
  await startRecording();
  const before = await counters();
  const ad = site.hits.get("/ad-frame.html") ?? 0;
  const t0 = Date.now();
  await page.waitForTimeout(5000);
  expect((site.hits.get("/ad-frame.html") ?? 0) - ad).toBeGreaterThanOrEqual(3);
  expect(await counters()).toEqual(before);
  expect(await changes()).toEqual([]);
  await expect(row("Aatrox")).toHaveAttribute("data-mode", "ready");
  test.info().annotations.push({ type: "ad-watch-ms", description: String(Date.now() - t0) });
});

test("pressing Highest Win writes DELETE, POST and PATCH; again changes nothing; Most Common writes its own runes", async () => {
  await winBtn("Aatrox").click();
  await expect(toast()).toHaveText("Applied Highest Win Build: Conqueror + Resolve, Ignite + Flash", { timeout: APPLY_WAIT_MS });
  expect(fake.acceptedWrites.map((w) => [w.method, w.path, w.body])).toEqual([
    ["DELETE", "/lol-perks/v1/pages/51", null],
    ["POST", "/lol-perks/v1/pages", { name: "LoL Viewer", primaryStyleId: 8000, subStyleId: 8400, selectedPerkIds: [8010, 9111, 9104, 8299, 8444, 8451, 5008, 5008, 5013], current: true }],
    ["PATCH", "/lol-champ-select/v1/session/my-selection", { spell1Id: 14, spell2Id: 4 }],
  ]);
  expect(fake.rejectedWrites).toEqual([]);
  await expect(row("Aatrox")).toHaveAttribute("data-mode", "ready");
  await winBtn("Aatrox").click();
  await expect(toast()).toHaveText("Already set: Conqueror + Resolve, Ignite + Flash", { timeout: APPLY_WAIT_MS });
  expect(fake.acceptedWrites).toHaveLength(3);

  const writes = fake.acceptedWrites.length;
  await pickBtn("Aatrox").click();
  await expect(toast()).toHaveText(/^Applied Most Common Build: Conqueror \+ Resolve, /, { timeout: APPLY_WAIT_MS });
  const fresh = fake.acceptedWrites.slice(writes);
  expect(fresh.map((w) => w.method)).toEqual(["DELETE", "POST"]); // the spells are the same: no PATCH
  expect(fresh[1]!.body).toMatchObject({ selectedPerkIds: [8010, 9111, 9105, 8299, 8473, 8453, 5008, 5008, 5001] });
  const live = (await (await fetch(`http://127.0.0.1:${fake.port}/lol-perks/v1/pages`, { headers: { Authorization: "Basic " + Buffer.from(`riot:${fake.password}`).toString("base64") } })).json()) as { name: string }[];
  expect(live.filter((p) => p.name === "LoL Viewer")).toHaveLength(1);
});

test("in-site navigation: q-data.json is read from the view's response, a prefetch is kept, no extra request", async () => {
  await page.mouse.move(5, 5); // the pointer is no longer on a Runes button (its summary would show instead)
  const before = await counters();
  // Qwik City reads q-data.json and then changes the URL without a load; the page's own code does it here (E2E only).
  await inPage("/lol/aatrox/build/", `fetch("/lol/aatrox/build/q-data.json?lane=jungle").then(() => history.pushState({}, "", "/lol/aatrox/build/?lane=jungle"))`);
  await expect(row("Aatrox").locator(".runes-detail")).toHaveText("Highest Win: Conqueror + Resolve · Flash + Teleport", { timeout: 10_000 }); // q-data's Highest Win
  let now = await counters();
  expect(now.intercepted).toBe(before.intercepted + 1);
  expect(now.fetches).toBe(before.fetches);
  // a prefetch (the pointer over a link) changes nothing on screen
  await inPage("/lol/aatrox/build/", `fetch("/lol/aatrox/build/q-data.json?lane=support").then(() => 1)`);
  await expect.poll(async () => (await counters()).intercepted).toBe(before.intercepted + 2);
  await expect(row("Aatrox")).toHaveAttribute("data-mode", "ready");
  // ... and is used when the URL changes to it
  await inPage("/lol/aatrox/build/", `history.pushState({}, "", "/lol/aatrox/build/?lane=support")`);
  await page.waitForTimeout(800);
  now = await counters();
  expect(now.intercepted).toBe(before.intercepted + 2);
  expect(now.fetches).toBe(before.fetches);
  await expect(row("Aatrox")).toHaveAttribute("data-mode", "ready");
  await expect(row("Aatrox").locator(".runes-status")).toHaveCount(0);
});

test("a page without build data is explained; Reload reads it again; nothing is read by itself", async () => {
  fake.advanceTo(5000); // I hover Darius: his viewer opens on the page whose state is gone
  const d = row("Darius");
  await expect(d).toHaveAttribute("data-blocked", "state-not-found", { timeout: 15_000 });
  await expect(d).toHaveAttribute("data-mode", "reload");
  await expect(winBtn("Darius")).toHaveAttribute("aria-disabled", "true");
  await expect(pickBtn("Darius")).toHaveAttribute("aria-disabled", "true");
  await expect(reloadBtn("Darius")).toBeVisible();
  await expect(d.locator(".runes-status")).toHaveAttribute("data-kind", "warn");
  await expect(d.locator(".runes-detail")).toContainText("Build data not found · state-not-found/no-script");
  await d.locator(".runes-status").focus();
  const tip = page.locator(".runes-reasons:not([hidden])");
  await expect(tip).toBeVisible();
  await expect(tip).toContainText("state-not-found/no-script");
  await expect(tip).toContainText("Couldn't find the build data in this LoLalytics page");
  const t = (await tip.boundingBox())!;
  const head = (await pane("Darius").locator(".pane-head").boundingBox())!;
  expect(t.y + t.height).toBeLessThanOrEqual(head.y + head.height); // never over the external page
  await d.getByRole("button", { name: "Copy rune detection diagnostics" }).click();
  const readClip = () => app.evaluate(({ clipboard }) => clipboard.readText());
  await expect.poll(readClip, { timeout: 5000 }).toContain("state-not-found/no-script");
  const clip = await readClip();
  expect(clip).toContain("/lol/darius/build/");
  expect(clip).not.toContain("?lane");
  await expect(row("Aatrox")).toHaveAttribute("data-blocked", "wrong-champion");
  await expect(row("Aatrox").locator(".runes-detail")).toHaveText("Wrong champion");
  const writes = fake.acceptedWrites.length;
  expect(await apply("win", "viewer-1")).toMatchObject({ status: "error", error: "champion-mismatch", pageChampionId: 266, myChampionId: 122 });
  expect(fake.acceptedWrites).toHaveLength(writes);
  grabScreen("runes-no-data");

  // The site is "fixed": nothing happens by itself ...
  site.pages.darius = () => stateHtml({ championId: 122 });
  const before = await counters();
  await page.waitForTimeout(1500);
  await expect(d).toHaveAttribute("data-blocked", "state-not-found");
  expect(await counters()).toEqual(before);
  // ... until Reload: the view loads the page again and the response is read (no extra request)
  await reloadBtn("Darius").click();
  await expect(d).toHaveAttribute("data-mode", "ready", { timeout: 10_000 });
  const after = await counters();
  expect(after.intercepted).toBe(before.intercepted + 1);
  expect(after.fetches).toBe(before.fetches);
  await expect(winBtn("Darius")).toHaveAttribute("aria-disabled", "false");
  await expect(reloadBtn("Darius")).toHaveCount(0);
});

test("a lost debugger: the next in-site move without data falls back to one fetch", async () => {
  expect(await app.evaluate(() => (globalThis as any).__lolViewer.runes.intercept.active("viewer-2"))).toBe(true);
  await app.evaluate(({ webContents }) => {
    const wc = webContents.getAllWebContents().find((w) => w.getURL().startsWith("https://lolalytics.com/lol/darius/build/"))!;
    wc.debugger.detach();
  });
  await expect.poll(() => app.evaluate(() => (globalThis as any).__lolViewer.runes.intercept.active("viewer-2"))).toBe(false);
  const before = await counters();
  const hits = site.hits.get("/lol/darius/build/") ?? 0;
  await inPage("/lol/darius/build/", `history.pushState({}, "", "/lol/darius/build/?lane=top&tier=gold")`);
  await expect.poll(async () => (await counters()).fetches).toBe(before.fetches + 1);
  await expect.poll(() => site.hits.get("/lol/darius/build/") ?? 0).toBe(hits + 1);
  await page.waitForTimeout(800);
  expect((await counters()).fetches).toBe(before.fetches + 1);
  await expect(row("Darius")).toHaveAttribute("data-mode", "ready");
});

test("in game nothing is written, even when main is asked directly", async () => {
  const writes = fake.acceptedWrites.length;
  fake.advanceTo(9000);
  await expect(row("Aatrox")).toHaveAttribute("data-blocked", "in-game", { timeout: 15_000 });
  await expect(row("Darius")).toHaveAttribute("data-blocked", "in-game");
  for (const champ of ["Aatrox", "Darius"]) {
    await expect(winBtn(champ)).toHaveAttribute("aria-disabled", "true");
    await expect(pickBtn(champ)).toHaveAttribute("aria-disabled", "true");
  }
  await row("Darius").locator(".runes-status").focus();
  await expect(page.locator(".runes-reasons:not([hidden])").locator(".runes-reason")).toHaveText([/^In game/]);
  grabScreen("runes-in-game");
  expect(await apply("win", "viewer-1")).toEqual({ status: "error", error: "game-in-progress" });
  expect(await apply("pick", "viewer-1")).toEqual({ status: "error", error: "game-in-progress" });
  expect(fake.acceptedWrites).toHaveLength(writes);
  expect(fake.rejectedWrites).toEqual([]);
});

test("setting off again: the debugger is detached from every view and nothing is read any more", async () => {
  await tab("Settings").click();
  await runeSwitch().click();
  await expect(runeSwitch()).not.toBeChecked();
  await tab("Viewers").click();
  await expect.poll(async () => (await attached()).every(([, on]) => !on)).toBe(true);
  expect((await attached()).length).toBeGreaterThanOrEqual(2);
  expect(await hasIntercept()).toBe(false);
  const before = await counters();
  await expect(page.locator(".runes-row")).toHaveCount(0);
  await pane("Aatrox").getByRole("button", { name: "Reopen page" }).click();
  await page.waitForTimeout(2000);
  expect(await counters()).toEqual({ ...before, paused: 0, read: 0, continued: 0 });
  expect((await attached()).every(([, on]) => !on)).toBe(true);
  expect(await apply("win")).toEqual({ status: "error", error: "disabled" });
});
