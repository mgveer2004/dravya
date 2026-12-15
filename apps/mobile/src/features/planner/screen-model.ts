import { PAST_DATE_MESSAGE, isPastIstDate } from "../../storage/planner-events";

export const NO_REMINDERS_MESSAGE = "No reminders for this date";

export type PlannerDayAccess = { canWrite: true; lockLabel: null } | { canWrite: false; lockLabel: string };

/** Delete confirmation. The body is the reminder title, trimmed so it reads as one clean line. */
export function deleteReminderConfirm(title: string): { title: string; message: string; confirmLabel: string } {
  return {
    title: "Delete reminder",
    message: title.trim() || "This reminder",
    confirmLabel: "Delete",
  };
}

/** Past IST days stay visible. Creating and editing are locked once the day has passed. */
export function plannerDayAccess(selectedDate: string, todayIst: string): PlannerDayAccess {
  if (isPastIstDate(selectedDate, todayIst)) return { canWrite: false, lockLabel: PAST_DATE_MESSAGE };
  return { canWrite: true, lockLabel: null };
}
