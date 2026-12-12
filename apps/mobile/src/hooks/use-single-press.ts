import { useCallback, useEffect, useRef, useState } from "react";
import { createPressGate, type PressGate } from "../utils/press-gate";

/**
 * Wraps a press handler so rapid repeat taps run it once (500 ms cooldown, and never while its promise is pending).
 * Pass `navigationGate` to share one lock across every screen push. The returned callback is stable.
 */
export function useSinglePress<A extends unknown[]>(handler: (...args: A) => unknown, gate?: PressGate): (...args: A) => void {
  const [ownGate] = useState(() => createPressGate());
  const latest = useRef(handler);
  useEffect(() => {
    latest.current = handler;
  });
  const active = gate ?? ownGate;
  return useCallback(
    (...args: A) => {
      active.run(() => latest.current(...args));
    },
    [active],
  );
}
