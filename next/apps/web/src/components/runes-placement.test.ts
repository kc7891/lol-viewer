import { describe, expect, it } from "vitest";
import { reasonsPopoverPlacement } from "./runes-placement.ts";

describe("reasonsPopoverPlacement", () => {
  const cases = [
    { anchor: { left: 400, top: 160 }, viewport: { width: 1280, height: 800 } },
    { anchor: { left: 0, top: 150 }, viewport: { width: 1280, height: 800 } },
    { anchor: { left: 1200, top: 220 }, viewport: { width: 1280, height: 800 } },
    { anchor: { left: 20, top: 120 }, viewport: { width: 320, height: 600 } },
    { anchor: { left: 900, top: 500 }, viewport: { width: 1000, height: 500 } },
  ];
  it.each(cases)("sits above the row and inside the window: %j", ({ anchor, viewport }) => {
    const p = reasonsPopoverPlacement(anchor, viewport);
    expect(viewport.height - p.bottom).toBeLessThanOrEqual(anchor.top); // its bottom edge is above the row's top edge
    expect(p.left).toBeGreaterThanOrEqual(8);
    expect(p.left + p.width).toBeLessThanOrEqual(viewport.width - 8);
    expect(p.width).toBeLessThanOrEqual(360);
    expect(p.maxHeight).toBe(anchor.top - 8);
    expect(p.bottom).toBe(viewport.height - anchor.top + 4);
  });
  it("narrows to the window", () => expect(reasonsPopoverPlacement({ left: 0, top: 100 }, { width: 300, height: 500 }).width).toBe(284));
  it("takes another width", () => expect(reasonsPopoverPlacement({ left: 0, top: 100 }, { width: 800, height: 500 }, 200).width).toBe(200));
});
