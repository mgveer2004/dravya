import { useRouter } from "expo-router";
import { useMemo } from "react";
import { navigationGate } from "../../utils/press-gate";
import { guardedProfileOpener, type ProfileTarget } from "./profile-route";

export type { ProfileTarget } from "./profile-route";

/**
 * Opens a Doctor / Chemist as a dedicated full-page screen. Shares the app-wide navigation gate, so a double tap on a
 * card, link row or map popover pushes exactly one profile.
 */
export function useOpenProfile(): (target: ProfileTarget) => void {
  const router = useRouter();
  return useMemo(() => {
    const open = guardedProfileOpener((href) => router.push(href), navigationGate);
    return (target: ProfileTarget) => {
      open(target);
    };
  }, [router]);
}
