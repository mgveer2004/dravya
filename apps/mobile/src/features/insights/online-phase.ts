/**
 * What an insight screen may do for a NetInfo reading. `useIsOnline()` is null until NetInfo first reports: the cached
 * payload may paint, but the network waits, so the `null -> true` hydration fires one request instead of two.
 */
export type OnlinePhase = "unknown" | "offline" | "online";

export function onlinePhase(online: boolean | null): OnlinePhase {
  if (online === null) return "unknown";
  return online ? "online" : "offline";
}

/** Readiness key part. Unknown shares the online key, so NetInfo's first report never blanks cached content. */
export function onlineKeyPart(online: boolean | null): "offline" | "online" {
  return online === false ? "offline" : "online";
}
