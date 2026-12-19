import { useRouter } from "expo-router";
import { useMemo } from "react";
import { navigationGate } from "../../utils/press-gate";
import { guardedDetailOpener } from "./detail-route";
import type { RecapTarget } from "./screen-model";

/**
 * Pushes a doctor / chemist's full-screen Activity Log. Always a stack push (a Linked Chemist opens above its Doctor, so
 * Back returns to the Doctor), behind the app-wide navigation gate so a double tap opens exactly one page.
 */
export function useOpenActivityLog(): (target: RecapTarget) => void {
  const router = useRouter();
  return useMemo(() => {
    const open = guardedDetailOpener((href) => router.push(href), navigationGate);
    return (target: RecapTarget) => {
      open(target);
    };
  }, [router]);
}
