/**
 * Renders every story in a real Chromium on Linux and saves a screenshot to
 * e2e/screenshots/storybook/<story-id>.png (uploaded as a CI artifact, and
 * readable by an AI agent to check the UI with its own eyes).
 * Then drives the main operations of the new UI (docs/spec/new-app-design.md §3-4).
 */
import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const shotDir = fileURLToPath(new URL("./screenshots/storybook/", import.meta.url));

type Index = { entries: Record<string, { id: string; type: string; title: string; name: string }> };
const index = JSON.parse(readFileSync(new URL("../apps/web/storybook-static/index.json", import.meta.url), "utf8")) as Index;
const stories = Object.values(index.entries).filter((e) => e.type === "story");

test("storybook has stories", () => {
  expect(stories.length).toBeGreaterThan(40);
});

for (const story of stories) {
  test(`${story.title} / ${story.name}`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => m.type() === "error" && !m.text().includes("ddragon") && !m.text().includes("Failed to load resource") && errors.push(m.text()));

    await page.goto(`/iframe.html?id=${story.id}&viewMode=story`);
    await page.locator("#storybook-root > *").first().waitFor();
    await page.waitForLoadState("networkidle");
    // Counter picks stories that load tables from the mock bridge: wait for the lists (the spinner goes away).
    if (/^components-counterpicks--(results|results-narrow|results-wide|no-favorites|two-enemies|one-enemy-failed)$/.test(story.id)) await page.locator(".counter-picks:not([data-loading])").waitFor();
    await page.screenshot({ path: `${shotDir}${story.id}.png`, fullPage: true });
    expect(errors).toEqual([]);
  });
}

const open = async (page: Page, id: string) => {
  await page.goto(`/iframe.html?id=${id}&viewMode=story`);
  await page.locator("#storybook-root > *").first().waitFor();
};
const slotUrls = (page: Page) => page.locator(".viewers-page").getByTestId("slot-url");

test("complete champ select: 10 champions, my viewer, YOU on my row", async ({ page }) => {
  await open(page, "screens-app--champ-select-complete");
  await expect(page.locator(".matchup-row")).toHaveCount(5);
  await expect(page.locator(".matchup-row .champ-btn")).toHaveCount(10);
  await expect(page.locator(".viewer-pane")).toHaveCount(1);
  await expect(page.locator(".pending")).toHaveCount(0); // no Enemy picks list any more
  await expect(page.getByRole("region", { name: "Tabs" })).toBeVisible();
  await expect(page.locator('.matchup-row[data-lane="middle"] .you')).toBeVisible();
});

test("second match closes every viewer (M-001)", async ({ page }) => {
  await open(page, "screens-app--second-match-closes-everything");
  await expect(page.locator(".matchup-row .champ-btn")).toHaveCount(2);
  await expect(page.locator(".viewers .row .name")).toHaveText(["Aatrox"]);
});

test("cooldowns default to my lane's enemy and follow clicks", async ({ page }) => {
  await open(page, "screens-app--champ-select-complete");
  const panel = page.getByRole("region", { name: "Cooldowns" });
  await expect(panel.locator(".cd-champ")).toContainText("Zed");
  await expect(panel.locator("tr")).toHaveCount(4);
  await page.locator('.matchup-row[data-lane="top"] .side.enemy .champ-btn').click();
  await expect(panel.locator(".cd-champ")).toContainText("Garen");
});

test("CooldownPanel: numbers per rank, dash when Data Dragon has none", async ({ page }) => {
  await open(page, "components-cooldownpanel--ahri");
  await expect(page.locator('tr[data-spell="W"] .spell-cd')).toHaveText("9 / 8 / 7 / 6 / 5 s");
  await open(page, "components-cooldownpanel--gangplank");
  await expect(page.locator('tr[data-spell="E"] .spell-cd')).toHaveText("—");
});

test("add a viewer, pick a champion by hiragana, check the URL", async ({ page }) => {
  await open(page, "screens-app--waiting-for-champ-select");
  await page.getByRole("button", { name: "Add tab" }).first().click();
  // The picker is open from the start, search box focused.
  const search = page.getByLabel("Search champions");
  await expect(search).toBeFocused();
  await search.fill("あーり");
  await expect(page.getByRole("option").first()).toContainText("Ahri");
  await search.press("Enter");
  await expect(slotUrls(page)).toHaveText("https://lolalytics.com/lol/ahri/build/");
  await expect(page.locator(".viewers .row .name")).toHaveText(["Ahri"]);
  await expect(page.locator(".viewers .row .kind")).toHaveText(["Build"]);
});

test("champion picker: arrow keys and Esc", async ({ page }) => {
  await open(page, "screens-app--manual-viewers");
  await page.getByRole("button", { name: "Champion", exact: true }).first().click();
  const search = page.locator('[data-pane-id="1"]').getByLabel("Search champions");
  await search.press("ArrowRight");
  await search.press("ArrowDown");
  await expect(page.locator('[data-pane-id="1"] .champ-cell[data-active="true"]')).toHaveCount(1);
  await search.press("Escape");
  await expect(page.locator('[data-pane-id="1"]').getByLabel("Search champions")).toHaveCount(0);
  await expect(page.locator(".panel")).toHaveCount(1); // the empty second viewer keeps its picker
});

test("opponent: quick pick gives the Matchup URL, None goes back to Build", async ({ page }) => {
  await open(page, "screens-app--champ-select-complete");
  await page.getByRole("button", { name: "Set Zed as enemy laner" }).click();
  await expect(slotUrls(page)).toHaveText("https://lolalytics.com/lol/ahri/vs/zed/build/?lane=middle&vslane=middle");
  await page.getByRole("button", { name: "Enemy laner", exact: true }).click();
  await expect(page.getByText("Suggested")).toBeVisible();
  await page.getByRole("option", { name: /None/ }).click();
  await expect(slotUrls(page)).toHaveText("https://lolalytics.com/lol/ahri/build/?lane=middle");
});

test("opponent picker by hand (Japanese name), lane panel, mode switch", async ({ page }) => {
  await open(page, "screens-app--champ-select-complete");
  await page.getByRole("button", { name: "Enemy laner", exact: true }).click();
  await page.getByLabel("Search champions").fill("ガレン");
  await page.getByLabel("Search champions").press("Enter");
  await expect(slotUrls(page)).toHaveText("https://lolalytics.com/lol/ahri/vs/garen/build/?lane=middle&vslane=middle");
  await page.getByRole("button", { name: "Lane", exact: true }).click();
  await page.getByRole("button", { name: "Top", exact: true }).click();
  await expect(slotUrls(page)).toHaveText("https://lolalytics.com/lol/ahri/vs/garen/build/?lane=top&vslane=top");
  await page.getByRole("button", { name: "ARAM", exact: true }).click();
  await expect(slotUrls(page)).toHaveText("https://u.gg/lol/champions/aram/ahri-aram");
  await expect(page.getByRole("button", { name: "Lane", exact: true })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Enemy laner", exact: true })).toBeDisabled();
});

test("drag an enemy onto another enemy row swaps them; across sides does nothing (M-005)", async ({ page }) => {
  await open(page, "screens-app--champ-select-complete");
  const names = () => page.locator(".matchup-row .side.enemy .name").allTextContents();
  expect(await names()).toEqual(["Garen", "Nidalee", "Zed", "Caitlyn", "Leona"]);
  await page.locator('.matchup-row[data-lane="top"] .side.enemy .champ-btn').dragTo(page.locator('.matchup-row[data-lane="jungle"] .side.enemy'));
  expect(await names()).toEqual(["Nidalee", "Garen", "Zed", "Caitlyn", "Leona"]);
  await page.locator('.matchup-row[data-lane="top"] .side.enemy .champ-btn').dragTo(page.locator('.matchup-row[data-lane="jungle"] .side.ally'));
  expect(await names()).toEqual(["Nidalee", "Garen", "Zed", "Caitlyn", "Leona"]);
});

test("matchup row button opens a Build viewer with the opponent and lane", async ({ page }) => {
  await open(page, "screens-app--champ-select-complete");
  await page.getByRole("button", { name: "Open TOP matchup" }).click({ force: true });
  await expect(page.locator(".viewer-pane")).toHaveCount(2);
  await expect(slotUrls(page).last()).toHaveText("https://lolalytics.com/lol/darius/vs/garen/build/?lane=top&vslane=top");
});

test("the enemy icon of a Counter row opens that enemy's counters page, right after my picked viewer", async ({ page }) => {
  await open(page, "screens-app--champ-select-counter-picks");
  await expect(page.locator(".viewer-pane")).toHaveCount(1);
  const enemy = page.locator('.cp-row[data-lane="top"] .cp-enemy');
  await expect(enemy).toHaveAttribute("title", "Garen: open counters");
  await enemy.click();
  await expect(page.locator(".viewer-pane")).toHaveCount(2);
  await expect(slotUrls(page).nth(1)).toHaveText("https://lolalytics.com/lol/garen/counters/?lane=top");
  await expect(page.locator(".viewers .row .kind").nth(1)).toHaveText("Counter");
});

test("close one viewer, hide with double-click, close all", async ({ page }) => {
  await open(page, "screens-app--three-viewers");
  await expect(page.locator(".viewer-pane")).toHaveCount(3);
  await page.locator('.viewers .row[data-viewer-id="2"]').hover();
  await page.getByRole("button", { name: "Close Zed" }).click();
  await expect(page.locator(".viewer-pane")).toHaveCount(2);

  await page.locator(".viewers .row-main").first().dblclick();
  await expect(page.locator(".viewer-pane")).toHaveCount(1);
  // M-006: the row itself shows no hidden state or opponent.
  await expect(page.locator(".viewers .row").first()).not.toContainText(/hidden|vs/i);

  await page.getByRole("button", { name: "Close all tabs" }).click();
  await expect(page.locator(".viewers .row")).toHaveCount(0);
  await expect(page.getByText("No tabs yet")).toBeVisible();
});

test("sidebar lists picked viewers first, then the others", async ({ page }) => {
  await open(page, "screens-app--three-viewers");
  const rows = page.locator(".viewers .row");
  await expect(rows).toHaveCount(3);
  await expect(rows.first().locator(".name")).toHaveText("Ahri");
  // the picked viewer comes before every non-picked one
  const picked = await page.locator(".viewers .row").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.viewerId));
  expect(picked[0]).toBe("1");
});

test("viewer limit: the add button refuses with a notice", async ({ page }) => {
  await open(page, "screens-app--viewer-limit");
  await expect(page.getByText("20/20")).toBeVisible();
  await page.getByRole("button", { name: "Add tab" }).first().click();
  await expect(page.locator(".viewer-pane")).toHaveCount(20);
  await expect(page.locator(".toast", { hasText: "Tab limit reached" })).toHaveCount(1);
});

test("panes keep a 300px minimum and the strip scrolls sideways", async ({ page }) => {
  await open(page, "screens-app--viewer-limit");
  const w = await page.locator(".pane-cell").first().evaluate((el) => el.getBoundingClientRect().width);
  expect(w).toBeGreaterThanOrEqual(300);
  const strip = page.locator(".strip");
  expect(await strip.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
});

test("dragging the handle between panes trades width", async ({ page }) => {
  await open(page, "screens-app--three-viewers");
  const widths = () => page.locator(".pane-cell").evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().width)));
  const before = await widths();
  const handle = page.locator(".pane-handle").first();
  const box = (await handle.boundingBox())!;
  await page.mouse.move(box.x + 4, box.y + 200);
  await page.mouse.down();
  await page.mouse.move(box.x + 4 + 20, box.y + 200, { steps: 4 });
  await page.mouse.up();
  const after = await widths();
  expect(after[0]).toBeGreaterThan(before[0]!);
  expect(after[1]).toBeLessThan(before[1]!);
  expect(after[0]! + after[1]!).toBeLessThanOrEqual(before[0]! + before[1]! + 1);
});

test("QR button swaps the page for a QR code of its URL", async ({ page }) => {
  await open(page, "screens-app--three-viewers");
  await page.getByRole("button", { name: "QR" }).first().click();
  await expect(page.getByRole("img", { name: "QR code" })).toBeVisible();
  await expect(page.getByTestId("qr-url")).toHaveText("https://lolalytics.com/lol/ahri/vs/zed/build/?lane=middle&vslane=middle"); // the enemy Mid is filled in by itself
  await page.keyboard.press("Escape");
  await expect(page.getByRole("img", { name: "QR code" })).toHaveCount(0);
});

test("QR button can be switched off in Settings", async ({ page }) => {
  await open(page, "screens-app--qr-button-off");
  await expect(page.getByRole("button", { name: "QR" })).toHaveCount(0);
});

test("Settings: URL validation blocks saving, saving works, UI size applies at once", async ({ page }) => {
  await open(page, "screens-app--settings-url-errors");
  await expect(page.locator(".field[data-invalid]")).toHaveCount(2);
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.locator(".field[data-invalid]")).toHaveCount(2);
  await page.locator("#url-counter").fill("https://lolalytics.com/lol/{name}/counters/?x=1");
  await page.locator("#url-liveGame").fill("https://u.gg/lol/lg-splash");
  await expect(page.locator(".field[data-invalid]")).toHaveCount(0);
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.locator(".toasts-floating .toast", { hasText: "URLs saved" })).toBeVisible();

  await page.getByRole("button", { name: "Large" }).click();
  expect(await page.evaluate(() => document.documentElement.style.getPropertyValue("--ui-scale"))).toBe("1.15");
  await page.getByRole("button", { name: "Small" }).click();
  expect(await page.evaluate(() => document.documentElement.style.getPropertyValue("--ui-scale"))).toBe("0.9");
});

