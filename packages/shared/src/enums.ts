import { z } from "zod";

export const ROLES = ["MR", "ASM", "RBM", "SENIOR_MANAGER", "CEO"] as const;
export const RoleSchema = z.enum(ROLES);
export type Role = z.infer<typeof RoleSchema>;

export const VISIT_STATUSES = [
  "PLANNED",
  "ARRIVED",
  "COMPLETED",
  "ON_SITE",
  "SUBMITTED_VIA_WATERMARK",
  "DID_NOT_MEET",
  "MR_DIVERTED",
  "LEFT_WITHOUT_SUBMIT",
  "EOD_AUTO_DIVERT",
  "UNAPPROVED_DEVIATION",
  "INVALIDATED",
] as const;
export const VisitStatusSchema = z.enum(VISIT_STATUSES);
export type VisitStatus = z.infer<typeof VisitStatusSchema>;

export const ENTITY_STATUSES = ["PENDING_APPROVAL", "ACTIVE", "REJECTED"] as const;
export const EntityStatusSchema = z.enum(ENTITY_STATUSES);
export type EntityStatus = z.infer<typeof EntityStatusSchema>;

export const FACILITY_TYPES = ["FRONT_DOOR", "MAIN_GATE"] as const;
export const FacilityTypeSchema = z.enum(FACILITY_TYPES);
export type FacilityType = z.infer<typeof FacilityTypeSchema>;
