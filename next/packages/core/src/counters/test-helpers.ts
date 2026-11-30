/**
 * Synthetic LoLalytics enemy build pages for the unit tests and the Electron E2E (M-047). The numbers are made up; the shape is
 * the real one (Qwik state: members of objects / arrays are base-36 references into `objs`). NOT exported from the package index.
 */
import { LANES, type Lane } from "@lol-viewer/protocol";

/** `[id, wr, n]` per row: `wr` is the page champion's win rate against `id` (so `id` wins 100 - wr). */
export type EnemyRowSpec = { id: number; wr: number; n: number };
export type EnemyPageOpts = {
  /** header.cid: the champion of the page */
  championId: number;
  lane: Lane;
  rows: Partial<Record<Lane, EnemyRowSpec[]>>;
  patch?: string;
  /** Write numbers inline instead of behind a reference (both occur). */
  inlineNumbers?: boolean;
  /** Column names of `enemy_h`, in row order (default: the real page's id, wr, d1, d2, pr, n). Unknown names get 0. */
  columns?: string[];
  /** Edit the parsed `objs` before it is written. */
  mutate?: (objs: unknown[]) => void;
};

/** The `objs` array of an enemy page state. */
export function enemyObjs(o: EnemyPageOpts): unknown[] {
  const objs: unknown[] = [];
  const ref = (v: unknown): string => {
    objs.push(v);
    return (objs.length - 1).toString(36);
  };
  const val = (n: number): number | string => (o.inlineNumbers ? n : ref(n));
  objs.push({}); // index 0: a root placeholder
  const columns = o.columns ?? ["id", "wr", "d1", "d2", "pr", "n"];
  const cell = (r: EnemyRowSpec, c: string): number => (c === "id" ? r.id : c === "wr" ? r.wr : c === "n" ? r.n : c === "pr" ? 5 : 0);
  const enemy: Record<string, string> = {};
  for (const lane of LANES) {
    enemy[lane] = ref((o.rows[lane] ?? []).map((r) => ref(columns.map((c) => val(cell(r, c))))));
  }
  const enemyH = ref(columns.map((c) => ref(c)));
  const header = ref({ cid: val(o.championId), lane: ref(o.lane), defaultLane: ref(o.lane), patch: ref(o.patch ?? "16.23"), counters: ref({ strong: ref([]), weak: ref([]) }) });
  objs[0] = { header, other: ref({ name: ref("x") }), state: ref({ enemy_h: enemyH, enemy: ref(enemy), runes: ref({}), summary: ref({}) }) };
  o.mutate?.(objs);
  return objs;
}

/** An enemy's build page: HTML with the qwik/json state (and some unrelated script, like the real page). */
export function enemyStateHtml(o: EnemyPageOpts): string {
  const json = JSON.stringify({ objs: enemyObjs(o) });
  return `<!doctype html><html><head><title>Build</title><script>var a=1;</script><script type="qwik/json">${json}</script></head><body><h1>Build</h1></body></html>`;
}
