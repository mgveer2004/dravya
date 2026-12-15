import {
  DOCTOR_PROFILE_GUIDES,
  DOCTOR_PROFILES,
  DoctorProfileParamsSchema,
  JointVisitVerifyParamsSchema,
  JointVisitVerifyRequestSchema,
  MR_RELIABILITY_PRIOR,
  MR_RELIABILITY_WINDOW_DAYS,
  MrReliabilityParamsSchema,
  PROFILE_ENTER_LEAD,
  PROFILE_ENTER_SCORE,
  PROFILE_KEEP_SCORE,
  PROFILE_OVERTAKE_LEAD,
  PROFILE_SECONDARY_SCORE,
  RecomputeScoresRequestSchema,
  type AsmVerifiedStatus,
  type DoctorProfile,
  type DoctorProfileResponse,
  type DoctorTier,
  type DravyaRelationshipStage,
  type JointVisitDisputeReason,
  type JointVisitVerifyRequest,
  type JointVisitVerifyResponse,
  type MrReliabilityResponse,
  type ProfileConfidence,
  type ProfileHysteresisState,
  type RecomputeScoresResponse,
  type Role,
} from "@dravya/shared";
import type { RequestHandler } from "express";
import { DEFAULT_JOINT_VISIT_CONFIG, type JointVisitConfig } from "../config/joint-visit.ts";
import type { Sessions } from "../db/session.ts";
import type { DbClient } from "../db/types.ts";
import { HttpError, parseInput } from "../http/errors.ts";
import { ALL_ROLES, type RouteSpec } from "../http/routes.ts";
import { authOf } from "../middleware/require-auth.ts";
import { perUserRateLimiter, type Limit } from "../middleware/rate-limit.ts";
import { recomputeAllScores, recomputeDoctorProfile, recomputeMrReliability } from "../services/scoring-engine.ts";
import { scoringRunnerFor } from "../services/scoring-hooks.ts";
import { haversineMeters } from "./field-common.ts";

/** A full rebuild touches every MR and doctor: CEO only, rare, one at a time. */
export const RECOMPUTE_SCORES_LIMIT: Limit = { limit: 3, windowMs: 15 * 60_000 };

/** `jointVisit` defaults to DEFAULT_JOINT_VISIT_CONFIG (250 m, 30 min). */
export type ScoringRouteDeps = { sessions: Sessions; recomputeLimit?: Limit; jointVisit?: JointVisitConfig };

const ASM_ONLY: readonly Role[] = ["ASM"];
const MR_ONLY: readonly Role[] = ["MR"];
const CEO_ONLY: readonly Role[] = ["CEO"];
const RELIABILITY_READERS: readonly Role[] = ["ASM", "RBM", "SENIOR_MANAGER", "CEO"];
/** Joint Visit outcomes are visible to the owning ASM, subtree RBM and subtree Senior Manager only. */
const JOINT_VISIT_SILO: readonly Role[] = ["ASM", "RBM", "SENIOR_MANAGER"];
const RECENT_ANSWER_DAYS = 90;

const isoOf = (value: Date | string | null): string | null => (value === null ? null : new Date(value).toISOString());

/* -------------------------------------------------------------------------- */
/* Doctor profile                                                             */
/* -------------------------------------------------------------------------- */

type ProfileRow = {
  primary_profile: DoctorProfile | null;
  secondary_profile: DoctorProfile | null;
  confidence: ProfileConfidence | null;
  hysteresis_state: ProfileHysteresisState | null;
  profile_scores_json: Record<string, unknown> | null;
  tier: DoctorTier | null;
  dravya_stage: DravyaRelationshipStage | null;
  effective_answer_count: number | null;
  distinct_stage_count: number | null;
  total_effective_weight: string | null;
  computed_at: Date | string | null;
  recent_answers: number;
};

const guideOf = (profile: DoctorProfile | null) =>
  profile === null ? null : { profile, ...DOCTOR_PROFILE_GUIDES[profile], visit10Playbook: [...DOCTOR_PROFILE_GUIDES[profile].visit10Playbook] };

