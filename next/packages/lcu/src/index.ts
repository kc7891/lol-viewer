/**
 * @lol-viewer/lcu — League Client (LCU) connector: reads, plus three gated writes (M-043).
 *
 * Safety contract (🔴 zone, human review required):
 *  - HTTP verbs: GET to READ_ONLY_PATHS / PROBE_ROUTES, and the three WRITE_ROUTES (M-043) through write() only.
 *    There is deliberately no generic `request()`; adding a write means changing WRITE_ROUTES here (human review).
 *  - Every write first re-reads the gameflow phase (fresh GET) and is refused outside its allowed phases,
 *    and while the game's Live Client Data port is open (never during a game). deletePerkPage also re-reads
 *    the pages and only deletes a page whose name starts with RUNE_PAGE_NAME_PREFIX.
 *  - TLS verification is relaxed only for the loopback connection to the LCU
 *    (self-signed cert) and only on the sockets created here, never process-wide.
 *  - The auth token never leaves this module (not in events, not in logs).
 *  - Settings "LCU check" (M-039) adds probe(): still GET only, and only to paths that
 *    buildProbePath can produce from the fixed PROBE_ROUTES templates.
 */
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { connect as netConnect } from "node:net";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { join } from "node:path";
import { promisify } from "node:util";
import WebSocket from "ws";
import {
  isValidRiotId,
  LcuWriteSchema,
  PROBE_PUUID_RE,
  RUNE_PAGE_NAME_PREFIX,
  writeAllowedInPhase,
  type ConnectionStatus,
  type LcuWrite,
  type LcuWriteResult,
  type LcuWriteRoute,
  type ProbeBuildArgs,
  type ProbeQueryValue,
  type ProbeResponse,
  type ProbeRouteId,
} from "@lol-viewer/protocol";

const execFileAsync = promisify(execFile);

export const READ_ONLY_PATHS = [
  "/lol-gameflow/v1/gameflow-phase",
  "/lol-gameflow/v1/session",
  "/lol-champ-select/v1/session",
  "/lol-summoner/v1/current-summoner",
  "/lol-lobby/v2/lobby", // Teams (M-038): custom lobby members
] as const;
export type ReadOnlyPath = (typeof READ_ONLY_PATHS)[number];

type ParamKind = "int" | "puuid" | "puuidList" | "riotId";
type ProbeRoute = { path: string; params?: Record<string, ParamKind>; query?: Record<string, ParamKind> };

/** GET-only routes the Settings "LCU check" may read (M-039). Never subscribed, never resynced. */
export const PROBE_ROUTES = {
  currentSummoner: { path: "/lol-summoner/v1/current-summoner" },
  lobby: { path: "/lol-lobby/v2/lobby" },
  friendGroups: { path: "/lol-chat/v1/friend-groups" },
  friendGroupFriends: { path: "/lol-chat/v1/friend-groups/{id}/friends", params: { id: "int" } },
  friends: { path: "/lol-chat/v1/friends" },
  rankedStats: { path: "/lol-ranked/v1/ranked-stats/{puuid}", params: { puuid: "puuid" } },
  rankedStatsBatch: { path: "/lol-ranked/v1/ranked-stats", query: { puuids: "puuidList" } },
  matches: {
    path: "/lol-match-history/v1/products/lol/{puuid}/matches",
    params: { puuid: "puuid" },
    query: { begIndex: "int", endIndex: "int" },
  },
  game: { path: "/lol-match-history/v1/games/{gameId}", params: { gameId: "int" } },
  recentlyPlayed: { path: "/lol-match-history/v1/recently-played-summoners" },
  summonerByName: { path: "/lol-summoner/v1/summoners", query: { name: "riotId" } },
  summonerByPuuid: { path: "/lol-summoner/v2/summoners/puuid/{puuid}", params: { puuid: "puuid" } },
  summonerByPuuidCached: { path: "/lol-summoner/v1/summoners-by-puuid-cached/{puuid}", params: { puuid: "puuid" } },
  perkPages: { path: "/lol-perks/v1/pages" }, // Rune import (M-043)
  perkInventory: { path: "/lol-perks/v1/inventory" },
} as const satisfies Record<ProbeRouteId, ProbeRoute>;

