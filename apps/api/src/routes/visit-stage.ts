import { PROFILING_VISIT_STAGE_MAX } from "@dravya/shared";
import type { DbClient } from "../db/types.ts";

/**
 * A disputed Visit 9 never advances doctors.completed_visit_stage (the 0018 trigger skips it), so the doctor stays due
 * Visit 9. After this many clean, met, disputed Visit 9 logs the MR moves on to Visit 10 while the database keeps the
 * truthful stage 8.
 */
export const VISIT9_DISPUTE_CAP = 2;

const STAGE_BEFORE_VISIT_9 = PROFILING_VISIT_STAGE_MAX - 1;

/**
 * The stage a doctor has effectively completed: completed_visit_stage, or 9 once Visit 9 has been disputed
 * VISIT9_DISPUTE_CAP times. Read through the caller's RLS session, like GET /api/morning-bundle.
 */
export async function effectiveCompletedStage(client: DbClient, doctorId: string, completedStage: number): Promise<number> {
  if (completedStage !== STAGE_BEFORE_VISIT_9) return completedStage;
  const { rows } = await client.query<{ n: number }>(
    `SELECT count(*)::int AS n
     FROM public.doctor_visit_logs AS l
     WHERE l.doctor_id = $1 AND l.outcome = 'MET' AND l.visit_stage = 9 AND l.visit9_agrees_profile = false AND NOT l.is_quarantined`,
    [doctorId],
  );
  return (rows[0]?.n ?? 0) >= VISIT9_DISPUTE_CAP ? PROFILING_VISIT_STAGE_MAX : completedStage;
}

/** A met form may repeat any stage already completed or take the next one; anything beyond skips a stage. */
export function isStageInSequence(visitStage: number, effectiveStage: number): boolean {
  return visitStage <= effectiveStage + 1;
}
