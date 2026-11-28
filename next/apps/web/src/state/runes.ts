import { useEffect, useState } from "react";
import { RunesStatusSchema, type RunesApi, type RunesStatus } from "@lol-viewer/protocol";

/**
 * The latest RunesStatus main pushed (M-044); null until the first one, and always null where the bridge has no `runes`.
 * A push that does not match the schema is ignored.
 */
export function useRunesStatus(api: RunesApi | undefined): RunesStatus | null {
  const [status, setStatus] = useState<RunesStatus | null>(null);
  useEffect(() => {
    if (!api) return setStatus(null);
    return api.onStatus((s) => {
      const parsed = RunesStatusSchema.safeParse(s);
      if (parsed.success) setStatus(parsed.data);
    });
  }, [api]);
  return status;
}