function profileResponse(doctorId: string, row: ProfileRow): DoctorProfileResponse {
  const stored = row.profile_scores_json ?? {};
  const scores = Object.fromEntries(
    DOCTOR_PROFILES.map((p) => [p, typeof stored[p] === "number" ? (stored[p] as number) : 0]),
  ) as DoctorProfileResponse["scores"];
  return {
    doctorId,
    primaryProfile: row.primary_profile,
    secondaryProfile: row.secondary_profile,
    confidence: row.confidence ?? "INSUFFICIENT_DATA",
    hysteresisState: row.hysteresis_state ?? "NONE",
    scores,
    thresholds: {
      enter: PROFILE_ENTER_SCORE,
      enterLead: PROFILE_ENTER_LEAD,
      keep: PROFILE_KEEP_SCORE,
      overtakeLead: PROFILE_OVERTAKE_LEAD,
      secondary: PROFILE_SECONDARY_SCORE,
    },
    tier: row.tier ?? "B",
    dravyaStage: row.dravya_stage ?? "UNAWARE",
    effectiveAnswerCount: row.effective_answer_count ?? 0,
    distinctStageCount: row.distinct_stage_count ?? 0,
    totalEffectiveWeight: Number(row.total_effective_weight ?? 0),
    recentCleanAnswerCount: row.recent_answers,
    primaryGuide: guideOf(row.primary_profile),
    secondaryGuide: guideOf(row.secondary_profile),
    computedAt: isoOf(row.computed_at),
  };
}

/* -------------------------------------------------------------------------- */
/* MR reliability                                                             */
/* -------------------------------------------------------------------------- */

type ReliabilityRow = {
  reliability_r: string;
  total_visits_evaluated: number;
  speed_tap_count: number;
  clone_count: number;
  contradiction_count: number;
  cv2_mismatch_count: number;
  chemist_corroborated_count: number;
  joint_verified_count: number;
  joint_disputed_count: number;
  breakdown_json: Record<string, unknown>;
  computed_at: Date | string;
};

const numberAt = (source: unknown, key: string): number => {
  const value = typeof source === "object" && source !== null ? (source as Record<string, unknown>)[key] : undefined;
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
};

function reliabilityResponse(mrId: string, row: ReliabilityRow | undefined, showJoint: boolean): MrReliabilityResponse {
  const breakdown = row?.breakdown_json ?? {};
  const penalties = breakdown.penalties;
  const bonuses = breakdown.bonuses;
  return {
    mrId,
    reliabilityR: row ? Number(row.reliability_r) : MR_RELIABILITY_PRIOR,
    prior: MR_RELIABILITY_PRIOR,
    windowDays: MR_RELIABILITY_WINDOW_DAYS,
    totalVisitsEvaluated: row?.total_visits_evaluated ?? 0,
    speedTapCount: row?.speed_tap_count ?? 0,
    cloneCount: row?.clone_count ?? 0,
    contradictionCount: row?.contradiction_count ?? 0,
    cv2MismatchCount: row?.cv2_mismatch_count ?? 0,
    chemistCorroboratedCount: row?.chemist_corroborated_count ?? 0,
    jointVerifiedCount: showJoint ? (row?.joint_verified_count ?? 0) : null,
    jointDisputedCount: showJoint ? (row?.joint_disputed_count ?? 0) : null,
    breakdown: {
      evidenceVisits: numberAt(breakdown, "evidenceVisits"),
      penalties: {
        speedTap: numberAt(penalties, "speedTap"),
        clone: numberAt(penalties, "clone"),
        contradiction: numberAt(penalties, "contradiction"),
        cv2: numberAt(penalties, "cv2"),
        jointDisputed: showJoint ? numberAt(penalties, "jointDisputed") : null,
      },
      bonuses: {
        chemistCorroborated: numberAt(bonuses, "chemistCorroborated"),
        pobVerified: numberAt(bonuses, "pobVerified"),
        jointVerified: showJoint ? numberAt(bonuses, "jointVerified") : null,
      },
    },
    computedAt: row ? isoOf(row.computed_at) : null,
  };
}

