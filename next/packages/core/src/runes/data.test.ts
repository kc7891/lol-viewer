import { describe, expect, it } from "vitest";
import { FLASH_ID, isSpellId, isStatShardId, perkName, perkSlot, RUNE_DATA, spellName, styleName, styleSlotPerks } from "./data.ts";

describe("generated rune and spell data", () => {
  it("has the five styles", () => expect(RUNE_DATA.styles.map((s) => s.id)).toEqual([8000, 8100, 8200, 8300, 8400]));
  it("knows every id of the Aatrox page", () => {
    expect(perkSlot(8010)).toEqual({ styleId: 8000, slot: 0 });
    expect(perkSlot(9111)).toEqual({ styleId: 8000, slot: 1 });
    expect(perkSlot(8299)).toEqual({ styleId: 8000, slot: 3 });
    expect(perkSlot(8444)).toEqual({ styleId: 8400, slot: 2 });
    expect(perkSlot(8451)).toEqual({ styleId: 8400, slot: 3 });
    expect(perkSlot(5008)).toBeNull();
    expect(perkName(8010)).toBe("Conqueror");
    expect(styleName(8400)).toBe("Resolve");
    expect(spellName(4)).toBe("Flash");
    expect(spellName(14)).toBe("Ignite");
    expect(spellName(12)).toBe("Teleport");
  });
  it("falls back to #id", () => {
    expect(perkName(1)).toBe("#1");
    expect(spellName(999)).toBe("#999");
    expect(styleName(8999)).toBe("#8999");
  });
  it("classifies ids", () => {
    expect(FLASH_ID).toBe(4);
    expect(isSpellId(4)).toBe(true);
    expect(isSpellId(99)).toBe(false);
    expect(isStatShardId(5008)).toBe(true);
    expect(isStatShardId(4999)).toBe(false);
    expect(isStatShardId(5100)).toBe(false);
    expect(styleSlotPerks(8000, 0)).toContain(8010);
    expect(styleSlotPerks(1, 0)).toEqual([]);
  });
});

describe("the generated files belong together", () => {
  it("rune and spell data are from the champion data's patch", async () => {
    const { CHAMPION_DATA } = await import("../champions.ts");
    const { SPELL_DATA: spells } = await import("./data.ts");
    expect(RUNE_DATA.patch).toBe(CHAMPION_DATA.patch);
    expect(spells.patch).toBe(CHAMPION_DATA.patch);
  });
});
