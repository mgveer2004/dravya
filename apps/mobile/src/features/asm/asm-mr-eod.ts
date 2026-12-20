import type { CoachingNote, MrSummaryResponse } from "@dravya/shared";
import { ApiError } from "../../api/errors";
import { clampEodDate, formatEodTime } from "../eod/eod-helpers";
import { buildEodView, EOD_LOAD_FAILED, type EodProfilingAnswer, type EodView } from "../eod/screen-model";
import { initialsOf, type TeamRosterRow } from "./asm-team-roster";

/**
 * Pure view-model for the ASM `MR EOD Report` screen (no React, unit-tested in Node). The manager-only answers
 * (filled questionnaires, coaching notes) are mapped here so the MR's own EOD feature never references them.
 */

export const ASM_MR_EOD_QUERY_KEY = "asm-mr-eod";

export const asmMrEodQueryKey = (mrId: string, date: string) => [ASM_MR_EOD_QUERY_KEY, mrId, date] as const;

export const MR_NOT_ON_TEAM_MESSAGE = "This MR is not on your team, so their EOD report is not available.";

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function isCalendarDate(value: string): boolean {
  if (!DATE_PATTERN.test(value)) return false;
  const ms = Date.parse(`${value}T00:00:00Z`);
  return !Number.isNaN(ms) && new Date(ms).toISOString().slice(0, 10) === value;
}

/** A real `YYYY-MM-DD` inside the 60-day EOD window (a future day becomes today); anything else falls back to today. */
export function resolveInitialEodDate(paramDate: string | null | undefined, todayIst: string): string {
  const value = paramDate?.trim() ?? "";
  return isCalendarDate(value) ? clampEodDate(value, todayIst) : todayIst;
}

export type ActiveMrMeta = {
  fullName: string;
  initials: string;
  /** `BLR-JAY-01`, `BLR-JAY-01 +2`, `Unassigned`, or null while the roster has no row for this MR. */
  areaCodeLabel: string | null;
  employeeCode: string | null;
};

/** The cached roster row paints at once (even while the EOD loads); the report's own `mr` fills in when it is missing. */
export function resolveActiveMrMeta(
  activeMrId: string,
  rosterRows: readonly TeamRosterRow[],
  summary: Pick<MrSummaryResponse, "mr"> | null,
): ActiveMrMeta {
  const row = rosterRows.find((candidate) => candidate.mrId === activeMrId);
  const reported = summary?.mr?.id === activeMrId ? summary.mr : null;
  const fullName = row?.fullName || reported?.full_name.trim() || "MR";
  return {
    fullName,
    initials: initialsOf(fullName),
    areaCodeLabel: row?.areaCodeLabel ?? null,
    employeeCode: row?.employeeCode ?? reported?.employee_code ?? null,
  };
}

export type EodCoachingNoteCard = {
  id: string;
  doctorName: string;
  /** `Visit 3 · 10:15 AM`. */
  meta: string;
  message: string;
};

/** Soft-nudge coaching notes, oldest first as served; empty when the server sent none. */
export function formatCoachingNotes(notes: readonly CoachingNote[] | null | undefined): EodCoachingNoteCard[] {
  return (notes ?? []).map((note) => ({
    id: `${note.visit_id}:${note.code}`,
    doctorName: note.doctor_name?.trim() || "Doctor (no longer visible)",
    meta: `Visit ${note.visit_stage} · ${formatEodTime(note.occurred_at)}`,
    message: note.message.trim(),
  }));
}

export type AsmEodView = { view: EodView; coachingNotes: EodCoachingNoteCard[] };

/** The manager's 3rd-person EOD view, with each doctor card's filled questionnaire (empty for Visit 10+ / Did Not Meet). */
export function buildAsmEodView(response: MrSummaryResponse, todayIst: string, mrName?: string): AsmEodView {
  const view = buildEodView(response, todayIst, { viewer: { kind: "MANAGER", mrName } });
  const coachingNotes = formatCoachingNotes(response.coaching_notes);
  if (view.kind !== "report") return { view, coachingNotes };
  const answersByVisit = new Map<string, EodProfilingAnswer[]>(
    (response.eod_detail?.doctor_visits ?? []).map((visit) => [
      visit.visit_id,
      (visit.profiling_summary ?? []).map((item) => ({ questionCode: item.question_code, question: item.question, answer: item.answer })),
    ]),
  );
  return {
    view: { ...view, doctorVisits: view.doctorVisits.map((card) => ({ ...card, profiling: answersByVisit.get(card.id) ?? [] })) },
    coachingNotes,
  };
}

/** 403 / 404 (not on the team) are final; network and 5xx failures can be retried. */
export function describeAsmEodError(err: unknown): { message: string; canRetry: boolean } {
  if (err instanceof ApiError && (err.status === 403 || err.status === 404)) return { message: MR_NOT_ON_TEAM_MESSAGE, canRetry: false };
  return { message: EOD_LOAD_FAILED, canRetry: true };
}

/** React Query `retry`: never repeat a 4xx, at most two retries otherwise. */
export function retryAsmEod(failures: number, err: unknown): boolean {
  return !(err instanceof ApiError && err.status < 500) && failures < 2;
}
