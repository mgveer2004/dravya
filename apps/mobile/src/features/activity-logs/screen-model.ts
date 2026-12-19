import type { ChemistVisitRecapsResponse, DoctorVisitRecapsResponse } from "@dravya/shared";
import { ApiError, NetworkError } from "../../api/errors";
import type { MyTerritoriesResponse } from "../../api/read-models";
import { CHEMIST_STATUS_LABEL, CLINIC_TIER_LABEL, isDirectoryVisible, type DirectoryChemist, type DirectoryDoctor } from "../directory/models";
import {
  clampRecapIndex,
  formatRecapDate,
  formatRecapTime,
  recapCounterLabel,
  recapStepState,
  type ActivityEntity,
  type ActivityEntityKind,
} from "./activity-logs-helpers";

export const NO_ENTITIES_TITLE = "No assigned entities yet";
export const NO_ENTITIES_MESSAGE = "Approved doctors and chemists in your Areas will appear here.";
export const NO_MATCHES_TITLE = "No matches for this filter";
export const NO_MATCHES_MESSAGE = "Try another Micro-Area, switch to All, or clear the search.";
export const LIST_LOAD_FAILED = "We couldn't load your doctors and chemists. Check your connection and try again.";
export const LIST_FROM_CACHE = "You're offline. Showing your last saved list.";
export const MICRO_AREA_FALLBACK = "Unassigned Micro-Area";
export const TERRITORY_FALLBACK = "Your Territory";
export const RECAP_OFFLINE = "You're offline. Visit history needs an internet connection.";
export const RECAP_LOAD_FAILED = "Couldn't load visit history. Try again.";

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/* -------------------------------------------------------------------------- */
/* Entity rows + territory header                                             */
/* -------------------------------------------------------------------------- */

function doctorDetail(doctor: DirectoryDoctor): string | null {
  const parts = [doctor.specialty?.trim() || null, doctor.category ? CLINIC_TIER_LABEL[doctor.category] : null].filter((part): part is string => part !== null);
  return parts.length > 0 ? parts.join(" · ") : null;
}

/**
 * Server doctors and chemists the MR can see (the Directory's visible statuses). Rows that exist only in this phone's
 * outbox have no server id yet, so they have no visit history and are left out.
 */
export function buildActivityEntities(doctors: readonly DirectoryDoctor[], chemists: readonly DirectoryChemist[]): ActivityEntity[] {
  const place = (row: DirectoryDoctor | DirectoryChemist) => ({
    microAreaId: row.microAreaId,
    microAreaName: row.microAreaName?.trim() || MICRO_AREA_FALLBACK,
    areaId: row.areaId,
    areaName: row.areaName,
  });
  const keep = (row: DirectoryDoctor | DirectoryChemist) => row.localSync === null && isDirectoryVisible(row.status);
  return [
    ...doctors.filter(keep).map((doctor): ActivityEntity => ({ key: `doctor:${doctor.id}`, kind: "doctor", id: doctor.id, name: doctor.name, ...place(doctor), detail: doctorDetail(doctor) })),
    ...chemists
      .filter(keep)
      .map((chemist): ActivityEntity => ({
        key: `chemist:${chemist.id}`,
        kind: "chemist",
        id: chemist.id,
        name: chemist.name,
        ...place(chemist),
        detail: `${CHEMIST_STATUS_LABEL[chemist.customerStatus]} customer`,
      })),
  ];
}

export type TerritoryHeaderView = { title: string; summary: string };

/** Assigned Area names (from GET /api/my-territories, else the entities' own Areas) and the list's counts. */
export function buildTerritoryHeader(territory: MyTerritoriesResponse | null, entities: readonly ActivityEntity[]): TerritoryHeaderView {
  const assigned = territory?.role === "MR" ? territory.areas.map((area) => area.name) : [];
  const fromEntities = [...new Set(entities.map((entity) => entity.areaName).filter((name): name is string => !!name))].sort();
  const names = assigned.length > 0 ? assigned : fromEntities;
  const doctors = entities.filter((entity) => entity.kind === "doctor").length;
  const chemists = entities.length - doctors;
  const microAreas = new Set(entities.map((entity) => entity.microAreaId)).size;
  return {
    title: names.length > 0 ? names.join(" · ") : TERRITORY_FALLBACK,
    summary:
      entities.length === 0
        ? "No doctors or chemists yet"
        : `${plural(microAreas, "Micro-Area", "Micro-Areas")} · ${plural(doctors, "doctor", "doctors")} · ${plural(chemists, "chemist", "chemists")}`,
  };
}

