import type { SlimPlannerEvent } from "../../api/read-models";
import { formatIstDateLabel, formatIstTime, getCurrentIstDateString } from "../../utils/ist-date";

/** `Today · 9:30 AM`, `Mon, 21 Dec · All day`, from the entry's own start instant (IST). */
export function plannerWhen(event: SlimPlannerEvent, now: Date = new Date()): string {
  const start = new Date(event.starts_at);
  if (Number.isNaN(start.getTime())) return "—";
  const day = getCurrentIstDateString(start);
  const dayLabel = day === getCurrentIstDateString(now) ? "Today" : formatIstDateLabel(day);
  return `${dayLabel} · ${event.is_all_day ? "All day" : formatIstTime(event.starts_at)}`;
}
