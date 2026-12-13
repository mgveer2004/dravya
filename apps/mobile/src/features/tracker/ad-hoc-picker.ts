import { FACILITY_LABEL, type DirectoryChemist, type DirectoryDoctor } from "../directory/models";
import { TrackerInputError } from "./engine";
import { distanceM } from "./geo";
import type { AdHocSubject, LatLng, TrackerState } from "./types";
import { formatDistance, switchLockReason } from "./view-models";

/**
 * `+ Add Stop` picker (Pass 3.5A ad-hoc stops): which cached directory rows the MR may add, how the action button
 * behaves, and what each runtime outcome tells the MR. Pure, so the sheet only renders it.
 */

export type AdHocFilter = "ALL" | "DOCTORS" | "CHEMISTS";

export const AD_HOC_FILTERS: readonly { value: AdHocFilter; label: string }[] = [
  { value: "ALL", label: "All" },
  { value: "DOCTORS", label: "Doctors" },
  { value: "CHEMISTS", label: "Chemists" },
];

export type AdHocCandidate = {
  key: string;
  subject: AdHocSubject;
  name: string;
  /** `Cardiologist · Sharma Clinic · Andheri West`. */
  detail: string;
  isChemist: boolean;
  distanceLabel: string | null;
};

type DirectoryRow = DirectoryDoctor | DirectoryChemist;

export function toAdHocSubject(row: DirectoryRow): AdHocSubject {
  const isDoctor = row.kind === "doctor";
  return {
    entityId: row.id,
    entityType: isDoctor ? "DOCTOR" : "CHEMIST",
    name: row.name,
    facilityName: isDoctor ? row.facilityName : null,
    lat: row.latitude,
    lng: row.longitude,
    pinType: isDoctor ? row.facilityType : "CHEMIST",
    status: row.status,
    areaId: row.areaId,
  };
}

/** Only synced, ACTIVE rows of the MR's assigned Areas can become a stop (the engine re-checks both). */
const isEligible = (row: DirectoryRow, areaIds: ReadonlySet<string>): boolean =>
  row.status === "ACTIVE" && row.localSync === null && row.areaId !== null && areaIds.has(row.areaId);

function detailOf(row: DirectoryRow): string {
  const parts = row.kind === "doctor" ? [row.specialty, row.facilityName ?? FACILITY_LABEL[row.facilityType], row.microAreaName] : ["Chemist", row.ownerName, row.microAreaName];
  return parts.filter((part): part is string => !!part && part.trim() !== "").join(" · ");
}

const matches = (row: DirectoryRow, needle: string): boolean => {
  if (needle === "") return true;
  const haystack = [row.name, row.microAreaName, row.kind === "doctor" ? row.facilityName : row.ownerName, row.kind === "doctor" ? row.specialty : null];
  return haystack.some((value) => value?.toLowerCase().includes(needle));
};

export type AdHocCandidateQuery = {
  doctors: readonly DirectoryDoctor[];
  chemists: readonly DirectoryChemist[];
  areaIds: readonly string[];
  query: string;
  filter: AdHocFilter;
  /** The MR's last fix: nearest first when known, else alphabetical. */
  from: LatLng | null;
};

export function buildAdHocCandidates({ doctors, chemists, areaIds, query, filter, from }: AdHocCandidateQuery): AdHocCandidate[] {
  const areas = new Set(areaIds);
  const needle = query.trim().toLowerCase();
  const rows: DirectoryRow[] = [...(filter === "CHEMISTS" ? [] : doctors), ...(filter === "DOCTORS" ? [] : chemists)];
  return rows
    .filter((row) => isEligible(row, areas) && matches(row, needle))
    .map((row) => ({ row, distance: from ? distanceM(from, { lat: row.latitude, lng: row.longitude }) : null }))
    .sort((a, b) => (a.distance !== null && b.distance !== null ? a.distance - b.distance : a.row.name.localeCompare(b.row.name, "en", { sensitivity: "base" })))
    .map(({ row, distance }) => ({
      key: `${row.kind}:${row.id}`,
      subject: toAdHocSubject(row),
      name: row.name,
      detail: detailOf(row),
      isChemist: row.kind === "chemist",
      distanceLabel: distance === null ? null : `${formatDistance(distance)} away`,
    }));
}

export type AdHocActionMode = { label: string; activateNow: boolean; variant: "field" | "tint" };

/** `Add & Go` arms the new stop at once (en route, or nothing armed); while ARRIVED with open visits it only joins the queue. */
export function adHocActionMode(state: TrackerState): AdHocActionMode {
  return switchLockReason(state) === null ? { label: "Add & Go", activateNow: true, variant: "field" } : { label: "Add to Queue", activateNow: false, variant: "tint" };
}

export const adHocAddedCopy = (name: string, armed: boolean): string =>
  armed ? `Added & heading to ${name}` : `${name} added to today's route — finish or divert your current stop to start`;

export type AdHocFeedback =
  | { kind: "SKIPPED_EARLIER"; stopId: string; message: string; canRevisit: boolean }
  | { kind: "BLOCKED"; message: string };

/** ALREADY_ON_ROUTE_DIVERTED offers a 1-tap revisit (unless ARRIVED elsewhere); every other refusal is a quiet inline message. */
export function adHocErrorFeedback(err: unknown, name: string, state: TrackerState | null): AdHocFeedback {
  if (!(err instanceof TrackerInputError)) return { kind: "BLOCKED", message: "Couldn't add this stop. Try again." };
  if (err.code === "ALREADY_ON_ROUTE_DIVERTED" && err.stopId) {
    return { kind: "SKIPPED_EARLIER", stopId: err.stopId, message: `${name} was skipped earlier today`, canRevisit: state !== null && switchLockReason(state) === null };
  }
  return { kind: "BLOCKED", message: err.message };
}
