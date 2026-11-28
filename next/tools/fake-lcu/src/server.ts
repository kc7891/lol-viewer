/**
 * Fake LCU: replays a scenario (JSONL of LCU JSON-API events) over the same
 * wire protocol the real League Client uses (Basic auth, GET endpoints, WAMP
 * events over WebSocket), so the real connector can be exercised on Linux CI.
 *
 * Differences from the real client (documented on purpose):
 *  - plain http/ws instead of https/wss (lockfile protocol field says "http")
 *  - only the endpoints in the scenario exist (a GET matches `path?query` exactly first, then the path alone)
 *  - writes: every one is answered 405 and recorded in `rejectedWrites`, unless the test passes `acceptWrites: true`, which accepts
 *    exactly the three Rune import routes (M-044) and applies them to the current state (see FakeLcuOptions.acceptWrites)
 */
import { createServer, type Server } from "node:http";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocketServer, type WebSocket } from "ws";

export type ScenarioLine = { t: number; uri: string; eventType: "Create" | "Update" | "Delete"; data: unknown };

export type FakeLcuOptions = {
  lines: ScenarioLine[];
  /** Playback speed multiplier (2 = twice as fast). */
  speed?: number;
  port?: number;
  password?: string;
  /** Start playback only when POST /__fake/play is called (for step-controlled tests). */
  autoplay?: boolean;
  log?: (msg: string) => void;
  /** Accept exactly the three M-044 write routes (default false: every write is rejected and recorded, as before). */
  acceptWrites?: boolean;
  /** Tests: answer an accepted route with this status instead of applying it. */
  writeStatus?: (w: { method: string; path: string; body: unknown }) => number | undefined;
  /** Tests: called after an accepted write was applied (e.g. to change the phase between two writes). */
  onWrite?: (w: FakeWrite) => void;
};

export type FakeWrite = { method: string; path: string; body: unknown; status: number };

export type FakeLcu = {
  port: number;
  password: string;
  lockfilePath: string;
  /** Requests that tried to mutate the client (must stay empty). */
  rejectedWrites: string[];
  /** Requests to the three write routes (acceptWrites only), in order, with the status answered. */
  acceptedWrites: FakeWrite[];
  /** Set (or with null, delete) one path's current value now and push it over WAMP like a scenario line. */
  set: (uri: string, data: unknown | null) => void;
  /** Every GET to the client's JSON API (path and query, no live client data). E2E: the Teams flag off must not read ranks or match history. */
  getRequests: string[];
  /** Paths of GET requests to /liveclientdata/ (E2E: the feature flag off must leave this empty). */
  liveClientRequests: string[];
  play: () => void;
  /** Deterministic stepping: immediately emit every not-yet-emitted line with t <= ms. */
  advanceTo: (ms: number) => void;
  done: Promise<void>;
  close: () => Promise<void>;
};

const WAMP_SUBSCRIBE = 5;
const WAMP_EVENT = 8;
const CURRENT_SUMMONER_PATH = "/lol-summoner/v1/current-summoner";
/** Served on GET when the scenario has no line for the path (a scenario line wins). */
const SYNTHETIC_SUMMONER = { summonerId: 1, puuid: "player-self" };
const PERK_PAGES_PATH = "/lol-perks/v1/pages";
const PERK_INVENTORY_PATH = "/lol-perks/v1/inventory";
const CHAMP_SELECT_PATH = "/lol-champ-select/v1/session";
const MAX_BODY_BYTES = 64 * 1024;
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const topicFor = (uri: string) => `OnJsonApiEvent${uri.replaceAll("/", "_")}`;

