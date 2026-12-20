import type { FieldAlertType } from "@dravya/shared";
import type { SlimFieldAlert } from "../../api/read-models";
import type { Tone } from "../../components/home-ui";
import type { TeamRouteStatus } from "../../home/asm-home-state";

export const TEAM_STATUS: Record<TeamRouteStatus, { label: string; tone: Tone }> = {
  ON_ROUTE: { label: "Active", tone: "warning" },
  COMPLETED: { label: "Ended", tone: "success" },
  PLANNED: { label: "Not Started", tone: "info" },
  NO_ROUTE: { label: "No Route", tone: "danger" },
  OFF_DAY: { label: "Off Day", tone: "slate" },
  UNKNOWN: { label: "—", tone: "neutral" },
};

const ALERT_TITLE: Record<FieldAlertType, { label: string; tone: Tone }> = {
  RED_ALERT: { label: "Red Alert", tone: "danger" },
  YELLOW_ALERT: { label: "Yellow Alert", tone: "warning" },
  DLP_INCIDENT: { label: "Security", tone: "slate" },
};

export const alertBadge = (type: FieldAlertType) => ALERT_TITLE[type];

/** One honest sentence per field alert, built only from the alert row. */
export function alertSentence(alert: SlimFieldAlert): string {
  const target = alert.target_name ?? "a planned stop";
  const distance = alert.distance_meters !== null ? ` (${Math.round(alert.distance_meters)} m from the pin)` : "";
  if (alert.alert_type === "RED_ALERT") return `${alert.subject_name} left ${target} without submitting${distance}.`;
  if (alert.alert_type === "YELLOW_ALERT") return `${alert.subject_name} stayed near ${target} for 30+ minutes without finishing${distance}.`;
  return `${alert.subject_name}: screen security incident.`;
}

export const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