export type ActivityListState = "loading" | "error" | "empty" | "no-matches" | "list";

/** Loading only before anything (live or cached) is known; an error only when nothing could be shown. */
export function resolveListState(input: { loading: boolean; failed: boolean; total: number; shown: number }): ActivityListState {
  if (input.total === 0 && input.loading) return "loading";
  if (input.total === 0 && input.failed) return "error";
  if (input.total === 0) return "empty";
  return input.shown === 0 ? "no-matches" : "list";
}

export const typeLabel = (kind: ActivityEntityKind): "Doctor" | "Chemist" => (kind === "doctor" ? "Doctor" : "Chemist");

/* -------------------------------------------------------------------------- */
/* Visit recaps                                                               */
/* -------------------------------------------------------------------------- */

export type RecapTarget = { kind: ActivityEntityKind; id: string; name: string; microAreaName: string | null };

export type VisitRecapEntry = { visitId: string; occurredAt: string; outcome: "MET" | "DID_NOT_MEET"; summary: string; note: string | null };

/** Doctor and chemist recaps in one shape, newest first as served. */
export type VisitRecapList = { entityId: string; entityName: string; microAreaName: string | null; recaps: VisitRecapEntry[] };

const textOrNull = (value: string | null): string | null => {
  const trimmed = value?.trim() ?? "";
  return trimmed.length > 0 ? trimmed : null;
};

export function fromDoctorRecaps(response: DoctorVisitRecapsResponse): VisitRecapList {
  return {
    entityId: response.doctor_id,
    entityName: response.doctor_name,
    microAreaName: response.micro_area_name,
    recaps: response.recaps.map((recap) => ({
      visitId: recap.visit_id,
      occurredAt: recap.occurred_at,
      outcome: recap.outcome,
      summary: recap.core_summary,
      note: textOrNull(recap.private_note),
    })),
  };
}

export function fromChemistRecaps(response: ChemistVisitRecapsResponse): VisitRecapList {
  return {
    entityId: response.chemist_id,
    entityName: response.chemist_name,
    microAreaName: response.micro_area_name,
    recaps: response.recaps.map((recap) => ({
      visitId: recap.visit_id,
      occurredAt: recap.occurred_at,
      outcome: recap.outcome,
      summary: recap.audit_summary,
      note: null,
    })),
  };
}

export type RecapTone = "success" | "warning";

export type RecapCardView = {
  visitId: string;
  dateText: string;
  timeText: string;
  counterText: string;
  outcome: { label: string; tone: RecapTone };
  summary: string;
  note: string | null;
  canGoOlder: boolean;
  canGoNewer: boolean;
};

/** The card at `index` (0 = latest); null when there is no visit to show. */
export function buildRecapCard(list: VisitRecapList, index: number): RecapCardView | null {
  const total = list.recaps.length;
  if (total === 0) return null;
  const current = clampRecapIndex(index, total);
  const recap = list.recaps[current];
  if (!recap) return null;
  return {
    visitId: recap.visitId,
    dateText: formatRecapDate(recap.occurredAt),
    timeText: formatRecapTime(recap.occurredAt),
    counterText: recapCounterLabel(current, total),
    outcome: recap.outcome === "MET" ? { label: "Met", tone: "success" } : { label: "Did Not Meet", tone: "warning" },
    summary: recap.summary,
    note: recap.note,
    ...recapStepState(current, total),
  };
}

export const emptyRecapMessage = (kind: ActivityEntityKind): string => `No visits recorded for this ${kind} yet.`;

/** Plain-language reason a recap request failed (never the raw error). */
export function recapErrorMessage(err: unknown, kind: ActivityEntityKind): string {
  if (err instanceof NetworkError) return RECAP_OFFLINE;
  if (err instanceof ApiError && err.status === 404) return `This ${kind} is no longer in your territory.`;
  return RECAP_LOAD_FAILED;
}
