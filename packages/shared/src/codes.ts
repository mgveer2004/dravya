import { z } from "zod";
import type { Role } from "./enums.ts";

/**
 * Immutable business codes, generated only by database triggers from dedicated sequences
 * (drizzle/0002_entity_and_employee_codes.sql). Clients never supply or edit them.
 *
 *   DHC + YY (Asia/Kolkata year of creation) + type + series letter A–Z + zero-padded counter
 *   Doctor   DHC26HCPA0001 … DHC26HCPA9999 → DHC26HCPB0001
 *   Chemist  DHC26PHRA0001
 *   Staff    DHC26SMA001 / DHC26RBMA001 / DHC26ASMA001 / DHC26MRA001 (A001 … A999 → B001); CEO has none
 *
 * Patterns are written in the regex subset shared by JavaScript and PostgreSQL AREs, so the same
 * strings back these Zod schemas and the database CHECK constraints.
 */
export const BUSINESS_CODE_PREFIX = "DHC";

export const DOCTOR_CODE_PATTERN = "^DHC[0-9]{2}HCP[A-Z](?!0000)[0-9]{4}$";
export const CHEMIST_CODE_PATTERN = "^DHC[0-9]{2}PHR[A-Z](?!0000)[0-9]{4}$";
export const EMPLOYEE_CODE_PATTERN = "^DHC[0-9]{2}(SM|RBM|ASM|MR)[A-Z](?!000)[0-9]{3}$";

/** Codes per series letter; 26 letters per sequence before it is exhausted. */
export const ENTITY_CODE_SERIES_SIZE = 9999;
export const EMPLOYEE_CODE_SERIES_SIZE = 999;

export const EMPLOYEE_CODE_INFIX = {
  SENIOR_MANAGER: "SM",
  RBM: "RBM",
  ASM: "ASM",
  MR: "MR",
} as const satisfies Record<Exclude<Role, "CEO">, string>;

export const DoctorCodeSchema = z.string().regex(new RegExp(DOCTOR_CODE_PATTERN));
export const ChemistCodeSchema = z.string().regex(new RegExp(CHEMIST_CODE_PATTERN));
export const EmployeeCodeSchema = z.string().regex(new RegExp(EMPLOYEE_CODE_PATTERN));

export type DoctorCode = z.infer<typeof DoctorCodeSchema>;
export type ChemistCode = z.infer<typeof ChemistCodeSchema>;
export type EmployeeCode = z.infer<typeof EmployeeCodeSchema>;
