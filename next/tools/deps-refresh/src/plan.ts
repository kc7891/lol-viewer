/**
 * Pure parts of the weekly dependency refresh (see cli.ts): which direct
 * dependency moves to which version, rewriting the exact pin in a package.json,
 * the lockfile diff and the PR body. No I/O here, so all of it is unit-tested.
 */

/** One entry of `pnpm outdated -r --format json`. */
export interface OutdatedEntry {
  current: string;
  latest: string;
  dependentPackages: { name: string; location: string }[];
}

export interface Decision {
  name: string;
  from: string;
  /** The version to pin, or null when nothing in the allowed range is old enough. */
  to: string | null;
  latest: string;
  /** `latest` is a different major (or a different minor on 0.x): left for a manual update. */
  majorAvailable: boolean;
  /** A newer same-line release exists but was published less than minAgeDays ago. */
  tooNew: string | null;
  locations: string[];
}

const STABLE = /^(\d+)\.(\d+)\.(\d+)$/;

export function parseVersion(v: string): [number, number, number] | null {
  const m = STABLE.exec(v);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

export function compareVersions(a: string, b: string): number {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) throw new Error(`not a stable version: ${a} / ${b}`);
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
}

/**
 * Whether `candidate` is a non-breaking move from `current` by semver:
 * same major; on 0.x the same minor; on 0.0.x never.
 */
export function sameLine(current: string, candidate: string): boolean {
  const c = parseVersion(current);
  const n = parseVersion(candidate);
  if (!c || !n) return false;
  if (c[0] !== n[0]) return false;
  if (c[0] > 0) return true;
  if (c[1] !== n[1]) return false;
  return c[1] > 0;
}

/**
 * @param times `pnpm view <name> time --json` per package: version -> ISO publish time.
 */
export function planUpdates(
  outdated: Record<string, OutdatedEntry>,
  times: Record<string, Record<string, string>>,
  now: Date,
  minAgeDays: number,
): Decision[] {
  const cutoff = now.getTime() - minAgeDays * 24 * 60 * 60 * 1000;
  const decisions: Decision[] = [];
  for (const [name, entry] of Object.entries(outdated).sort(([a], [b]) => a.localeCompare(b))) {
    const { current, latest } = entry;
    const locations = entry.dependentPackages.map((d) => d.location);
    if (!parseVersion(current) || !parseVersion(latest)) {
      decisions.push({ name, from: current, to: null, latest, majorAvailable: false, tooNew: null, locations });
      continue;
    }
    const published = times[name] ?? {};
    // Newer stable releases on the same line, never past the `latest` dist-tag.
    const line = Object.keys(published)
      .filter((v) => parseVersion(v) && sameLine(current, v))
      .filter((v) => compareVersions(v, current) > 0 && compareVersions(v, latest) <= 0)
      .sort(compareVersions);
    const old = line.filter((v) => {
      const t = Date.parse(published[v]!);
      return Number.isFinite(t) && t <= cutoff;
    });
    const to = old.at(-1) ?? null;
    const newest = line.at(-1) ?? null;
    decisions.push({
      name,
      from: current,
      to,
      latest,
      majorAvailable: !sameLine(current, latest),
      tooNew: newest && newest !== to ? newest : null,
      locations,
    });
  }
  return decisions;
}

const DEP_FIELDS = ["dependencies", "devDependencies", "optionalDependencies"] as const;

/**
 * Rewrites the exact pin `"name": "from"` to `to` in a package.json's dependency
 * fields, keeping the file's own formatting and key order (`pnpm update` re-sorts
 * them). A range or any other spec is left alone. Returns the text unchanged when
 * there is nothing to rewrite.
 */
export function pinVersion(packageJson: string, name: string, from: string, to: string): string {
  const parsed = JSON.parse(packageJson) as Record<string, Record<string, string> | undefined>;
  if (!DEP_FIELDS.some((f) => parsed[f]?.[name] === from)) return packageJson;
  const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
  const re = new RegExp(`("${escape(name)}"\\s*:\\s*)"${escape(from)}"`, "g");
  const out = packageJson.replace(re, `$1"${to}"`);
  // The same name in a non-dependency field (e.g. "name") must not have been touched.
  const check = JSON.parse(out) as Record<string, unknown>;
  for (const key of Object.keys(parsed)) {
    if (!(DEP_FIELDS as readonly string[]).includes(key) && JSON.stringify(check[key]) !== JSON.stringify(parsed[key])) {
      throw new Error(`pinVersion touched "${key}" in a package.json while updating ${name}`);
    }
  }
  return out;
}

