/**
 * Anti-double-tap gate: after an accepted press, every further press is dropped for `cooldownMs` AND for as long as the
 * accepted action's promise is still pending (a submit or a route push that outlives the cooldown). Pure and
 * synchronous, so two taps delivered in the same frame (before React re-renders a disabled state) still run once.
 */

export const SINGLE_PRESS_COOLDOWN_MS = 500;

export type PressGate = {
  /** Runs `action` and returns true when the gate is open; drops it and returns false otherwise. */
  run: (action: () => unknown) => boolean;
  isLocked: () => boolean;
};

type GateOptions = { cooldownMs?: number; now?: () => number };

const isThenable = (value: unknown): value is PromiseLike<unknown> =>
  typeof value === "object" && value !== null && typeof (value as { then?: unknown }).then === "function";

export function createPressGate({ cooldownMs = SINGLE_PRESS_COOLDOWN_MS, now = Date.now }: GateOptions = {}): PressGate {
  let acceptedAt = Number.NEGATIVE_INFINITY;
  let inFlight = false;

  const isLocked = () => inFlight || now() - acceptedAt < cooldownMs;

  return {
    isLocked,
    run(action) {
      if (isLocked()) return false;
      acceptedAt = now();
      const result = action();
      if (isThenable(result)) {
        inFlight = true;
        const release = () => {
          inFlight = false;
          acceptedAt = now();
        };
        result.then(release, release);
      }
      return true;
    },
  };
}

/**
 * One gate for every screen push (Directory cards, profile link rows, map popovers, `+ Add` items): a double tap, or two
 * different cards tapped in the same instant, can never stack two screens on the router.
 */
export const navigationGate: PressGate = createPressGate();
