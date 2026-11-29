/**
 * Rune import (M-044) over the real data path on Linux, no League Client: scenario -> fake LCU (HTTP + WAMP, writes accepted)
 * -> the real connector (probe + gated write) -> core. The page data is the committed LoLalytics state fixture, read by the real parser.
 */
import { readFileSync } from "node:fs";
import { createServer } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { applyLolalyticsBuild, createRunesMonitor, parseScenario, readLolalyticsState, runeResultMessage, type CurrentResult } from "@lol-viewer/core";
import { stateHtml } from "../../core/src/runes/test-helpers.ts";
import { buildProbePath, findCredentials, startLcuConnector, type LcuConnector } from "@lol-viewer/lcu";
import { startFakeLcu, type FakeLcu } from "@lol-viewer/fake-lcu";

const scenario = parseScenario(readFileSync(new URL("../../../scenarios/rune-import.jsonl", import.meta.url), "utf8"));
const PAGE_URL = "https://lolalytics.com/lol/aatrox/build/?lane=top";
/** The page's builds as the monitor's `current` gives them (the fixture's state, read by the real parser). */
const builds = async (): Promise<CurrentResult> => {
  const r = readLolalyticsState(stateHtml(), "document", PAGE_URL);
  if (!r.ok) throw new Error("fixture");
  return { url: PAGE_URL, championId: r.championId, source: "page", win: r.win, pick: r.pick };
};
const PERKS = [8010, 9111, 9104, 8299, 8444, 8451, 5008, 5008, 5013];

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

const until = async (cond: () => boolean, ms = 4000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timeout");
    await new Promise((r) => setTimeout(r, 10));
  }
};
const closedPort = async () => {
  const s = createServer().listen(0, "127.0.0.1");
  await new Promise((r) => s.once("listening", r));
  const p = (s.address() as { port: number }).port;
  await new Promise((r) => s.close(r));
  return p;
};

async function setup(opts: { to: number; liveClientUrl?: string; onWrite?: (fake: FakeLcu, method: string) => void }) {
  const holder: { fake?: FakeLcu } = {};
  const fake = await startFakeLcu({
    lines: scenario,
    autoplay: false,
    acceptWrites: true,
    ...(opts.onWrite ? { onWrite: (w) => opts.onWrite!(holder.fake!, w.method) } : {}),
  });
  holder.fake = fake;
  cleanups.push(() => fake.close());
  fake.advanceTo(opts.to);
  const statuses: string[] = [];
  const conn: LcuConnector = startLcuConnector({
    findCredentials: () => findCredentials([fake.lockfilePath]),
    onEvent: () => {},
    onStatus: (s) => statuses.push(s),
    retryMs: 20,
    liveClientUrl: opts.liveClientUrl ?? `https://127.0.0.1:${await closedPort()}`,
  });
  cleanups.push(() => conn.stop());
  await until(() => statuses.includes("connected"));
  const apply = () =>
    applyLolalyticsBuild({ builds, get: conn.probe, write: conn.write, buildPath: (id) => buildProbePath(id) }, { viewId: "viewer-1", build: "win" });
  return { fake, conn, apply };
}
const pagesOf = (fake: FakeLcu) => fetchJson<{ id: number; name: string; current: boolean }[]>(fake, "/lol-perks/v1/pages");
async function fetchJson<T>(fake: FakeLcu, path: string): Promise<T> {
  const res = await fetch(`http://127.0.0.1:${fake.port}${path}`, { headers: { Authorization: "Basic " + Buffer.from(`riot:${fake.password}`).toString("base64") } });
  return (await res.json()) as T;
}