/** name -> versions, from the `packages:` section of a pnpm-lock.yaml (v9). */
export function lockPackages(lockfile: string): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  let inPackages = false;
  for (const line of lockfile.split("\n")) {
    if (/^\S/.test(line)) {
      inPackages = line.startsWith("packages:");
      continue;
    }
    if (!inPackages) continue;
    const m = /^ {2}'?((?:@[^@/'\s]+\/)?[^@'\s]+)@([^'(:\s]+)'?:/.exec(line);
    if (!m) continue;
    const [, name, version] = m as unknown as [string, string, string];
    if (!out.has(name)) out.set(name, new Set());
    out.get(name)!.add(version);
  }
  return out;
}

export interface LockChange {
  name: string;
  removed: string[];
  added: string[];
}

export function diffLock(before: string, after: string): LockChange[] {
  const a = lockPackages(before);
  const b = lockPackages(after);
  const names = [...new Set([...a.keys(), ...b.keys()])].sort();
  const changes: LockChange[] = [];
  for (const name of names) {
    const was = a.get(name) ?? new Set<string>();
    const now = b.get(name) ?? new Set<string>();
    const removed = [...was].filter((v) => !now.has(v)).sort();
    const added = [...now].filter((v) => !was.has(v)).sort();
    if (removed.length || added.length) changes.push({ name, removed, added });
  }
  return changes;
}

export function summary(decisions: Decision[], lock: LockChange[], minAgeDays: number): string {
  const updated = decisions.filter((d) => d.to);
  const majors = decisions.filter((d) => d.majorAvailable);
  const young = decisions.filter((d) => d.tooNew);
  const direct = new Set(updated.map((d) => d.name));
  const transitive = lock.filter((c) => !direct.has(c.name));
  const lines: string[] = [];
  lines.push("## 📦 `next/` の依存の週次更新", "");
  lines.push(
    `直接依存は**同じメジャー（0.x は同じマイナー）の中で**、公開から ${minAgeDays} 日以上たった最新版に上げました。`,
    `間接依存は \`pnpm update -r\`（同じく ${minAgeDays} 日以上たった版だけ）でロックを更新しました。`,
    "",
  );
  lines.push("### 直接依存", "");
  if (updated.length) {
    lines.push("| パッケージ | 変更 | 使う場所 |", "| --- | --- | --- |");
    for (const d of updated) lines.push(`| \`${d.name}\` | ${d.from} → **${d.to}** | ${d.locations.length} か所 |`);
  } else {
    lines.push("変更なし。");
  }
  lines.push("");
  if (majors.length || young.length) {
    lines.push("### 上げなかったもの（手動で判断）", "");
    for (const d of majors) lines.push(`- \`${d.name}\`: メジャーの更新 ${d.latest} がある（今 ${d.to ?? d.from}）`);
    for (const d of young) lines.push(`- \`${d.name}\`: ${d.tooNew} は公開から ${minAgeDays} 日未満なので来週以降`);
    lines.push("");
  }
  lines.push(`### 間接依存（${transitive.length} 件）`, "");
  if (transitive.length) {
    lines.push("<details><summary>ロックファイルの変更</summary>", "", "```diff");
    for (const c of transitive) {
      for (const v of c.removed) lines.push(`- ${c.name}@${v}`);
      for (const v of c.added) lines.push(`+ ${c.name}@${v}`);
    }
    lines.push("```", "", "</details>");
  } else {
    lines.push("変更なし。");
  }
  lines.push(
    "",
    "### マージ前の確認",
    "",
    "このワークフローは PR を作る前に `pnpm typecheck` と `pnpm test` を通しています。",
    "`GITHUB_TOKEN` で作った PR では CI が自動で起動しないため、作成後に `next-ci.yml`（Storybook と Electron の E2E、Windows のインストール確認を含む）を",
    "このブランチで workflow_dispatch から起動しています。その結果がこの PR の checks に出ます。全部通ってからマージしてください。",
  );
  return lines.join("\n") + "\n";
}
