import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { startFakeLcu, type FakeLcu, type ScenarioLine } from "./server.ts";

let fake: FakeLcu | null = null;
afterEach(async () => {
  await fake?.close();
  fake = null;
});

const line = (uri: string, data: unknown): ScenarioLine => ({ t: 0, uri, eventType: "Update", data });
const page = (id: number, name: string, over: Record<string, unknown> = {}) => ({ id, name, isEditable: true, isDeletable: true, current: false, ...over });
const SESSION = { gameId: 1, localPlayerCellId: 0, myTeam: [{ cellId: 0, championId: 266, spell1Id: 12, spell2Id: 4 }], theirTeam: [] };
const lines = (): ScenarioLine[] => [
  line("/lol-perks/v1/inventory", { ownedPageCount: 3 }),
  line("/lol-perks/v1/pages", [page(1, "Preset", { isEditable: false, isDeletable: false }), page(50, "Page A", { current: true }), page(51, "LoL Viewer")]),
  line("/lol-champ-select/v1/session", SESSION),
];
const BODY = { name: "LoL Viewer", primaryStyleId: 8000, subStyleId: 8400, selectedPerkIds: [1, 2, 3, 4, 5, 6, 7, 8, 9], current: true };

async function call(f: FakeLcu, method: string, path: string, body?: unknown, raw?: string) {
  const res = await fetch(`http://127.0.0.1:${f.port}${path}`, {
    method,
    headers: { Authorization: "Basic " + Buffer.from(`riot:${f.password}`).toString("base64"), "Content-Type": "application/json" },
    ...(raw !== undefined ? { body: raw } : body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  return { status: res.status, body: text ? (JSON.parse(text) as unknown) : null };
}
const start = async (extra: Partial<Parameters<typeof startFakeLcu>[0]> = {}) => {
  fake = await startFakeLcu({ lines: lines(), autoplay: false, ...extra });
  fake.advanceTo(0);
  return fake;
};

describe("fake LCU writes", () => {
  it("rejects every write by default (405) and records it", async () => {
    const f = await start();
    for (const [m, p] of [["POST", "/lol-perks/v1/pages"], ["DELETE", "/lol-perks/v1/pages/51"], ["PATCH", "/lol-champ-select/v1/session/my-selection"], ["PUT", "/lol-perks/v1/pages/1"]] as const) {
      expect((await call(f, m, p, BODY)).status).toBe(405);
    }
    expect(f.rejectedWrites).toHaveLength(4);
    expect(f.acceptedWrites).toEqual([]);
    expect((await call(f, "GET", "/lol-perks/v1/pages")).body).toHaveLength(3);
  });

  it("with acceptWrites it accepts exactly the three routes", async () => {
    const f = await start({ acceptWrites: true });
    expect((await call(f, "PUT", "/lol-perks/v1/pages/1", BODY)).status).toBe(405);
    expect((await call(f, "POST", "/lol-lobby/v2/lobby", BODY)).status).toBe(405);
    expect((await call(f, "DELETE", "/lol-perks/v1/pages/abc")).status).toBe(405);
    expect((await call(f, "DELETE", "/lol-perks/v1/pages/51/extra")).status).toBe(405);
    expect((await call(f, "PATCH", "/lol-perks/v1/pages")).status).toBe(405);
    expect(f.rejectedWrites).toHaveLength(5);
    expect(f.acceptedWrites).toEqual([]);
  });

  it("DELETE removes a deletable page; 404 and 400 otherwise", async () => {
    const f = await start({ acceptWrites: true });
    expect((await call(f, "DELETE", "/lol-perks/v1/pages/51")).status).toBe(204);
    expect((await call(f, "GET", "/lol-perks/v1/pages")).body).toHaveLength(2);
    expect((await call(f, "DELETE", "/lol-perks/v1/pages/51")).status).toBe(404);
    expect((await call(f, "DELETE", "/lol-perks/v1/pages/1")).status).toBe(400);
    expect(f.acceptedWrites.map((w) => `${w.method} ${w.path} ${w.status}`)).toEqual([
      "DELETE /lol-perks/v1/pages/51 204",
      "DELETE /lol-perks/v1/pages/51 404",
      "DELETE /lol-perks/v1/pages/1 400",
    ]);
  });

  it("POST creates the page with the next id and makes it current", async () => {
    const f = await start({ acceptWrites: true });
    const r = await call(f, "POST", "/lol-perks/v1/pages", BODY);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ id: 52, name: "LoL Viewer", isEditable: true, isDeletable: true, current: true });
    const pages = (await call(f, "GET", "/lol-perks/v1/pages")).body as { id: number; current: boolean }[];
    expect(pages.map((p) => [p.id, p.current])).toEqual([[1, false], [50, false], [51, false], [52, true]]);
  });

  it("POST answers 400 max pages when every owned page is used, and 400 for a malformed body", async () => {
    const f = await start({ acceptWrites: true });
    expect((await call(f, "POST", "/lol-perks/v1/pages", BODY)).status).toBe(200);
    const full = await call(f, "POST", "/lol-perks/v1/pages", BODY);
    expect(full).toEqual({ status: 400, body: { message: "max pages" } });
    expect((await call(f, "DELETE", "/lol-perks/v1/pages/52")).status).toBe(204);
    expect((await call(f, "POST", "/lol-perks/v1/pages", { ...BODY, selectedPerkIds: [1] })).status).toBe(400);
    expect((await call(f, "POST", "/lol-perks/v1/pages", undefined, "not json")).status).toBe(400);
    expect((await call(f, "GET", "/lol-perks/v1/pages")).body).toHaveLength(3);
  });

  it("PATCH changes my spells and tells the WAMP subscribers", async () => {
    const f = await start({ acceptWrites: true });
    const events: unknown[] = [];
    const ws = new WebSocket(`ws://127.0.0.1:${f.port}/`, "wamp", { headers: { Authorization: "Basic " + Buffer.from(`riot:${f.password}`).toString("base64") } });
    await new Promise<void>((r) => ws.once("open", () => r()));
    ws.send(JSON.stringify([5, "OnJsonApiEvent_lol-champ-select_v1_session"]));
    ws.on("message", (b) => events.push(JSON.parse(b.toString())));
    await new Promise((r) => setTimeout(r, 50));
    expect((await call(f, "PATCH", "/lol-champ-select/v1/session/my-selection", { spell1Id: 14, spell2Id: 4 })).status).toBe(204);
    await new Promise((r) => setTimeout(r, 100));
    ws.close();
    const session = (await call(f, "GET", "/lol-champ-select/v1/session")).body as typeof SESSION;
    expect(session.myTeam[0]).toMatchObject({ spell1Id: 14, spell2Id: 4, championId: 266 });
    expect(events).toHaveLength(1);
    expect((events[0] as unknown[])[2]).toMatchObject({ uri: "/lol-champ-select/v1/session", eventType: "Update" });
  });

  it("PATCH: 404 without a session, 400 for other keys", async () => {
    const f = await start({ acceptWrites: true });
    expect((await call(f, "PATCH", "/lol-champ-select/v1/session/my-selection", { spell1Id: 14, championId: 1 })).status).toBe(400);
    expect((await call(f, "PATCH", "/lol-champ-select/v1/session/my-selection", { spell1Id: "x" })).status).toBe(400);
    f.set("/lol-champ-select/v1/session", null);
    expect((await call(f, "PATCH", "/lol-champ-select/v1/session/my-selection", { spell1Id: 14, spell2Id: 4 })).status).toBe(404);
  });

  it("writeStatus overrides the answer without applying; onWrite sees applied writes only", async () => {
    const seen: number[] = [];
    const f = await start({
      acceptWrites: true,
      writeStatus: (w) => (w.method === "DELETE" ? 500 : undefined),
      onWrite: (w) => void seen.push(w.status),
    });
    expect((await call(f, "DELETE", "/lol-perks/v1/pages/51")).status).toBe(500);
    expect((await call(f, "GET", "/lol-perks/v1/pages")).body).toHaveLength(3);
    expect((await call(f, "PATCH", "/lol-champ-select/v1/session/my-selection", { spell1Id: 14, spell2Id: 4 })).status).toBe(204);
    expect(seen).toEqual([204]);
    expect(f.acceptedWrites.map((w) => w.status)).toEqual([500, 204]);
  });

  it("set() changes one path now and deletes with null", async () => {
    const f = await start();
    f.set("/lol-gameflow/v1/gameflow-phase", "ChampSelect");
    expect((await call(f, "GET", "/lol-gameflow/v1/gameflow-phase")).body).toBe("ChampSelect");
    f.set("/lol-gameflow/v1/gameflow-phase", null);
    expect((await call(f, "GET", "/lol-gameflow/v1/gameflow-phase")).status).toBe(404);
  });

  it("refuses a write without the right credentials", async () => {
    const f = await start({ acceptWrites: true });
    const res = await fetch(`http://127.0.0.1:${f.port}/lol-perks/v1/pages/51`, { method: "DELETE" });
    expect(res.status).toBe(401);
    expect(f.acceptedWrites).toEqual([]);
  });
});
