import { CreateLinkRequestSchema, geoDistanceMeters, MAX_CHEMIST_LINK_DISTANCE_METERS, type ChemistLinkTier, type CreateLinkRequest } from "@dravya/shared";
import { ApiError, NetworkError } from "../../api/errors";
import { hasActivePrimaryChemist, type DirectoryChemist, type DirectoryDoctor } from "./models";

/**
 * "+ Link" on a profile: the MR asks to link an approved Doctor and Chemist of the same Area with a tier (PRIMARY,
 * SECONDARY or TERRITORY). It is only ever a request (PENDING_APPROVAL) the ASM approves. These rules mirror
 * POST /api/link-requests so the picker never offers a pair the server would refuse: never a pair already linked or
 * already waiting, <= 200 m between the pins for every tier, and PRIMARY only while the doctor has no ACTIVE PRIMARY
 * chemist. An ACTIVE dispensing doctor may receive a request (approval clears the Dispensing flag). A chemist may serve
 * many doctors.
 */

export type LinkCandidate = {
  id: string;
  label: string;
  sublabel: string;
  distanceMeters: number;
  /** False when the doctor of this pair already has an ACTIVE PRIMARY chemist. */
  primaryAllowed: boolean;
  /** False beyond 200 m: the candidate is still listed (with its distance) but cannot be picked. */
  selectable: boolean;
  /** `> 200m (Out of range)` when not selectable. */
  blockedReason: string | null;
};

const OUT_OF_RANGE = `> ${MAX_CHEMIST_LINK_DISTANCE_METERS}m (Out of range)`;

const withRange = <T extends { distanceMeters: number }>(candidate: T): T & Pick<LinkCandidate, "selectable" | "blockedReason"> => {
  const selectable = candidate.distanceMeters <= MAX_CHEMIST_LINK_DISTANCE_METERS;
  return { ...candidate, selectable, blockedReason: selectable ? null : OUT_OF_RANGE };
};

const normalize = (text: string): string => text.trim().replace(/\s+/g, " ").toLowerCase();

/**
 * Any ACTIVE doctor, dispensing or not: a dispensing doctor cannot be given chemists while being created, but once
 * approved the MR may request a link and the ASM's approval turns the doctor non-dispensing.
 */
export const canRequestLinkFromDoctor = (doctor: DirectoryDoctor): boolean => doctor.status === "ACTIVE" && doctor.localSync === null;

export const canRequestLinkFromChemist = (chemist: DirectoryChemist): boolean => chemist.status === "ACTIVE" && chemist.localSync === null;

/** Any non-rejected link or open request between the two, seen from either side. */
export function isAlreadyPaired(doctor: DirectoryDoctor, chemist: DirectoryChemist): boolean {
  return (
    doctor.linkedChemists.some((link) => link.partnerId === chemist.id) ||
    doctor.pendingLinks.some((link) => link.partnerId === chemist.id) ||
    chemist.linkedDoctors.some((link) => link.partnerId === doctor.id) ||
    chemist.pendingLinks.some((link) => link.partnerId === doctor.id) ||
    chemist.linkedDoctorId === doctor.id
  );
}

const roundedDistance = (a: DirectoryDoctor, b: DirectoryChemist): number => Math.round(geoDistanceMeters(a, b));
const byDistance = (a: LinkCandidate, b: LinkCandidate) =>
  Number(b.selectable) - Number(a.selectable) || a.distanceMeters - b.distanceMeters || a.label.localeCompare(b.label, "en", { sensitivity: "base" });