test("Settings: Reconnect shows Connecting… for a moment; Version says dev in the browser", async ({ page }) => {
  await open(page, "screens-app--settings");
  await page.getByRole("button", { name: "Reconnect" }).click();
  await expect(page.getByRole("button", { name: "Connecting…" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Reconnect" })).toBeEnabled({ timeout: 4000 });
  await expect(page.getByTestId("version")).toHaveText("dev");
});

test("Settings > Version: browser says updates are in the desktop app; states show the right text and button", async ({ page }) => {
  await open(page, "components-settingscards--version-dev");
  await expect(page.getByText("Updates are available in the desktop app.")).toBeVisible();
  await expect(page.getByRole("button", { name: /update/i })).toHaveCount(0);

  const cases: [string, string, string | null][] = [
    ["version-updates-off", "Update checks are off in this build.", null],
    ["version-not-checked", "Not checked yet.", "Check for updates"],
    ["version-up-to-date", "You have the latest version.", "Check for updates"],
    ["version-update-available", "A new version is available.", "Download"],
    ["version-downloading", "Downloading… 42%", "Download"],
    ["version-ready-to-install", "Ready to install. The app restarts.", "Restart and update"],
    ["version-update-error", "Could not reach the update server.", "Check for updates"],
  ];
  for (const [id, text, button] of cases) {
    await open(page, `components-settingscards--${id}`);
    await expect(page.getByTestId("update-status")).toHaveText(text);
    if (button) await expect(page.getByRole("button", { name: button })).toBeVisible();
    else await expect(page.getByRole("button", { name: /update|download/i })).toHaveCount(0);
  }
  await open(page, "components-settingscards--version-downloading");
  await expect(page.getByRole("button", { name: "Download" })).toBeDisabled();
  await expect(page.getByRole("progressbar", { name: "Download progress" })).toHaveAttribute("value", "42");
});

test("Settings > Version: Check -> Download -> Restart and update (simulated)", async ({ page }) => {
  await open(page, "components-settingscards--version-update-flow");
  await page.getByRole("button", { name: "Check for updates" }).click();
  await expect(page.getByTestId("update-status")).toHaveText("A new version is available.");
  await expect(page.getByTestId("latest-version")).toHaveText("0.2.0");
  await page.getByRole("button", { name: "Download" }).click();
  await expect(page.getByTestId("update-status")).toHaveText("Ready to install. The app restarts.", { timeout: 4000 });
  await page.getByRole("button", { name: "Restart and update" }).click();
  await expect(page.getByTestId("update-status")).toHaveText("Not checked yet.");
});

test("Top bar: Settings gets a dot only when an update is available or downloaded", async ({ page }) => {
  const dot = page.getByRole("img", { name: "Update available" });
  await open(page, "screens-app--viewers-update-available");
  await expect(dot).toBeVisible();
  await open(page, "screens-app--settings-update-downloaded");
  await expect(dot).toBeVisible();
  await open(page, "screens-app--viewers-up-to-date");
  await expect(dot).toHaveCount(0);
  await open(page, "screens-app--waiting-for-champ-select");
  await expect(dot).toHaveCount(0);
});

test("Settings: Debug adds an ally to the first empty row, and says when full", async ({ page }) => {
  await open(page, "screens-app--settings");
  const debug = page.getByRole("region", { name: "Debug" });
  await debug.getByLabel("Debug champion").fill("ahri");
  await debug.getByRole("option").first().click();
  await debug.getByRole("button", { name: "Add enemy" }).click();
  await expect(debug.getByRole("status")).toContainText("full"); // all five enemy rows are taken in this scene
});

test("Settings: a Debug enemy shows under Enemy team in the pane header, outside champ select too", async ({ page }) => {
  await open(page, "screens-app--debug-enemy-picks");
  const debug = page.getByRole("region", { name: "Debug" });
  await debug.getByLabel("Debug champion").fill("zed");
  await debug.getByRole("option").first().click();
  await debug.getByRole("button", { name: "Add enemy" }).click();
  await debug.getByLabel("Debug champion").fill("jinx");
  await debug.getByRole("option").first().click();
  await debug.getByRole("button", { name: "Add enemy" }).click();
  await debug.getByLabel("Debug champion").fill("jinx");
  await debug.getByRole("option").first().click();
  await debug.getByRole("button", { name: "Add enemy" }).click(); // the same champion again: still one icon
  await page.getByRole("button", { name: "Viewers", exact: true }).click();
  await expect(page.getByRole("group", { name: "Enemy team" }).getByRole("button")).toHaveCount(2);
});

test("Settings > LCU check: Run shows progress and a report; the Riot ID is validated; browsers get a notice (M-039)", async ({ page }) => {
  await open(page, "components-settingscards--lcu-check-idle");
  const card = page.getByRole("region", { name: "LCU check" });
  await expect(card.getByRole("button", { name: "Run check" })).toBeEnabled();
  await expect(card.getByLabel("LCU check report")).toHaveCount(0);
  const riot = card.getByLabel("Riot ID to look up (optional)");
  await riot.fill("no-tag");
  await expect(card.getByRole("button", { name: "Run check" })).toBeDisabled();
  await expect(card.getByText("Use name#tag.")).toBeVisible();
  await riot.fill("Name#JP1");
  await card.getByRole("button", { name: "Run check" }).click();
  const report = card.getByLabel("LCU check report");
  await expect(report).toHaveValue(/LoL Viewer LCU check/);
  await expect(report).toHaveValue(/current-summoner +200/);
  await expect(card.getByRole("button", { name: "Copy report" })).toBeVisible();

  await open(page, "components-settingscards--lcu-check-running");
  await expect(page.getByRole("region", { name: "LCU check" }).getByRole("status")).toHaveText("12 / 20 …");
  await expect(page.getByRole("region", { name: "LCU check" }).getByRole("button", { name: "Run check" })).toBeDisabled();

  await open(page, "components-settingscards--lcu-check-disconnected");
  await expect(page.getByRole("region", { name: "LCU check" }).getByRole("button", { name: "Run check" })).toBeDisabled();
  await expect(page.getByText("Connect to the League Client first.")).toBeVisible();

  await open(page, "components-settingscards--lcu-check-browser");
  await expect(page.getByRole("region", { name: "LCU check" }).getByText("Only available in the desktop app.")).toBeVisible();
});

test("Top bar: clicking the connection status goes to Settings", async ({ page }) => {
  await open(page, "screens-app--disconnected");
  await page.getByRole("button", { name: /Disconnected/ }).click();
  await expect(page.getByRole("heading", { name: "League Client" })).toBeVisible();
});

// ── Live Client data (M-025..M-029) ──

test("in game with live data: enemies moved to their lanes, gold and level diffs, cooldowns on my lane opponent", async ({ page }) => {
  await open(page, "screens-app--in-game-live");
  await expect(page.locator(".matchup-row .side.enemy .name")).toHaveText(["Pantheon", "Gragas", "Jayce", "Varus", "Karma"]);
  const row = (lane: string) => page.locator(`.matchup-row[data-lane="${lane}"]`);
  await expect(row("jungle").locator(".live-diff .gold")).toHaveText("+1.4k");
  await expect(row("jungle").locator(".live-diff")).toHaveAttribute("data-trend", "ahead");
  await expect(row("middle").locator(".live-diff .gold")).toHaveText("-150");
  await expect(row("middle").locator(".live-diff")).toHaveAttribute("data-trend", "behind");
  await expect(row("support").locator(".live-diff .gold")).toHaveText("0");
  await expect(row("support").locator(".live-diff")).toHaveAttribute("data-trend", "even");
  await expect(row("bottom").locator(".live-diff .lvl")).toHaveText("Lv-1");
  await expect(row("support").locator(".lvl")).toHaveCount(0);
  // Team total: every live player's item gold, ally minus enemy
  const team = page.locator(".matchup-row.team-total");
  await expect(team).toHaveAttribute("data-gold-diff", "450");
  await expect(team.locator(".live-diff .gold")).toHaveText("+450");
  await expect(team.locator(".live-diff")).toHaveAttribute("data-trend", "ahead");
  await expect(team.locator(".team-gold")).toHaveText(["21.1k", "20.7k"]);
  await expect(page.getByRole("region", { name: "Cooldowns" }).locator(".cd-champ")).toContainText("Jayce");
});

// ── In-game overlay (Settings > In-game overlay, M-034) ──

test("Settings: the overlay is off by default and switches at once (M-034)", async ({ page }) => {
  await open(page, "components-settingscards--overlay");
  const card = page.getByRole("region", { name: "In-game overlay" });
  const overlay = card.getByRole("switch", { name: "Show the overlay while holding Tab" });
  await expect(overlay).not.toBeChecked();
  await expect(overlay).toBeEnabled();
  await expect(card.getByTestId("overlay-windows-only")).toHaveCount(0); // desktop app on Windows
  await overlay.click();
  await expect(overlay).toBeChecked();
  await expect(page.getByRole("radiogroup", { name: "Overlay position" }).getByRole("radio", { name: "Top right" })).toBeEnabled();
  await overlay.click();
  await expect(overlay).not.toBeChecked();
});

test("Settings: the overlay position picker defaults to Bottom left, saves at once, and is disabled while the overlay is off (M-036)", async ({ page }) => {
  await open(page, "components-settingscards--overlay");
  const off = page.getByRole("radiogroup", { name: "Overlay position" });
  await expect(off.getByRole("radio")).toHaveCount(6);
  await expect(off.getByRole("radio", { name: "Bottom left" })).toBeChecked();
  await expect(off.getByRole("radio", { name: "Top right" })).toBeDisabled();

  await open(page, "components-settingscards--overlay-on");
  const on = page.getByRole("radiogroup", { name: "Overlay position" });
  await expect(on.getByRole("radio", { name: "Top right" })).toBeChecked(); // the story's setting
  await on.getByRole("radio", { name: "Bottom center" }).click();
  await expect(on.getByRole("radio", { name: "Bottom center" })).toBeChecked();
  await expect(on.getByRole("radio", { name: "Top right" })).not.toBeChecked();
  await on.getByRole("radio", { name: "Top right" }).click();
  await expect(on.getByRole("radio", { name: "Top right" })).toBeChecked();
});

test("Settings: the overlay says Windows only outside Windows and in a browser", async ({ page }) => {
  await open(page, "components-settingscards--overlay-not-windows");
  await expect(page.getByTestId("overlay-windows-only")).toHaveText("Windows only");
  await open(page, "components-settingscards--overlay-browser");
  await expect(page.getByTestId("overlay-windows-only")).toHaveText("Windows only");
  await open(page, "components-settingscards--overlay-on");
  await expect(page.getByRole("switch", { name: "Show the overlay while holding Tab" })).toBeChecked();
  await expect(page.getByTestId("overlay-windows-only")).toHaveCount(0);
});

test("overlay table: same differences and team totals as the sidebar's Matchup (M-034)", async ({ page }) => {
  await open(page, "components-sidebar--matchup-live");
  const sidebar = {
    gold: await page.locator(".matchup-row[data-lane] .live-diff .gold").allTextContents(),
    teamDiff: await page.locator(".matchup-row.team-total .live-diff .gold").textContent(),
    team: await page.locator(".matchup-row.team-total .team-gold").allTextContents(),
    titles: await page.locator(".matchup-row[data-lane] .live-diff").evaluateAll((els) => els.map((e) => e.getAttribute("title") ?? "")),
  };
  expect(sidebar.gold).toEqual(["+150", "+1.4k", "-150", "-950", "0"]);

  await open(page, "overlay-overlaytable--live-mid");
  const table = page.getByRole("region", { name: "Item gold differences" });
  await expect(table.locator(".ov-row")).toHaveCount(6);
  const ov = (lane: string) => table.locator(`.ov-row[data-lane="${lane}"] .ov-gold`);
  await expect(ov("jungle")).toHaveText("+1.4k");
  await expect(ov("jungle")).toHaveAttribute("data-trend", "ahead");
  await expect(ov("middle")).toHaveText("-150");
  await expect(ov("middle")).toHaveAttribute("data-trend", "behind");
  await expect(ov("support")).toHaveText("0");
  await expect(ov("support")).toHaveAttribute("data-trend", "even");
  const team = table.locator(".ov-team");
  await expect(team).toHaveAttribute("data-gold-diff", "450");
  await expect(team.locator(".ov-gold")).toHaveText("+450");
  await expect(team.locator(".ov-team-gold")).toHaveText(sidebar.team);
  // Every lane's difference equals the sidebar's, in the same order
  await expect(table.locator(".ov-row:not(.ov-team) .ov-gold")).toHaveText(sidebar.gold);
  await expect(table.locator(".ov-team .ov-gold")).toHaveText(sidebar.teamDiff!);
  // Each side's own item gold and level (M-037), cross-checked with the sidebar's tooltip ("Item gold: A 4,500 vs B 3,000 · Level 11 vs 10")
  const fmt = (n: number) => (n >= 1000 ? `${(Math.round(n / 100) / 10).toFixed(1)}k` : String(n));
  const lanes = ["top", "jungle", "middle", "bottom", "support"];
  for (const [i, lane] of lanes.entries()) {
    const m = sidebar.titles[i]!.match(/ ([\d,]+) vs .* ([\d,]+) · Level (\d+) vs (\d+)/);
    expect(m, `tooltip of ${lane}`).not.toBeNull();
    const [allyGold, enemyGold] = [Number(m![1]!.replace(/,/g, "")), Number(m![2]!.replace(/,/g, ""))];
    const row = table.locator(`.ov-row[data-lane="${lane}"]`);
    await expect(row.locator(".ov-stat.ally .ov-stat-gold")).toHaveText(fmt(allyGold));
    await expect(row.locator(".ov-stat.enemy .ov-stat-gold")).toHaveText(fmt(enemyGold));
    await expect(row.locator(".ov-stat.ally .ov-stat-lvl")).toHaveText(`Lv ${m![3]}`);
    await expect(row.locator(".ov-stat.enemy .ov-stat-lvl")).toHaveText(`Lv ${m![4]}`);
    // ally minus enemy is the diff shown in the middle
    await expect(row.locator(".ov-gold")).toHaveAttribute("data-gold-diff", String(allyGold - enemyGold));
  }
  const jg = table.locator('.ov-row[data-lane="jungle"]');
  await expect(jg.locator(".ov-stat.ally")).toHaveCSS("text-align", "start");
  await expect(jg.locator(".ov-stat.enemy")).toHaveCSS("text-align", "right");
  await expect(table.locator('.ov-row[data-lane="bottom"] .ov-stat')).toHaveCount(2);
});

test("overlay table: early game (level 1) and my swap are kept", async ({ page }) => {
  await open(page, "overlay-overlaytable--live-early");
  const table = page.getByRole("region", { name: "Item gold differences" });
  await expect(table.locator('.ov-row[data-lane="top"] .ov-stat-lvl').first()).toHaveText("Lv 1");
  await expect(table.locator(".ov-team")).toBeVisible();
  await open(page, "overlay-overlaytable--live-swap-kept");
  // The enemy in the top row is Karma after the swap: that row has no live partner at the same lane, so its difference is whatever its own entries give
  await expect(page.getByRole("region", { name: "Item gold differences" }).locator(".ov-row")).toHaveCount(6);
});

test("overlay table: the background stays see-through", async ({ page }) => {
  await open(page, "overlay-overlaytable--over-checkerboard");
  const bg = await page.locator(".ov-table").evaluate((e) => getComputedStyle(e).backgroundColor);
  expect(bg).toMatch(/^rgba\(13, 17, 23, 0\.82\)$/);
});

test("live data: my swap after the correction is kept", async ({ page }) => {
  await open(page, "components-sidebar--matchup-live-swap-kept");
  await expect(page.locator(".matchup-row .side.enemy .name")).toHaveText(["Karma", "Gragas", "Jayce", "Varus", "Pantheon"]);
});

// ── Teams (M-038, reworked in M-040) ──

const names = (n: number) => Array.from({ length: n }, (_, i) => `Player${i + 1}`);
const discord = (page: Page) => page.getByLabel("Discord text");
const playersHeading = (page: Page) => page.getByRole("region", { name: "Players" }).getByRole("heading");
const chip = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
/** The Discord text is only in Preview: open it from the options menu. */
const showPreview = async (page: Page) => {
  await page.getByRole("button", { name: "Discord options" }).click();
  await page.getByRole("menuitemcheckbox", { name: "Preview" }).click();
  await page.keyboard.press("Escape");
};
const tabBtn = (page: Page, name: RegExp | string) => page.getByRole("tab", { name, exact: typeof name === "string" });

test("The Teams tab is always in the top bar, and the Match page lists the lobby", async ({ page }) => {
  await open(page, "screens-app--waiting-for-champ-select");
  await expect(page.getByRole("button", { name: "Teams", exact: true })).toBeVisible();
  await open(page, "screens-app--teams-tab");
  await expect(page.getByRole("button", { name: "Teams", exact: true })).toBeVisible();
  await expect(playersHeading(page)).toHaveText("Players 10 of 12");
  await expect(page.getByTestId("lobby-line")).toHaveText("Custom lobby · 12 people");
  await expect(tabBtn(page, "Match")).toHaveAttribute("aria-selected", "true");
  await expect(tabBtn(page, /^People/)).toContainText("12");
  await expect(page.getByTestId("legend")).toHaveText("★ prefer · 🔒 lock · ✕ avoid · underline = from match history");
});

test("Teams Match: ten players give a table with five lanes, one proposal at a time, and no Discord text until Preview", async ({ page }) => {
  await open(page, "screens-teams--match-ten-players");
  await expect(page.locator(".proposal-table tbody tr")).toHaveCount(5);
  await expect(page.locator(".proposal-table .slot-btn")).toHaveCount(10);
  await expect(page.getByTestId("proposal-diff")).toContainText("Rank diff");
  await expect(page.getByTestId("proposal-count")).toHaveText("1 / 126");
  await expect(page.getByTestId("proposal-diff")).toContainText("1 unknown rank"); // Player9: unranked with too little data
  await expect(discord(page)).toHaveCount(0);
  await showPreview(page);
  const text = await discord(page).inputValue();
  expect(text).toContain("```");
  expect(text).toContain("🟦 BLUE");
  expect(text).toContain("チーム分け案（ランク重視 1）");
  for (const n of names(10)) expect(text).toContain(n);
  // Spectators are in the list, unticked.
  await expect(page.getByRole("checkbox", { name: "Include Player11" })).not.toBeChecked();
  await expect(page.getByRole("checkbox", { name: "Include Player1", exact: true })).toBeChecked();
});

test("Teams Match: the checkbox moves people in and out, 9 players give a message, 10 again give proposals", async ({ page }) => {
  await open(page, "screens-teams--match-ten-players");
  await page.getByRole("checkbox", { name: "Include Player1", exact: true }).uncheck();
  await expect(playersHeading(page)).toHaveText("Players 9 of 12");
  await expect(page.getByTestId("count-hint")).toHaveText("Pick 6, 8 or 10");
  await expect(page.getByTestId("proposal-problem")).toHaveText("Pick 6, 8 or 10 players (now 9).");
  // The row stays where it is.
  await expect(page.locator(".team-row").first()).toHaveAttribute("data-puuid", "fx-1");
  await page.getByRole("checkbox", { name: "Include Player11" }).check();
  await expect(playersHeading(page)).toHaveText("Players 10 of 12");
  await expect(page.getByTestId("count-hint")).toHaveCount(0);
  await expect(page.getByTestId("proposal-problem")).toHaveCount(0);
  await showPreview(page);
  expect(await discord(page).inputValue()).toContain("Player11");
  expect(await discord(page).inputValue()).not.toContain("Player1 ");
});

test("Teams Match: eight players have no lane column, nine have a message, locks that clash say which lane", async ({ page }) => {
  await open(page, "screens-teams--match-eight-players");
  await expect(page.locator(".proposal-table tbody tr")).toHaveCount(4);
  await expect(page.locator(".proposal-table[data-laned='false']")).toHaveCount(1);
  await showPreview(page);
  expect(await discord(page).inputValue()).toMatch(/\((TOP|JG|MID|BOT|SUP)\)/);
  await open(page, "screens-teams--match-nine-players");
  await expect(page.getByTestId("proposal-problem")).toHaveText("Pick 6, 8 or 10 players (now 9).");
  await expect(page.getByTestId("count-hint")).toBeVisible();
  await open(page, "screens-teams--match-lock-clash");
  await expect(page.getByTestId("proposal-problem")).toHaveText("Too many players are locked to Jungle.");
});

test("Teams Match: Priority and the proposal arrows", async ({ page }) => {
  await open(page, "screens-teams--match-ten-players");
  await page.getByRole("button", { name: "Lanes", exact: true }).click();
  await expect(page.getByRole("button", { name: "Lanes", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("proposal-count")).toHaveText("1 / 126");
  await showPreview(page);
  expect(await discord(page).inputValue()).toContain("レーン重視 1");
  await page.getByRole("button", { name: "Next proposal" }).click();
  await expect(page.getByTestId("proposal-count")).toHaveText("2 / 126");
  expect(await discord(page).inputValue()).toContain("レーン重視 2");
  await page.getByRole("button", { name: "Previous proposal" }).click();
  await page.getByRole("button", { name: "Previous proposal" }).click(); // wraps to the last one
  await expect(page.getByTestId("proposal-count")).toHaveText("126 / 126");
});

test("Teams Match: lane chips cycle prefer, lock, avoid, clear; a lock puts the player on that lane in every proposal", async ({ page }) => {
  await open(page, "screens-teams--match-ten-players");
  const support = chip(page, "Player2 Support: not set");
  await expect(support).toHaveAttribute("data-state", "none");
  await support.click();
  await expect(chip(page, "Player2 Support: preferred")).toHaveAttribute("data-state", "prefer");
  await chip(page, "Player2 Support: preferred").click();
  await expect(chip(page, "Player2 Support: locked")).toHaveAttribute("data-state", "lock");
  const lane = page.locator('.proposal-table tr[data-lane="support"]');
  await expect(lane).toContainText("Player2"); // Player2 is a jungler, now locked to Support
  await page.getByRole("button", { name: "Next proposal" }).click();
  await expect(lane).toContainText("Player2");
  await page.getByRole("button", { name: "Lanes", exact: true }).click();
  await expect(lane).toContainText("Player2");
  await chip(page, "Player2 Support: locked").click();
  await expect(chip(page, "Player2 Support: avoided")).toHaveAttribute("data-state", "avoid");
  await chip(page, "Player2 Support: avoided").click();
  await expect(chip(page, "Player2 Support: not set")).toBeVisible();
});

test("Teams Match: right-click and Delete / Backspace clear a chip, Enter and Space cycle it from the keyboard", async ({ page }) => {
  await open(page, "screens-teams--match-ten-players");
  const top = () => page.getByRole("button", { name: /^Player3 Top: / });
  await top().focus();
  await page.keyboard.press("Enter");
  await expect(top()).toHaveAttribute("aria-label", "Player3 Top: preferred");
  await page.keyboard.press("Space");
  await expect(top()).toHaveAttribute("aria-label", "Player3 Top: locked");
  await page.keyboard.press("Delete");
  await expect(top()).toHaveAttribute("aria-label", "Player3 Top: not set");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Backspace");
  await expect(top()).toHaveAttribute("aria-label", "Player3 Top: not set");
  await top().click();
  await top().click({ button: "right" });
  await expect(top()).toHaveAttribute("aria-label", "Player3 Top: not set");
  // The chip says what a click does.
  await expect(top()).toHaveAttribute("title", /Click: ★ prefer → 🔒 lock → ✕ avoid → clear\. Right-click to clear\./);
});

test("Teams Match: a third star pushes the oldest one out, and only one lane is locked", async ({ page }) => {
  await open(page, "screens-teams--match-ten-players");
  const lane = (n: string) => page.getByRole("button", { name: new RegExp(`^Player5 ${n}: `) });
  for (const n of ["Top", "Jungle", "Mid"]) await lane(n).click();
  await expect(lane("Top")).toHaveAttribute("aria-label", "Player5 Top: not set");
  await expect(lane("Jungle")).toHaveAttribute("aria-label", "Player5 Jungle: preferred");
  await expect(lane("Mid")).toHaveAttribute("aria-label", "Player5 Mid: preferred");
  await lane("Bot").click();
  await lane("Bot").click(); // lock Bot
  await lane("Top").click();
  await lane("Top").click(); // lock Top: Bot goes back to none
  await expect(lane("Top")).toHaveAttribute("aria-label", "Player5 Top: locked");
  await expect(lane("Bot")).toHaveAttribute("aria-label", "Player5 Bot: not set");
});

test("Teams Match: the rank popover sets a rank by hand, Auto takes it back, Esc closes", async ({ page }) => {
  await open(page, "screens-teams--match-ten-players");
  const badge = () => page.getByRole("button", { name: /^Player9 rank: / });
  await expect(badge()).toHaveText("—");
  await expect(badge()).toHaveAttribute("data-unknown", "true");
  await badge().click();
  const pop = page.getByRole("dialog", { name: "Rank of Player9" });
  await expect(pop).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(pop).toHaveCount(0);
  await badge().click();
  await pop.getByRole("button", { name: "Diamond", exact: true }).click();
  await pop.getByRole("button", { name: "Diamond II", exact: true }).click();
  await expect(pop).toHaveCount(0);
  await expect(badge()).toHaveText("D2");
  await expect(badge()).toHaveAttribute("data-source", "manual");
  await expect(badge()).toHaveAttribute("title", /Manual \(fetched: none\)/);
  await expect(page.getByTestId("proposal-diff")).not.toContainText("unknown rank");
  await badge().click();
  await pop.getByRole("button", { name: "Master", exact: true }).click();
  await pop.getByLabel("LP").fill("120");
  await pop.getByRole("button", { name: "Set" }).click();
  await expect(badge()).toHaveText("M 120LP");
  await badge().click();
  await pop.getByRole("button", { name: /^Auto/ }).click();
  await expect(badge()).toHaveText("—");
});

test("Teams Match: two players can be swapped by hand: Edited, and Reset takes it back", async ({ page }) => {
  await open(page, "screens-teams--match-ten-players");
  await showPreview(page);
  const before = await discord(page).inputValue();
  const first = await page.locator(".proposal-table .slot-btn").nth(0).getAttribute("data-puuid");
  const second = await page.locator(".proposal-table .slot-btn").nth(1).getAttribute("data-puuid");
  await page.locator(`.slot-btn[data-puuid="${first}"]`).click();
  await expect(page.getByText("Pick the second player to swap with.")).toBeVisible();
  await page.locator(`.slot-btn[data-puuid="${second}"]`).click();
  await expect(page.getByTestId("proposal-count")).toHaveText("Edited");
  expect(await discord(page).inputValue()).not.toBe(before);
  expect(await discord(page).inputValue()).toContain("入れ替え後");
  await page.getByRole("button", { name: "Reset", exact: true }).click();
  await expect(page.getByTestId("proposal-count")).toHaveText("1 / 126");
  expect(await discord(page).inputValue()).toBe(before);
});

test("Teams Match: Copy for Discord copies, or opens the Preview and selects the text when the browser refuses; the options change the text", async ({ page }) => {
  await open(page, "screens-teams--match-ten-players");
  await page.getByRole("button", { name: "Discord options" }).click();
  await page.getByRole("menuitemcheckbox", { name: "Show #tag" }).click();
  await page.getByRole("menuitemcheckbox", { name: "Show ranks" }).click();
  await page.getByRole("menuitemcheckbox", { name: "Preview" }).click();
  await page.keyboard.press("Escape");
  const text = await discord(page).inputValue();
  expect(text).toMatch(/Player\d+#tag\d+/);
  expect(text).not.toContain("ランク差");
  // The browser refuses to write to the clipboard: the Preview opens by itself and the text is selected.
  await open(page, "screens-teams--match-ten-players");
  await expect(discord(page)).toHaveCount(0);
  await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { value: { writeText: () => Promise.reject(new Error("no")) }, configurable: true }));
  await page.getByRole("button", { name: "Copy for Discord" }).click();
  await expect(page.getByText("Press Ctrl+C to copy.")).toBeVisible();
  await expect(discord(page)).toBeVisible();
  expect(await discord(page).evaluate((e: HTMLTextAreaElement) => e.selectionEnd - e.selectionStart)).toBeGreaterThan(50);
  // The browser lets it copy.
  await open(page, "screens-teams--match-ten-players");
  await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { value: { writeText: () => Promise.resolve() }, configurable: true }));
  await page.getByRole("button", { name: "Copy for Discord" }).click();
  await expect(page.getByText("Copied.")).toBeVisible();
  await expect(discord(page)).toHaveCount(0);
});

test("Teams Match: + Add people lists the saved people who are not on the list, with search", async ({ page }) => {
  await open(page, "screens-teams--match-no-lobby");
  await expect(page.getByTestId("lobby-line")).toContainText("Not in a custom lobby");
  await expect(playersHeading(page)).toHaveText("Players 0 of 0");
  const listTop = async () => (await playersHeading(page).boundingBox())!.y;
  const before = await listTop();
  await page.getByRole("button", { name: "Add people" }).click();
  // A modal over the page (M-041): the players list does not move, and the search has the focus.
  const dialog = page.getByRole("dialog", { name: "Add saved people" });
  await expect(dialog).toBeVisible();
  await expect(page.getByLabel("Search saved people")).toBeFocused();
  expect(await listTop()).toBe(before);
  await page.getByLabel("Search saved people").fill("player1");
  await expect(page.locator(".add-person")).toHaveCount(4); // 1, 10, 11, 12
  await page.getByRole("button", { name: "Add Player12" }).click();
  await expect(playersHeading(page)).toHaveText("Players 1 of 1");
  await expect(page.locator(".add-person")).toHaveCount(3); // stays open for more picks
  await page.keyboard.press("Escape");
  await expect(page.locator(".add-people-panel")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Add people" })).toBeFocused();
  // Done closes it too, and the search starts empty next time.
  await page.getByRole("button", { name: "Add people" }).click();
  await expect(page.getByLabel("Search saved people")).toHaveValue("");
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(dialog).toHaveCount(0);
  // Tab stays inside the dialog (search → ... → Done → × → search).
  await page.getByRole("button", { name: "Add people" }).click();
  for (let i = 0; i < 8; i++) {
    await page.keyboard.press("Tab");
    expect(await dialog.evaluate((d) => d.contains(document.activeElement))).toBe(true);
  }
  await page.keyboard.press("Shift+Tab");
  expect(await dialog.evaluate((d) => d.contains(document.activeElement))).toBe(true);
  // A click on the dimmed backdrop closes it, and the focus goes back to the button.
  await page.mouse.click(5, 5);
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Add people" })).toBeFocused();
  // Added people can be removed from the list again (the row menu).
  await page.getByRole("button", { name: "More for Player12" }).click();
  await page.getByRole("menuitem", { name: "Remove from this list" }).click();
  await expect(playersHeading(page)).toHaveText("Players 0 of 0");
});

// ── Saved rosters and matchups (M-042) ──
const include = (page: Page, name: string) => page.getByRole("checkbox", { name: `Include ${name}`, exact: true });
const rostersBtn = (page: Page) => page.getByRole("button", { name: "Rosters", exact: true });
const rosterDialog = (page: Page, name: string) => page.getByRole("dialog", { name });
const lastToast = (page: Page) => page.locator(".toast").last();

test("Teams Match: Rosters saves the checked people, loads them back, shows (edited), and Overwrite replaces", async ({ page }) => {
  await open(page, "screens-app--teams-tab");
  await rostersBtn(page).click();
  await expect(page.getByRole("menuitem", { name: "No saved rosters yet" })).toBeDisabled();
  await page.getByRole("menuitem", { name: "Save current as…" }).click();
  const dlg = rosterDialog(page, "Save roster");
  await expect(dlg).toBeVisible();
  await expect(dlg.getByLabel("Roster name")).toBeFocused();
  await expect(dlg.getByLabel("Roster name")).toHaveValue(/^Roster \d+\/\d+$/);
  // Tab stays inside, Esc closes and the focus goes back to Rosters.
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press("Tab");
    expect(await dlg.evaluate((d) => d.contains(document.activeElement))).toBe(true);
  }
  await page.keyboard.press("Escape");
  await expect(dlg).toHaveCount(0);
  await expect(rostersBtn(page)).toBeFocused();
  await rostersBtn(page).click();
  await page.getByRole("menuitem", { name: "Save current as…" }).click();
  await dlg.getByLabel("Roster name").fill("  Ten people ");
  await dlg.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dlg).toHaveCount(0);
  await expect(rostersBtn(page)).toBeFocused();
  // Change the checks, then load the roster: back to the ten.
  await include(page, "Player1").uncheck();
  await include(page, "Player2").uncheck();
  await include(page, "Player11").check();
  await expect(playersHeading(page)).toHaveText("Players 9 of 12");
  await rostersBtn(page).click();
  await page.getByRole("menuitem", { name: "Ten people · 10 people" }).click();
  await expect(playersHeading(page)).toHaveText("Players 10 of 12");
  await expect(include(page, "Player11")).not.toBeChecked();
  await expect(page.getByTestId("roster-line")).toHaveText("Roster: Ten people");
  await include(page, "Player3").uncheck();
  await expect(page.getByTestId("roster-line")).toHaveText("Roster: Ten people (edited)");
  // The same name (any case) asks to overwrite; the saved people become the nine now ticked.
  await rostersBtn(page).click();
  await page.getByRole("menuitem", { name: "Save current as…" }).click();
  await dlg.getByLabel("Roster name").fill("TEN PEOPLE");
  await expect(dlg).toContainText("Overwrite “Ten people”?");
  await dlg.getByRole("button", { name: "Overwrite" }).click();
  await rostersBtn(page).click();
  await expect(page.getByRole("menuitem", { name: "TEN PEOPLE · 9 people" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: /^Ten people/ })).toHaveCount(0);
});

test("Teams Match: Save current as… is off with nobody checked", async ({ page }) => {
  await open(page, "screens-teams--match-no-lobby");
  await rostersBtn(page).click();
  await expect(page.getByRole("menuitem", { name: "Save current as…" })).toBeDisabled();
});

test("Teams Match: Manage rosters renames, duplicates (the copy opens in rename), deletes with two clicks, and the copy loads", async ({ page }) => {
  await open(page, "screens-app--teams-tab-saved");
  await tabBtn(page, /^Matchups/).click();
  await tabBtn(page, "Match").click();
  await rostersBtn(page).click();
  await page.getByRole("menuitem", { name: "Manage rosters…" }).click();
  const dlg = rosterDialog(page, "Manage rosters");
  await expect(dlg.locator(".roster-row")).toHaveText([/The usual 10.*10 people/, /Friday 8.*8 people/, /Weekend with guest.*9 people/]);
  // Duplicate: the copy is at the top with its name in a focused field.
  await dlg.getByRole("button", { name: "Duplicate Friday 8", exact: true }).click();
  const field = dlg.getByRole("textbox");
  await expect(field).toBeFocused();
  await expect(field).toHaveValue("Friday 8 (copy)");
  // Esc keeps the generated name and leaves the dialog open.
  await page.keyboard.press("Escape");
  await expect(dlg).toBeVisible();
  await expect(dlg.locator(".roster-row").first()).toContainText("Friday 8 (copy)");
  await dlg.getByRole("button", { name: "Duplicate Friday 8", exact: true }).click();
  await expect(dlg.getByRole("textbox")).toHaveValue("Friday 8 (copy 2)");
  await dlg.getByRole("textbox").fill("Friday late");
  await page.keyboard.press("Enter");
  await expect(dlg.locator(".roster-row").first()).toContainText("Friday late");
  await expect(dlg.locator(".roster-row").first()).toContainText("8 people");
  // A taken name is refused.
  await dlg.getByRole("button", { name: "Rename Friday late" }).click();
  await dlg.getByRole("textbox").fill("friday 8");
  await expect(dlg.getByText("That name is already used.")).toBeVisible();
  await expect(dlg.getByRole("button", { name: "Save name" })).toBeDisabled();
  await dlg.getByRole("button", { name: "Cancel" }).click();
  // Delete takes two clicks.
  await dlg.getByRole("button", { name: "Delete Friday 8 (copy)" }).click();
  await expect(dlg.locator(".roster-row")).toHaveCount(5);
  await dlg.getByRole("button", { name: "Click again to delete Friday 8 (copy)" }).click();
  await expect(dlg.locator(".roster-row")).toHaveCount(4);
  await dlg.getByRole("button", { name: "Done" }).click();
  await expect(dlg).toHaveCount(0);
  // The renamed copy loads: Friday 8 has Player11 (a spectator) and not Player4 / Player7 / Player9.
  await rostersBtn(page).click();
  await page.getByRole("menuitem", { name: "Friday late · 8 people" }).click();
  await expect(playersHeading(page)).toHaveText("Players 8 of 12");
  await expect(include(page, "Player11")).toBeChecked();
  await expect(include(page, "Player4")).not.toBeChecked();
  await expect(page.getByTestId("roster-line")).toHaveText("Roster: Friday late");
});

test("Teams Match: a roster with somebody who is not in People loads the rest and says who is missing", async ({ page }) => {
  await open(page, "screens-app--teams-tab-saved");
  await rostersBtn(page).click();
  await page.getByRole("menuitem", { name: "Weekend with guest · 9 people" }).click();
  await expect(playersHeading(page)).toHaveText("Players 8 of 12");
  await expect(lastToast(page)).toHaveText('1 person in "Weekend with guest" is not in People. Add them from People › Add.');
});

test("Teams Match: ☆ Save keeps the proposal in Matchups; ★ Saved as shows; Rename, Delete and Open in Match work", async ({ page }) => {
  await open(page, "screens-app--teams-tab");
  await expect(tabBtn(page, /^Matchups/)).toContainText("0");
  const save = page.getByRole("button", { name: /^(☆ Save|★ Saved as)/ });
  await expect(save).toHaveText("☆ Save");
  // Swap two people by hand, then save that edited split.
  await page.locator(".proposal-table .slot-btn").nth(0).click();
  await page.locator(".proposal-table .slot-btn").nth(1).click();
  await expect(page.getByTestId("proposal-count")).toHaveText("Edited");
  const shownTable = page.getByRole("region", { name: "Proposals" }).locator(".proposal-table");
  const edited = await shownTable.innerText();
  await save.click();
  const dlg = rosterDialog(page, "Save matchup");
  await expect(dlg.getByLabel("Matchup name")).toHaveValue(/^Matchup \d+\/\d+ #1$/);
  await dlg.getByLabel("Matchup name").fill("Edited split");
  await dlg.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dlg).toHaveCount(0);
  await expect(lastToast(page)).toContainText("Saved “Edited split” in Matchups");
  await expect(save).toHaveText("★ Saved as “Edited split”");
  await expect(tabBtn(page, /^Matchups/)).toContainText("1");
  // Another proposal is not saved.
  await page.getByRole("button", { name: "Next proposal" }).click();
  await expect(page.getByRole("button", { name: "☆ Save" })).toBeVisible();
  // The card.
  await tabBtn(page, /^Matchups/).click();
  const card = page.getByRole("listitem", { name: "Edited split" });
  await expect(card).toBeVisible();
  await expect(card.locator(".slot-btn")).toHaveCount(10);
  await expect(card.getByTestId("matchup-diff")).toContainText("Rank diff now");
  await expect(card.getByTestId("rank-changed")).toHaveCount(0);
  // Rename (a taken name is refused), then Delete takes two clicks.
  await card.getByRole("button", { name: "More for Edited split" }).click();
  await page.getByRole("menuitem", { name: "Rename" }).click();
  const rename = rosterDialog(page, "Rename matchup");
  await rename.getByLabel("Matchup name").fill("Renamed split");
  await rename.getByRole("button", { name: "Rename", exact: true }).click();
  await expect(rename).toHaveCount(0);
  await expect(page.getByRole("listitem", { name: "Renamed split" })).toBeVisible();
  // Open in Match: the same split, as a saved proposal, with Reset.
  await page.getByRole("listitem", { name: "Renamed split" }).getByRole("button", { name: "Open in Match" }).click();
  await expect(tabBtn(page, "Match")).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("proposal-count")).toHaveText("Saved: Renamed split");
  expect(await shownTable.innerText()).toBe(edited);
  await expect(page.getByRole("button", { name: "★ Saved as “Renamed split”" })).toBeVisible();
  await page.getByRole("button", { name: "Reset", exact: true }).click();
  await expect(page.getByTestId("proposal-count")).toHaveText(/^\d+ \/ \d+$/);
  // Delete.
  await tabBtn(page, /^Matchups/).click();
  const again = page.getByRole("listitem", { name: "Renamed split" });
  await again.getByRole("button", { name: "More for Renamed split" }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await expect(page.getByRole("menuitem", { name: "Click again to delete" })).toBeVisible();
  await page.getByRole("menuitem", { name: "Click again to delete" }).click();
  await expect(page.getByTestId("matchups-empty")).toHaveText("Save a proposal in Match with ☆ Save.");
  await expect(tabBtn(page, /^Matchups/)).toContainText("0");
});

test("Teams Match: saving over an existing matchup name asks to overwrite", async ({ page }) => {
  await open(page, "screens-app--teams-tab-saved");
  await page.getByRole("button", { name: "☆ Save" }).click();
  const dlg = rosterDialog(page, "Save matchup");
  await dlg.getByLabel("Matchup name").fill("friday 5v5");
  await expect(dlg).toContainText("Overwrite “Friday 5v5”?");
  await dlg.getByRole("button", { name: "Overwrite" }).click();
  await expect(lastToast(page)).toContainText("Replaced “friday 5v5” in Matchups");
  await expect(tabBtn(page, /^Matchups/)).toContainText("3");
});

test("Teams Matchups: cards show the saved ranks and today's, search, Copy for Discord, and Open in Match", async ({ page }) => {
  await open(page, "screens-app--teams-tab-saved");
  await tabBtn(page, /^Matchups/).click();
  const cards = page.locator(".matchup-card");
  await expect(cards.locator("h3")).toHaveText(["Friday 5v5", "Quick 4v4", "With a guest"]);
  const ten = page.getByRole("listitem", { name: "Friday 5v5" });
  await expect(ten.locator('[data-puuid="fx-3"] .slot-rank')).toHaveText("G2");
  await expect(ten.locator('[data-puuid="fx-3"] .slot-now')).toHaveText("→ P4");
  await expect(ten.locator(".slot-now")).toHaveCount(1);
  await expect(ten).toContainText("Rank priority");
  await expect(page.getByRole("listitem", { name: "Quick 4v4" })).toContainText("Lanes priority");
  await expect(page.getByRole("listitem", { name: "Quick 4v4" }).locator("table")).toHaveAttribute("data-laned", "false");
  // Somebody who is gone from People: no "diff now".
  await expect(page.getByRole("listitem", { name: "With a guest" }).getByTestId("matchup-diff")).toHaveCount(0);
  await expect(page.getByRole("listitem", { name: "With a guest" })).toContainText("Player99");
  await page.getByLabel("Search matchups").fill("player99");
  await expect(cards).toHaveCount(1);
  await page.getByLabel("Search matchups").fill("quick");
  await expect(cards).toHaveCount(1);
  await page.getByLabel("Search matchups").fill("zzz");
  await expect(page.getByText("No matchup matches “zzz”.")).toBeVisible();
  await page.getByLabel("Search matchups").fill("");
  // Copy for Discord: the text starts with the saved name; a refusing clipboard shows the text.
  await page.evaluate(() => {
    (window as unknown as { __copied: string }).__copied = "";
    Object.defineProperty(navigator, "clipboard", { value: { writeText: (t: string) => ((window as unknown as { __copied: string }).__copied = t, Promise.resolve()) }, configurable: true });
  });
  await ten.getByRole("button", { name: "Copy for Discord" }).click();
  await expect(lastToast(page)).toContainText("Copied to clipboard");
  const text = await page.evaluate(() => (window as unknown as { __copied: string }).__copied);
  expect(text).toContain("**Friday 5v5**");
  expect(text).toContain("G2"); // the rank it had when it was saved
  await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { value: { writeText: () => Promise.reject(new Error("no")) }, configurable: true }));
  await ten.getByRole("button", { name: "Copy for Discord" }).click();
  await expect(ten.getByLabel("Discord text of Friday 5v5")).toBeVisible();
  // Open in Match with a guest who is not in People: the checks follow, the toast says who is missing, no saved proposal.
  await page.getByRole("listitem", { name: "With a guest" }).getByRole("button", { name: "Open in Match" }).click();
  await expect(tabBtn(page, "Match")).toHaveAttribute("aria-selected", "true");
  await expect(lastToast(page)).toHaveText('1 person in "With a guest" is not in People. Add them from People › Add.');
  await expect(playersHeading(page)).toHaveText("Players 5 of 12");
  await expect(page.getByTestId("proposal-problem")).toBeVisible();
  // Open in Match with all people present: the saved proposal, and changing the checks drops it.
  await tabBtn(page, /^Matchups/).click();
  await page.getByRole("listitem", { name: "Quick 4v4" }).getByRole("button", { name: "Open in Match" }).click();
  await expect(playersHeading(page)).toHaveText("Players 8 of 12");
  await expect(page.getByTestId("proposal-count")).toHaveText("Saved: Quick 4v4");
  await expect(page.getByRole("button", { name: "Lanes", exact: true })).toHaveAttribute("aria-pressed", "true");
  await include(page, "Player4").check();
  await expect(page.locator("[data-testid=proposal-count][data-saved]")).toHaveCount(0);
  await expect(page.getByTestId("proposal-problem")).toBeVisible(); // nine people
});