const ROUTES: Record<ProbeRouteId, ProbeRoute> = PROBE_ROUTES;

/** The only non-GET requests this module can issue (M-043). */
export const WRITE_ROUTES = {
  createPerkPage: { method: "POST", path: "/lol-perks/v1/pages" },
  deletePerkPage: { method: "DELETE", path: "/lol-perks/v1/pages/{id}" },
  setSummonerSpells: { method: "PATCH", path: "/lol-champ-select/v1/session/my-selection" },
} as const satisfies Record<LcuWriteRoute, { method: "POST" | "DELETE" | "PATCH"; path: string }>;

const PHASE_PATH = "/lol-gameflow/v1/gameflow-phase" satisfies ReadOnlyPath;
const WRITE_TIMEOUT_MS = 5000;
const WRITE_DRAIN_MAX_BYTES = 1024 * 1024;

/** Windows refuses a connect to a closed loopback port only after about 1-2 s (SYN retransmits), so this must stay well above that. */
export const LIVE_CLIENT_PORT_TIMEOUT_MS = 3000;
const LIVE_CLIENT_DEFAULT_URL = "https://127.0.0.1:2999";

/**
 * Is the game itself running? A single TCP connect to the Live Client Data API port (127.0.0.1:2999), no HTTP request.
 * "closed" (connection refused) is the only answer that lets a write go on; "open" and "unknown" (timeout, any other error,
 * a host other than 127.0.0.1) both stop it. The default target is fixed: the environment is never read here (a variable
 * must not be able to switch the in-game check off); only an explicit `baseUrl` from the caller (E2E) moves it.
 */
export function liveClientPortState(
  baseUrl: string = LIVE_CLIENT_DEFAULT_URL,
  timeoutMs = LIVE_CLIENT_PORT_TIMEOUT_MS,
): Promise<"open" | "closed" | "unknown"> {
  let u: URL;
  try {
    u = new URL(baseUrl);
  } catch {
    return Promise.resolve("unknown");
  }
  if (u.hostname !== "127.0.0.1") return Promise.resolve("unknown");
  const port = u.port ? Number(u.port) : u.protocol === "https:" ? 443 : 80;
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return Promise.resolve("unknown");
  return new Promise((resolve) => {
    let done = false;
    const socket = netConnect({ host: "127.0.0.1", port });
    const finish = (r: "open" | "closed" | "unknown") => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(r);
    };
    const timer = setTimeout(() => finish("unknown"), timeoutMs);
    socket.once("connect", () => finish("open"));
    socket.once("error", (e: NodeJS.ErrnoException) => finish(e.code === "ECONNREFUSED" ? "closed" : "unknown"));
  });
}

function validParam(kind: ParamKind, v: unknown): boolean {
  switch (kind) {
    case "int":
      return typeof v === "number" ? Number.isSafeInteger(v) && v >= 0 : typeof v === "string" && /^\d{1,19}$/.test(v);
    case "puuid":
      return typeof v === "string" && PROBE_PUUID_RE.test(v);
    case "puuidList":
      return false; // handled by buildQueryValue
    case "riotId":
      return typeof v === "string" && isValidRiotId(v);
  }
}

/** Build the request path for a probe route. Throws on an unknown route or an invalid parameter (nothing is requested). */
export function buildProbePath(id: ProbeRouteId, args: ProbeBuildArgs = {}): string {
  const route = ROUTES[id] as ProbeRoute | undefined;
  if (!route) throw new Error(`unknown probe route: ${String(id)}`);
  const params = args.params ?? {};
  const query = args.query ?? {};
  for (const k of Object.keys(params)) if (!route.params || !(k in route.params)) throw new Error(`unexpected parameter: ${k}`);
  for (const k of Object.keys(query)) if (!route.query || !(k in route.query)) throw new Error(`unexpected query: ${k}`);

  const path = route.path.replace(/\{(\w+)\}/g, (_m, name: string) => {
    const kind = route.params?.[name];
    const v = params[name];
    if (!kind || v === undefined || !validParam(kind, v)) throw new Error(`invalid parameter: ${name}`);
    return encodeURIComponent(String(v));
  });

  const qs = new URLSearchParams();
  for (const [name, kind] of Object.entries(route.query ?? {})) {
    const v = query[name];
    if (v === undefined) throw new Error(`missing query: ${name}`);
    appendQuery(qs, name, kind, v);
  }
  const q = qs.toString();
  return q ? `${path}?${q}` : path;
}

