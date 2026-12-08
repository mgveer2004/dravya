import type { Tone } from "../components/home-ui";

export type NotificationCategory = { label: string; tone: Tone };

const CATEGORIES: Record<string, NotificationCategory> = {
  ENTITY_SUBMITTED: { label: "New Submission", tone: "info" },
  ENTITY_APPROVED: { label: "Approved", tone: "success" },
  ENTITY_ASM_APPROVED: { label: "Approved", tone: "success" },
  ENTITY_REJECTED: { label: "Rejected", tone: "danger" },
  ENTITY_PIN_REDROP_REQUESTED: { label: "Pin Re-drop", tone: "warning" },
  ENTITY_PIN_RESUBMITTED: { label: "Pin Re-drop", tone: "warning" },
  DOCTOR_MATCH_ASM_ALERT: { label: "Doctor Match", tone: "warning" },
  DOCTOR_MATCH_REVIEW: { label: "Doctor Match", tone: "warning" },
  MONTHLY_ENTITY_ADDITIONS: { label: "Monthly Summary", tone: "info" },
  AD_HOC_STOP_PENDING: { label: "Ad-hoc Stop", tone: "warning" },
};

/** Badge for a notification `type`; an unknown (future) type degrades to a neutral "Update" instead of crashing. */
export function notificationCategory(type: string): NotificationCategory {
  return CATEGORIES[type] ?? { label: "Update", tone: "neutral" };
}
