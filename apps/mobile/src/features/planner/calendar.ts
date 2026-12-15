import { addIstDays } from "../../utils/ist-date";

export type CalendarMode = "week" | "month";

export const WEEKDAY_HEADERS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;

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

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

export type CalendarCell = {
  date: string;
  day: number;
  weekdayShort: (typeof WEEKDAY_HEADERS)[number];
  inMonth: boolean;
  selected: boolean;
  isToday: boolean;
  /** `date < today` in IST. Today itself stays bright. */
  isPast: boolean;
  hasReminder: boolean;
};

export type CalendarModel = {
  mode: CalendarMode;
  label: string;
  weekdayHeaders: readonly string[];
  cells: CalendarCell[];
};

export function monthYearLabel(istDate: string): string {
  const month = Number(istDate.slice(5, 7));
  const year = istDate.slice(0, 4);
  const name = MONTH_NAMES[month - 1];
  return name ? `${name} ${year}` : istDate;
}

/** Monday of the week that contains `istDate`. Weeks are Monday–Sunday. */
export function mondayOf(istDate: string): string {
  const match = DATE_PATTERN.exec(istDate);
  if (!match) return istDate;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  if (Number.isNaN(date.getTime())) return istDate;
  return addIstDays(istDate, -((date.getUTCDay() + 6) % 7));
}

/** Moves by calendar months and clamps the day (31 Jan + 1 month is 28 Feb, or 29 in a leap year). */
export function addCalendarMonths(istDate: string, months: number): string {
  const match = DATE_PATTERN.exec(istDate);
  if (!match) return istDate;
  const year = Number(match[1]);
  const monthIndex = Number(match[2]) - 1;
  const day = Number(match[3]);
  const target = new Date(Date.UTC(year, monthIndex + months, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  const shifted = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth(), Math.min(day, last)));
  return Number.isNaN(shifted.getTime()) ? istDate : shifted.toISOString().slice(0, 10);
}

export function stepCalendar(mode: CalendarMode, selectedDate: string, direction: -1 | 1): string {
  return mode === "week" ? addIstDays(selectedDate, direction * 7) : addCalendarMonths(selectedDate, direction);
}

function datesFrom(start: string, count: number): string[] {
  const dates: string[] = [];
  let cursor = start;
  for (let index = 0; index < count; index += 1) {
    dates.push(cursor);
    cursor = addIstDays(cursor, 1);
  }
  return dates;
}

/** Visible dates for the strip or grid. A month grid is at most 42 days, under the 62-day API cap. */
export function visibleDates(mode: CalendarMode, selectedDate: string): string[] {
  if (mode === "week") return datesFrom(mondayOf(selectedDate), 7);
  const first = `${selectedDate.slice(0, 7)}-01`;
  const start = mondayOf(first);
  const last = addIstDays(addCalendarMonths(first, 1), -1);
  const dates: string[] = [];
  let cursor = start;
  while (dates.length < 42) {
    dates.push(cursor);
    if (cursor >= last && dates.length % 7 === 0) break;
    cursor = addIstDays(cursor, 1);
  }
  return dates;
}

export function visibleDateRange(mode: CalendarMode, selectedDate: string): { from: string; to: string } {
  const dates = visibleDates(mode, selectedDate);
  return { from: dates[0] ?? selectedDate, to: dates[dates.length - 1] ?? selectedDate };
}

export function buildCalendar(input: {
  mode: CalendarMode;
  selectedDate: string;
  today: string;
  reminderDates: readonly string[];
}): CalendarModel {
  const reminders = new Set(input.reminderDates);
  const monthKey = input.selectedDate.slice(0, 7);
  const cells = visibleDates(input.mode, input.selectedDate).map((date, index) => ({
    date,
    day: Number(date.slice(8, 10)),
    weekdayShort: WEEKDAY_HEADERS[index % 7] ?? "Mon",
    inMonth: date.slice(0, 7) === monthKey,
    selected: date === input.selectedDate,
    isToday: date === input.today,
    isPast: date < input.today,
    hasReminder: reminders.has(date),
  }));
  return {
    mode: input.mode,
    label: monthYearLabel(input.selectedDate),
    weekdayHeaders: WEEKDAY_HEADERS,
    cells,
  };
}

/** True once the visible week, or the selected month itself, no longer contains today. */
export function showsTodayJump(calendar: CalendarModel): boolean {
  if (calendar.mode === "week") return calendar.cells.every((cell) => !cell.isToday);
  return calendar.cells.every((cell) => !(cell.isToday && cell.inMonth));
}