export function eligibleChemistsForDoctor(doctor: DirectoryDoctor, chemists: readonly DirectoryChemist[], query: string): LinkCandidate[] {
  if (!canRequestLinkFromDoctor(doctor) || doctor.areaId === null) return [];
  const needle = normalize(query);
  const primaryAllowed = !hasActivePrimaryChemist(doctor);
  return chemists
    .filter((chemist) => chemist.areaId === doctor.areaId && canRequestLinkFromChemist(chemist) && !isAlreadyPaired(doctor, chemist))
    .filter((chemist) => needle === "" || normalize([chemist.name, chemist.ownerName ?? "", chemist.microAreaName ?? ""].join(" ")).includes(needle))
    .map((chemist) =>
      withRange({
        id: chemist.id,
        label: chemist.name,
        sublabel: [chemist.microAreaName, chemist.customerStatus === "EXISTING" ? "Existing" : "New"].filter(Boolean).join(" · "),
        distanceMeters: roundedDistance(doctor, chemist),
        primaryAllowed,
      }),
    )
    .sort(byDistance);
}

export function eligibleDoctorsForChemist(chemist: DirectoryChemist, doctors: readonly DirectoryDoctor[], query: string): LinkCandidate[] {
  if (!canRequestLinkFromChemist(chemist) || chemist.areaId === null) return [];
  const needle = normalize(query);
  return doctors
    .filter((doctor) => doctor.areaId === chemist.areaId && canRequestLinkFromDoctor(doctor) && !isAlreadyPaired(doctor, chemist))
    .filter((doctor) => needle === "" || normalize([doctor.name, doctor.specialty ?? "", doctor.facilityName ?? "", doctor.microAreaName ?? ""].join(" ")).includes(needle))
    .map((doctor) =>
      withRange({
        id: doctor.id,
        label: doctor.name,
        sublabel: [doctor.specialty, doctor.facilityName, doctor.microAreaName].filter(Boolean).join(" · "),
        distanceMeters: roundedDistance(doctor, chemist),
        primaryAllowed: !hasActivePrimaryChemist(doctor),
      }),
    )
    .sort(byDistance);
}

/** Pre-selected tier in the picker: PRIMARY while the doctor has none, else SECONDARY. */
export const defaultLinkTier = (candidate: Pick<LinkCandidate, "primaryAllowed">): ChemistLinkTier => (candidate.primaryAllowed ? "PRIMARY" : "SECONDARY");

/** Strictly validated request body: exactly the two ids and the tier. */
export function buildLinkRequest(doctorId: string, chemistId: string, tier: ChemistLinkTier = "SECONDARY"): CreateLinkRequest {
  return CreateLinkRequestSchema.parse({ doctor_id: doctorId, chemist_id: chemistId, link_tier: tier });
}

const MESSAGES: Record<string, string> = {
  LINK_REQUEST_ALREADY_PENDING: "These two already have a link request waiting for your ASM.",
  CHEMIST_ALREADY_LINKED: "This chemist is already linked to this doctor.",
  ALREADY_LINKED: "These two are already linked.",
  AREA_MISMATCH: "The doctor and the chemist must be in the same Area.",
  ENTITY_NOT_ACTIVE: "Both must be approved by your ASM before they can be linked.",
  DISPENSING_DOCTOR_HAS_NO_CHEMISTS: "A dispensing doctor has no linked chemists.",
  LINK_OUT_OF_RANGE: "They are more than 200m apart. Every link tier must be within 200m.",
  LINK_PIN_MISSING: "One of them has no saved pin yet.",
  PRIMARY_CHEMIST_ALREADY_SET: "This doctor already has a Primary chemist. Choose Secondary or Territory.",
  DOCTOR_NOT_FOUND: "That doctor is no longer in your directory.",
  CHEMIST_NOT_FOUND: "That chemist is no longer in your directory.",
  RATE_LIMITED: "Too many requests. Wait a moment and try again.",
};

/** Plain-language reason a link request failed (never exposes internals). Needs the server, so nothing is queued offline. */
export function describeLinkError(err: unknown): string {
  if (err instanceof NetworkError) return "No connection. Sending a link request needs internet, so connect and try again.";
  if (err instanceof ApiError) return MESSAGES[err.code] ?? (err.status === 403 ? "You do not have permission to link these." : "We could not send the request. Please try again.");
  return "We could not send the request. Please try again.";
}
