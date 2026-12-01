/**
 * Usage: pnpm deps-refresh [--summary path.md] [--min-age-days 3]
 *
 * Weekly dependency refresh for next/ (run by .github/workflows/next-deps-refresh.yml):
 *  1. Direct dependencies (all pinned exactly) move to the newest release on the
 *     same major (same minor on 0.x) that is at least --min-age-days old.
 *     Major updates are only listed, for a manual update.
 *  2. `pnpm update -r` refreshes the transitive dependencies in pnpm-lock.yaml,
 *     with pnpm's minimumReleaseAge set to the same age.
 * Writes a Markdown summary for the PR body. Leaves the changes in the working tree.
 */
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { diffLock, pinVersion, planUpdates, summary, type OutdatedEntry } from "./plan.ts";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const LOCK = join(ROOT, "pnpm-lock.yaml");

const { values } = parseArgs({
  options: { summary: { type: "string" }, "min-age-days": { type: "string", default: "3" } },
});
const minAgeDays = Number(values["min-age-days"]);
if (!Number.isInteger(minAgeDays) || minAgeDays < 0) throw new Error(`bad --min-age-days: ${values["min-age-days"]}`);
const ageFlag = `--config.minimum-release-age=${minAgeDays * 24 * 60}`;

function pnpm(args: string[], allowExit: number[] = [0]): string {
  const r = spawnSync("pnpm", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.error) throw r.error;
  if (!allowExit.includes(r.status ?? -1)) {
    process.stderr.write(r.stdout + r.stderr);
    throw new Error(`pnpm ${args.join(" ")} exited with ${r.status}`);
  }
  return r.stdout;
}

const lockBefore = readFileSync(LOCK, "utf8");

// `pnpm outdated` exits 1 when something is outdated.
const outdatedText = pnpm(["outdated", "-r", "--format", "json"], [0, 1]).trim();
const outdated = (outdatedText ? JSON.parse(outdatedText) : {}) as Record<string, OutdatedEntry>;

const times: Record<string, Record<string, string>> = {};
for (const name of Object.keys(outdated)) {
  times[name] = JSON.parse(pnpm(["view", name, "time", "--json"])) as Record<string, string>;
}

const decisions = planUpdates(outdated, times, new Date(), minAgeDays);
for (const d of decisions) {
  if (!d.to) continue;
  for (const location of d.locations) {
    const file = join(location, "package.json");
    const text = readFileSync(file, "utf8");
    const next = pinVersion(text, d.name, d.from, d.to);
    if (next !== text) writeFileSync(file, next);
  }
  console.log(`${d.name}: ${d.from} -> ${d.to}`);
}
for (const d of decisions) {
  if (d.majorAvailable) console.log(`${d.name}: major ${d.latest} available (manual)`);
  if (d.tooNew) console.log(`${d.name}: ${d.tooNew} is younger than ${minAgeDays} days`);
}

pnpm(["install", "--no-frozen-lockfile", ageFlag]);
pnpm(["update", "-r", ageFlag]);

const lock = diffLock(lockBefore, readFileSync(LOCK, "utf8"));
console.log(`lockfile: ${lock.length} package(s) changed`);
if (values.summary) writeFileSync(values.summary, summary(decisions, lock, minAgeDays));
