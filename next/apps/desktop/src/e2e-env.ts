/**
 * Test-only overrides that must never apply in a real run. They take effect only when LOL_VIEWER_E2E=1 (same pattern as
 * e2eSavePath in teams-core.ts), so an environment variable on a user's machine cannot change what the app checks.
 */

/**
 * Where the rune import write gate looks for the game's Live Client Data port (packages/lcu liveClientPortState).
 * undefined: use the fixed https://127.0.0.1:2999. Only an E2E run may point it somewhere else (a fake game).
 */
export const e2eLiveClientGateUrl = (env: Record<string, string | undefined>): string | undefined =>
  env.LOL_VIEWER_E2E === "1" && env.LOL_LIVE_CLIENT_URL ? env.LOL_LIVE_CLIENT_URL : undefined;
