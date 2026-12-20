import type { EodRouteStatus } from "@dravya/shared";
import { addIstDays, formatIstDateLabel, formatIstTime } from "../../utils/ist-date";

/** Today plus the 59 IST days before it. */
export const EOD_WINDOW_DAYS = 60;

export type EodDay = { date: string; label: string };

export type EodWindow = {
  earliest: string;
  latest: string;
  /** Newest first: today, yesterday, then older days. */
  days: EodDay[];
};

export type EodMonthGroup = { title: string; days: EodDay[] };

export type EodTone = "success" | "info" | "warning" | "error" | "neutral";

export type RouteStatusDisplay = { label: string; tone: EodTone };

const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export function earliestEodDate(todayIst: string): string {
  return addIstDays(todayIst, -(EOD_WINDOW_DAYS - 1));
}

/** `Today · Fri, 18 Dec`, `Yesterday · Thu, 17 Dec`, otherwise `Wed, 16 Dec`. */
export function eodDayLabel(date: string, todayIst: string): string {
  const base = formatIstDateLabel(date);
  if (date === todayIst) return `Today · ${base}`;
  if (date === addIstDays(todayIst, -1)) return `Yesterday · ${base}`;
  return base;
}

export function buildSixtyDayWindow(todayIst: string): EodWindow {
  const days = Array.from({ length: EOD_WINDOW_DAYS }, (_, offset) => {
    const date = addIstDays(todayIst, -offset);
    return { date, label: eodDayLabel(date, todayIst) };
  });
  return { earliest: earliestEodDate(todayIst), latest: todayIst, days };
}

/** Picker sections by calendar month, keeping the newest-first order. */
export function groupEodDaysByMonth(days: readonly EodDay[]): EodMonthGroup[] {
  const groups: EodMonthGroup[] = [];
  for (const day of days) {
    const title = `${MONTH_NAMES[Number(day.date.slice(5, 7)) - 1] ?? day.date.slice(5, 7)} ${day.date.slice(0, 4)}`;
    const last = groups[groups.length - 1];
    if (last && last.title === title) last.days.push(day);
    else groups.push({ title, days: [day] });
  }
  return groups;
}

/** Pins any date (including a malformed one) inside the window: never a future day, never older than 59 days back. */
export function clampEodDate(date: string, todayIst: string): string {
  if (!DATE_PATTERN.test(date) || date > todayIst) return todayIst;
  const earliest = earliestEodDate(todayIst);
  return date < earliest ? earliest : date;
}

export function shiftEodDate(date: string, deltaDays: number, todayIst: string): string {
  return clampEodDate(addIstDays(clampEodDate(date, todayIst), deltaDays), todayIst);
}

export function eodStepState(date: string, todayIst: string): { canGoOlder: boolean; canGoNewer: boolean } {
  const current = clampEodDate(date, todayIst);
  return { canGoOlder: current > earliestEodDate(todayIst), canGoNewer: current < todayIst };
}

/** `10:15 AM` in IST, or an em dash when the stamp is missing. */
export function formatEodTime(isoTimestamp: string | null): string {
  return isoTimestamp ? formatIstTime(isoTimestamp) : "—";
}

export function formatUnits(units: number): string {
  return `${units} ${units === 1 ? "unit" : "units"}`;
}

export function getRouteStatusDisplay(routeStatus: EodRouteStatus): RouteStatusDisplay {
  switch (routeStatus) {
    case "COMPLETED":
      return { label: "Completed", tone: "success" };
    case "IN_PROGRESS":
      return { label: "In Progress", tone: "info" };
    case "AUTO_CLOSED":
      return { label: "Auto-Closed · 11:30 PM", tone: "warning" };
    case "NOT_STARTED":
      return { label: "Not Started", tone: "neutral" };
    case "NO_ROUTE":
      return { label: "No Route", tone: "neutral" };
  }
}