const RELIABILITY_COLUMNS = `reliability_r::text AS reliability_r, total_visits_evaluated, speed_tap_count, clone_count,
  contradiction_count, cv2_mismatch_count, chemist_corroborated_count, joint_verified_count, joint_disputed_count,
  breakdown_json, computed_at`;

/* -------------------------------------------------------------------------- */
/* Joint Visit verification                                                   */
/* -------------------------------------------------------------------------- */

/** Read without any asm_* column: app_request holds no SELECT on them (migration 0020 column lock). */
type JointLogRow = {
  mr_id: string;
  doctor_id: string;
  is_met_joint: boolean;
  window_expired: boolean;
  joint_visit_asm_user_id: string | null;
  ref_lat: number | null;
  ref_lng: number | null;
};

type JointDecision = {
  status: AsmVerifiedStatus;
  distance: number | null;
  within: boolean | null;
  radius: number | null;
  reason: JointVisitDisputeReason | null;
  note: string | null;
};

type JointOutcome =
  | { kind: "DECIDED"; mrId: string; doctorId: string; decision: JointDecision; verifiedAt: string }
  | { kind: "EXPIRED" | "ALREADY_DECIDED" };

/**
 * The UPDATE policy only reaches a PENDING_ASM log of the caller's own joint route, so zero rows means it was
 * already decided (or expired). The BEFORE trigger stamps asm_verified_at with now(); the AFTER trigger quarantines
 * a dispute's answers, rolls the doctor's stage back and raises the RBM alert, all in this transaction.
 */
async function writeJointDecision(client: DbClient, visitLogId: string, actorId: string, d: JointDecision): Promise<string | null> {
  const { rows } = await client.query<{ decided_at: Date | string }>(
    `UPDATE public.doctor_visit_logs
     SET asm_verified_status = $2,
         asm_verified_by = CASE WHEN $2 = 'EXPIRED_SOLO' THEN NULL ELSE $3::uuid END,
         asm_distance_m = $4::integer, asm_within_radius = $5::boolean, asm_radius_limit_m = $6::integer,
         asm_dispute_reason_code = $7, asm_dispute_note = $8
     WHERE id = $1
     RETURNING now() AS decided_at`,
    [visitLogId, d.status, actorId, d.distance, d.within, d.radius, d.reason, d.note],
  );
  return rows[0] ? isoOf(rows[0].decided_at) : null;
}

/** Measures the ASM against the visit fix when both are known (always for CONFIRM_PRESENT, which requires both). */
function decide(body: JointVisitVerifyRequest, log: JointLogRow, radiusMeters: number): JointDecision {
  const located = log.ref_lat !== null && log.ref_lng !== null;
  if (body.action === "CONFIRM_PRESENT" && !located) throw new HttpError(422, "VISIT_LOCATION_UNKNOWN");
  const distance =
    located && body.lat !== undefined && body.lng !== undefined
      ? Math.round(haversineMeters(body.lat, body.lng, log.ref_lat!, log.ref_lng!))
      : null;
  const within = distance === null ? null : distance <= radiusMeters;
  const measured = { distance, within, radius: distance === null ? null : radiusMeters };
  switch (body.action) {
    case "CONFIRM_PRESENT":
      return { status: within ? "VERIFIED" : "ASM_AWAY_CONFIRMED", ...measured, reason: null, note: null };
    case "COULD_NOT_ATTEND":
      return { status: "SOLO_FALLBACK", ...measured, reason: null, note: null };
    case "DISPUTE_FAKE":
      return {
        status: "ASM_DISPUTED",
        ...measured,
        reason: body.disputeReasonCode ?? null,
        note: body.disputeNote === undefined || body.disputeNote === "" ? null : body.disputeNote,
      };
  }
}

