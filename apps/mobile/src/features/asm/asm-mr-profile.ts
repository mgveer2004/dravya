import {
  MAX_MR_TARGET_EDITS,
  shiftMonthYear,
  type MrProfileMonthly,
  type MrProfileTarget,
  type UpsertMrMonthlyTargetResponse,
  type UserStatus,
} from "@dravya/shared";
import { ApiError, NetworkError } from "../../api/errors";
import { getCurrentIstDateString } from "../../utils/ist-date";
import { mailtoHref, telHref } from "../directory/profile-view";
import { formatInr } from "../performance/format";

/**
 * Pure view-model for the ASM `MR Profile` screen (no React, unit-tested in Node). Every month helper takes the IST
 * date explicitly so nothing here reads the wall clock.
 */

export const MR_PROFILE_QUERY_KEY = "asm-mr-profile";

/** Mirrors the PUT /api/asm/targets `pobTarget` cap. */
export const MAX_POB_TARGET_INR = 9_999_999_999.99;

/** How far back the month switcher reaches (read-only history). */
export const PROFILE_HISTORY_MONTHS = 12;

export type ProfileMonthKind = "PAST" | "CURRENT" | "NEXT";

const SHORT_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isMrId(value: string): boolean {
  return UUID.test(value);
}

/* -------------------------------------------------------------------------- */
/* Month window                                                               */
/* -------------------------------------------------------------------------- */

/** `YYYY-MM` of an IST `YYYY-MM-DD` date. */
export function currentIstMonth(todayIst: string): string {
  return todayIst.slice(0, 7);
}

/** 12 read-only months back, the current month, and the next month (the last two are editable). */
export function monthWindowBounds(todayIst: string): { minMonth: string; currentMonth: string; maxMonth: string } {
  const currentMonth = currentIstMonth(todayIst);
  return {
    minMonth: shiftMonthYear(currentMonth, -PROFILE_HISTORY_MONTHS),
    currentMonth,
    maxMonth: shiftMonthYear(currentMonth, 1),
  };
}

/** Last calendar day of a `YYYY-MM` month as `YYYY-MM-DD` (28 / 29 / 30 / 31, leap years included). */
export function lastDayOfMonth(monthYear: string): string {
  const days = new Date(Date.UTC(Number(monthYear.slice(0, 4)), Number(monthYear.slice(5, 7)), 0)).getUTCDate();
  return `${monthYear}-${String(days).padStart(2, "0")}`;
}

/** The current month runs to today (MTD); any other month covers the whole calendar month. */
export function monthDateRange(monthYear: string, todayIst: string): { from: string; to: string } {
  return { from: `${monthYear}-01`, to: monthYear === currentIstMonth(todayIst) ? todayIst : lastDayOfMonth(monthYear) };
}

export function classifyProfileMonth(monthYear: string, todayIst: string): ProfileMonthKind {
  const current = currentIstMonth(todayIst);
  if (monthYear < current) return "PAST";
  return monthYear === current ? "CURRENT" : "NEXT";
}

/** `Dec 2026`. */
export function formatMonthLabel(monthYear: string): string {
  const name = SHORT_MONTHS[Number(monthYear.slice(5, 7)) - 1];
  return name ? `${name} ${monthYear.slice(0, 4)}` : monthYear;
}

const PERIOD_CHIP: Record<ProfileMonthKind, string> = { PAST: "Closed", CURRENT: "MTD", NEXT: "Upcoming" };

export type ProfileMonthNav = {
  monthYear: string;
  label: string;
  kind: ProfileMonthKind;
  chipLabel: string;
  canGoOlder: boolean;
  canGoNewer: boolean;
};

/** Switcher state for a month, clamped into the window so a stale selection never escapes it. */
export function profileMonthNav(selectedMonth: string, todayIst: string): ProfileMonthNav {
  const { minMonth, maxMonth } = monthWindowBounds(todayIst);
  const monthYear = selectedMonth < minMonth ? minMonth : selectedMonth > maxMonth ? maxMonth : selectedMonth;
  const kind = classifyProfileMonth(monthYear, todayIst);
  return {
    monthYear,
    label: formatMonthLabel(monthYear),
    kind,
    chipLabel: PERIOD_CHIP[kind],
    canGoOlder: monthYear > minMonth,
    canGoNewer: monthYear < maxMonth,
  };
}

/* -------------------------------------------------------------------------- */
/* Target governance                                                          */
/* -------------------------------------------------------------------------- */

export type TargetMode = "READ_ONLY_PAST" | "UNSET" | "EDITABLE" | "LOCKED";

