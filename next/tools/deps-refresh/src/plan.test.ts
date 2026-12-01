import { describe, expect, it } from "vitest";
import { diffLock, lockPackages, pinVersion, planUpdates, sameLine, summary, type OutdatedEntry } from "./plan.ts";

const NOW = new Date("2026-11-30T06:00:00Z");
const DAY = 24 * 60 * 60 * 1000;
const ago = (days: number) => new Date(NOW.getTime() - days * DAY).toISOString();
const entry = (current: string, latest: string, ...locations: string[]): OutdatedEntry => ({
  current,
  latest,
  dependentPackages: locations.map((location) => ({ name: location, location })),
});

describe("sameLine", () => {
  it("allows minor and patch moves on 1.x and up, patch moves on 0.x, nothing on 0.0.x", () => {
    expect(sameLine("8.22.1", "8.23.1")).toBe(true);
    expect(sameLine("8.22.1", "9.0.0")).toBe(false);
    expect(sameLine("0.28.2", "0.28.5")).toBe(true);
    expect(sameLine("0.28.2", "0.29.0")).toBe(false);
    expect(sameLine("0.0.3", "0.0.4")).toBe(false);
    expect(sameLine("1.0.0", "1.1.0-beta.1")).toBe(false);
  });
});

describe("planUpdates", () => {
  it("takes the newest same-line release that is old enough, and lists a major", () => {
    const [d] = planUpdates(
      { electron: entry("45.2.2", "46.0.0", "/a") },
      {
        electron: {
          created: ago(900),
          "45.2.2": ago(40),
          "45.4.0": ago(10),
          "45.5.0": ago(1),
          "46.0.0-alpha.14": ago(1),
          "46.0.0": ago(5),
        },
      },
      NOW,
      3,
    );
    expect(d).toEqual({
      name: "electron",
      from: "45.2.2",
      to: "45.4.0",
      latest: "46.0.0",
      majorAvailable: true,
      tooNew: "45.5.0",
      locations: ["/a"],
    });
  });

  it("never goes past the latest dist-tag and skips prereleases", () => {
    const [d] = planUpdates(
      { vite: entry("8.3.5", "8.4.0", "/w") },
      { vite: { "8.3.5": ago(30), "8.4.0": ago(10), "8.5.0-beta.0": ago(9), "8.5.0": ago(9) } },
      NOW,
      3,
    );
    expect(d!.to).toBe("8.4.0");
    expect(d!.tooNew).toBeNull();
    expect(d!.majorAvailable).toBe(false);
  });

  it("leaves a package alone when every newer release is too new", () => {
    const [d] = planUpdates({ ws: entry("8.22.1", "8.23.1") }, { ws: { "8.23.1": ago(2) } }, NOW, 3);
    expect(d!.to).toBeNull();
    expect(d!.tooNew).toBe("8.23.1");
  });

  it("does not move a non-stable current version", () => {
    const [d] = planUpdates({ x: entry("1.0.0-rc.1", "1.0.0") }, { x: { "1.0.0": ago(30) } }, NOW, 3);
    expect(d!.to).toBeNull();
  });
});

describe("pinVersion", () => {
  const pkg = `{
  "name": "ws",
  "exports": { ".": "./src/index.ts" },
  "dependencies": {
    "@lol-viewer/protocol": "workspace:*",
    "ws": "8.22.1"
  },
  "devDependencies": {
    "@types/ws": "8.18.2"
  }
}
`;

  it("rewrites only the exact pin and keeps the formatting", () => {
    expect(pinVersion(pkg, "ws", "8.22.1", "8.23.1")).toBe(pkg.replace('"ws": "8.22.1"', '"ws": "8.23.1"'));
  });

  it("does not touch ranges or other specs", () => {
    const ranged = pkg.replace('"ws": "8.22.1"', '"ws": "^8.22.1"');
    expect(pinVersion(ranged, "ws", "8.22.1", "8.23.1")).toBe(ranged);
    expect(pinVersion(pkg, "@types/ws", "8.18.1", "8.18.3")).toBe(pkg);
  });

  it("handles scoped names", () => {
    expect(pinVersion(pkg, "@types/ws", "8.18.2", "8.18.3")).toContain('"@types/ws": "8.18.3"');
  });
});

const LOCK_BEFORE = `lockfileVersion: '9.0'

importers:

  .:
    devDependencies:
      vitest:
        specifier: 5.1.0
        version: 5.1.0(@types/node@26.6.6)

packages:

  '@babel/parser@7.29.14':
    resolution: {integrity: sha512-x}

  ws@8.22.1:
    resolution: {integrity: sha512-y}

  vitest@5.1.0:
    resolution: {integrity: sha512-z}

snapshots:

  ws@8.22.1: {}
`;

describe("lockPackages / diffLock", () => {
  it("reads the packages section only", () => {
    const p = lockPackages(LOCK_BEFORE);
    expect([...p.keys()].sort()).toEqual(["@babel/parser", "vitest", "ws"]);
    expect([...p.get("ws")!]).toEqual(["8.22.1"]);
  });

  it("lists added and removed versions per package", () => {
    const after = LOCK_BEFORE.replace("'@babel/parser@7.29.14'", "'@babel/parser@7.29.15'").replace(
      "  ws@8.22.1:\n    resolution",
      "  ws@8.23.1:\n    resolution",
    );
    expect(diffLock(LOCK_BEFORE, after)).toEqual([
      { name: "@babel/parser", removed: ["7.29.14"], added: ["7.29.15"] },
      { name: "ws", removed: ["8.22.1"], added: ["8.23.1"] },
    ]);
  });
});

describe("summary", () => {
  it("separates direct, held-back and transitive changes", () => {
    const md = summary(
      [
        { name: "ws", from: "8.22.1", to: "8.23.1", latest: "8.23.1", majorAvailable: false, tooNew: null, locations: ["/a", "/b"] },
        { name: "electron", from: "45.2.2", to: null, latest: "46.0.0", majorAvailable: true, tooNew: "45.5.0", locations: ["/c"] },
      ],
      [
        { name: "ws", removed: ["8.22.1"], added: ["8.23.1"] },
        { name: "@babel/parser", removed: ["7.29.14"], added: ["7.29.15"] },
      ],
      3,
    );
    expect(md).toContain("| `ws` | 8.22.1 → **8.23.1** | 2 か所 |");
    expect(md).toContain("`electron`: メジャーの更新 46.0.0 がある（今 45.2.2）");
    expect(md).toContain("`electron`: 45.5.0 は公開から 3 日未満");
    expect(md).toContain("### 間接依存（1 件）");
    expect(md).toContain("+ @babel/parser@7.29.15");
    expect(md).not.toContain("+ ws@8.23.1");
  });
});
