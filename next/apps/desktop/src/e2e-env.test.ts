import { describe, expect, it } from "vitest";
import { e2eLiveClientGateUrl } from "./e2e-env.ts";

describe("e2eLiveClientGateUrl", () => {
  it("only an E2E run may move the write gate's Live Client port", () => {
    expect(e2eLiveClientGateUrl({ LOL_VIEWER_E2E: "1", LOL_LIVE_CLIENT_URL: "http://127.0.0.1:1234" })).toBe("http://127.0.0.1:1234");
    expect(e2eLiveClientGateUrl({ LOL_LIVE_CLIENT_URL: "http://127.0.0.1:1234" })).toBeUndefined();
    expect(e2eLiveClientGateUrl({ LOL_VIEWER_E2E: "0", LOL_LIVE_CLIENT_URL: "http://127.0.0.1:1234" })).toBeUndefined();
    expect(e2eLiveClientGateUrl({ LOL_VIEWER_E2E: "1" })).toBeUndefined();
    expect(e2eLiveClientGateUrl({ LOL_VIEWER_E2E: "1", LOL_LIVE_CLIENT_URL: "" })).toBeUndefined();
  });
});