export type TargetState = {
  mode: TargetMode;
  canEdit: boolean;
  /** `+ Set POB Target` or `Edit Target` when the target can be written. */
  ctaLabel: string | null;
  /** Quiet caption beside the CTA: `2 edits left`, `Up to 3 edits allowed once set`. */
  helperText: string | null;
  /** Calm read-only label: `Past month · Read-only`, `No target set`, `Target locked · 3/3 edits used`. */
  badgeLabel: string | null;
};

/** Month first: a past month is read-only whatever its edit budget, so it never reads as "3/3 edits used". */
export function describeTargetState(target: MrProfileTarget | null | undefined, monthKind: ProfileMonthKind): TargetState {
  if (monthKind === "PAST") {
    return { mode: "READ_ONLY_PAST", canEdit: false, ctaLabel: null, helperText: null, badgeLabel: target ? "Past month · Read-only" : "No target set" };
  }
  if (!target) {
    return { mode: "UNSET", canEdit: true, ctaLabel: "+ Set POB Target", helperText: `Up to ${MAX_MR_TARGET_EDITS} edits allowed once set`, badgeLabel: null };
  }
  if (target.edits_remaining > 0) {
    return {
      mode: "EDITABLE",
      canEdit: true,
      ctaLabel: "Edit Target",
      helperText: target.edits_remaining === 1 ? "1 edit left" : `${target.edits_remaining} edits left`,
      badgeLabel: null,
    };
  }
  return { mode: "LOCKED", canEdit: false, ctaLabel: null, helperText: null, badgeLabel: `Target locked · ${target.max_edits}/${target.max_edits} edits used` };
}

/** Whole-percent achievement and a 0..1 bar fill; no percent without a positive target (never a fake 0%). */
export function targetProgress(
  monthly: Pick<MrProfileMonthly, "pob_total_inr">,
  target: Pick<MrProfileTarget, "pob_target"> | null | undefined,
): { achievementPct: number | null; progressRatio: number } {
  if (!target || target.pob_target <= 0) return { achievementPct: null, progressRatio: 0 };
  const ratio = monthly.pob_total_inr / target.pob_target;
  return { achievementPct: Math.round(ratio * 100), progressRatio: Math.min(1, Math.max(0, ratio)) };
}

/* -------------------------------------------------------------------------- */
/* POB target input                                                           */
/* -------------------------------------------------------------------------- */

export type PobTargetParse = { ok: true; value: number } | { ok: false; error: string };

/** Accepts `75000`, `75,000`, `₹75,000.50`; rejects blanks, negatives, more than 2 decimals and anything over the cap. */
export function parsePobTargetInput(raw: string): PobTargetParse {
  const cleaned = raw.replace(/[₹,\s]/g, "");
  if (cleaned === "") return { ok: false, error: "Enter a POB target amount." };
  if (cleaned.startsWith("-")) return { ok: false, error: "The target can't be negative." };
  if (/^\d*\.\d{3,}$/.test(cleaned)) return { ok: false, error: "Use at most 2 decimal places." };
  if (!/^(\d+(\.\d{0,2})?|\.\d{1,2})$/.test(cleaned)) return { ok: false, error: "Enter a valid amount in rupees." };
  const value = Number(cleaned);
  if (!Number.isFinite(value)) return { ok: false, error: "Enter a valid amount in rupees." };
  if (value > MAX_POB_TARGET_INR) return { ok: false, error: `The target can't exceed ${formatInr(MAX_POB_TARGET_INR)}.` };
  return { ok: true, value };
}

/** Same rupee-and-paise amount, so saving it would be a free no-op on the server. */
export function isUnchangedPobTarget(nextValue: number, currentTarget: number | null | undefined): boolean {
  if (currentTarget === null || currentTarget === undefined) return false;
  return Math.round(nextValue * 100) === Math.round(currentTarget * 100);
}

/** Pre-fill for the edit field: plain digits (no grouping) so the decimal pad can edit it. */
export function pobTargetInputValue(target: number | null | undefined): string {
  if (target === null || target === undefined) return "";
  return Number.isInteger(target) ? String(target) : target.toFixed(2);
}

/**
 * The cached month's target right after a save, until the refetch lands: the PUT body has no edit budget, so it is
 * rebuilt from the saved `editCount` and the previous `max_edits`.
 */
