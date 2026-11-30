/**
 * Synthetic LoLalytics counters pages for the unit tests and the Electron E2E (M-047). The numbers are made up; the shape is
 * the real one (Qwik state: members of objects / arrays are base-36 references into `objs`). NOT exported from the package index.
 */
import type { Lane } from "@lol-viewer/protocol";

export type CounterRowSpec = { cid: number; vsWr: number; n: number; allWr?: number; defaultLane?: string };
export type CounterPageOpts = {
  /** header.cid: the champion of the page */
  championId: number;
  lane: Lane;
  vsLane: Lane;
  rows: CounterRowSpec[];
  patch?: string;
  /** Write numbers inline instead of behind a reference (both occur). */
  inlineNumbers?: boolean;
  /** Edit the parsed `objs` before it is written. */
  mutate?: (objs: unknown[]) => void;
};

/** The `objs` array of a counters state. */
export function counterObjs(o: CounterPageOpts): unknown[] {
  const objs: unknown[] = [];
  const ref = (v: unknown): string => {
    objs.push(v);
    return (objs.length - 1).toString(36);
  };
  const val = (n: number): number | string => (o.inlineNumbers ? n : ref(n));
  objs.push({}); // index 0: a root placeholder
  const rows = o.rows.map((r) => ref({ cid: val(r.cid), vsWr: val(r.vsWr), n: val(r.n), d1: val(Math.round((r.vsWr - (r.allWr ?? 50)) * 100) / 100), d2: val(1.5), allWr: val(r.allWr ?? 50), defaultLane: ref(r.defaultLane ?? "middle") }));
  const list = ref(rows);
  objs[0] = { header: ref({ cid: val(o.championId), lane: ref(o.lane), vsLane: ref(o.vsLane), patch: ref(o.patch ?? "16.23"), counters: list }), other: ref({ name: ref("x") }) };
  o.mutate?.(objs);
  return objs;
}

/** A counters page: HTML with the qwik/json state (and some unrelated script, like the real page). */
export function counterStateHtml(o: CounterPageOpts): string {
  const json = JSON.stringify({ objs: counterObjs(o) });
  return `<!doctype html><html><head><title>Counters</title><script>var a=1;</script><script type="qwik/json">${json}</script></head><body><h1>Counters</h1></body></html>`;
}

/** The q-data.json body of the same page. */
export function counterQData(o: CounterPageOpts): string {
  return JSON.stringify({ _entry: "0", _objs: counterObjs(o) });
}