test("Teams People: every saved person with the same chips, search, filters and sort", async ({ page }) => {
  await open(page, "screens-teams--people-table");
  await expect(tabBtn(page, /^People/)).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(".people-row")).toHaveCount(14);
  await expect(page.locator(".people-row").first().locator(".pname")).toHaveText("Player1");
  await expect(page.locator(".people-row").nth(1).locator(".pname")).toHaveText("Player2"); // natural order
  await page.getByLabel("Search people").fill("player1");
  await expect(page.locator(".people-row")).toHaveCount(6); // 1, 10..14
  await page.getByLabel("Search people").fill("");
  await page.getByRole("group", { name: "Show" }).getByRole("button", { name: /^In lobby/ }).click();
  await expect(page.locator(".people-row")).toHaveCount(12);
  await page.getByRole("group", { name: "Show" }).getByRole("button", { name: /^Old\/missing/ }).click();
  await expect(page.locator(".people-row")).toHaveCount(3); // 12 (6 days old), 13 (name only), 14 (failed)
  await expect(page.getByRole("button", { name: /^Fetch missing & old \(3\)/ })).toBeEnabled();
  await page.getByRole("group", { name: "Show" }).getByRole("button", { name: /^All/ }).click();
  await page.getByRole("group", { name: "Sort by" }).getByRole("button", { name: "Rank" }).click();
  await expect(page.locator(".people-row").first().locator(".pname")).toHaveText("Player11"); // Diamond IV, the best rank saved
  await page.getByRole("group", { name: "Sort by" }).getByRole("button", { name: "Name" }).click();
  // The chips are the same as in Match: a change in People shows in Match.
  await chip(page, "Player4 Support: not set").click();
  await chip(page, "Player4 Support: preferred").click();
  await tabBtn(page, "Match").click();
  await expect(chip(page, "Player4 Support: locked")).toBeVisible();
  // ... and a rank set by hand in Match shows in People.
  await page.getByRole("button", { name: /^Player9 rank: / }).click();
  await page.getByRole("dialog", { name: "Rank of Player9" }).getByRole("button", { name: "Gold", exact: true }).click();
  await page.getByRole("dialog", { name: "Rank of Player9" }).getByRole("button", { name: "Gold I", exact: true }).click();
  await tabBtn(page, /^People/).click();
  await expect(page.getByRole("button", { name: "Player9 rank: G1" })).toHaveAttribute("data-source", "manual");
});

