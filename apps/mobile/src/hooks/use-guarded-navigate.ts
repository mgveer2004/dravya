import { useRouter, type Href } from "expo-router";
import { useMemo } from "react";
import { guardedNavigator } from "../utils/guarded-navigate";
import { navigationGate } from "../utils/press-gate";
import { useSinglePress } from "./use-single-press";

/** Opens a full-page screen exactly once per tap, sharing the app-wide navigation gate. */
export function useGuardedNavigate(): (href: Href) => void {
  const router = useRouter();
  return useMemo(() => {
    const open = guardedNavigator((href: Href) => router.navigate(href));
    return (href: Href) => {
      open(href);
    };
  }, [router]);
}

/** Back arrow / `Go Back` button: a double tap pops one screen, never two (which would leave Home). */
export function useGuardedBack(fallback: Href): () => void {
  const router = useRouter();
  return useSinglePress(() => (router.canGoBack() ? router.back() : router.replace(fallback)), navigationGate);
}
