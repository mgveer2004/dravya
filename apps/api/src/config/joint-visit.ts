/**
 * Joint Visit verification tuning, read from JOINT_VISIT_RADIUS_METERS / JOINT_VISIT_WINDOW_MINUTES (config/env.ts).
 * The database stores the radius used on every decision (asm_radius_limit_m), so changing it never rewrites history.
 */
export type JointVisitConfig = {
  /** CONFIRM_PRESENT within this Haversine distance of the visit fix is VERIFIED; farther is ASM_AWAY_CONFIRMED. */
  radiusMeters: number;
  /** The ASM decides within this many minutes of form submission; a later sync or decision is EXPIRED_SOLO. */
  windowMinutes: number;
};

export const DEFAULT_JOINT_VISIT_CONFIG: Readonly<JointVisitConfig> = { radiusMeters: 250, windowMinutes: 30 };

/** Bounds also enforced by doctor_visit_logs_asm_radius_range (migration 0020). */
export const JOINT_VISIT_RADIUS_BOUNDS = { min: 25, max: 5000 } as const;
export const JOINT_VISIT_WINDOW_BOUNDS = { min: 5, max: 720 } as const;
