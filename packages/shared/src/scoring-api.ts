import { z } from "zod";
import {
  DOCTOR_PROFILES,
  DOCTOR_TIERS,
  DRAVYA_RELATIONSHIP_STAGES,
  PROFILE_CONFIDENCE_LEVELS,
  PROFILE_HYSTERESIS_STATES,
} from "./scoring-profiles.ts";

/** Step 5A HTTP contracts: doctor profile, MR reliability, Joint Visit ASM verification and the admin recompute. */

export const DoctorProfileSchema = z.enum(DOCTOR_PROFILES);
export const DoctorTierSchema = z.enum(DOCTOR_TIERS);
export const DravyaRelationshipStageSchema = z.enum(DRAVYA_RELATIONSHIP_STAGES);
export const ProfileConfidenceSchema = z.enum(PROFILE_CONFIDENCE_LEVELS);
export const ProfileHysteresisStateSchema = z.enum(PROFILE_HYSTERESIS_STATES);

/**
 * Joint Visit lifecycle of a MET doctor visit on a Joint Visit Day: born PENDING_ASM (or EXPIRED_SOLO when it syncs
 * after the window), then decided once by the route's joint ASM. Only VERIFIED earns the MR a bonus and only
 * ASM_DISPUTED costs a penalty; ASM_AWAY_CONFIRMED, SOLO_FALLBACK and EXPIRED_SOLO are neutral solo visits.
 */
export const ASM_VERIFIED_STATUSES = [
  "NOT_APPLICABLE",
  "PENDING_ASM",
  "VERIFIED",
  "ASM_AWAY_CONFIRMED",
  "SOLO_FALLBACK",
  "EXPIRED_SOLO",
  "ASM_DISPUTED",
] as const;
export const AsmVerifiedStatusSchema = z.enum(ASM_VERIFIED_STATUSES);
export type AsmVerifiedStatus = z.infer<typeof AsmVerifiedStatusSchema>;

/** The six locked reasons an ASM may give for disputing a joint visit as fake. */
export const JOINT_VISIT_DISPUTE_REASONS = [
  "DOCTOR_NOT_MET",
  "MET_STAFF_ONLY",
  "CLINIC_CLOSED",
  "BLIND_OR_FAKE_ANSWERS",
  "WRONG_DOCTOR_OR_CLINIC",
  "FAKE_POB_OR_SAMPLE",
] as const;
export const JointVisitDisputeReasonSchema = z.enum(JOINT_VISIT_DISPUTE_REASONS);
export type JointVisitDisputeReason = z.infer<typeof JointVisitDisputeReasonSchema>;

export const JOINT_VISIT_DISPUTE_REASON_LABELS: Readonly<Record<JointVisitDisputeReason, string>> = {
  DOCTOR_NOT_MET: "Did not meet the doctor",
  MET_STAFF_ONLY: "Met staff / compounder only",
  CLINIC_CLOSED: "Clinic / hospital was closed",
  BLIND_OR_FAKE_ANSWERS: "Filled answers blindly / fake data",
  WRONG_DOCTOR_OR_CLINIC: "Logged under wrong doctor / clinic",
  FAKE_POB_OR_SAMPLE: "Fake order (POB) or sample claim",
};

export const JOINT_VISIT_VERIFY_ACTIONS = ["CONFIRM_PRESENT", "COULD_NOT_ATTEND", "DISPUTE_FAKE"] as const;
export const JointVisitVerifyActionSchema = z.enum(JOINT_VISIT_VERIFY_ACTIONS);
export type JointVisitVerifyAction = z.infer<typeof JointVisitVerifyActionSchema>;

export const JOINT_VISIT_DISPUTE_NOTE_MAX = 500;

const scoreSchema = z.number().min(0).max(100);
const countSchema = z.number().int().min(0);
const nullableInstant = z.iso.datetime({ offset: true }).nullable();

/* -------------------------------------------------------------------------- */
/* GET /api/doctors/:doctorId/profile                                         */
/* -------------------------------------------------------------------------- */

export const DoctorProfileParamsSchema = z.strictObject({ doctorId: z.uuid() });
export type DoctorProfileParams = z.output<typeof DoctorProfileParamsSchema>;

export const DoctorProfileGuideSchema = z.strictObject({
  profile: DoctorProfileSchema,
  title: z.string(),
  pitchGuidance: z.string(),
  visit10Playbook: z.array(z.string()),
});

/** `computedAt` is null until the engine has scored this doctor once (everything else is then the empty default). */
export const DoctorProfileResponseSchema = z.strictObject({
  doctorId: z.uuid(),
  primaryProfile: DoctorProfileSchema.nullable(),
  secondaryProfile: DoctorProfileSchema.nullable(),
  confidence: ProfileConfidenceSchema,
  hysteresisState: ProfileHysteresisStateSchema,
  scores: z.strictObject(Object.fromEntries(DOCTOR_PROFILES.map((p) => [p, scoreSchema])) as Record<(typeof DOCTOR_PROFILES)[number], typeof scoreSchema>),
  thresholds: z.strictObject({ enter: z.number(), enterLead: z.number(), keep: z.number(), overtakeLead: z.number(), secondary: z.number() }),
  tier: DoctorTierSchema,
  dravyaStage: DravyaRelationshipStageSchema,
  effectiveAnswerCount: countSchema,
  distinctStageCount: countSchema,
  totalEffectiveWeight: z.number().min(0),
  recentCleanAnswerCount: countSchema,
  primaryGuide: DoctorProfileGuideSchema.nullable(),
  secondaryGuide: DoctorProfileGuideSchema.nullable(),
  computedAt: nullableInstant,
});
export type DoctorProfileResponse = z.output<typeof DoctorProfileResponseSchema>;