export function scoringRoutes(deps: ScoringRouteDeps): RouteSpec[] {
  const { sessions } = deps;
  const jointVisit = deps.jointVisit ?? DEFAULT_JOINT_VISIT_CONFIG;
  let recomputing = false;

  const getDoctorProfile: RequestHandler = async (req, res) => {
    const { userId, role } = authOf(req);
    const { doctorId } = parseInput(DoctorProfileParamsSchema, req.params);
    const row = await sessions.withSession(userId, role, async (client) => {
      const { rows } = await client.query<ProfileRow>(
        `SELECT s.primary_profile, s.secondary_profile, s.confidence, s.hysteresis_state, s.profile_scores_json, s.tier,
                s.dravya_stage, s.effective_answer_count, s.distinct_stage_count,
                s.total_effective_weight::text AS total_effective_weight, s.computed_at,
                (SELECT count(*) FROM public.doctor_visit_answers AS x
                 WHERE x.doctor_id = d.id AND NOT x.is_quarantined AND x.quality_multiplier_q > 0
                   AND x.option_code <> 'NOT_OBSERVED' AND x.created_at >= now() - make_interval(days => $2::int))::int AS recent_answers
         FROM public.doctors AS d
         LEFT JOIN public.doctor_profile_snapshots AS s ON s.doctor_id = d.id
         WHERE d.id = $1`,
        [doctorId, RECENT_ANSWER_DAYS],
      );
      return rows[0];
    });
    if (!row) throw new HttpError(404, "DOCTOR_NOT_FOUND");
    res.set("Cache-Control", "no-store");
    res.status(200).json(profileResponse(doctorId, row));
  };

  const readReliability = (userId: string, role: Role, mrId: string) =>
    sessions.withSession(userId, role, async (client) => {
      const { rows: mr } = await client.query<{ ok: boolean }>(
        `SELECT EXISTS (
           SELECT 1 FROM public.users WHERE id = $1 AND role = 'MR' AND id IN (SELECT app.my_subtree_user_ids())
         ) AS ok`,
        [mrId],
      );
      if (!mr[0]?.ok) throw new HttpError(404, "MR_NOT_FOUND");
      const { rows } = await client.query<ReliabilityRow>(
        `SELECT ${RELIABILITY_COLUMNS} FROM public.mr_reliability_scores WHERE mr_id = $1`,
        [mrId],
      );
      return rows[0];
    });

  const getMrReliability: RequestHandler = async (req, res) => {
    const { userId, role } = authOf(req);
    const { mrId } = parseInput(MrReliabilityParamsSchema, req.params);
    const row = await readReliability(userId, role, mrId);
    res.set("Cache-Control", "no-store");
    res.status(200).json(reliabilityResponse(mrId, row, JOINT_VISIT_SILO.includes(role)));
  };

  const getMyReliability: RequestHandler = async (req, res) => {
    const { userId, role } = authOf(req);
    const row = await readReliability(userId, role, userId);
    res.set("Cache-Control", "no-store");
    res.status(200).json(reliabilityResponse(userId, row, false));
  };

  /**
   * The route's joint ASM decides a PENDING_ASM doctor visit once, within the Joint Visit window of its submission:
   * CONFIRM_PRESENT (VERIFIED within the configured radius of the visit's Sniper fix / watermark / doctor pin, else
   * ASM_AWAY_CONFIRMED + RBM alert), COULD_NOT_ATTEND (SOLO_FALLBACK) or DISPUTE_FAKE (ASM_DISPUTED, quarantined).
   * After the window the visit becomes EXPIRED_SOLO (committed) and the call is 409. The MR's R and the doctor's
   * profile are recomputed after COMMIT.
   */
  const verifyJointVisit: RequestHandler = async (req, res) => {
    const actor = authOf(req);
    const { visitLogId } = parseInput(JointVisitVerifyParamsSchema, req.params);
    const body = parseInput(JointVisitVerifyRequestSchema, req.body ?? {});

    const outcome = await sessions.withSession(actor.userId, actor.role, async (client): Promise<JointOutcome> => {
      const { rows } = await client.query<JointLogRow>(
        `SELECT l.mr_id, l.doctor_id, (l.outcome = 'MET' AND l.is_joint_visit) AS is_met_joint,
                now() - coalesce(l.form_submitted_at, l.created_at) > make_interval(mins => $2::int) AS window_expired,
                p.joint_visit_asm_user_id,
                coalesce(v.sniper_latitude, v.watermark_latitude, d.latitude) AS ref_lat,
                coalesce(v.sniper_longitude, v.watermark_longitude, d.longitude) AS ref_lng
         FROM public.doctor_visit_logs AS l
         JOIN public.route_plans AS p ON p.id = l.route_plan_id
         LEFT JOIN public.visits AS v ON v.client_uuid::text = l.client_event_id
         LEFT JOIN public.doctors AS d ON d.id = l.doctor_id
         WHERE l.id = $1`,
        [visitLogId, jointVisit.windowMinutes],
      );
      const log = rows[0];
      if (!log || log.joint_visit_asm_user_id !== actor.userId) throw new HttpError(404, "VISIT_LOG_NOT_FOUND");
      if (!log.is_met_joint) throw new HttpError(409, "NOT_A_JOINT_VISIT");

      if (log.window_expired) {
        const expired: JointDecision = { status: "EXPIRED_SOLO", distance: null, within: null, radius: null, reason: null, note: null };
        const at = await writeJointDecision(client, visitLogId, actor.userId, expired);
        return { kind: at === null ? "ALREADY_DECIDED" : "EXPIRED" };
      }

      const decision = decide(body, log, jointVisit.radiusMeters);
      const verifiedAt = await writeJointDecision(client, visitLogId, actor.userId, decision);
      if (verifiedAt === null) return { kind: "ALREADY_DECIDED" };
      return { kind: "DECIDED", mrId: log.mr_id, doctorId: log.doctor_id, decision, verifiedAt };
    });
    if (outcome.kind !== "DECIDED") {
      throw new HttpError(409, outcome.kind === "EXPIRED" ? "JOINT_VISIT_WINDOW_EXPIRED" : "JOINT_VISIT_ALREADY_DECIDED");
    }
    const decided = outcome;

    let mrReliabilityR: number | null = null;
    const run = scoringRunnerFor(sessions, actor);
    try {
      mrReliabilityR = (await run((db) => recomputeMrReliability(db, decided.mrId))).reliabilityR;
      await run((db) => recomputeDoctorProfile(db, decided.doctorId));
    } catch (err) {
      req.log.warn({ err, visit_log_id: visitLogId }, "post-verification rescoring failed");
    }

    const response: JointVisitVerifyResponse = {
      visitLogId,
      asmVerifiedStatus: decided.decision.status,
      asmDistanceM: decided.decision.distance,
      asmWithinRadius: decided.decision.within,
      asmRadiusLimitM: decided.decision.radius,
      asmDisputeReasonCode: decided.decision.reason,
      asmVerifiedAt: decided.verifiedAt,
      mrReliabilityR,
    };
    res.set("Cache-Control", "no-store");
    res.status(200).json(response);
  };

  const recomputeScores: RequestHandler = async (req, res) => {
    const actor = authOf(req);
    parseInput(RecomputeScoresRequestSchema, req.body ?? {});
    if (recomputing) throw new HttpError(409, "RECOMPUTE_IN_PROGRESS");
    recomputing = true;
    const started = Date.now();
    try {
      const counts = await recomputeAllScores(scoringRunnerFor(sessions, actor));
      const response: RecomputeScoresResponse = { ...counts, durationMs: Date.now() - started };
      req.log.info({ ...response }, "scores recomputed");
      res.status(200).json(response);
    } finally {
      recomputing = false;
    }
  };

  const recomputeLimiter = perUserRateLimiter(deps.recomputeLimit ?? RECOMPUTE_SCORES_LIMIT);
  return [
    { method: "get", path: "/api/doctors/:doctorId/profile", access: { kind: "protected", roles: ALL_ROLES }, handlers: [getDoctorProfile] },
    { method: "get", path: "/api/mrs/:mrId/reliability", access: { kind: "protected", roles: RELIABILITY_READERS }, handlers: [getMrReliability] },
    { method: "get", path: "/api/me/reliability", access: { kind: "protected", roles: MR_ONLY }, handlers: [getMyReliability] },
    {
      method: "post",
      path: "/api/asm/joint-visits/:visitLogId/verify",
      access: { kind: "protected", roles: ASM_ONLY },
      handlers: [verifyJointVisit],
    },
    {
      method: "post",
      path: "/api/admin/recompute-scores",
      access: { kind: "protected", roles: CEO_ONLY },
      handlers: [recomputeLimiter, recomputeScores],
    },
  ];
}