export async function startFakeLcu(opts: FakeLcuOptions): Promise<FakeLcu> {
  const password = opts.password ?? "fake-" + Math.random().toString(36).slice(2);
  const speed = opts.speed ?? 1;
  const log = opts.log ?? (() => {});
  const auth = "Basic " + Buffer.from(`riot:${password}`).toString("base64");
  const current = new Map<string, unknown>();
  const rejectedWrites: string[] = [];
  const acceptedWrites: FakeWrite[] = [];
  const liveClientRequests: string[] = [];
  const getRequests: string[] = [];
  const subs = new Map<WebSocket, Set<string>>();

  const server: Server = createServer((req, res) => {
    if (req.url === "/__fake/play" && req.method === "POST") {
      play();
      res.writeHead(204).end();
      return;
    }
    const isLiveClient = (req.url ?? "").startsWith("/liveclientdata/");
    if (!isLiveClient && req.headers.authorization !== auth) {
      res.writeHead(401).end();
      return;
    }
    if (req.method !== "GET") {
      const m = req.method ?? "";
      const p = req.url ?? "";
      const accepted =
        opts.acceptWrites === true &&
        ((m === "POST" && p === PERK_PAGES_PATH) ||
          (m === "DELETE" && /^\/lol-perks\/v1\/pages\/\d+$/.test(p)) ||
          (m === "PATCH" && p === `${CHAMP_SELECT_PATH}/my-selection`));
      if (!accepted) {
        rejectedWrites.push(`${req.method} ${req.url}`);
        log(`REJECTED write ${req.method} ${req.url}`);
        res.writeHead(405).end();
        return;
      }
      void handleWrite(m, p, req, res);
      return;
    }
    const url = req.url ?? "";
    const path = url.split("?")[0] ?? "";
    if (isLiveClient) liveClientRequests.push(path);
    else getRequests.push(url);
    if (!current.has(path) && path === CURRENT_SUMMONER_PATH) {
      // Synthetic: scenarios recorded before this endpoint existed have no line for it.
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(SYNTHETIC_SUMMONER));
      return;
    }
    // Path + query exactly first (a scenario `uri` may carry a query), then the path alone.
    const key = current.has(url) ? url : path;
    if (!current.has(key)) {
      res.writeHead(404, { "Content-Type": "application/json" }).end('{"httpStatus":404}');
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(current.get(key)));
  });

  /** Read at most 64 KB of the request body. null = too large. */
  const readBody = (req: import("node:http").IncomingMessage): Promise<string | null> =>
    new Promise((resolve) => {
      const chunks: Buffer[] = [];
      let size = 0;
      let tooLarge = false;
      req.on("data", (c: Buffer) => {
        size += c.length;
        if (size > MAX_BODY_BYTES) tooLarge = true;
        else chunks.push(c);
      });
      req.on("end", () => resolve(tooLarge ? null : Buffer.concat(chunks).toString("utf8")));
      req.on("error", () => resolve(null));
    });

  /** Answer one of the three accepted write routes: apply it to the current state, record it. */
  async function handleWrite(method: string, path: string, req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse) {
    const text = await readBody(req);
    let body: unknown = null;
    let status = 200;
    let payload: unknown = null;
    let apply: (() => void) | null = null;
    if (text === null) status = 413;
    else if (method !== "DELETE" || text.trim()) {
      try {
        body = JSON.parse(text);
      } catch {
        status = 400;
      }
    }
    if (status === 200) {
      const override = opts.writeStatus?.({ method, path, body });
      if (override !== undefined) status = override;
      else if (method === "POST") {
        const pages = (Array.isArray(current.get(PERK_PAGES_PATH)) ? (current.get(PERK_PAGES_PATH) as unknown[]) : []).filter(isObject);
        const inv = current.get(PERK_INVENTORY_PATH);
        const b = isObject(body) ? body : null;
        const valid =
          b !== null && typeof b.name === "string" && typeof b.primaryStyleId === "number" && typeof b.subStyleId === "number" &&
          Array.isArray(b.selectedPerkIds) && b.selectedPerkIds.length === 9 && b.selectedPerkIds.every((x) => typeof x === "number");
        if (!valid) status = 400;
        else if (isObject(inv) && typeof inv.ownedPageCount === "number" && pages.filter((p) => p.isDeletable === true).length >= inv.ownedPageCount) {
          status = 400;
          payload = { message: "max pages" };
        } else {
          const id = pages.reduce<number>((m2, p) => Math.max(m2, typeof p.id === "number" ? p.id : 0), 0) + 1;
          const page = { ...b, id, isEditable: true, isDeletable: true, current: b.current === true };
          payload = page;
          apply = () => set(PERK_PAGES_PATH, [...(page.current ? pages.map((p) => ({ ...p, current: false })) : pages), page]);
        }
      } else if (method === "DELETE") {
        const id = Number(path.split("/").pop());
        const pages = (Array.isArray(current.get(PERK_PAGES_PATH)) ? (current.get(PERK_PAGES_PATH) as unknown[]) : []).filter(isObject);
        const page = pages.find((p) => p.id === id);
        if (!page) status = 404;
        else if (page.isDeletable !== true) status = 400;
        else {
          status = 204;
          apply = () => set(PERK_PAGES_PATH, pages.filter((p) => p !== page));
        }
      } else {
        const session = current.get(CHAMP_SELECT_PATH);
        const keys = isObject(body) ? Object.keys(body) : [];
        if (!isObject(session)) status = 404;
        else if (!isObject(body) || keys.length === 0 || keys.some((k) => (k !== "spell1Id" && k !== "spell2Id") || typeof body[k] !== "number")) status = 400;
        else {
          status = 204;
          const myTeam = Array.isArray(session.myTeam) ? session.myTeam : [];
          apply = () =>
            set(CHAMP_SELECT_PATH, {
              ...session,
              myTeam: myTeam.map((p) => (isObject(p) && p.cellId === session.localPlayerCellId ? { ...p, ...body } : p)),
            });
        }
      }
    }
    const w: FakeWrite = { method, path, body, status };
    acceptedWrites.push(w);
    log(`write ${method} ${path} -> ${status}`);
    if (status >= 200 && status < 300 && apply) apply();
    if (payload !== null) res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(payload));
    else res.writeHead(status).end();
    if (status >= 200 && status < 300) opts.onWrite?.(w);
  }

  const wss = new WebSocketServer({ noServer: true });
  server.on("upgrade", (req, socket, head) => {
    if (req.headers.authorization !== auth) {
      socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      subs.set(ws, new Set());
      ws.on("message", (buf) => {
        try {
          const msg = JSON.parse(buf.toString());
          if (Array.isArray(msg) && msg[0] === WAMP_SUBSCRIBE && typeof msg[1] === "string") subs.get(ws)?.add(msg[1]);
        } catch {
          /* ignore */
        }
      });
      ws.on("close", () => subs.delete(ws));
    });
  });

  await new Promise<void>((r) => server.listen(opts.port ?? 0, "127.0.0.1", r));
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;

  const dir = await mkdtemp(join(tmpdir(), "fake-lcu-"));
  const lockfilePath = join(dir, "lockfile");
  await writeFile(lockfilePath, `LeagueClient:${process.pid}:${port}:${password}:http`);

  const emit = (line: ScenarioLine) => {
    if (line.eventType === "Delete") current.delete(line.uri);
    else current.set(line.uri, line.data);
    const topic = topicFor(line.uri);
    const frame = JSON.stringify([WAMP_EVENT, topic, { uri: line.uri, eventType: line.eventType, data: line.data }]);
    for (const [ws, topics] of subs) if (topics.has(topic) || topics.has("OnJsonApiEvent")) ws.send(frame);
    log(`t=${line.t} ${line.eventType} ${line.uri}`);
  };

  function set(uri: string, data: unknown | null) {
    emit({ t: 0, uri, eventType: data === null ? "Delete" : "Update", data });
  }

  let resolveDone!: () => void;
  const done = new Promise<void>((r) => (resolveDone = r));
  const timers: ReturnType<typeof setTimeout>[] = [];
  let next = 0; // index of the next line to emit
  const emitNext = () => {
    const line = opts.lines[next++];
    if (line) emit(line);
    if (next >= opts.lines.length) resolveDone();
  };
  let playing = false;
  function play() {
    if (playing) return;
    playing = true;
    if (opts.lines.length === 0) return resolveDone();
    for (let i = next; i < opts.lines.length; i++) {
      timers.push(setTimeout(() => next <= i && emitNext(), opts.lines[i]!.t / speed));
    }
  }
  function advanceTo(ms: number) {
    while (next < opts.lines.length && opts.lines[next]!.t <= ms) emitNext();
  }
  if (opts.autoplay !== false) play();

  return {
    port,
    password,
    lockfilePath,
    rejectedWrites,
    acceptedWrites,
    set,
    liveClientRequests,
    getRequests,
    play,
    advanceTo,
    done,
    close: async () => {
      timers.forEach(clearTimeout);
      for (const ws of subs.keys()) ws.terminate();
      wss.close();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}