export function applySavedTarget(
  previous: MrProfileTarget | null | undefined,
  saved: UpsertMrMonthlyTargetResponse["target"],
  savedAtIso: string,
): MrProfileTarget {
  const maxEdits = previous?.max_edits ?? MAX_MR_TARGET_EDITS;
  const editCount = Math.min(maxEdits, saved.editCount ?? previous?.edit_count ?? 0);
  return {
    month_year: saved.monthYear,
    pob_target: saved.pobTarget,
    doctor_call_target: saved.doctorCallTarget,
    chemist_call_target: saved.chemistCallTarget,
    edit_count: editCount,
    max_edits: maxEdits,
    edits_remaining: Math.max(0, maxEdits - editCount),
    set_by_name: saved.setByName,
    updated_at: savedAtIso,
  };
}

export function describeTargetSaveError(err: unknown): string {
  if (err instanceof NetworkError) {
    return err.timedOut ? "The connection timed out. Check your network and try again." : "No connection. Setting a target needs internet, so connect and try again.";
  }
  if (err instanceof ApiError) {
    if (err.code === "TARGET_EDIT_LIMIT_REACHED") return `All ${MAX_MR_TARGET_EDITS} edits for this month have been used.`;
    if (err.code === "TARGET_MONTH_NOT_EDITABLE") return "Only the current or next month can be edited.";
    if (err.status === 403) return "You can only set targets for MRs on your team.";
    if (err.status === 400) return "Enter a valid POB target.";
  }
  return "We couldn't save the target. Please try again.";
}

/* -------------------------------------------------------------------------- */
/* Profile formatting                                                         */
/* -------------------------------------------------------------------------- */

export type ProfileLoadError = { title: string; message: string; canRetry: boolean };

export function describeProfileLoadError(err: unknown): ProfileLoadError {
  if (err instanceof ApiError && err.status === 404) return { title: "MR not found", message: "This MR is no longer on your team.", canRetry: false };
  if (err instanceof ApiError && err.status === 403) return { title: "Not on your team", message: "You can only view MRs who report to you.", canRetry: false };
  if (err instanceof NetworkError) return { title: "You're offline", message: "The MR profile needs a connection. Reconnect and tap Retry.", canRetry: true };
  return { title: "Couldn't load this profile", message: "Something went wrong. Tap Retry.", canRetry: true };
}

/** `14 Aug 2026` (IST calendar day), or an em dash for an unparseable instant. */
export function formatJoinedDate(iso: string): string {
  const instant = new Date(iso);
  if (Number.isNaN(instant.getTime())) return "—";
  const day = getCurrentIstDateString(instant);
  const month = SHORT_MONTHS[Number(day.slice(5, 7)) - 1];
  return month ? `${Number(day.slice(8, 10))} ${month} ${day.slice(0, 4)}` : "—";
}

/** A dialable `tel:` URL (digits and one leading `+` only), or null for a blank or implausible number. */
export function formatTelUrl(phone: string | null | undefined): string | null {
  return phone?.trim() ? telHref(phone) : null;
}

/** A bare `mailto:` URL (no query string can ride along), or null for a blank or malformed address. */
export function formatMailtoUrl(email: string | null | undefined): string | null {
  return email?.trim() ? mailtoHref(email) : null;
}

const STATUS_LABEL: Record<UserStatus, string> = { ACTIVE: "ACTIVE", SUSPENDED: "SUSPENDED", EXITED: "EXITED" };

export function statusLabel(status: UserStatus): string {
  return STATUS_LABEL[status];
}

/** `12 Dr · 4 Ch`. */
export function formatVisitSplit(monthly: Pick<MrProfileMonthly, "doctors_met" | "chemists_met">): string {
  return `${monthly.doctors_met} Dr · ${monthly.chemists_met} Ch`;
}

/** `75% hit`, or `No plan` when nothing was planned (never 100% of nothing). */
export function formatPlannedHit(monthly: Pick<MrProfileMonthly, "planned_targets" | "planned_completed">): string {
  if (monthly.planned_targets <= 0) return "No plan";
  return `${Math.round((monthly.planned_completed / monthly.planned_targets) * 100)}% hit`;
}

export function formatOrders(count: number): string {
  return `${count} ${count === 1 ? "order" : "orders"}`;
}

export const EOD_FALLBACK_SUMMARY = "View daily timeline, POB & samples";

/**
 * `Today: 3 / 7 planned · ₹1,200 POB` from the cached ASM Home row, or the generic line when the row is missing or
 * from an earlier day. An unknown POB is left out rather than shown as ₹0.
 */
export function formatTodayEodSummary(row: { met: number; planned: number; pobTotalInr: number | null } | null): string {
  if (!row) return EOD_FALLBACK_SUMMARY;
  const visits = row.planned > 0 ? `${row.met} / ${row.planned} planned` : "No visits planned";
  return row.pobTotalInr === null ? `Today: ${visits}` : `Today: ${visits} · ${formatInr(row.pobTotalInr)} POB`;
}
