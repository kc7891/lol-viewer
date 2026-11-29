/**
 * Helpers for the unit tests and the Electron E2E (M-044, M-045): variants of the committed LoLalytics state fixtures.
 * NOT exported from the package index; import this file by path from tests.
 */
import { readFileSync } from "node:fs";

const read = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
const STATE_HTML = read("lolalytics-aatrox-build.state.html");
const Q_DATA = read("lolalytics-aatrox-build.q-data.json");

export type StateOpts = {
  /** header.cid (default 266, Aatrox) */
  championId?: number;
  /** header.lane (default "top" for the page, "jungle" for q-data) */
  lane?: string;
  /** Edit the parsed `objs` (indexes are base 36 strings: see the fixture) before it is written. */
  mutate?: (objs: unknown[]) => void;
};

type Obj = Record<string, unknown>;
const at = (objs: unknown[], ref: unknown): number => Number.parseInt(String(ref), 36);

function edit(objs: unknown[], o: StateOpts): void {
  const parent = objs.find((x): x is Obj => typeof x === "object" && x !== null && !Array.isArray(x) && "header" in x && "summary" in x)!;
  const header = objs[at(objs, parent.header)] as Obj;
  if (o.championId !== undefined) objs[at(objs, header.cid)] = o.championId;
  if (o.lane !== undefined) objs[at(objs, header.lane)] = o.lane;
  o.mutate?.(objs);
}

/** The Aatrox build page with its Qwik state (the real state's shape, only what the parser needs). */
export function stateHtml(o: StateOpts = {}): string {
  const start = STATE_HTML.indexOf('type="qwik/json">') + 'type="qwik/json">'.length;
  const end = STATE_HTML.indexOf("</script>", start);
  const data = JSON.parse(STATE_HTML.slice(start, end)) as { objs: unknown[] };
  edit(data.objs, o);
  return STATE_HTML.slice(0, start) + JSON.stringify(data) + STATE_HTML.slice(end);
}

/** The q-data.json body of the same page: lane "jungle", the two builds swapped (so a read of it shows in the buttons). */
export function qData(o: StateOpts = {}): string {
  const data = JSON.parse(Q_DATA) as { _objs: unknown[] };
  edit(data._objs, o);
  return JSON.stringify(data);
}

/** The page without its state (a site change): the qwik/json script is gone. */
export function withoutState(html: string): string {
  const i = html.indexOf("<script type=\"qwik/json\">");
  const j = html.indexOf("</script>", i);
  return i < 0 || j < 0 ? html : html.slice(0, i) + html.slice(j + "</script>".length);
}

/** What an ad iframe loads in the E2E: no script, it reloads itself every second (a meta refresh). */
export const AD_FRAME_HTML = '<!doctype html><meta http-equiv="refresh" content="1"><body style="margin:0">ad</body>';

/** The page with an ad iframe at the end of the body. */
export function withAdFrame(html: string, src = "/ad-frame.html"): string {
  return html.replace("</body>", `<iframe id="ad" src="${src}" width="300" height="60" style="border:0"></iframe></body>`);
}

export const WIN_PERKS = [8010, 9111, 9104, 8299, 8444, 8451, 5008, 5008, 5013];
export const PICK_PERKS = [8010, 9111, 9105, 8299, 8473, 8453, 5008, 5008, 5001];
