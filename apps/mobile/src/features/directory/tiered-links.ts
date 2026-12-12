import {
  CHEMIST_LINK_TIERS,
  geoDistanceMeters,
  MAX_CHEMIST_LINK_DISTANCE_METERS,
  type ChemistLinkTier,
  type GeoPoint,
  type LinkedChemistInput,
  type LinkedDoctorInput,
} from "@dravya/shared";
import { hasActivePrimaryChemist, type DirectoryChemist, type DirectoryDoctor } from "./models";

/**
 * Tiered Doctor <-> Chemist linking (drizzle/0014), mirrored from the API so the pickers never offer a link the server
 * refuses: partner ACTIVE and in the same Micro-Area, never a dispensing doctor, <= 200 m between the two pins for
 * every tier (PRIMARY, SECONDARY, TERRITORY), and at most one PRIMARY chemist per doctor.
 */

export type LinkSelection = { partnerId: string; tier: ChemistLinkTier };

export type LinkOption = {
  id: string;
  name: string;
  detail: string;
  /** Rounded Haversine metres from the new entity's pin; null until a pin exists. */
  distanceMeters: number | null;
  selectable: boolean;
  /** `> 200m (Out of range)` / `Lock the GPS pin first`; null when selectable. */
  blockedReason: string | null;
  /** A doctor that already holds an ACTIVE PRIMARY chemist cannot take another PRIMARY. */
  primaryAllowed: boolean;
  selection: LinkSelection | null;
};

export { LINK_TIER_LABEL } from "./models";

export const OUT_OF_RANGE_LABEL = `> ${MAX_CHEMIST_LINK_DISTANCE_METERS}m (Out of range)`;
const NO_PIN_LABEL = "Lock the GPS pin first";

const normalize = (text: string): string => text.trim().replace(/\s+/g, " ").toLowerCase();

export const distanceLabel = (meters: number): string => `${Math.round(meters)}m away`;

type Partner = { id: string; name: string; detail: string; latitude: number; longitude: number; search: string; primaryAllowed: boolean };

function buildOptions(partners: readonly Partner[], pin: GeoPoint | null, query: string, selected: readonly LinkSelection[]): LinkOption[] {
  const needle = normalize(query);
  const chosen = new Map(selected.map((selection) => [selection.partnerId, selection]));
  return partners
    .filter((partner) => needle === "" || chosen.has(partner.id) || normalize(partner.search).includes(needle))
    .map((partner) => {
      const distance = pin ? geoDistanceMeters(pin, partner) : null;
      const inRange = distance !== null && distance <= MAX_CHEMIST_LINK_DISTANCE_METERS;
      return {
        id: partner.id,
        name: partner.name,
        detail: partner.detail,
        distanceMeters: distance === null ? null : Math.round(distance),
        selectable: inRange,
        blockedReason: distance === null ? NO_PIN_LABEL : inRange ? null : OUT_OF_RANGE_LABEL,
        primaryAllowed: partner.primaryAllowed,
        selection: chosen.get(partner.id) ?? null,
      };
    })
    .sort(
      (a, b) =>
        Number(b.selectable) - Number(a.selectable) ||
        (a.distanceMeters ?? Number.POSITIVE_INFINITY) - (b.distanceMeters ?? Number.POSITIVE_INFINITY) ||
        a.name.localeCompare(b.name, "en", { sensitivity: "base" }),
    );
}

/** Section 5 of Add Doctor: ACTIVE chemists of the chosen Micro-Area with their distance from the clinic pin. */
export function chemistLinkOptions(
  chemists: readonly DirectoryChemist[],
  input: { microAreaId: string | null; pin: GeoPoint | null; query: string; selected: readonly LinkSelection[] },
): LinkOption[] {
  if (input.microAreaId === null) return [];
  const partners = chemists
    .filter((chemist) => chemist.status === "ACTIVE" && chemist.localSync === null && chemist.microAreaId === input.microAreaId)
    .map((chemist) => ({
      id: chemist.id,
      name: chemist.name,
      detail: [chemist.ownerName, chemist.customerStatus === "EXISTING" ? "Existing" : "New"].filter(Boolean).join(" · "),
      latitude: chemist.latitude,
      longitude: chemist.longitude,
      search: [chemist.name, chemist.ownerName ?? "", chemist.code ?? ""].join(" "),
      primaryAllowed: true,
    }));
  return buildOptions(partners, input.pin, input.query, input.selected);
}

/** Section 5 of Add Chemist: ACTIVE, non-dispensing doctors (Front Door and Main Gate) of the chosen Micro-Area. */
export function doctorLinkOptions(
  doctors: readonly DirectoryDoctor[],
  input: { microAreaId: string | null; pin: GeoPoint | null; query: string; selected: readonly LinkSelection[] },
): LinkOption[] {
  if (input.microAreaId === null) return [];
  const partners = doctors
    .filter((doctor) => doctor.status === "ACTIVE" && doctor.localSync === null && !doctor.isDispensing && doctor.microAreaId === input.microAreaId)
    .map((doctor) => ({
      id: doctor.id,
      name: doctor.name,
      detail: [doctor.specialty, doctor.facilityName].filter(Boolean).join(" · "),
      latitude: doctor.latitude,
      longitude: doctor.longitude,
      search: [doctor.name, doctor.specialty ?? "", doctor.facilityName ?? "", doctor.code ?? ""].join(" "),
      primaryAllowed: !hasActivePrimaryChemist(doctor),
    }));
  return buildOptions(partners, input.pin, input.query, input.selected);
}