test("Teams People: details show the estimate and the lane shares, Refresh and Forget are in the row menu", async ({ page }) => {
  await open(page, "screens-teams--people-table");
  await page.getByRole("button", { name: "Details of Player4" }).click();
  const est = page.getByRole("region", { name: "Estimate" });
  await expect(est).toContainText("~G3");
  await expect(est).toContainText("22 players in 8 games");
  await expect(est.locator(".estimate-games li")).toHaveCount(8);
  await expect(page.getByRole("region", { name: "Lanes" }).locator("li")).toHaveCount(5);
  await expect(page.getByRole("region", { name: "Rank" })).toContainText("Silver II"); // last season
  await page.getByRole("button", { name: "Details of Player4" }).click();
  await expect(est).toHaveCount(0);
  await page.getByRole("button", { name: "More for Player4" }).click();
  await expect(page.getByRole("menuitem", { name: "Refresh" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Forget" })).toBeVisible();
});

test("Teams People: the Add menu opens three panels; the Riot ID panel checks the lines and shows a result per line", async ({ page }) => {
  await open(page, "screens-teams--people-table");
  await page.getByRole("button", { name: "Add to People" }).click();
  await expect(page.getByRole("menuitem")).toHaveText(["From a friend group…", "From recent players…", "By Riot ID…"]);
  await page.getByRole("menuitem", { name: "By Riot ID…" }).click();
  const dialog = page.getByRole("dialog", { name: "Add by Riot ID" });
  const box = dialog.getByLabel(/Riot IDs, one per line/);
  const add = dialog.getByRole("button", { name: "Add & fetch" });
  await expect(add).toBeDisabled();
  await box.fill("Player20#tag20\nno-tag-here");
  await expect(dialog.getByText("Use name#tag")).toBeVisible();
  await expect(add).toBeDisabled();
  await box.fill("Player20#tag20, Player21#tag21\nPlayer99#tag99");
  await expect(add).toBeEnabled();
  await add.click();
  const results = dialog.getByRole("list", { name: "Lookup results" });
  await expect(results.locator("li")).toHaveCount(3);
  await expect(results.locator("li").nth(0)).toContainText("Found");
  await expect(results.locator("li").nth(2)).toContainText("Not found");
  await dialog.getByRole("button", { name: "Close", exact: true }).first().click();
  await expect(dialog).toHaveCount(0);
});

test("Teams People: Add from a friend group and from recent players (read only when the panel opens)", async ({ page }) => {
  await open(page, "screens-teams--people-table");
  await page.getByRole("button", { name: "Add to People" }).click();
  await page.getByRole("menuitem", { name: "From a friend group…" }).click();
  const dialog = page.getByRole("dialog", { name: "Add from a friend group" });
  await expect(dialog.getByRole("button", { name: /^Add & fetch \(15\)/ })).toBeVisible();
  await dialog.getByLabel("Friend group").selectOption({ label: "Customs (7)" });
  await expect(dialog.getByRole("button", { name: /^Add & fetch \(7\)/ })).toBeVisible();
  await dialog.getByLabel("Include me").check();
  await expect(dialog.getByRole("button", { name: /^Add & fetch \(8\)/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await page.getByRole("button", { name: "Add to People" }).click();
  await page.getByRole("menuitem", { name: "From recent players…" }).click();
  const recent = page.getByRole("dialog", { name: "Add from recent players" });
  await recent.getByLabel("Search recent players").fill("player2");
  await expect(recent.locator(".pick-row")).toHaveCount(5);
  await recent.getByRole("button", { name: "Select shown" }).click();
  await expect(recent.getByRole("button", { name: /^Add & fetch \(5\)/ })).toBeEnabled();
  await recent.getByRole("button", { name: "Cancel" }).click();
});

test("Teams People: the menu has Fetch all again, Export / Import preferences… and a two-click Clear all cached data", async ({ page }) => {
  await open(page, "screens-teams--people-table");
  await page.getByRole("button", { name: "People actions" }).click();
  await expect(page.getByRole("menuitem")).toHaveText(["Fetch all again", "Export preferences…", "Import preferences…", "Clear all cached data"]);
  await page.getByRole("menuitem", { name: "Clear all cached data" }).click();
  await expect(page.getByRole("menuitem", { name: "Click again to clear" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
});

test("Teams People: progress and the paused message while the client limits requests", async ({ page }) => {
  await open(page, "screens-teams--people-fetching");
  await expect(page.getByTestId("prefetch-progress")).toContainText("12 / 30");
  await expect(page.getByRole("button", { name: "Cancel" })).toBeEnabled();
  await open(page, "screens-teams--people-paused");
  await expect(page.getByText(/The League Client is limiting requests\. Resuming in \d+ s\./)).toBeVisible();
});

test("Teams People: an empty list says how people get here", async ({ page }) => {
  await open(page, "screens-teams--people-empty");
  await expect(page.getByText(/Nobody is saved yet/)).toBeVisible();
});

const prefsFile = (over: Record<string, unknown> = {}) =>
  JSON.stringify({
    kind: "lol-viewer/team-preferences",
    version: 1,
    exportedAt: "2026-11-27T15:30:00Z",
    players: [
      { riotId: "Player1#tag1", puuid: "fx-1", lock: "support", rank: "DIAMOND II" },
      { riotId: "player2#TAG2", prefer: ["top"] }, // matched by name, any case
      { riotId: "Player20#tag20", avoid: ["mid", "bottom"] }, // not saved: looked up
      { riotId: "Player99#tag99", lock: "top" }, // not found
    ],
    ...over,
  });
const importInput = (page: Page) => page.locator('input[type="file"]');

test("Teams People: Import preferences shows a confirm bar, replaces only the people in the file, and reports who was not found", async ({ page }) => {
  await open(page, "screens-app--teams-tab");
  await tabBtn(page, /^People/).click();
  // Player2 already has a preference that the file replaces; Player3 is not in the file and stays.
  await chip(page, "Player2 Jungle: not set").click();
  await chip(page, "Player2 Jungle: preferred").click();
  await chip(page, "Player2 Jungle: locked").click();
  await chip(page, "Player3 Mid: not set").click();
  await importInput(page).setInputFiles({ name: "prefs.json", mimeType: "application/json", buffer: Buffer.from(prefsFile()) });
  const bar = page.getByTestId("import-bar");
  await expect(bar).toContainText("Import 3 people? 1 will replace current preferences, 1 not found.");
  await expect(bar).toContainText("Not found: Player99#tag99");
  // Nothing changed yet.
  await expect(chip(page, "Player1 Support: not set")).toBeVisible();
  await bar.getByRole("button", { name: "Cancel" }).click();
  await expect(bar).toHaveCount(0);
  await expect(chip(page, "Player1 Support: not set")).toBeVisible();
  await importInput(page).setInputFiles({ name: "prefs.json", mimeType: "application/json", buffer: Buffer.from(prefsFile()) });
  await page.getByTestId("import-bar").getByRole("button", { name: "Import" }).click();
  await expect(chip(page, "Player1 Support: locked")).toBeVisible();
  await expect(page.getByRole("button", { name: "Player1 rank: D2" })).toHaveAttribute("data-source", "manual");
  await expect(chip(page, "Player2 Top: preferred")).toBeVisible();
  await expect(chip(page, "Player2 Jungle: not set")).toBeVisible(); // replaced, not merged
  await expect(chip(page, "Player3 Mid: preferred")).toBeVisible(); // not in the file: untouched
  await expect(page.locator(".toast")).toContainText("Imported preferences for 3 people. 1 not found: Player99#tag99");
  await expect(page.locator(".people-row")).toHaveCount(12);
});

test("Teams People: a broken or foreign file is refused with the reason", async ({ page }) => {
  await open(page, "screens-app--teams-tab");
  await tabBtn(page, /^People/).click();
  const give = (text: string) => importInput(page).setInputFiles({ name: "x.json", mimeType: "application/json", buffer: Buffer.from(text) });
  await give("{ not json");
  await expect(page.locator(".toast").last()).toContainText("not valid JSON");
  await give(JSON.stringify({ kind: "something-else", version: 1, players: [] }));
  await expect(page.locator(".toast").last()).toContainText("not a LoL Viewer team preferences file");
  await give(prefsFile({ version: 2 }));
  await expect(page.locator(".toast").last()).toContainText("unsupported version");
  await importInput(page).setInputFiles({ name: "big.json", mimeType: "application/json", buffer: Buffer.alloc(1_000_001, 32) });
  await expect(page.locator(".toast").last()).toContainText("larger than 1 MB");
  await expect(page.getByTestId("import-bar")).toHaveCount(0);
});

test("Teams People: Export preferences says how many people were saved, and has nothing to save without preferences", async ({ page }) => {
  await open(page, "screens-app--teams-tab");
  await tabBtn(page, /^People/).click();
  await page.getByRole("button", { name: "People actions" }).click();
  await page.getByRole("menuitem", { name: "Export preferences…" }).click();
  await expect(page.locator(".toast").last()).toContainText("No preferences to export yet");
  await chip(page, "Player4 Top: not set").click();
  await page.getByRole("button", { name: "People actions" }).click();
  await page.getByRole("menuitem", { name: "Export preferences…" }).click();
  await expect(page.locator(".toast").last()).toContainText("Saved preferences for 1 person.");
});

test("Teams: the browser build explains that it needs the desktop app", async ({ page }) => {
  await open(page, "screens-teams--browser");
  await expect(page.getByText("only available in the desktop app")).toBeVisible();
});

// ── Review fixes for M-042 (2026-11-28) ──
const pushTeams = (page: Page, fixture: object) => page.evaluate((f) => (window as unknown as { __pushTeams: (x: object) => void }).__pushTeams(f), fixture);

test("Teams Match: a loaded roster keeps its checks and its people when the lobby goes away and comes back", async ({ page }) => {
  await open(page, "screens-teams--lobby-changes");
  await rostersBtn(page).click();
  await page.getByRole("menuitem", { name: "Friday 8 · 8 people" }).click();
  await expect(playersHeading(page)).toHaveText("Players 8 of 12");
  // Out of the lobby: the eight stay, checked, and the roster line stays without "(edited)".
  await pushTeams(page, { lobby: "none" });
  await expect(playersHeading(page)).toHaveText("Players 8 of 8");
  await expect(include(page, "Player11")).toBeChecked();
  await expect(include(page, "Player4")).toHaveCount(0);
  await expect(page.getByTestId("roster-line")).toHaveText("Roster: Friday 8");
  // The lobby is back: each person is listed once, the roster's checks are as loaded.
  await pushTeams(page, { lobby: "ten" });
  await expect(playersHeading(page)).toHaveText("Players 8 of 12");
  await expect(include(page, "Player11")).toBeChecked();
  await expect(include(page, "Player4")).not.toBeChecked();
  await expect(include(page, "Player1")).toHaveCount(1);
  // People who join later follow the default rule (team slots play).
  await pushTeams(page, { lobby: "newcomer" });
  await expect(include(page, "Player13")).toBeChecked();
  await expect(include(page, "Player14")).toBeChecked();
  await expect(include(page, "Player1")).toBeChecked();
  await expect(playersHeading(page)).toHaveText("Players 10 of 10");
  // A person added by the roster who left the lobby can still be removed from the list.
  await pushTeams(page, { lobby: "none" });
  await expect(playersHeading(page)).toHaveText("Players 8 of 8");
  await page.locator('.team-row[data-puuid="fx-11"]').getByRole("button").last().click();
  await page.getByRole("menuitem", { name: "Remove from this list" }).click();
  await expect(playersHeading(page)).toHaveText("Players 7 of 7");
});

test("Teams Matchups: an armed Delete is cancelled when the menu closes", async ({ page }) => {
  await open(page, "screens-app--teams-tab-saved");
  await tabBtn(page, /^Matchups/).click();
  const card = page.getByRole("listitem", { name: "Friday 5v5" });
  await card.getByRole("button", { name: "More for Friday 5v5" }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await expect(page.getByRole("menuitem", { name: "Click again to delete" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await card.getByRole("button", { name: "More for Friday 5v5" }).click();
  await page.getByRole("menuitem", { name: "Delete", exact: true }).click(); // a first click again, not a second one
  await expect(page.locator(".matchup-card h3")).toHaveCount(3);
  await expect(page.getByRole("menuitem", { name: "Click again to delete" })).toBeVisible();
});

test("Teams Match: leaving a saved matchup keeps its Priority; Saved / Roster names follow rename and delete", async ({ page }) => {
  await open(page, "screens-app--teams-tab-saved");
  await tabBtn(page, /^Matchups/).click();
  await page.getByRole("listitem", { name: "Quick 4v4" }).getByRole("button", { name: "Open in Match" }).click();
  const prio = page.getByRole("group", { name: "Priority" }).getByRole("button", { pressed: true });
  await expect(page.getByTestId("proposal-count")).toHaveText("Saved: Quick 4v4");
  await expect(prio).toHaveText("Lanes");
  await page.getByRole("button", { name: "Next proposal" }).click();
  await expect(prio).toHaveText("Lanes");
  await expect(page.getByTestId("proposal-count")).toHaveText(/^2 \/ \d+$/);
  // Changing the people drops the saved matchup and keeps its Priority too.
  await tabBtn(page, /^Matchups/).click();
  await page.getByRole("listitem", { name: "Quick 4v4" }).getByRole("button", { name: "Open in Match" }).click();
  await include(page, "Player12").uncheck();
  await include(page, "Player4").check();
  await expect(page.locator("[data-testid=proposal-count][data-saved]")).toHaveCount(0);
  await expect(prio).toHaveText("Lanes");
  await include(page, "Player4").uncheck();
  await include(page, "Player12").check();
  // Rename while it is open: the new name shows; delete: the "Saved:" line is gone.
  await tabBtn(page, /^Matchups/).click();
  const card = page.getByRole("listitem", { name: "Friday 5v5" });
  await card.getByRole("button", { name: "Open in Match" }).click();
  await expect(page.getByTestId("proposal-count")).toHaveText("Saved: Friday 5v5");
  await tabBtn(page, /^Matchups/).click();
  await card.getByRole("button", { name: "More for Friday 5v5" }).click();
  await page.getByRole("menuitem", { name: "Rename" }).click();
  await rosterDialog(page, "Rename matchup").getByLabel("Matchup name").fill("Fri renamed");
  await rosterDialog(page, "Rename matchup").getByRole("button", { name: "Rename", exact: true }).click();
  await tabBtn(page, "Match").click();
  await expect(page.getByTestId("proposal-count")).toHaveText("Saved: Fri renamed");
  await tabBtn(page, /^Matchups/).click();
  const renamed = page.getByRole("listitem", { name: "Fri renamed" });
  await renamed.getByRole("button", { name: "More for Fri renamed" }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await page.getByRole("menuitem", { name: "Click again to delete" }).click();
  await tabBtn(page, "Match").click();
  await expect(page.locator("[data-testid=proposal-count][data-saved]")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^(☆ Save|★ Saved as)/ })).toHaveText("☆ Save");
  // The roster line follows a rename and goes with a delete.
  await rostersBtn(page).click();
  await page.getByRole("menuitem", { name: "Friday 8 · 8 people" }).click();
  await expect(page.getByTestId("roster-line")).toHaveText("Roster: Friday 8");
  await rostersBtn(page).click();
  await page.getByRole("menuitem", { name: "Manage rosters…" }).click();
  const dlg = rosterDialog(page, "Manage rosters");
  await dlg.getByRole("button", { name: "Rename Friday 8" }).click();
  await dlg.getByRole("textbox").fill("Friday eight");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("roster-line")).toHaveText("Roster: Friday eight");
  await dlg.getByRole("button", { name: "Delete Friday eight" }).click();
  await dlg.getByRole("button", { name: "Click again to delete Friday eight" }).click();
  await expect(page.getByTestId("roster-line")).toHaveCount(0);
});

test("Teams Match: more than 20 checked people turn Save current as… off, with the reason", async ({ page }) => {
  await open(page, "screens-teams--roster-too-many");
  const dlg = rosterDialog(page, "Save roster");
  await expect(dlg).toContainText("Rosters hold up to 20 people (21 are checked)");
  await expect(dlg.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
  await page.keyboard.press("Escape");
  await rostersBtn(page).click();
  await expect(page.getByRole("menuitem", { name: /Save current as…/ })).toBeDisabled();
  await expect(page.getByTestId("menu-note")).toHaveText(/Rosters hold up to 20 people/);
});

test("Teams Match: the default names use the time the dialog opens, not when the page loaded", async ({ page }) => {
  await page.clock.install({ time: new Date(2026, 2, 5, 12, 0) });
  await open(page, "screens-app--teams-tab");
  await rostersBtn(page).click();
  await page.getByRole("menuitem", { name: "Save current as…" }).click();
  await expect(rosterDialog(page, "Save roster").getByLabel("Roster name")).toHaveValue("Roster 3/5");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "☆ Save" }).click();
  await expect(rosterDialog(page, "Save matchup").getByLabel("Matchup name")).toHaveValue("Matchup 3/5 #1");
  await page.keyboard.press("Escape");
  await page.clock.setFixedTime(new Date(2026, 3, 9, 12, 0));
  await rostersBtn(page).click();
  await page.getByRole("menuitem", { name: "Save current as…" }).click();
  await expect(rosterDialog(page, "Save roster").getByLabel("Roster name")).toHaveValue("Roster 4/9");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "☆ Save" }).click();
  await expect(rosterDialog(page, "Save matchup").getByLabel("Matchup name")).toHaveValue("Matchup 4/9 #1");
});

test("Teams Match: Enter on a taken name keeps the rename field open with the message", async ({ page }) => {
  await open(page, "screens-app--teams-tab-saved");
  await rostersBtn(page).click();
  await page.getByRole("menuitem", { name: "Manage rosters…" }).click();
  const dlg = rosterDialog(page, "Manage rosters");
  await dlg.getByRole("button", { name: "Rename Friday 8" }).click();
  await dlg.getByRole("textbox").fill("the usual 10");
  await page.keyboard.press("Enter");
  await expect(dlg.getByRole("textbox")).toBeVisible();
  await expect(dlg.getByRole("textbox")).toHaveValue("the usual 10");
  await expect(dlg.getByText("That name is already used.")).toBeVisible();
  await dlg.getByRole("textbox").fill("Friday nine");
  await page.keyboard.press("Enter");
  await expect(dlg.getByRole("textbox")).toHaveCount(0);
  await expect(dlg.locator(".roster-row").filter({ hasText: "Friday nine" })).toHaveCount(1);
});

test("Teams layout: ☆ Save sits on the row of ◀ n / N ▶ at 1280px, and the Matchups search looks like the other inputs", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page, "screens-teams--match-ten-players");
  const nav = await page.getByRole("group", { name: "Proposal" }).boundingBox();
  const save = await page.getByRole("button", { name: "☆ Save" }).boundingBox();
  const prio = await page.getByRole("group", { name: "Priority" }).boundingBox();
  expect(Math.abs((save!.y + save!.height / 2) - (nav!.y + nav!.height / 2))).toBeLessThan(6);
  expect(save!.x).toBeGreaterThan(nav!.x + nav!.width - 1);
  expect(save!.y).toBeLessThan(prio!.y + prio!.height + 4);
  await open(page, "screens-teams--matchups-list");
  const style = (sel: string) => page.locator(sel).evaluate((e) => { const c = getComputedStyle(e); return [c.height, c.borderRadius, c.backgroundColor, c.borderTopColor].join("|"); });
  await open(page, "screens-teams--people-search");
  const people = await style("#people-search");
  await open(page, "screens-teams--matchups-list");
  expect(await style(".matchup-search")).toBe(people);
});

// ── Rune import (setting runeImport, M-044) ──

const rowOf = (page: Page) => page.locator(".runes-row").first();
const winBtn = (page: Page) => rowOf(page).getByRole("button", { name: "Apply runes: Highest Win" });
const pickBtn = (page: Page) => rowOf(page).getByRole("button", { name: "Apply runes: Most Common" });

test("Runes row: two buttons, both ready; pressing Most Common shows Applying… and then the mock result", async ({ page }) => {
  await open(page, "components-runesrow--ready");
  const row = rowOf(page);
  await expect(row).toHaveAttribute("data-mode", "ready");
  await expect(winBtn(page)).toHaveText("Highest Win");
  await expect(pickBtn(page)).toHaveText("Most Common");
  await expect(winBtn(page)).toHaveAttribute("aria-disabled", "false");
  await expect(pickBtn(page)).toHaveAttribute("aria-disabled", "false");
  await expect(row.locator(".runes-detail")).toHaveText("Highest Win: Conqueror + Resolve · Flash + Ignite");
  await expect(row.locator(".runes-status")).toHaveCount(0);
  await expect(row.getByRole("button", { name: "Reload the LoLalytics page" })).toHaveCount(0);
  await expect(row.getByRole("button", { name: "Copy rune detection diagnostics" })).toHaveCount(0);
  await pickBtn(page).click();
  await expect(row.getByRole("button", { name: "Applying runes" })).toHaveText("Applying…");
  await expect(winBtn(page)).toHaveAttribute("aria-disabled", "true"); // both stop while one applies
  await expect(pickBtn(page)).toBeVisible({ timeout: 5000 });
  await expect(winBtn(page)).toHaveAttribute("aria-disabled", "false");
});

test("Runes row: hovering Most Common shows its summary beside the buttons, and no popover", async ({ page }) => {
  await open(page, "components-runesrow--ready");
  const row = rowOf(page);
  await pickBtn(page).hover();
  await expect(row.locator(".runes-detail")).toHaveText("Most Common: Conqueror + Resolve · Flash + Teleport");
  await expect(page.locator(".runes-reasons")).toHaveCount(0);
  await expect(pickBtn(page)).not.toHaveAttribute("title", /.+/);
});

test("Runes row: the warning popover shows while the pointer is on the buttons, never takes the pointer, and goes when it leaves", async ({ page }) => {
  await open(page, "components-runesrow--partial-closed");
  await expect(page.locator(".runes-reasons:not([hidden])")).toHaveCount(0);
  await winBtn(page).hover();
  const tip = page.locator(".runes-reasons:not([hidden])");
  await expect(tip).toBeVisible();
  await expect(tip).toHaveCSS("pointer-events", "none");
  await page.mouse.move(2, 2);
  await expect(page.locator(".runes-reasons:not([hidden])")).toHaveCount(0);
  // a click leaves focus on the button, but that must not keep the popover after the pointer leaves
  await winBtn(page).click();
  await page.mouse.move(2, 2);
  await expect(page.locator(".runes-reasons:not([hidden])")).toHaveCount(0);
});

test("Runes row: one build invalid (partial): only that button stops and says why", async ({ page }) => {
  await open(page, "components-runesrow--partial");
  const row = rowOf(page);
  await expect(row).toHaveAttribute("data-mode", "partial");
  await expect(winBtn(page)).toHaveAttribute("aria-disabled", "false");
  await expect(pickBtn(page)).toHaveAttribute("aria-disabled", "true");
  await expect(row.locator(".runes-detail")).toHaveText("Most Common: invalid rune page");
  await expect(row.locator(".runes-status")).toHaveAttribute("data-kind", "warn");
  await expect(page.locator(".runes-reasons:not([hidden])")).toContainText("validation-failed/pick/secondary");
  await expect(row.getByRole("button", { name: "Reload the LoLalytics page" })).toHaveCount(0);
  await expect(row.getByRole("button", { name: "Copy rune detection diagnostics" })).toBeVisible();
});

test("Runes row: no build data (Reload): both stop, Reload reloads and comes back", async ({ page }) => {
  await open(page, "components-runesrow--reload");
  const row = rowOf(page);
  await expect(row).toHaveAttribute("data-mode", "reload");
  await expect(row).toHaveAttribute("data-blocked", "state-not-found");
  await expect(winBtn(page)).toHaveAttribute("aria-disabled", "true");
  await expect(pickBtn(page)).toHaveAttribute("aria-disabled", "true");
  await expect(row.locator(".runes-detail")).toContainText("Build data not found · state-not-found/no-script");
  const reload = row.getByRole("button", { name: "Reload the LoLalytics page" });
  await expect(reload).toHaveAttribute("aria-disabled", "false");
  await reload.click();
  await expect(reload).toHaveText("Reloading…");
  await expect(reload).toHaveAttribute("aria-disabled", "true");
  await expect(reload).toHaveText("Reload", { timeout: 5000 });
});

test("Runes row: Reading is neutral (no warning, nothing pressable, no Reload); a failed page offers Reload", async ({ page }) => {
  await open(page, "components-runesrow--reading");
  const row = rowOf(page);
  await expect(row).toHaveAttribute("data-mode", "reading");
  await expect(winBtn(page)).toHaveAttribute("aria-disabled", "true");
  await expect(pickBtn(page)).toHaveAttribute("aria-disabled", "true");
  await expect(row.locator(".runes-detail")).toHaveText("Reading the page…");
  await expect(row.locator(".runes-status")).toHaveCount(0);
  await expect(row.getByRole("button", { name: "Reload the LoLalytics page" })).toHaveCount(0);
  await open(page, "components-runesrow--page-failed");
  await expect(rowOf(page)).toHaveAttribute("data-blocked", "page-failed");
  await expect(rowOf(page).locator(".runes-detail")).toHaveText("Page didn't load");
  await expect(rowOf(page).getByRole("button", { name: "Reload the LoLalytics page" })).toBeVisible();
});

test("Runes row: in game both buttons are disabled and the warning explains it on focus", async ({ page }) => {
  await open(page, "components-runesrow--in-game");
  const row = rowOf(page);
  await expect(row).toHaveAttribute("data-blocked", "in-game");
  await expect(winBtn(page)).toHaveAttribute("aria-disabled", "true");
  await expect(pickBtn(page)).toHaveAttribute("aria-disabled", "true");
  await page.keyboard.press("Escape"); // the story opens the popover; close it, then open it by focus
  await expect(page.locator(".runes-reasons:not([hidden])")).toHaveCount(0);
  await row.locator(".runes-status").focus();
  const tip = page.locator(".runes-reasons:not([hidden])");
  await expect(tip).toBeVisible();
  await expect(tip).toContainText("In game");
  const t = await tip.boundingBox();
  const r = await row.boundingBox();
  expect(t!.y + t!.height).toBeLessThanOrEqual(r!.y); // upward: its bottom edge is above the row
});

test("Runes row: several reasons are listed in the fixed order, with the first one and +2 beside the buttons", async ({ page }) => {
  await open(page, "components-runesrow--multiple-reasons");
  const row = rowOf(page);
  await expect(row.locator(".runes-detail")).toHaveText("Build data not found · state-not-found/no-script +2");
  const tip = page.locator(".runes-reasons:not([hidden])");
  await expect(tip).toBeVisible();
  await expect(tip.locator(".runes-reason")).toHaveCount(3);
  await expect(tip.locator(".runes-reason").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.code))).resolves.toEqual(["state-not-found", "wrong-champion", "pages-full"]);
  await expect(row.locator(".runes-status")).toHaveAttribute("aria-label", "3 problems: Build data not found; Wrong champion; Rune pages full");
});

test("Runes row: a note only (outside champ select) keeps the buttons usable and shows no icon", async ({ page }) => {
  await open(page, "components-runesrow--spells-skipped-note");
  await expect(winBtn(page)).toHaveAttribute("aria-disabled", "false");
  await expect(pickBtn(page)).toHaveAttribute("aria-disabled", "false");
  await expect(rowOf(page).locator(".runes-status")).toHaveCount(0);
  await winBtn(page).hover();
  await expect(page.locator(".runes-reasons")).toHaveCount(0);
});

test("Runes row: Copy diagnostics appears only when there is a problem to report", async ({ page }) => {
  const copy = (p: Page) => p.getByRole("button", { name: "Copy rune detection diagnostics" }).first();
  await open(page, "components-runesrow--reload");
  await expect(copy(page)).toBeVisible();
  await open(page, "components-runesrow--ready");
  await expect(copy(page)).toHaveCount(0);
  await open(page, "components-runesrow--in-game");
  await expect(copy(page)).toHaveCount(0);
});

test("Runes row: with the setting off a pane has no Runes row", async ({ page }) => {
  await open(page, "components-viewerpane--build");
  await expect(page.locator(".runes-row")).toHaveCount(0);
});

test("Runes row in a pane: the popover never goes over the page area (below the header)", async ({ page }) => {
  for (const id of ["components-viewerpane--runes-row-not-detected", "components-viewerpane--header-narrow-runes-reasons"]) {
    await open(page, id);
    const row = page.locator(".runes-row");
    await expect(row).toHaveAttribute("data-blocked", "state-not-found");
    const tip = page.locator(".runes-reasons:not([hidden])");
    await expect(tip).toBeVisible();
    const t = (await tip.boundingBox())!;
    const head = (await page.locator(".pane-head").boundingBox())!;
    const body = (await page.locator(".pane-body").boundingBox())!;
    expect(t.y + t.height).toBeLessThanOrEqual(head.y + head.height);
    expect(t.y + t.height).toBeLessThanOrEqual(body.y);
  }
});

const HEADER_PARTS = [".ph-ident", ".enemy-picks", ".nav-group", ".ph-close", ".ph-page", ".runes-row"];
for (const [id, rows] of [
  ["components-viewerpane--header-wide", 2],
  ["components-viewerpane--header-medium", 3],
  ["components-viewerpane--header-narrow", 4],
] as const) {
  test(`Pane header (${id}): ${rows} rows, nothing overlaps, everything is inside the header`, async ({ page }) => {
    await open(page, id);
    const head = (await page.locator(".pane-head").boundingBox())!;
    const boxes: { sel: string; x: number; y: number; width: number; height: number }[] = [];
    for (const sel of HEADER_PARTS) boxes.push({ sel, ...(await page.locator(`.pane-head ${sel}`).first().boundingBox())! });
    for (const b of boxes) {
      expect(b.x, b.sel).toBeGreaterThanOrEqual(head.x - 0.5);
      expect(b.x + b.width, b.sel).toBeLessThanOrEqual(head.x + head.width + 0.5);
      expect(b.y + b.height, b.sel).toBeLessThanOrEqual(head.y + head.height + 0.5);
    }
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i]!;
        const b = boxes[j]!;
        const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
        const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
        expect(w > 0.5 && h > 0.5, `${a.sel} overlaps ${b.sel}`).toBe(false);
      }
    }
    // the two Runes buttons are whole, inside the Runes area, and side by side (labels are never cut)
    const area = boxes.find((b) => b.sel === ".runes-row")!;
    const buttons = page.locator(".runes-row .runes-btn");
    await expect(buttons).toHaveCount(2);
    const bb = [(await buttons.nth(0).boundingBox())!, (await buttons.nth(1).boundingBox())!];
    for (const b of bb) {
      expect(b.x).toBeGreaterThanOrEqual(area.x - 0.5);
      expect(b.x + b.width).toBeLessThanOrEqual(area.x + area.width + 0.5);
    }
    expect(bb[0]!.x + bb[0]!.width).toBeLessThanOrEqual(bb[1]!.x);
    for (const label of await page.locator(".runes-row .runes-btn-label").all()) {
      expect(await label.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    }
    // rows: the boxes' vertical centers fall in `rows` separate bands (items are centered in fixed-height rows)
    const centers = boxes.map((b) => b.y + b.height / 2).sort((a, b) => a - b);
    const bands = centers.filter((c, i) => i === 0 || c - centers[i - 1]! > 12).length;
    expect(bands).toBe(rows);
    // the external page starts right below the header
    const body = (await page.locator(".pane-body").boundingBox())!;
    expect(Math.round(body.y)).toBe(Math.round(head.y + head.height));
  });
}

for (const id of ["components-viewerpane--header-narrow-reload", "components-viewerpane--header-narrow-partial", "components-viewerpane--header-wide-reload"]) {
  test(`Runes area (${id}): the buttons, Reload, the warning and the detail are whole and do not overlap`, async ({ page }) => {
    await open(page, id);
    const area = (await page.locator(".runes-row").boundingBox())!;
    const parts = page.locator(".runes-row .runes-btn, .runes-row .runes-reload, .runes-row .runes-status");
    const boxes = [];
    for (const el of await parts.all()) boxes.push((await el.boundingBox())!);
    expect(boxes.length).toBeGreaterThanOrEqual(3);
    for (const b of boxes) {
      expect(b.x).toBeGreaterThanOrEqual(area.x - 0.5);
      expect(b.x + b.width).toBeLessThanOrEqual(area.x + area.width + 0.5);
    }
    for (let i = 1; i < boxes.length; i++) expect(boxes[i - 1]!.x + boxes[i - 1]!.width).toBeLessThanOrEqual(boxes[i]!.x + 0.5);
    for (const label of await page.locator(".runes-row .runes-btn-label").all()) expect(await label.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    // the diagnostics button is in the row only where it fits; the popover always has it
    await page.locator(".runes-status").focus();
    await expect(page.locator(".runes-reasons:not([hidden])").getByRole("button", { name: "Copy diagnostics" })).toBeVisible();
  });
}

test("Runes popover: keyboard reachable (Enter on the warning moves into it), stays open while focused, Esc returns", async ({ page }) => {
  await open(page, "components-viewerpane--header-narrow-reload");
  const icon = page.locator(".runes-status");
  await icon.focus();
  await page.keyboard.press("Escape");
  await icon.focus();
  await page.keyboard.press("Enter");
  const copy = page.getByRole("dialog", { name: "Rune import details" }).getByRole("button", { name: "Copy diagnostics" });
  await expect(copy).toBeFocused();
  await page.waitForTimeout(400); // longer than the close delay: it stays while focus is inside
  await expect(page.locator(".runes-reasons:not([hidden])")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".runes-reasons:not([hidden])")).toHaveCount(0);
  await expect(icon).toBeFocused();
});

test("Enemy picks: five in pick order, the opponent is pressed; pressing another one sets it", async ({ page }) => {
  await open(page, "components-viewerpane--header-wide");
  const group = page.getByRole("group", { name: "Enemy team" });
  const buttons = group.getByRole("button");
  await expect(buttons).toHaveCount(5);
  const pressed = group.locator('[aria-pressed="true"]');
  await expect(pressed).toHaveCount(1);
  const other = group.locator('[aria-pressed="false"]').first();
  const label = await other.getAttribute("aria-label");
  await other.click();
  await expect(group.getByRole("button", { name: label! })).toHaveAttribute("aria-pressed", "true");
  await expect(pressed).toHaveCount(1);
});

test("Enemy picks: at 300px the visible icons are whole (the rest are hidden, not cut)", async ({ page }) => {
  await open(page, "components-viewerpane--header-narrow");
  const group = (await page.locator(".enemy-picks").boundingBox())!;
  const buttons = page.locator(".enemy-pick");
  const n = await buttons.count();
  let visible = 0;
  for (let i = 0; i < n; i++) {
    const b = (await buttons.nth(i).boundingBox())!;
    if (b.y + b.height <= group.y + group.height + 0.5 && b.x + b.width <= group.x + group.width + 0.5) visible++;
  }
  expect(visible).toBeGreaterThanOrEqual(3);
  const clipped = page.locator(".enemy-picks").evaluate((el) => el.scrollHeight);
  await expect(clipped).resolves.toBeGreaterThanOrEqual(24);
});

test("Enemy picks: none outside champ select; in ARAM they cannot be pressed", async ({ page }) => {
  await open(page, "components-viewerpane--header-no-champ-select");
  await expect(page.getByRole("group", { name: "Enemy team" })).toHaveCount(0);
  await open(page, "components-viewerpane--header-aram");
  await expect(page.locator(".enemy-pick").first()).toBeDisabled();
});

test("Toasts: every Rune import message is shown", async ({ page }) => {
  await open(page, "components-toasts--rune-messages");
  await expect(page.locator(".toast")).toHaveCount(22);
  await expect(page.locator(".toast").first()).toContainText("Applied Highest Win Build: Conqueror + Resolve, Ignite + Flash");
});

test("Settings: Rune import is off by default, says what it does, and the switch toggles it", async ({ page }) => {
  await open(page, "components-settingscards--rune-import");
  const sw = page.getByRole("switch", { name: "Show a Runes button on LoLalytics build pages" });
  await expect(sw).not.toBeChecked();
  await expect(page.locator("#rune-import-switch-desc")).toContainText("only when you press the button, and never during a game");
  await sw.click();
  await expect(sw).toBeChecked();
  await open(page, "components-settingscards--rune-import-on");
  await expect(page.getByRole("switch", { name: "Show a Runes button on LoLalytics build pages" })).toBeChecked();
});

test("Counter picks: five lane rows, my lane emphasized (YOU), favorites framed per lane; right-click toggles the row's lane favorite", async ({ page }) => {
  await open(page, "screens-app--champ-select-counter-picks");
  const section = page.getByRole("region", { name: "Counter", exact: true });
  const rows = section.getByTestId("cp-row");
  await expect(rows).toHaveCount(5);
  await page.locator(".counter-picks:not([data-loading])").waitFor();
  expect(await section.locator(".cp-row").evaluateAll((els) => els.map((e) => e.getAttribute("data-lane")))).toEqual(["top", "jungle", "middle", "bottom", "support"]);
  expect(await section.locator(".cp-row .cp-lane-label").allTextContents()).toEqual(["TOP", "JG", "MIDYOU", "BOT", "SUP"]);
  await expect(section.locator(".cp-row[data-mine]")).toHaveCount(1);
  await expect(section.locator(".cp-row[data-mine]")).toHaveAttribute("data-lane", "middle");
  await expect(section.locator(".cp-row .you")).toHaveCount(1);
  await expect(section.locator(".cp-row .cp-enemy")).toHaveCount(5); // every lane has an enemy in this scene
  await expect(section.getByTestId("cp-vs")).toHaveCount(0); // no VS strip
  await expect(section.locator(".cp-vs-chip")).toHaveCount(0);
  await expect(section.getByRole("heading", { name: "Counter", exact: true })).toBeVisible();
  // The emphasized row has a different background from the others.
  const bg = (sel: string) => section.locator(sel).evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(await bg(".cp-row[data-lane='middle']")).not.toBe(await bg(".cp-row[data-lane='top']"));
  // Every row is one strip of at most 15 counters (+ that lane's favorites that did not make it, after the divider).
  for (const lane of ["top", "jungle", "middle", "bottom", "support"]) {
    // Only champions that play the lane are offered, and Bot has few of them (about 23): fewer than 15 there is expected.
    const n = await section.locator(`.cp-row[data-lane="${lane}"] .cp-strip .cp-icon`).count();
    expect(n, lane).toBeGreaterThanOrEqual(lane === "bottom" || lane === "support" ? 8 : 15);
    expect(n, lane).toBeLessThanOrEqual(18);
  }
  await expect(section.locator(".cp-row[data-lane='middle'] .cp-divider")).toHaveCount(1);
  await expect(section.locator(".cp-row[data-lane='jungle'] .cp-divider")).toHaveCount(1);
  await expect(section.locator(".cp-row[data-lane='top'] .cp-divider")).toHaveCount(0);
  await expect(section.locator(".cp-row[data-lane='top'] .cp-icon[data-fav]")).toHaveCount(0); // no Top favorites
  await expect(section.locator(".cp-row[data-lane='middle'] .cp-icon[data-fav]")).toHaveCount(3);
  await expect(section.locator(".cp-yours")).toHaveCount(0);
  await expect(section.getByLabel("Lane for counter picks")).toHaveCount(0); // my lane is the prediction only
  await expect(section.getByRole("button", { name: "Patch", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(section.getByRole("button", { name: "7d", exact: true })).toHaveAttribute("aria-pressed", "false");
  await section.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${shotDir}counter-picks-in-sidebar.png` });
  // The sidebar section fits in the 1280x800 window next to Cooldowns.
  const box = await section.boundingBox();
  expect(box!.y + box!.height).toBeLessThanOrEqual(800);
  // The favorite's frame is a gold ring around the icon.
  const ring = await section.locator(".cp-icon[data-fav] .champ-icon").first().evaluate((el) => getComputedStyle(el).boxShadow);
  expect(ring).toContain("rgb(255, 200, 61)");
  await expect(section.locator(".cp-icon[data-fav] .cp-star").first()).toBeVisible();
  // Right-click in the Top row: that lane's favorite (the frame shows in Top only), again: remove.
  const target = section.locator(".cp-row[data-lane='top'] .cp-icon:not([data-fav])").first();
  const id = await target.getAttribute("data-cp-id");
  await target.click({ button: "right" });
  await expect(section.locator(`.cp-row[data-lane='top'] .cp-icon[data-cp-id="${id}"][data-fav]`)).toHaveCount(1);
  await expect(section.locator(`.cp-row[data-lane='middle'] .cp-icon[data-cp-id="${id}"][data-fav]`)).toHaveCount(0);
  await section.locator(`.cp-row[data-lane='top'] .cp-icon[data-cp-id="${id}"]`).click({ button: "right" });
  await expect(section.locator(`.cp-icon[data-cp-id="${id}"][data-fav]`)).toHaveCount(0);
});

test("Counter picks: a strip scrolls sideways and a click opens a Build viewer in the row's lane against the row's enemy", async ({ page }) => {
  await open(page, "screens-app--champ-select-counter-picks");
  const section = page.getByRole("region", { name: "Counter", exact: true });
  const row = section.locator(".cp-row[data-lane='jungle']");
  const strip = row.getByTestId("cp-strip");
  const dims = await strip.evaluate((el) => ({ sw: el.scrollWidth, cw: el.clientWidth }));
  expect(dims.sw).toBeGreaterThan(dims.cw);
  // The vertical wheel moves the strip, and the left edge then fades.
  await expect(row.locator(".cp-strip-wrap[data-right]")).toHaveCount(1);
  await strip.hover();
  await page.mouse.wheel(0, 300);
  await expect.poll(() => strip.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
  await expect(row.locator(".cp-strip-wrap[data-left]")).toHaveCount(1);
  // A click on an icon at the end of the strip (after scrolling): a Build viewer in Jungle, the Jungle enemy as the opponent (even though I am Mid).
  const enemy = (await row.locator(".cp-enemy").getAttribute("title"))!.split(":")[0]!;
  const last = strip.locator(".cp-icon").last();
  await last.scrollIntoViewIfNeeded();
  const viewers = page.locator(".viewer-pane");
  const before = await viewers.count();
  await last.click();
  await expect(viewers).toHaveCount(before + 1);
  await expect(viewers.last().getByRole("button", { name: "Enemy laner", exact: true })).toContainText(enemy);
  await expect(viewers.last().getByRole("button", { name: "Lane", exact: true })).toContainText("Jungle");
});

test("Counter picks: the period toggle asks for the other period; going back uses what is held; Refresh asks again", async ({ page }) => {
  await open(page, "components-counterpicks--results");
  const section = page.getByRole("region", { name: "Counter", exact: true });
  await expect(section.locator(".cp-row .cp-icon").first()).toBeVisible();
  await page.locator(".counter-picks:not([data-loading])").waitFor();
  const calls = () => page.evaluate(() => (window as unknown as { __cpCalls: { period: string }[] }).__cpCalls.map((c) => c.period));
  expect(await calls()).toEqual(Array(5).fill("patch"));
  await section.getByRole("button", { name: "7d", exact: true }).click();
  await expect(section.getByRole("button", { name: "7d", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect.poll(calls).toEqual([...Array(5).fill("patch"), ...Array(5).fill("7d")]);
  await page.locator(".counter-picks:not([data-loading])").waitFor();
  await expect(section.getByTestId("cp-thin")).toHaveCount(0); // chosen by hand: no note
  await section.getByRole("button", { name: "Patch", exact: true }).click();
  await expect(section.locator(".cp-row[data-state='ok']")).toHaveCount(5);
  expect((await calls()).length).toBe(10); // nothing asked again
  await section.getByRole("button", { name: "Refresh counter picks" }).click();
  await expect.poll(async () => (await calls()).length).toBe(15);
});

test("Counter picks: thin Patch data switches to 7d by itself with a note; a manual choice sticks; a new match starts on Patch again", async ({ page }) => {
  await open(page, "components-counterpicks--new-match-resets");
  const section = page.getByRole("region", { name: "Counter", exact: true });
  const patchBtn = section.getByRole("button", { name: "Patch", exact: true });
  const sevenBtn = section.getByRole("button", { name: "7d", exact: true });
  const calls = () => page.evaluate(() => (window as unknown as { __cpCalls: { period: string }[] }).__cpCalls.map((c) => c.period));
  // Automatic: the 5 Patch pages are thin, so the 7d pages follow and the note shows.
  await expect(sevenBtn).toHaveAttribute("aria-pressed", "true");
  await expect(section.getByTestId("cp-thin")).toHaveText("New patch, few games: showing 7d.");
  await expect.poll(calls).toEqual([...Array(5).fill("patch"), ...Array(5).fill("7d")]);
  await page.locator(".counter-picks:not([data-loading])").waitFor();
  await expect(section.locator(".cp-row[data-state='ok']")).toHaveCount(5);
  // Manual Patch wins: still thin, but no switching and no note.
  await patchBtn.click();
  await expect(patchBtn).toHaveAttribute("aria-pressed", "true");
  await expect(section.getByTestId("cp-thin")).toHaveCount(0);
  await page.waitForTimeout(500);
  await expect(patchBtn).toHaveAttribute("aria-pressed", "true");
  expect((await calls()).length).toBe(10);
  // The match ends (no enemies) and a new one starts (a new matchSeq): automatic again, so it switches to 7d by itself.
  await page.getByRole("button", { name: "End match" }).click();
  await expect(section).toHaveCount(0); // no enemies: no section
  await page.getByRole("button", { name: "New match" }).click();
  await expect(sevenBtn).toHaveAttribute("aria-pressed", "true");
  await expect(section.getByTestId("cp-thin")).toBeVisible();
});

test("Counter picks: after the game nothing is asked again on its own; Refresh and an enemy's retry still ask", async ({ page }) => {
  await page.clock.install();
  await open(page, "components-counterpicks--after-the-game");
  const section = page.getByRole("region", { name: "Counter", exact: true });
  const count = () => page.evaluate(() => (window as unknown as { __cpCalls: unknown[] }).__cpCalls.length);
  await page.clock.runFor(1000);
  await expect.poll(count).toBe(5); // four ok, Zed failed
  await expect(section.locator(".cp-enemy[data-status='failed']")).toHaveCount(1);
  // Champ select keeps asking again: past 12 hours the four expired tables and Zed's failed one are asked for.
  await page.clock.fastForward("12:01:00");
  await expect.poll(count).toBe(10);
  await page.locator(".counter-picks:not([data-loading])").waitFor();
  // In game the section is gone; time passes.
  await page.getByRole("button", { name: "Start game" }).click();
  await expect(section).toHaveCount(0);
  await page.clock.fastForward("12:01:00");
  // After the game it comes back with what it held, and asks for nothing.
  await page.getByRole("button", { name: "End game" }).click();
  await expect(section).toBeVisible();
  await expect(section.getByTestId("cp-row")).toHaveCount(5);
  await expect(section.locator(".cp-enemy[data-status='failed']")).toHaveCount(1);
  await expect(section.locator(".cp-row .cp-icon").first()).toBeVisible();
  await page.clock.runFor(500);
  await page.waitForTimeout(500);
  expect(await count()).toBe(10);
  // An enemy's retry and Refresh still ask.
  await section.getByRole("button", { name: "Could not load counters for Zed. Click to retry." }).click();
  await expect.poll(count).toBe(11);
  await page.locator(".counter-picks:not([data-loading])").waitFor();
  await section.getByRole("button", { name: "Refresh counter picks" }).click();
  await expect.poll(count).toBe(16);
});

test("Counter picks: the thin-data note is short and never cut off at 240px and 300px, and the header stays one line", async ({ page }) => {
  for (const [id, w] of [["auto-switched-narrow", 240], ["auto-switched", 300]] as const) {
    await open(page, `components-counterpicks--${id}`);
    const section = page.getByRole("region", { name: "Counter", exact: true });
    await expect(section.getByTestId("cp-thin")).toBeVisible();
    await page.locator(".counter-picks:not([data-loading])").waitFor();
    const head = await section.locator(".section-head").boundingBox();
    expect(head!.height, `${w}px header`).toBeLessThan(40);
    const note = await section.getByTestId("cp-thin").boundingBox();
    // One line where the font allows; never more than two, and never clipped (fonts differ between machines: CI's is wider).
    expect(note!.height, `${w}px note`).toBeLessThan(36);
    expect(await section.getByTestId("cp-thin").evaluate((el) => el.scrollWidth <= el.clientWidth && getComputedStyle(el).textOverflow !== "ellipsis"), `${w}px note is not cut off`).toBe(true);
    await page.screenshot({ path: `${shotDir}counter-picks-thin-${w}.png` });
  }
});

test("Counter picks: a failed enemy's icon in its row is dimmed with a warning and retries on its own; the rows stay", async ({ page }) => {
  await open(page, "components-counterpicks--one-enemy-failed");
  const section = page.getByRole("region", { name: "Counter", exact: true });
  await expect(section.locator(".cp-row .cp-enemy[data-status='failed']")).toHaveCount(1);
  await expect(section.locator(".cp-row .cp-enemy[data-status='failed'] .cp-warn")).toHaveCount(1);
  await expect(section.locator(".cp-row[data-lane='middle'] .cp-enemy[data-status='failed']")).toHaveCount(1);
  await expect(section.getByTestId("cp-row")).toHaveCount(5);
  await expect(section.getByText("Could not load LoLalytics counters.")).toHaveCount(0);
  await expect(section.locator(".cp-row .cp-icon").first()).toBeVisible();
  const retry = section.getByRole("button", { name: "Could not load counters for Zed. Click to retry." });
  await expect(retry).toBeVisible();
  await expect(retry).toHaveAttribute("title", "Could not load counters for Zed. Click to retry.");
});

test("Counter picks: loading, one enemy loading, all failed, two enemies, no lane, and narrow / wide sidebars", async ({ page }) => {
  await open(page, "components-counterpicks--loading");
  await expect(page.locator(".cp-row[data-state='loading'] .cp-skeleton")).toHaveCount(30);
  await open(page, "components-counterpicks--one-enemy-loading");
  await expect(page.locator(".cp-row .cp-enemy[data-status='loading']")).toHaveCount(1);
  await expect(page.locator(".cp-row .cp-skeleton")).toHaveCount(0);
  await expect(page.locator(".cp-row .cp-icon").first()).toBeVisible();
  await open(page, "components-counterpicks--one-enemy-failed-model");
  await expect(page.locator(".cp-row .cp-enemy[data-status='failed']")).toHaveCount(1);
  await open(page, "components-counterpicks--all-failed");
  await expect(page.getByText("Could not load LoLalytics counters.")).toBeVisible();
  await expect(page.getByTestId("cp-row")).toHaveCount(0);
  await open(page, "components-counterpicks--two-enemies");
  await expect(page.getByTestId("cp-row")).toHaveCount(5);
  await expect(page.locator(".cp-enemy-none")).toHaveCount(3);
  await expect(page.locator(".cp-row .cp-enemy[data-enemy]")).toHaveCount(2);
  for (const id of ["results-narrow", "results", "results-wide"]) {
    await open(page, `components-counterpicks--${id}`);
    await expect(page.getByTestId("cp-row")).toHaveCount(5);
    for (const strip of await page.getByTestId("cp-strip").all()) {
      const h = await strip.evaluate((el) => el.getBoundingClientRect().height);
      expect(h).toBeLessThan(60); // never wraps to a second line
    }
  }
  await open(page, "components-counterpicks--no-lane");
  await expect(page.getByTestId("cp-row")).toHaveCount(5);
  await expect(page.locator(".cp-row[data-mine]")).toHaveCount(0);
  await expect(page.getByText("Lane?")).toHaveCount(0);
});

test("Settings: favorite picks are added by search and removed with a click, and the switch is on by default", async ({ page }) => {
  await open(page, "screens-app--settings");
  const card = page.getByRole("region", { name: "Counter picks" });
  await expect(card.getByRole("switch")).toBeChecked();
  await card.getByRole("button", { name: "Add a Mid favorite pick" }).click();
  await card.getByLabel("Add a Mid favorite pick").fill("ahri");
  await card.getByRole("option").first().click();
  await expect(card.locator('.fav-lane[data-lane="middle"] .fav-chip')).toHaveCount(1);
  await card.getByRole("button", { name: "Remove Ahri from Mid" }).click();
  await expect(card.locator('.fav-lane[data-lane="middle"] .fav-chip')).toHaveCount(0);
});
