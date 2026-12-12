export type AnchorRect = { x: number; y: number; width: number; height: number };

export type MenuPosition = { top: number; left: number; width: number };

/** Gap between the trigger and the menu, and the minimum distance kept from the screen edges. */
export const MENU_GAP = 6;
export const MENU_EDGE_MARGIN = 12;

/**
 * Places a menu directly below its trigger, lined up with the trigger's left or right edge, then clamps it horizontally so
 * it always stays fully on screen. The width never exceeds the screen minus both edge margins.
 */
export function computeMenuPosition(anchor: AnchorRect, menuWidth: number, screenWidth: number, align: "left" | "right"): MenuPosition {
  const width = Math.min(menuWidth, Math.max(screenWidth - MENU_EDGE_MARGIN * 2, 0));
  const desired = align === "left" ? anchor.x : anchor.x + anchor.width - width;
  const left = Math.min(Math.max(desired, MENU_EDGE_MARGIN), Math.max(screenWidth - width - MENU_EDGE_MARGIN, MENU_EDGE_MARGIN));
  return { top: anchor.y + anchor.height + MENU_GAP, left, width };
}
