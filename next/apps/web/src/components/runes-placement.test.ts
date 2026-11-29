import { describe, expect, it } from "vitest";
import { reasonsPopoverPlacement } from "./runes-placement.ts";

describe("reasonsPopoverPlacement", () => {
  const vp = { width: 1280, height: 800 };
  it("fits above the row: its bottom edge is above the row's top", () => {
    const p = reasonsPopoverPlacement({ left: 400, top: 160 }, vp, 190, 60);
    expect(vp.height - p.bottom).toBeLessThanOrEqual(160 - 4);
    expect(p.maxHeight).toBe(vp.height - p.bottom - 8);
  });
  it("does not fit: moves down, never below the header's bottom edge", () => {
    const p = reasonsPopoverPlacement({ left: 400, top: 80 }, vp, 120, 300);
    const bottomY = vp.height - p.bottom;
    expect(bottomY).toBeLessThanOrEqual(120 - 2);
    expect(bottomY).toBeGreaterThan(80 - 4);
    expect(p.maxHeight).toBe(bottomY - 8);
  });
  it("never goes below the floor, however tall the content", () => {
    const p = reasonsPopoverPlacement({ left: 400, top: 80 }, vp, 100, 5000);
    expect(vp.height - p.bottom).toBe(98);
  });
  it.each([0, 1200, 1279])("stays inside the window sideways (left %i)", (left) => {
    const p = reasonsPopoverPlacement({ left, top: 150 }, vp, 180, 100);
    expect(p.left).toBeGreaterThanOrEqual(8);
    expect(p.left + p.width).toBeLessThanOrEqual(vp.width - 8);
    expect(p.width).toBeLessThanOrEqual(420);
  });
  it("narrows to the window; takes another width", () => {
    expect(reasonsPopoverPlacement({ left: 0, top: 100 }, { width: 300, height: 500 }, 130, 0).width).toBe(284);
    expect(reasonsPopoverPlacement({ left: 0, top: 100 }, { width: 800, height: 500 }, 130, 0, 200).width).toBe(200);
  });
});
