const UNSENT_TAIL = "Dravya will try to send them first; anything still unsent will be permanently deleted from this phone.";

const gpsPoints = (n: number) => `${n} GPS point${n === 1 ? "" : "s"}`;

/**
 * Exact sign-out warning. Business records (visits, route events, new entries) are named first; background GPS points
 * are mentioned separately so a route's breadcrumbs never read as unsynced visits. A clean phone gets the shorter line.
 */
export function signOutConfirmCopy(pendingOutboxCount: number, pendingGpsCount = 0): { title: string; message: string; confirmLabel: string } {
  const gps = Math.max(0, Math.min(pendingGpsCount, pendingOutboxCount));
  const work = pendingOutboxCount - gps;
  let message = "All Dravya data on this phone will be removed.";
  if (work > 0) {
    const also = gps > 0 ? ` ${gpsPoints(gps)} ${gps === 1 ? "is" : "are"} also waiting.` : "";
    message = `${work} record${work === 1 ? " has" : "s have"} not synced yet.${also} ${UNSENT_TAIL}`;
  } else if (gps > 0) {
    message = `${gpsPoints(gps)} ${gps === 1 ? "has" : "have"} not synced yet. ${UNSENT_TAIL}`;
  }
  return { title: "Sign out of Dravya?", confirmLabel: "Sign Out", message };
}
