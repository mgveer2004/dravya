import type { Actor, Sessions } from "../db/session.ts";
import { logger } from "../logger.ts";
import { recomputeDoctorProfile, recomputeMrReliability, type ScoringRunner } from "./scoring-engine.ts";

/** Each unit of scoring work is its own app_admin transaction, re-verifying the actor who triggered it. */
export const scoringRunnerFor =
  (sessions: Sessions, actor: Actor): ScoringRunner =>
  (fn) =>
    sessions.withActorAdminSession(actor, fn);

/** AQ-1 marks earlier sibling logs as clones too; those doctors lose evidence and are rescored. */
const CLONE_SIBLING_LOOKBACK_DAYS = 2;
/** A chemist check reaches back this far into doctor claims (CV-2 quarantine and RCPA corroboration). */
const CHEMIST_REACH_DAYS = 31;

type Affected = { mrIds: string[]; doctorIds: string[] };

/** One id, once, in a stable order. A batch may name the same MR or doctor from several events. */
function uniqueIds(ids: readonly string[]): string[] {
  return [...new Set(ids.filter((id) => id.length > 0))].sort();
}

async function affectedBy(run: ScoringRunner, clientEventIds: readonly string[]): Promise<Affected> {
  return run(async (db) => {
    const { rows } = await db.query<{ kind: "MR" | "DOCTOR"; id: string }>(
      `WITH doc AS (
         SELECT doctor_id, mr_id FROM public.doctor_visit_logs WHERE client_event_id = ANY($1::text[])
       ), aud AS (
         SELECT id, mr_id, pob_attributed_doctor_ids FROM public.chemist_visit_audits WHERE client_event_id = ANY($1::text[])
       ), rcpa AS (
         SELECT r.doctor_id FROM public.chemist_doctor_rcpa AS r JOIN aud ON aud.id = r.chemist_audit_id
       ), cv2 AS (
         SELECT x.doctor_id, x.mr_id
         FROM public.doctor_visit_answers AS x
         WHERE x.conflict_codes ? 'CV_2_CHEMIST_CONTRADICTION'
           AND x.doctor_id IN (SELECT doctor_id FROM rcpa UNION SELECT doctor_id FROM doc)
       )
       SELECT 'MR' AS kind, mr_id AS id FROM doc
       UNION SELECT 'MR', mr_id FROM aud
       UNION SELECT 'MR', mr_id FROM cv2
       UNION SELECT 'MR', x.mr_id FROM public.doctor_visit_answers AS x
             WHERE x.doctor_id IN (SELECT doctor_id FROM rcpa) AND x.created_at >= now() - make_interval(days => $3::int)
       UNION SELECT 'DOCTOR', doctor_id FROM doc
       UNION SELECT 'DOCTOR', doctor_id FROM rcpa
       UNION SELECT 'DOCTOR', doctor_id FROM cv2
       UNION SELECT 'DOCTOR', d.value::uuid FROM aud CROSS JOIN LATERAL jsonb_array_elements_text(aud.pob_attributed_doctor_ids) AS d(value)
       UNION SELECT 'DOCTOR', l.doctor_id FROM public.doctor_visit_logs AS l
             WHERE l.mr_id IN (SELECT mr_id FROM doc) AND l.quarantine_reasons ? 'AQ_1_CLONED_ANSWERS'
               AND l.created_at >= now() - make_interval(days => $2::int)`,
      [clientEventIds, CLONE_SIBLING_LOOKBACK_DAYS, CHEMIST_REACH_DAYS],
    );
    return {
      mrIds: uniqueIds(rows.filter((r) => r.kind === "MR").map((r) => r.id)),
      doctorIds: uniqueIds(rows.filter((r) => r.kind === "DOCTOR").map((r) => r.id)),
    };
  });
}

/** MRs first (doctor weights read R), each id once, each unit isolated so one failure never blocks the rest. */
export async function rescore(run: ScoringRunner, affected: Affected): Promise<{ failures: number }> {
  let failures = 0;
  for (const mrId of uniqueIds(affected.mrIds)) {
    try {
      await run((db) => recomputeMrReliability(db, mrId));
    } catch (err) {
      failures += 1;
      logger.warn({ err, mr_id: mrId }, "MR reliability recompute failed");
    }
  }
  for (const doctorId of uniqueIds(affected.doctorIds)) {
    try {
      await run((db) => recomputeDoctorProfile(db, doctorId));
    } catch (err) {
      failures += 1;
      logger.warn({ err, doctor_id: doctorId }, "doctor profile recompute failed");
    }
  }
  return { failures };
}

/**
 * After a sync batch commits: one reliability pass per distinct MR, then one profile pass per distinct doctor.
 * Doctors named on `chemist_doctor_rcpa` or stamped `CV_2_CHEMIST_CONTRADICTION` by that batch are included, so a
 * chemist check updates the linked doctor's snapshot in the same post-commit rescore. Never throws; the next
 * recompute repairs anything missed.
 */
export async function rescoreAfterSync(sessions: Sessions, actor: Actor, clientEventIds: readonly string[]): Promise<void> {
  const eventIds = uniqueIds(clientEventIds);
  if (eventIds.length === 0) return;
  const run = scoringRunnerFor(sessions, actor);
  try {
    await rescore(run, await affectedBy(run, eventIds));
  } catch (err) {
    logger.warn({ err, items: eventIds.length }, "post-sync rescoring failed");
  }
}
