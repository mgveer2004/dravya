/**
 * Met rate = visits where the doctor / chemist was met divided by all closed visits (met + did not meet), as a whole
 * percent. Diverted / auto-closed stops are not visits that happened, so they stay out of the denominator.
 * Returns null when there is nothing to divide (rendered as an em dash, never as 0%).
 */
export function computeMetRate(met: number, didNotMeet: number): number | null {
  const total = met + didNotMeet;
  return total <= 0 ? null : Math.round((met / total) * 100);
}

export const formatRate = (rate: number | null): string => (rate === null ? "—" : `${rate}%`);

/** `12 / 20`, or an em dash pair when the value is unknown. */
export const formatRatio = (done: number | null, total: number | null): string =>
  done === null || total === null ? "— / —" : `${done} / ${total}`;