/* -------------------------------------------------------------------------- */
/* Selection edits                                                            */
/* -------------------------------------------------------------------------- */

const MAX_PRIMARY_MESSAGE = "A doctor can have only one Primary chemist.";

/**
 * Doctor side: the first chemist picked becomes PRIMARY, later ones SECONDARY; picking a selected chemist again
 * removes it. Out-of-range or pin-less options cannot be picked.
 */
export function toggleChemistLink(selected: readonly LinkSelection[], option: LinkOption): LinkSelection[] {
  if (selected.some((selection) => selection.partnerId === option.id)) return selected.filter((selection) => selection.partnerId !== option.id);
  if (!option.selectable) return [...selected];
  const tier: ChemistLinkTier = selected.some((selection) => selection.tier === "PRIMARY") ? "SECONDARY" : "PRIMARY";
  return [...selected, { partnerId: option.id, tier }];
}

/** Doctor side: choosing PRIMARY demotes the previous PRIMARY to SECONDARY (max one PRIMARY per doctor). */
export function setChemistLinkTier(selected: readonly LinkSelection[], partnerId: string, tier: ChemistLinkTier): LinkSelection[] {
  return selected.map((selection) => {
    if (selection.partnerId === partnerId) return { ...selection, tier };
    if (tier === "PRIMARY" && selection.tier === "PRIMARY") return { ...selection, tier: "SECONDARY" };
    return selection;
  });
}

/** Chemist side: PRIMARY by default, SECONDARY when the doctor already holds an ACTIVE PRIMARY chemist. */
export function toggleDoctorLink(selected: readonly LinkSelection[], option: LinkOption): LinkSelection[] {
  if (selected.some((selection) => selection.partnerId === option.id)) return selected.filter((selection) => selection.partnerId !== option.id);
  if (!option.selectable) return [...selected];
  return [...selected, { partnerId: option.id, tier: option.primaryAllowed ? "PRIMARY" : "SECONDARY" }];
}

/** Chemist side: each link is to a different doctor, so several PRIMARY links are fine unless that doctor already has one. */
export function setDoctorLinkTier(
  selected: readonly LinkSelection[],
  option: Pick<LinkOption, "id" | "primaryAllowed">,
  tier: ChemistLinkTier,
): { selected: LinkSelection[]; error: string | null } {
  if (tier === "PRIMARY" && !option.primaryAllowed) return { selected: [...selected], error: "This doctor already has a Primary chemist." };
  return { selected: selected.map((selection) => (selection.partnerId === option.id ? { ...selection, tier } : selection)), error: null };
}

/** Tiers a link pill row offers (PRIMARY greyed out for a doctor that already has one). */
export const tierChoices = (primaryAllowed: boolean): { tier: ChemistLinkTier; enabled: boolean }[] =>
  CHEMIST_LINK_TIERS.map((tier) => ({ tier, enabled: tier !== "PRIMARY" || primaryAllowed }));

/** Keeps only selections still offered and in range (after the pin moves, the Micro-Area changes or the list refreshes). */
export function pruneSelections(selected: readonly LinkSelection[], options: readonly LinkOption[]): LinkSelection[] {
  const selectable = new Map(options.filter((option) => option.selectable).map((option) => [option.id, option]));
  return selected.filter((selection) => selectable.has(selection.partnerId));
}

/** Selections that are no longer offered or beyond 200 m (or have no pin to measure from). Submit must be blocked while any exist. */
export function outOfRangeSelections(selected: readonly LinkSelection[], options: readonly LinkOption[]): LinkSelection[] {
  const selectable = new Set(options.filter((option) => option.selectable).map((option) => option.id));
  return selected.filter((selection) => !selectable.has(selection.partnerId));
}

export const LINK_OUT_OF_RANGE_FORM_MESSAGE = `A selected link is more than ${MAX_CHEMIST_LINK_DISTANCE_METERS}m from this pin, so it was removed. Review the list and submit again.`;

export function validateChemistSelections(selected: readonly LinkSelection[]): string | null {
  return selected.filter((selection) => selection.tier === "PRIMARY").length > 1 ? MAX_PRIMARY_MESSAGE : null;
}

export const toLinkedChemistInputs = (selected: readonly LinkSelection[]): LinkedChemistInput[] =>
  selected.map((selection) => ({ chemist_id: selection.partnerId, link_tier: selection.tier }));

export const toLinkedDoctorInputs = (selected: readonly LinkSelection[]): LinkedDoctorInput[] =>
  selected.map((selection) => ({ doctor_id: selection.partnerId, link_tier: selection.tier }));