describe("Rune import against the fake LCU", () => {
  it("replaces the app's page and sets the spells in champ select, then reports it as already set", async () => {
    const { fake, apply } = await setup({ to: 1000 });
    const r = await apply();
    expect(r).toMatchObject({ status: "applied", build: "win", championId: 266, runes: { status: "written", replaced: true }, spells: { status: "written", spellIds: [14, 4] } });
    expect(fake.acceptedWrites.map((w) => [w.method, w.path, w.body, w.status])).toEqual([
      ["DELETE", "/lol-perks/v1/pages/51", null, 204],
      ["POST", "/lol-perks/v1/pages", { name: "LoL Viewer", primaryStyleId: 8000, subStyleId: 8400, selectedPerkIds: PERKS, current: true }, 200],
      ["PATCH", "/lol-champ-select/v1/session/my-selection", { spell1Id: 14, spell2Id: 4 }, 204],
    ]);
    const pages = await pagesOf(fake);
    expect(pages.map((p) => p.name)).toEqual(["Preset 1", "Page A", "LoL Viewer"]);
    expect(pages.filter((p) => p.name === "LoL Viewer")).toHaveLength(1);
    expect(runeResultMessage(r)).toEqual({ kind: "success", text: "Applied Highest Win Build: Conqueror + Resolve, Ignite + Flash" });

    const again = await apply();
    expect(runeResultMessage(again)).toEqual({ kind: "info", text: "Already set: Conqueror + Resolve, Ignite + Flash" });
    expect(fake.acceptedWrites).toHaveLength(3);
    expect(fake.rejectedWrites).toEqual([]);
  });

  it("in game: the page is not read, nothing is written or even attempted", async () => {
    const { fake, apply } = await setup({ to: 9000 });
    expect(await apply()).toEqual({ status: "error", error: "game-in-progress" });
    expect(fake.acceptedWrites).toEqual([]);
    expect(fake.rejectedWrites).toEqual([]);
  });

  it("a game starting between the delete and the create: the create is never sent", async () => {
    const { fake, apply } = await setup({
      to: 1000,
      onWrite: (f, method) => {
        if (method === "DELETE") f.set("/lol-gameflow/v1/gameflow-phase", "GameStart");
      },
    });
    expect(await apply()).toEqual({ status: "error", error: "game-in-progress", afterDelete: true });
    expect(fake.acceptedWrites.map((w) => w.method)).toEqual(["DELETE"]);
    expect(fake.rejectedWrites).toEqual([]);
    // the user's own page is untouched; the app page is gone and the next apply creates it again
    expect((await pagesOf(fake)).map((p) => p.name)).toEqual(["Preset 1", "Page A"]);
  });

  it("an open Live Client port (a game is running) stops everything, whatever the phase says", async () => {
    const live = createServer().listen(0, "127.0.0.1");
    await new Promise((r) => live.once("listening", r));
    cleanups.push(() => new Promise((r) => live.close(r)));
    const port = (live.address() as { port: number }).port;
    const { fake, apply } = await setup({ to: 1000, liveClientUrl: `https://127.0.0.1:${port}` });
    expect(await apply()).toEqual({ status: "error", error: "game-in-progress" });
    expect(fake.acceptedWrites).toEqual([]);
    expect(fake.rejectedWrites).toEqual([]);
  });

  it("in the lobby only the runes are set; the spells are skipped", async () => {
    const { fake, apply } = await setup({ to: 0 });
    const r = await apply();
    expect(r).toMatchObject({ status: "applied", spells: { status: "skipped", reason: "not-in-champ-select" } });
    expect(fake.acceptedWrites.map((w) => w.method)).toEqual(["DELETE", "POST"]);
  });

  it("a champion that is not mine stops it before anything is written", async () => {
    const { fake, apply } = await setup({ to: 5000 });
    expect(await apply()).toEqual({ status: "error", error: "champion-mismatch", pageChampionId: 266, myChampionId: 122 });
    expect(fake.acceptedWrites).toEqual([]);
  });

  it("full pages with no app page: pages-full, nothing is overwritten", async () => {
    const { fake, apply } = await setup({ to: 1000 });
    const preset = { id: 1, name: "Preset 1", isEditable: false, isDeletable: false, current: false };
    fake.set("/lol-perks/v1/pages", [preset, { ...preset, id: 50, name: "Page A", isEditable: true, isDeletable: true, current: true }, { ...preset, id: 51, name: "Page B", isEditable: true, isDeletable: true }]);
    expect(await apply()).toEqual({ status: "error", error: "pages-full" });
    expect(fake.acceptedWrites).toEqual([]);
    expect((await pagesOf(fake)).map((p) => p.name)).toEqual(["Preset 1", "Page A", "Page B"]);
  });

  it("the monitor reads the pages state on events only: a page deleted in the client shows up on focus, not by itself", async () => {
    const { fake, conn } = await setup({ to: 1000 });
    let clock = 1_000_000;
    const logs: string[] = [];
    const monitor = createRunesMonitor({
      isTarget: () => false,
      targets: () => [],
      url: () => null,
      intercepting: () => false,
      fetchPage: async () => ({ error: "network" }),
      reloadView: () => {},
      get: conn.probe,
      buildPath: (id) => buildProbePath(id),
      push: () => {},
      log: (_l, m) => logs.push(m),
      now: () => clock,
    });
    cleanups.push(() => monitor.dispose());
    monitor.setEnabled(true);
    await until(() => monitor.status.pages === "has-app-page");

    const preset = { id: 1, name: "Preset 1", isEditable: false, isDeletable: false, current: false };
    const mine = (id: number, name: string) => ({ ...preset, id, name, isEditable: true, isDeletable: true });
    fake.set("/lol-perks/v1/pages", [preset, mine(50, "Page A"), mine(51, "Page B")]);
    monitor.lcuChanged();
    await until(() => monitor.status.pages === "full");

    fake.set("/lol-perks/v1/pages", [preset, mine(50, "Page A")]);
    await new Promise((r) => setTimeout(r, 300));
    expect(monitor.status.pages).toBe("full"); // nothing polls
    const reads = monitor.stats.pageReads;
    monitor.windowFocused(); // too soon after the last read
    await new Promise((r) => setTimeout(r, 100));
    expect(monitor.stats.pageReads).toBe(reads);
    clock += 6000;
    monitor.windowFocused();
    await until(() => monitor.status.pages === "free-slot");
    expect(fake.rejectedWrites).toEqual([]);
    expect(fake.acceptedWrites).toEqual([]);
  });
});
