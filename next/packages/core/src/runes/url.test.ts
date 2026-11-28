import { describe, expect, it } from "vitest";
import { isLolalyticsBuildUrl, parseLolalyticsBuildUrl } from "./url.ts";

describe("parseLolalyticsBuildUrl", () => {
  it("accepts build pages", () => {
    expect(parseLolalyticsBuildUrl("https://lolalytics.com/lol/aatrox/build/")).toEqual({ slug: "aatrox", championId: 266 });
    expect(parseLolalyticsBuildUrl("https://lolalytics.com/lol/aatrox/build")).toEqual({ slug: "aatrox", championId: 266 });
    expect(parseLolalyticsBuildUrl("https://lolalytics.com/lol/aatrox/build/?lane=top&tier=emerald_plus#x")?.slug).toBe("aatrox");
    expect(parseLolalyticsBuildUrl("https://www.lolalytics.com/lol/aatrox/build/")?.slug).toBe("aatrox");
  });
  it("accepts vs pages (the first champion counts)", () => {
    expect(parseLolalyticsBuildUrl("https://lolalytics.com/lol/aatrox/vs/darius/build/?lane=top&vslane=top")).toEqual({ slug: "aatrox", championId: 266 });
  });
  it("maps wukong", () => expect(parseLolalyticsBuildUrl("https://lolalytics.com/lol/wukong/build/")?.championId).toBe(62));
  it("an unknown slug has no champion id", () => {
    expect(parseLolalyticsBuildUrl("https://lolalytics.com/lol/notachampion/build/")).toEqual({ slug: "notachampion", championId: null });
  });
  it("rejects everything else", () => {
    for (const u of [
      "http://lolalytics.com/lol/aatrox/build/",
      "https://lolalytics.com/lol/aatrox/counters/",
      "https://lolalytics.com.evil.example/lol/aatrox/build/",
      "https://evil.example/lol/aatrox/build/",
      "https://notlolalytics.com/lol/aatrox/build/",
      "https://lolalytics.com/lol/aatrox/build/extra",
      "https://lolalytics.com/aram/aatrox/build/",
      "https://lolalytics.com/lol/aatrox/vs/build/",
      "javascript:alert(1)",
      "nope",
      "",
    ]) {
      expect(parseLolalyticsBuildUrl(u), u).toBeNull();
      expect(isLolalyticsBuildUrl(u)).toBe(false);
    }
  });
});