/* -------------------------------------------------------------------------- */
/* GET /api/mrs/:mrId/reliability + GET /api/me/reliability                   */
/* -------------------------------------------------------------------------- */

export const MrReliabilityParamsSchema = z.strictObject({ mrId: z.uuid() });
export type MrReliabilityParams = z.output<typeof MrReliabilityParamsSchema>;

/**
 * Joint Visit outcomes are a manager silo: `jointVerifiedCount`, `jointDisputedCount` and the joint parts of the
 * breakdown are null for the MR themself and for the CEO.
 */
export const MrReliabilityResponseSchema = z.strictObject({
  mrId: z.uuid(),
  reliabilityR: z.number().min(0).max(1),
  prior: z.number(),
  windowDays: z.number().int(),
  totalVisitsEvaluated: countSchema,
  speedTapCount: countSchema,
  cloneCount: countSchema,
  contradictionCount: countSchema,
  cv2MismatchCount: countSchema,
  chemistCorroboratedCount: countSchema,
  jointVerifiedCount: countSchema.nullable(),
  jointDisputedCount: countSchema.nullable(),
  breakdown: z.strictObject({
    evidenceVisits: countSchema,
    penalties: z.strictObject({
      speedTap: z.number(),
      clone: z.number(),
      contradiction: z.number(),
      cv2: z.number(),
      jointDisputed: z.number().nullable(),
    }),
    bonuses: z.strictObject({ chemistCorroborated: z.number(), pobVerified: z.number(), jointVerified: z.number().nullable() }),
  }),
  computedAt: nullableInstant,
});
export type MrReliabilityResponse = z.output<typeof MrReliabilityResponseSchema>;

/* -------------------------------------------------------------------------- */
/* POST /api/asm/joint-visits/:visitLogId/verify                              */
/* -------------------------------------------------------------------------- */

export const JointVisitVerifyParamsSchema = z.strictObject({ visitLogId: z.uuid() });
export type JointVisitVerifyParams = z.output<typeof JointVisitVerifyParamsSchema>;

/**
 * The joint ASM's single decision on one PENDING_ASM doctor visit, inside the Joint Visit window:
 * - CONFIRM_PRESENT must carry the ASM's own position, which the server compares (Haversine) with the visit's fix:
 *   VERIFIED within the configured radius, otherwise ASM_AWAY_CONFIRMED (neutral for the MR, flagged to the RBM);
 * - COULD_NOT_ATTEND is a neutral solo visit (SOLO_FALLBACK);
 * - DISPUTE_FAKE needs a locked reason code and quarantines the visit (ASM_DISPUTED).
 */
export const JointVisitVerifyRequestSchema = z
  .strictObject({
    action: JointVisitVerifyActionSchema,
    lat: z.number().min(-90).max(90).optional(),
    lng: z.number().min(-180).max(180).optional(),
    disputeReasonCode: JointVisitDisputeReasonSchema.optional(),
    disputeNote: z.string().trim().max(JOINT_VISIT_DISPUTE_NOTE_MAX).optional(),
  })
  .refine((body) => (body.lat === undefined) === (body.lng === undefined), {
    path: ["lng"],
    message: "Send lat and lng together",
  })
  .refine((body) => body.action !== "CONFIRM_PRESENT" || body.lat !== undefined, {
    path: ["lat"],
    message: "A confirmation needs your current position (lat and lng)",
  })
  .refine((body) => (body.action === "DISPUTE_FAKE") === (body.disputeReasonCode !== undefined), {
    path: ["disputeReasonCode"],
    message: "A dispute needs exactly one reason code (and only a dispute carries one)",
  })
  .refine((body) => body.action === "DISPUTE_FAKE" || !body.disputeNote, {
    path: ["disputeNote"],
    message: "Only a dispute carries a note",
  });
export type JointVisitVerifyRequest = z.output<typeof JointVisitVerifyRequestSchema>;

export const JointVisitVerifyResponseSchema = z.strictObject({
  visitLogId: z.uuid(),
  asmVerifiedStatus: AsmVerifiedStatusSchema,
  asmDistanceM: z.number().int().min(0).nullable(),
  asmWithinRadius: z.boolean().nullable(),
  asmRadiusLimitM: z.number().int().positive().nullable(),
  asmDisputeReasonCode: JointVisitDisputeReasonSchema.nullable(),
  asmVerifiedAt: z.iso.datetime({ offset: true }),
  /** The MR's reliability after the immediate recompute (null if the recompute failed; it is retried later). */
  mrReliabilityR: z.number().min(0).max(1).nullable(),
});
export type JointVisitVerifyResponse = z.output<typeof JointVisitVerifyResponseSchema>;

/* -------------------------------------------------------------------------- */
/* POST /api/admin/recompute-scores                                           */
/* -------------------------------------------------------------------------- */

export const RecomputeScoresRequestSchema = z.strictObject({});
export const RecomputeScoresResponseSchema = z.strictObject({
  mrsRecomputed: countSchema,
  doctorsRecomputed: countSchema,
  durationMs: countSchema,
});
export type RecomputeScoresResponse = z.output<typeof RecomputeScoresResponseSchema>;
