/**
 * Pure, deterministic Asia/Kolkata date helpers. IST is a fixed UTC+05:30 with no daylight saving, so a constant
 * offset is exact and these never depend on the handset's time zone or on Intl support.
 */

const IST_OFFSET_MS = 330 * 60_000;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

/** An instant shifted so its UTC fields read as IST wall-clock fields. */
const istWallClock = (instant: Date): Date => new Date(instant.getTime() + IST_OFFSET_MS);

const parseInstant = (value: string): Date | null => {
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
};

/** `YYYY-MM-DD` in Asia/Kolkata for an instant (default: now). */
export function getCurrentIstDateString(now: Date = new Date()): string {
  return istWallClock(now).toISOString().slice(0, 10);
}

/** `YYYY-MM-DD` shifted by `days` (negative allowed). Pure calendar arithmetic; returns the input when malformed. */
export function addIstDays(istDate: string, days: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(istDate);
  if (!match) return istDate;
  const [, year, month, day] = match;
  const shifted = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day) + days));
  return Number.isNaN(shifted.getTime()) ? istDate : shifted.toISOString().slice(0, 10);
}

/** First day of the IST month containing `now`, as `YYYY-MM-01`. */
export function getIstMonthStartString(now: Date = new Date()): string {
  return `${getCurrentIstDateString(now).slice(0, 7)}-01`;
}

/** `09:05` 24-hour IST for an epoch millisecond instant. `--:--` when the instant is missing. */
export function formatIstHourMinute(epochMs: number | null): string {
  if (epochMs === null || !Number.isFinite(epochMs)) return "--:--";
  const wall = istWallClock(new Date(epochMs));
  return `${String(wall.getUTCHours()).padStart(2, "0")}:${String(wall.getUTCMinutes()).padStart(2, "0")}`;
}

/** `8:14 AM` for an ISO instant, in IST. Returns an em dash for an unparseable value. */
export function formatIstTime(isoString: string): string {
  const instant = parseInstant(isoString);
  if (!instant) return "—";
  const wall = istWallClock(instant);
  const hours24 = wall.getUTCHours();
  const minutes = wall.getUTCMinutes();
  const hours12 = hours24 % 12 === 0 ? 12 : hours24 % 12;
  return `${hours12}:${String(minutes).padStart(2, "0")} ${hours24 < 12 ? "AM" : "PM"}`;
}

/** `Mon, 7 Dec` for a `YYYY-MM-DD` IST date. */
export function formatIstDateLabel(istDate: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(istDate);
  if (!match) return istDate;
  const [, year, month, day] = match;
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  if (Number.isNaN(date.getTime())) return istDate;
  return `${WEEKDAYS[date.getUTCDay()]}, ${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]}`;
}

/** `7 Dec, 8:14 AM` for an ISO instant, in IST. */
export function formatIstDateTime(isoString: string): string {
  const instant = parseInstant(isoString);
  if (!instant) return "—";
  const wall = istWallClock(instant);
  return `${wall.getUTCDate()} ${MONTHS[wall.getUTCMonth()]}, ${formatIstTime(isoString)}`;
}

export type Greeting = "Good morning" | "Good afternoon" | "Good evening";

/** Time-of-day greeting by the IST hour: before 12 morning, before 17 afternoon, otherwise evening. */
export function getIstGreeting(now: Date = new Date()): Greeting {
  const hour = istWallClock(now).getUTCHours();
  if (hour < 12) return "Good morning";
  if (hour < 17) return "Good afternoon";
  return "Good evening";
}
