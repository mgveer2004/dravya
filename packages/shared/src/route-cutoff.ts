import { istDateOf } from "./routes.ts";

/**
 * Daily route auto-close. Asia/Kolkata has no daylight saving, so 23:30 IST is always 18:00 UTC.
 * `pg_cron` evaluates schedules in UTC (`ROUTE_AUTO_CLOSE_CRON_UTC`). The API startup sweep and the
 * phone use the same hour and minute so the cutoff cannot drift.
 */
export const ROUTE_AUTO_CLOSE_HOUR_IST = 23;
export const ROUTE_AUTO_CLOSE_MINUTE_IST = 30;
export const ROUTE_AUTO_CLOSE_LABEL_IST = "11:30 PM IST";
/** `pg_cron` expression. 23:30 IST = 18:00 UTC. */
export const ROUTE_AUTO_CLOSE_CRON_UTC = "0 18 * * *";
export const ROUTE_AUTO_CLOSE_UTC_LABEL = "18:00 UTC";

const IST_OFFSET_MS = 330 * 60_000;
const DAY_MS = 86_400_000;

/** 23:30 IST on `istDate` (`YYYY-MM-DD`), as a UTC epoch millisecond. */
export function routeAutoCloseMs(istDate: string): number {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(istDate);
  if (!match) throw new Error("route date must be YYYY-MM-DD");
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  return Date.UTC(year, month - 1, day, ROUTE_AUTO_CLOSE_HOUR_IST, ROUTE_AUTO_CLOSE_MINUTE_IST) - IST_OFFSET_MS;
}

/** True when `routeDate` is an earlier IST calendar day than `todayIst`. Both are `YYYY-MM-DD`. */
export function isPastIstRouteDate(routeDate: string, todayIst: string): boolean {
  return routeDate < todayIst;
}

/**
 * A started route on `planDate` is due to auto-close at `now`.
 * Earlier IST dates are always due. Today's route is due at and after 23:30 IST. A later date is not.
 */
export function shouldAutoCloseRoute(planDate: string, now: Date): boolean {
  const today = istDateOf(now);
  if (isPastIstRouteDate(planDate, today)) return true;
  if (planDate !== today) return false;
  return now.getTime() >= routeAutoCloseMs(today);
}

/**
 * The next 23:30 IST strictly after `now`. The cutoff instant itself schedules tomorrow,
 * because a sweep that runs at 23:30 has already closed today's routes.
 */
export function nextRouteAutoCloseAt(now: Date): Date {
  const todayClose = routeAutoCloseMs(istDateOf(now));
  if (now.getTime() < todayClose) return new Date(todayClose);
  return new Date(todayClose + DAY_MS);
}
