import { describe, expect, it } from "vitest";
import { isLolalyticsBuildUrl, normalizeLolalyticsUrl, pageUrlOfQData, parseLolalyticsBuildUrl } from "./url.ts";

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

describe("normalizeLolalyticsUrl", () => {
  it("lower-cases the path, drops www and the hash, adds the slash, sorts the query", () => {
    expect(normalizeLolalyticsUrl("https://www.lolalytics.com/lol/Aatrox/build?tier=diamond&lane=top#x")).toBe("https://lolalytics.com/lol/aatrox/build/?lane=top&tier=diamond");
  });
  it("drops utm_* and Qwik's internal params, keeps the rest", () => {
    expect(normalizeLolalyticsUrl("https://lolalytics.com/lol/aatrox/build/?utm_source=x&lane=top&qaction=1&qfunc=2&qdata=3&patch=16.23")).toBe("https://lolalytics.com/lol/aatrox/build/?lane=top&patch=16.23");
    expect(normalizeLolalyticsUrl("https://lolalytics.com/lol/aatrox/build/?utm_source=x")).toBe("https://lolalytics.com/lol/aatrox/build/");
  });
  it("keeps vs pages", () => {
    expect(normalizeLolalyticsUrl("https://lolalytics.com/lol/aatrox/vs/darius/build/?vslane=top&lane=top")).toBe("https://lolalytics.com/lol/aatrox/vs/darius/build/?lane=top&vslane=top");
  });
  it("is null for anything that is not a build page, and for http", () => {
    for (const u of ["http://lolalytics.com/lol/aatrox/build/", "https://lolalytics.com/lol/aatrox/counters/", "https://evil.example/lol/aatrox/build/", "nope", ""]) {
      expect(normalizeLolalyticsUrl(u), u).toBeNull();
    }
  });
  it("is stable", () => {
    const n = normalizeLolalyticsUrl("https://www.lolalytics.com/lol/Aatrox/build?tier=diamond&lane=top#x")!;
    expect(normalizeLolalyticsUrl(n)).toBe(n);
  });
});

describe("pageUrlOfQData", () => {
  it("gives the page URL and keeps the query", () => {
    expect(pageUrlOfQData("https://lolalytics.com/lol/darius/build/q-data.json?lane=top")).toBe("https://lolalytics.com/lol/darius/build/?lane=top");
    expect(pageUrlOfQData("https://www.lolalytics.com/lol/darius/build/q-data.json")).toBe("https://lolalytics.com/lol/darius/build/");
  });
  it("is null for anything else", () => {
    expect(pageUrlOfQData("https://lolalytics.com/lol/darius/build/")).toBeNull();
    expect(pageUrlOfQData("https://lolalytics.com/lol/darius/counters/q-data.json")).toBeNull();
    expect(pageUrlOfQData("https://evil.example/lol/darius/build/q-data.json")).toBeNull();
    expect(pageUrlOfQData("nope")).toBeNull();
  });
});
