/** The `0.0.0` placeholder npm / Expo templates start with; never shown to an MR as a real version. */
const PLACEHOLDER_VERSION = "0.0.0";

/** First usable version among the candidates (in priority order), or null when none is a real version. */
export function resolveAppVersion(candidates: readonly (string | null | undefined)[]): string | null {
  for (const candidate of candidates) {
    const version = candidate?.trim();
    if (version && version !== PLACEHOLDER_VERSION) return version;
  }
  return null;
}
