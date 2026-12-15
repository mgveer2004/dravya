import { formatIstDateLabel } from "../../utils/ist-date";

/** One-tap times. Values are stored as 24-hour HH:MM. */
export const QUICK_TIMES = [
  { label: "09:30 AM", value: "09:30" },
  { label: "11:00 AM", value: "11:00" },
  { label: "02:00 PM", value: "14:00" },
  { label: "04:30 PM", value: "16:30" },
  { label: "06:00 PM", value: "18:00" },
] as const;

/** `09:30 AM` for a stored `HH:MM`. Untimed reminders read as Anytime. */
export function formatClockLabel(hhmm: string | null | undefined): string {
  if (!hhmm) return "Anytime";
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(hhmm);
  if (!match) return hhmm;
  const hours24 = Number(match[1]);
  const hours12 = hours24 % 12 === 0 ? 12 : hours24 % 12;
  return `${String(hours12).padStart(2, "0")}:${match[2]} ${hours24 < 12 ? "AM" : "PM"}`;
}

/** `Tue, 15 Dec 2026` for a planner date pill. */
export function formatReminderDatePill(istDate: string): string {
  const label = formatIstDateLabel(istDate);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(istDate) || label === istDate) return istDate;
  return `${label} ${istDate.slice(0, 4)}`;
}
