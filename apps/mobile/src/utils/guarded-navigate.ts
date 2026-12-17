import { navigationGate, type PressGate } from "./press-gate";

/**
 * Wraps a router call so a burst of presses (a double tap, or a second touch event the device delivers while the card is
 * still animating) reaches the router once. Callers pass `router.navigate`, not `router.push`: NAVIGATE to the screen
 * already on top is a no-op, while PUSH always appends another copy.
 */
export function guardedNavigator<H>(navigate: (href: H) => void, gate: PressGate = navigationGate): (href: H) => boolean {
  return (href) => gate.run(() => navigate(href));
}
