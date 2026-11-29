/**
 * Build the committed LoLalytics state fixtures (M-045 design 17.16) from a saved build page.
 *
 *   pnpm lolalytics-fixture <saved.html> [<out dir>]
 *
 * Writes lolalytics-aatrox-build.state.html (a small page with a `qwik/json` state) and lolalytics-aatrox-build.q-data.json
 * (a synthetic q-data.json in the same format: lane "jungle", the two builds swapped) into <out dir> (default
 * src/runes/fixtures). Only what the parser needs is kept (the header and the two builds' summoner spells and runes), with
 * the indexes renumbered; the rest of the state (items, skills, graphs) is dropped. The input is untrusted third-party HTML:
 * it is only parsed with JSON.parse, never executed.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { extractQwikJson } from "../src/runes/lolalytics-state.ts";

const [input, outDir = join(dirname(fileURLToPath(import.meta.url)), "../src/runes/fixtures")] = process.argv.slice(2);
if (!input) {
  console.error("usage: pnpm lolalytics-fixture <saved.html> [<out dir>]");
  process.exit(2);
}
const html = readFileSync(input, "utf8");
const json = extractQwikJson(html);
if (!json) throw new Error("no qwik/json in the page");
const objs = (JSON.parse(json) as { objs: unknown[] }).objs;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const deref = (v: unknown): unknown => (typeof v === "string" && /^[0-9a-z]{1,6}$/.test(v) ? objs[Number.parseInt(v, 36)] : undefined);
const isBuild = (b: unknown): boolean => {
  if (!isObj(b)) return false;
  const set = deref((deref(b.runes) as Obj | undefined)?.set);
  return isObj(deref(b.sums)) && isObj(set) && "pri" in set && "sec" in set && "mod" in set;
};
const candidate = objs.find((o): o is Obj => isObj(o) && "win" in o && "pick" in o && (isBuild(deref(o.win)) || isBuild(deref(o.pick))));
if (!candidate) throw new Error("no builds in the page");
const parent = objs.find((o): o is Obj => isObj(o) && deref(o.summary) === candidate && isObj(deref(o.header)));
if (!parent) throw new Error("no header in the page");

// A new objs array: copy(value) copies a node (and what it points to) with a projection that keeps only what is needed.
class Out {
  objs: unknown[] = [];
  ref(i: number): string {
    return i.toString(36);
  }
  add(v: unknown): string {
    this.objs.push(v);
    return this.ref(this.objs.length - 1);
  }
  /** Copy the node `src` (a ref string in the saved page) as it is: arrays and objects recursively, values as they are. */
  deep(src: unknown): string {
    const v = deref(src);
    if (Array.isArray(v)) return this.add(v.map((x) => this.deep(x)));
    if (isObj(v)) return this.add(Object.fromEntries(Object.entries(v).map(([k, x]) => [k, this.deep(x)])));
    return this.add(v);
  }
}
function build(): Out {
  const o = new Out();
  const copyBuild = (b: unknown): string => {
    const src = deref(b) as Obj;
    const sums = deref(src.sums) as Obj;
    const runes = deref(src.runes) as Obj;
    const set = deref(runes.set) as Obj;
    return o.add({
      sums: o.add({ ids: o.deep(sums.ids) }),
      runes: o.add({ set: o.add({ pri: o.deep(set.pri), sec: o.deep(set.sec), mod: o.deep(set.mod) }) }),
    });
  };
  const header = deref(parent!.header) as Obj;
  const win = copyBuild(candidate!.win);
  const pick = copyBuild(candidate!.pick);
  const cand = o.add({ win, pick });
  // a decoy: the labels of the two tabs have the same keys, but they are not builds
  o.add({ win: o.add("Highest Win Build"), pick: o.add("Most Common Build") });
  const head = o.add({ patch: o.deep(header.patch), cid: o.deep(header.cid), lane: o.deep(header.lane), queue: o.deep(header.queue) });
  o.add({ header: head, summary: cand });
  return o;
}

const state = build();
const title = "Aatrox Build &amp; Runes - LoL Viewer test fixture";
const page = `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body><h1>Aatrox</h1><script type="qwik/json">${JSON.stringify({ refs: {}, ctx: {}, objs: state.objs, subs: [] })}</script></body></html>\n`;
writeFileSync(join(outDir, "lolalytics-aatrox-build.state.html"), page);

// A synthetic q-data.json: the same objects, lane "jungle", win and pick swapped.
const q = build();
const parentObj = q.objs[q.objs.length - 1] as Obj;
const candObj = q.objs[Number.parseInt(parentObj.summary as string, 36)] as Obj;
[candObj.win, candObj.pick] = [candObj.pick, candObj.win];
const headObj = q.objs[Number.parseInt(parentObj.header as string, 36)] as Obj;
q.objs[Number.parseInt(headObj.lane as string, 36)] = "jungle";
writeFileSync(join(outDir, "lolalytics-aatrox-build.q-data.json"), JSON.stringify({ _entry: q.ref(q.objs.length - 1), _objs: q.objs }) + "\n");
console.log(`${outDir}: state ${state.objs.length} objs, ${page.length} bytes`);