function appendQuery(qs: URLSearchParams, name: string, kind: ParamKind, v: ProbeQueryValue): void {
  if (kind !== "puuidList") {
    if (typeof v === "object" || !validParam(kind, v)) throw new Error(`invalid query: ${name}`);
    qs.append(name, String(v));
    return;
  }
  if (typeof v !== "object" || !Array.isArray(v.list)) throw new Error(`invalid query: ${name}`);
  const { list, style } = v;
  if (list.length < 1 || list.length > 50 || !list.every((x) => validParam("puuid", x))) throw new Error(`invalid query: ${name}`);
  if (style === "json") qs.append(name, JSON.stringify(list));
  else if (style === "comma") qs.append(name, list.join(","));
  else if (style === "repeat") for (const x of list) qs.append(name, x);
  else throw new Error(`invalid query: ${name}`);
}

/** The query values buildProbePath writes for a puuidList: json (`["a","b"]`), comma (`a,b`) or repeat (`a` `b`). */
function validPuuidListValues(values: string[]): boolean {
  let list: unknown = values;
  if (values.length === 1) {
    const v = values[0]!;
    if (v.startsWith("[")) {
      try {
        list = JSON.parse(v);
      } catch {
        return false;
      }
    } else list = v.split(",");
  }
  return Array.isArray(list) && list.length >= 1 && list.length <= 50 && list.every((x) => validParam("puuid", x));
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** One matcher per template: `{x}` matches one path segment. */
const PROBE_MATCHERS = (Object.values(ROUTES) as ProbeRoute[]).map((r) => ({
  route: r,
  re: new RegExp("^" + r.path.split(/(\{\w+\})/).map((part) => (/^\{\w+\}$/.test(part) ? "([^/?#]+)" : escapeRe(part))).join("") + "$"),
}));

/** True when `path` is exactly what buildProbePath (or READ_ONLY_PATHS) can produce: right template, valid parameters, every declared query key once (a puuid list in one of its three styles) with a valid value, nothing else. */
export function isProbePath(path: string): boolean {
  if ((READ_ONLY_PATHS as readonly string[]).includes(path)) return true;
  const qi = path.indexOf("?");
  const p = qi < 0 ? path : path.slice(0, qi);
  const q = qi < 0 ? "" : path.slice(qi + 1);
  if (/[#\s]/.test(path)) return false;
  for (const { route, re } of PROBE_MATCHERS) {
    const m = re.exec(p);
    if (!m) continue;
    const names = [...route.path.matchAll(/\{(\w+)\}/g)].map((x) => x[1]!);
    for (let i = 0; i < names.length; i++) {
      let decoded: string;
      try {
        decoded = decodeURIComponent(m[i + 1]!);
      } catch {
        return false;
      }
      if (!validParam(route.params?.[names[i]!] ?? "puuid", decoded)) return false;
    }
    if (qi >= 0 && !q) return false; // a bare "?"
    const sp = new URLSearchParams(q);
    for (const k of sp.keys()) if (!route.query || !(k in route.query)) return false;
    for (const [name, kind] of Object.entries(route.query ?? {})) {
      const values = sp.getAll(name);
      if (values.length === 0) return false; // buildProbePath requires every declared query
      if (kind === "puuidList") {
        if (!validPuuidListValues(values)) return false;
      } else if (values.length !== 1 || !validParam(kind, values[0])) return false;
    }
    return true;
  }
  return false;
}

const PROBE_TIMEOUT_MS = 10_000;
const PROBE_MAX_BYTES = 5 * 1024 * 1024;
const PROBE_NETWORK_ERROR: ProbeResponse = { status: 0, ms: 0, body: null, error: "network" };

export type LcuCredentials = {
  port: number;
  password: string;
  protocol: "https" | "http";
};

/** Parse `<name>:<pid>:<port>:<password>:<protocol>` (the LCU lockfile format). */
export function parseLockfile(text: string): LcuCredentials {
  const parts = text.trim().split(":");
  if (parts.length < 5) throw new Error("malformed lockfile");
  const port = Number(parts[2]);
  const password = parts[3] ?? "";
  const protocol = parts[4] === "http" ? "http" : "https";
  if (!Number.isInteger(port) || port <= 0 || port > 65535 || !password) throw new Error("malformed lockfile");
  return { port, password, protocol };
}

export type ClientCommandLine = { port: number; password: string; installDir?: string };

/** `--install-directory=...` with or without quotes (`"--install-directory=C:\\A B"`, `--install-directory="C:\\A B"`, bare). */
export function parseInstallDirectory(cmdline: string): string | undefined {
  const m = /"--install-directory=([^"]*)"|'--install-directory=([^']*)'|--install-directory=(?:"([^"]*)"|'([^']*)'|(\S+))/.exec(cmdline);
  const dir = m?.slice(1).find((x) => x !== undefined);
  return dir || undefined;
}

/** Extract `--app-port`, `--remoting-auth-token` and `--install-directory` from a LeagueClientUx command line. */
export function parseClientCommandLine(cmdline: string): ClientCommandLine | null {
  const portM = /--app-port=["']?(\d+)/.exec(cmdline);
  const tokenM = /--remoting-auth-token=["']?([\w-]+)/.exec(cmdline);
  if (!portM || !tokenM) return null;
  const port = Number(portM[1]);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return null;
  const installDir = parseInstallDirectory(cmdline);
  return { port, password: tokenM[1]!, ...(installDir ? { installDir } : {}) };
}

/** Windows only: the command line of the running League Client UX process, or null. Never throws. */
export async function readClientCommandLine(): Promise<string | null> {
  if (process.platform !== "win32") return null;
  try {
    const { stdout } = await execFileAsync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "Get-CimInstance Win32_Process -Filter \"Name='LeagueClientUx.exe'\" | Select-Object -ExpandProperty CommandLine",
      ],
      { timeout: 5000, windowsHide: true, maxBuffer: 1024 * 1024 },
    );
    const text = String(stdout).trim();
    return text || null;
  } catch {
    return null;
  }
}

export const DEFAULT_LOCKFILE_PATHS = [
  "C:\\Riot Games\\League of Legends\\lockfile",
  "D:\\Riot Games\\League of Legends\\lockfile",
];

async function readLockfiles(paths: readonly string[]): Promise<LcuCredentials | null> {
  for (const p of paths) {
    try {
      return parseLockfile(await readFile(p, "utf8"));
    } catch {
      // try next
    }
  }
  return null;
}

export type FindCredentialsDeps = {
  env?: Record<string, string | undefined>;
  /** Defaults to readClientCommandLine (PowerShell on Windows). */
  readCommandLine?: () => Promise<string | null>;
  defaultLockfiles?: readonly string[];
};

/**
 * Discover credentials.
 *  - `paths` given: those lockfiles only.
 *  - else env LOL_LCU_LOCKFILE: that lockfile only.
 *  - else: client process command line (https) -> <install-directory>/lockfile -> default lockfiles.
 */
export async function findCredentials(paths?: string[], deps: FindCredentialsDeps = {}): Promise<LcuCredentials | null> {
  if (paths) return readLockfiles(paths);
  const env = deps.env ?? process.env;
  if (env.LOL_LCU_LOCKFILE) return readLockfiles([env.LOL_LCU_LOCKFILE]);

  let installDir: string | undefined;
  try {
    const line = await (deps.readCommandLine ?? readClientCommandLine)();
    const parsed = line ? parseClientCommandLine(line) : null;
    if (parsed) return { port: parsed.port, password: parsed.password, protocol: "https" };
    installDir = line ? parseInstallDirectory(line) : undefined;
  } catch {
    // treat as "no process"
  }
  if (installDir) {
    const fromInstall = await readLockfiles([join(installDir, "lockfile")]);
    if (fromInstall) return fromInstall;
  }
  return readLockfiles(deps.defaultLockfiles ?? DEFAULT_LOCKFILE_PATHS);
}

export type RawLcuEvent = { uri: string; eventType: "Create" | "Update" | "Delete"; data: unknown };

export type LcuClientOptions = {
  onEvent: (e: RawLcuEvent) => void;
  onStatus: (s: ConnectionStatus) => void;
};

const WAMP_SUBSCRIBE = 5;
const WAMP_EVENT = 8;

export function topicFor(path: ReadOnlyPath): string {
  return `OnJsonApiEvent${path.replaceAll("/", "_")}`;
}

export class LcuClient {
  #creds: LcuCredentials;
  #opts: LcuClientOptions;
  #ws: WebSocket | null = null;
  #closed = false;
  #connected = false;

  constructor(creds: LcuCredentials, opts: LcuClientOptions) {
    this.#creds = creds;
    this.#opts = opts;
  }

  get #auth(): string {
    return "Basic " + Buffer.from(`riot:${this.#creds.password}`).toString("base64");
  }

  /** GET one of the allow-listed read-only paths. Resolves null on 404 / error. */
  get(path: ReadOnlyPath): Promise<unknown | null> {
    if (!(READ_ONLY_PATHS as readonly string[]).includes(path)) {
      return Promise.reject(new Error(`path not allow-listed: ${path}`));
    }
    const { port, protocol } = this.#creds;
    const req = protocol === "https" ? httpsRequest : httpRequest;
    return new Promise((resolve) => {
      const r = req(
        {
          host: "127.0.0.1",
          port,
          path,
          method: "GET",
          headers: { Authorization: this.#auth, Accept: "application/json" },
          rejectUnauthorized: false, // loopback LCU self-signed cert; scoped to this request
          timeout: 2000,
        },
        (res) => {
          let body = "";
          res.setEncoding("utf8");
          res.on("data", (c) => (body += c));
          res.on("end", () => {
            if (res.statusCode !== 200) return resolve(null);
            try {
              resolve(JSON.parse(body));
            } catch {
              resolve(null);
            }
          });
        },
      );
      r.on("error", () => resolve(null));
      r.on("timeout", () => r.destroy());
      r.end();
    });
  }

  /** GET a probe path (built by buildProbePath). Also used by Teams (M-038). Unlike get(), reports the status and time, and waits up to 10 s. */
  probe(path: string): Promise<ProbeResponse> {
    if (!isProbePath(path)) return Promise.reject(new Error("path not allowed for probe"));
    const { port, protocol } = this.#creds;
    const req = protocol === "https" ? httpsRequest : httpRequest;
    const t0 = Date.now();
    return new Promise((resolve) => {
      let settled = false;
      let timedOut = false;
      const finish = (r: Omit<ProbeResponse, "ms">) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ ...r, ms: Date.now() - t0 });
      };
      const r = req(
        {
          host: "127.0.0.1",
          port,
          path,
          method: "GET",
          headers: { Authorization: this.#auth, Accept: "application/json" },
          rejectUnauthorized: false, // loopback LCU self-signed cert; scoped to this request
        },
        (res) => {
          const chunks: Buffer[] = [];
          let size = 0;
          const status = res.statusCode ?? 0;
          const retryAfter = res.headers["retry-after"] !== undefined;
          res.on("data", (c: Buffer) => {
            size += c.length;
            if (size > PROBE_MAX_BYTES) {
              finish({ status, body: null, error: "bad-json", retryAfter });
              r.destroy();
              return;
            }
            chunks.push(c);
          });
          res.on("end", () => {
            const text = Buffer.concat(chunks).toString("utf8");
            if (!text.trim()) return finish({ status, body: null, retryAfter });
            try {
              finish({ status, body: JSON.parse(text), retryAfter });
            } catch {
              finish({ status, body: null, ...(status >= 200 && status < 300 ? { error: "bad-json" as const } : {}), retryAfter });
            }
          });
          res.on("error", () => finish({ status: 0, body: null, error: timedOut ? "timeout" : "network" }));
        },
      );
      const timer = setTimeout(() => {
        timedOut = true;
        finish({ status: 0, body: null, error: "timeout" });
        r.destroy();
      }, PROBE_TIMEOUT_MS);
      r.on("error", () => finish({ status: 0, body: null, error: timedOut ? "timeout" : "network" }));
      r.end();
    });
  }


  /**
   * One of the three writes of M-043 (never anything else). In this order, and without sending anything when a step fails:
   * 1. the input is checked against LcuWriteSchema (invalid);
   * 2. the gameflow phase is read again right now, not taken from a cache (phase-unknown / phase), while the game's Live Client
   *    Data port is probed at the same time; reasons are reported in this order: phase-unknown, phase, then
   * 3. the port must be closed (game-running);
   * 4. deletePerkPage only: the pages are read again and the page must be named like the app's page and deletable (not-app-page);
   * 5. the request is sent.
   * The auth token is never part of a result.
   */
  async write(w: LcuWrite, opts: { liveClientUrl?: string } = {}): Promise<LcuWriteResult> {
    const parsed = LcuWriteSchema.safeParse(w);
    if (!parsed.success) return { ok: false, reason: "invalid" };
    const write = parsed.data;

    // Both checks run at the same time (a refused connect can take seconds on Windows); both must pass before anything is sent.
    const [phase, port] = await Promise.all([this.get(PHASE_PATH), liveClientPortState(opts.liveClientUrl)]);
    if (typeof phase !== "string") return { ok: false, reason: "phase-unknown" };
    if (!writeAllowedInPhase(write.route, phase)) return { ok: false, reason: "phase", phase };
    if (port !== "closed") return { ok: false, reason: "game-running" };

    let method: "POST" | "DELETE" | "PATCH";
    let path: string;
    let body: string | null = null;
    switch (write.route) {
      case "createPerkPage":
        ({ method, path } = WRITE_ROUTES.createPerkPage);
        body = JSON.stringify(write.body);
        break;
      case "setSummonerSpells":
        ({ method, path } = WRITE_ROUTES.setSummonerSpells);
        body = JSON.stringify(write.body);
        break;
      case "deletePerkPage": {
        const pages = await this.probe(PROBE_ROUTES.perkPages.path);
        const list = pages.status === 200 && Array.isArray(pages.body) ? (pages.body as unknown[]) : [];
        const page = list.find((p): p is Record<string, unknown> => typeof p === "object" && p !== null && (p as { id?: unknown }).id === write.pageId);
        if (!page || typeof page.name !== "string" || !page.name.startsWith(RUNE_PAGE_NAME_PREFIX) || page.isDeletable !== true) {
          return { ok: false, reason: "not-app-page" };
        }
        ({ method } = WRITE_ROUTES.deletePerkPage);
        path = WRITE_ROUTES.deletePerkPage.path.replace("{id}", String(write.pageId));
        break;
      }
    }
    return this.#send(method, path, body);
  }

  #send(method: "POST" | "DELETE" | "PATCH", path: string, body: string | null): Promise<LcuWriteResult> {
    const { port, protocol } = this.#creds;
    const req = protocol === "https" ? httpsRequest : httpRequest;
    return new Promise((resolve) => {
      let settled = false;
      let timedOut = false;
      const finish = (r: LcuWriteResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(r);
      };
      const r = req(
        {
          host: "127.0.0.1",
          port,
          path,
          method,
          headers: {
            Authorization: this.#auth,
            Accept: "application/json",
            ...(body !== null ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) } : {}),
          },
          rejectUnauthorized: false, // loopback LCU self-signed cert; scoped to this request
        },
        (res) => {
          const status = res.statusCode ?? 0;
          let size = 0;
          // The response body is read and thrown away (at most 1 MB).
          res.on("data", (c: Buffer) => {
            size += c.length;
            if (size > WRITE_DRAIN_MAX_BYTES) res.destroy();
          });
          const done = () => finish(status >= 200 && status < 300 ? { ok: true, status } : { ok: false, reason: "http", status });
          res.on("end", done);
          res.on("close", done);
          res.on("error", () => finish({ ok: false, reason: timedOut ? "timeout" : "network" }));
        },
      );
      const timer = setTimeout(() => {
        timedOut = true;
        finish({ ok: false, reason: "timeout" });
        r.destroy();
      }, WRITE_TIMEOUT_MS);
      r.on("error", () => finish({ ok: false, reason: timedOut ? "timeout" : "network" }));
      r.end(body ?? undefined);
    });
  }

  /** Connect the event socket, then emit the current value of every path as a synthetic Update. */
  async connect(): Promise<void> {
    this.#opts.onStatus("connecting");
    const { port, protocol } = this.#creds;
    const scheme = protocol === "https" ? "wss" : "ws";
    const ws = new WebSocket(`${scheme}://127.0.0.1:${port}/`, "wamp", {
      headers: { Authorization: this.#auth },
      rejectUnauthorized: false,
    });
    this.#ws = ws;

    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });

    ws.on("message", (buf) => {
      if (this.#closed) return;
      let msg: unknown;
      try {
        msg = JSON.parse(buf.toString());
      } catch {
        return;
      }
      if (!Array.isArray(msg) || msg[0] !== WAMP_EVENT) return;
      const payload = msg[2] as RawLcuEvent | undefined;
      if (payload && typeof payload.uri === "string") this.#opts.onEvent(payload);
    });
    ws.on("close", () => {
      this.#ws = null;
      this.#connected = false;
      if (!this.#closed) this.#opts.onStatus("disconnected");
    });

    if (this.#closed) return;
    for (const p of READ_ONLY_PATHS) ws.send(JSON.stringify([WAMP_SUBSCRIBE, topicFor(p)]));
    this.#connected = true;
    this.#opts.onStatus("connected");
    await this.resync();
  }

  get connected(): boolean {
    return this.#connected && !this.#closed;
  }

  /** GET every path and emit it as a synthetic Update (nothing is emitted after close()). */
  async resync(): Promise<void> {
    for (const p of READ_ONLY_PATHS) {
      const data = await this.get(p);
      if (this.#closed) return;
      if (data != null) this.#opts.onEvent({ uri: p, eventType: "Update", data });
    }
  }

  close(): void {
    this.#closed = true;
    this.#connected = false;
    const ws = this.#ws;
    this.#ws = null;
    if (!ws) return;
    ws.removeAllListeners("message");
    ws.on("error", () => {}); // a late error on a socket we abandoned must not crash
    if (ws.readyState === WebSocket.CONNECTING) ws.terminate();
    else ws.close();
  }
}

export type LcuConnectorOptions = LcuClientOptions & {
  findCredentials?: () => Promise<LcuCredentials | null>;
  /** First retry delay; doubles on every failure. Default 2000. */
  retryMs?: number;
  /** Backoff ceiling. Default 60000. */
  maxRetryMs?: number;
  /** E2E only (the caller must gate it): where the game's Live Client Data port is. Default: https://127.0.0.1:2999, never the environment. */
  liveClientUrl?: string;
};

export type LcuConnector = {
  stop: () => void;
  /** Current value of every read-only path (GET), e.g. to seed a recording started mid-session. */
  snapshot: () => Promise<RawLcuEvent[]>;
  /** Drop the current connection, reset the backoff and try again right now (reports "connecting"). */
  reconnect: () => void;
  /** While connected: GET every path and emit it through onEvent again. */
  resync: () => Promise<void>;
  /** While connected: GET one probe path (Settings LCU check, M-039; Teams, M-038). Not connected -> { status: 0, ms: 0, body: null, error: "network" }. Rejects a path buildProbePath cannot produce. */
  probe: (path: string) => Promise<ProbeResponse>;
  /** While connected: one of the three M-043 writes, gated in LcuClient.write() (fresh phase, Live Client port, app-page check). Not connected -> { ok: false, reason: "not-connected" }. */
  write: (w: LcuWrite) => Promise<LcuWriteResult>;
};

/** Keeps an LcuClient connected: discover credentials, connect, back off (2s, 4s ... 60s) on failure. */
export function startLcuConnector(opts: LcuConnectorOptions): LcuConnector {
  const find = opts.findCredentials ?? (() => findCredentials());
  const base = opts.retryMs ?? 2000;
  const max = opts.maxRetryMs ?? 60000;
  let delay = base;
  let stopped = false;
  let client: LcuClient | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  /** Bumped by reconnect()/stop(); an attempt that finds a newer epoch abandons itself. */
  let epoch = 0;

  const schedule = () => {
    if (stopped || timer) return;
    timer = setTimeout(() => {
      timer = null;
      void attempt();
    }, delay);
    delay = Math.min(delay * 2, max);
  };

  const attempt = async () => {
    const mine = epoch;
    const stale = () => stopped || mine !== epoch;
    let creds: LcuCredentials | null = null;
    try {
      creds = await find();
    } catch {
      creds = null;
    }
    if (stale()) return;
    if (!creds) {
      opts.onStatus("disconnected");
      return schedule();
    }
    const c: LcuClient = new LcuClient(creds, {
      // Events from a client that is no longer the current one are dropped.
      onEvent: (e) => {
        if (client === c) opts.onEvent(e);
      },
      onStatus: (s) => {
        if (client !== c) return;
        opts.onStatus(s);
        if (s === "connected") delay = base;
        if (s === "disconnected") {
          c.close();
          client = null;
          schedule();
        }
      },
    });
    client = c;
    try {
      await c.connect();
    } catch {
      if (client === c) {
        c.close();
        client = null;
        if (!stale()) {
          opts.onStatus("disconnected");
          schedule();
        }
      }
    }
  };

  void attempt();
  return {
    stop: () => {
      stopped = true;
      epoch++;
      if (timer) clearTimeout(timer);
      timer = null;
      const c = client;
      client = null;
      c?.close();
    },
    reconnect: () => {
      if (stopped) return;
      epoch++;
      if (timer) clearTimeout(timer);
      timer = null;
      const c = client;
      client = null;
      c?.close();
      delay = base;
      opts.onStatus("connecting");
      void attempt();
    },
    resync: async () => {
      const c = client;
      if (c?.connected) await c.resync();
    },
    probe: (path) => {
      if (!isProbePath(path)) return Promise.reject(new Error("path not allowed for probe"));
      const c = client;
      return c?.connected ? c.probe(path) : Promise.resolve({ ...PROBE_NETWORK_ERROR });
    },
    write: (w) => {
      const c = client;
      return c?.connected ? c.write(w, opts.liveClientUrl ? { liveClientUrl: opts.liveClientUrl } : {}) : Promise.resolve({ ok: false, reason: "not-connected" });
    },
    snapshot: async () => {
      const c = client;
      if (!c) return [];
      const out: RawLcuEvent[] = [];
      for (const p of READ_ONLY_PATHS) {
        const data = await c.get(p);
        if (data != null) out.push({ uri: p, eventType: "Update", data });
      }
      return out;
    },
  };
}

// ── Live Client Data API (official, in-game, 127.0.0.1:2999, no auth) ──

export const LIVE_CLIENT_PATHS = ["/liveclientdata/playerlist"] as const;
export type LiveClientPath = (typeof LIVE_CLIENT_PATHS)[number];

export type LiveClientPollerOptions = {
  onData: (e: RawLcuEvent) => void;
  intervalMs?: number;
  /** Default https://127.0.0.1:2999 (env LOL_LIVE_CLIENT_URL overrides, for tests). */
  baseUrl?: string;
};

/**
 * Polls the in-game Live Client Data API (GET only, loopback only) and emits
 * an Update whenever a response changes. Silent while no game is running.
 */
export function startLiveClientPoller(opts: LiveClientPollerOptions): { stop: () => void } {
  const base = new URL(opts.baseUrl ?? process.env.LOL_LIVE_CLIENT_URL ?? "https://127.0.0.1:2999");
  if (base.hostname !== "127.0.0.1") throw new Error("live client API must be on 127.0.0.1");
  const req = base.protocol === "https:" ? httpsRequest : httpRequest;
  const last = new Map<string, string>();
  let stopped = false;

  const fetchOnce = (path: LiveClientPath) =>
    new Promise<string | null>((resolve) => {
      const r = req(
        { host: "127.0.0.1", port: base.port, path, method: "GET", rejectUnauthorized: false, timeout: 2000 },
        (res) => {
          let body = "";
          res.setEncoding("utf8");
          res.on("data", (c) => (body += c));
          res.on("end", () => resolve(res.statusCode === 200 ? body : null));
        },
      );
      r.on("error", () => resolve(null));
      r.on("timeout", () => r.destroy());
      r.end();
    });

  const tick = async () => {
    for (const path of LIVE_CLIENT_PATHS) {
      const body = await fetchOnce(path);
      if (stopped || body == null || last.get(path) === body) continue;
      last.set(path, body);
      try {
        opts.onData({ uri: path, eventType: "Update", data: JSON.parse(body) });
      } catch {
        /* not JSON: ignore */
      }
    }
  };
  void tick();
  const timer = setInterval(() => void tick(), opts.intervalMs ?? 3000);
  return {
    stop: () => {
      stopped = true;
      clearInterval(timer);
    },
  };
}
