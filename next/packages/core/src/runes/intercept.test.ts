import { describe, expect, it } from "vitest";
import { classifyPaused, type PausedInfo } from "./intercept.ts";

const MAIN = "MAIN";
const html = [{ name: "Content-Type", value: "text/html; charset=utf-8" }];
const json = [{ name: "content-type", value: "application/json" }];
const doc = (o: Partial<PausedInfo> = {}): PausedInfo => ({
  url: "https://lolalytics.com/lol/aatrox/build/?lane=top", resourceType: "Document", frameId: MAIN, status: 200, headers: html, ...o,
});

describe("classifyPaused", () => {
  it("reads the main frame's build document", () => {
    expect(classifyPaused(doc(), MAIN)).toEqual({ action: "read", kind: "document", pageUrl: "https://lolalytics.com/lol/aatrox/build/?lane=top", maxChars: 4_000_000 });
  });
  it("continues a child frame's document, other pages, redirects, errors, big and non-html bodies", () => {
    for (const p of [
      doc({ frameId: "CHILD" }),
      doc({ url: "https://lolalytics.com/lol/adslot.html" }),
      doc({ url: "https://ads.example/lol/aatrox/build/" }),
      doc({ status: 302 }),
      doc({ status: undefined }),
      doc({ errorReason: "Failed" }),
      doc({ headers: [...html, { name: "content-length", value: "99999999999" }] }),
      doc({ headers: [{ name: "content-type", value: "application/pdf" }] }),
    ]) {
      expect(classifyPaused(p, MAIN), JSON.stringify(p)).toEqual({ action: "continue" });
    }
  });
  it("records a main-frame document that is not 200, and reads nothing", () => {
    expect(classifyPaused(doc({ status: 404 }), MAIN)).toEqual({ action: "status", kind: "document", pageUrl: "https://lolalytics.com/lol/aatrox/build/?lane=top", http: 404 });
    expect(classifyPaused(doc({ status: 503, frameId: "CHILD" }), MAIN)).toEqual({ action: "continue" });
  });
  it("reads a q-data.json (200, application/json) with its page URL, whatever the frame and resource type", () => {
    const q: PausedInfo = { url: "https://www.lolalytics.com/lol/darius/build/q-data.json?lane=top", resourceType: "XHR", frameId: "x", status: 200, headers: json };
    expect(classifyPaused(q, MAIN)).toEqual({ action: "read", kind: "q-data", pageUrl: "https://lolalytics.com/lol/darius/build/?lane=top", maxChars: 3_000_000 });
    expect(classifyPaused({ ...q, status: 500 }, MAIN)).toEqual({ action: "continue" });
    expect(classifyPaused({ ...q, headers: html }, MAIN)).toEqual({ action: "continue" });
    expect(classifyPaused({ ...q, url: "https://ads.example/lol/darius/build/q-data.json" }, MAIN)).toEqual({ action: "continue" });
  });
});
