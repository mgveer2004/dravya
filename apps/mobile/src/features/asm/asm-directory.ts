import type { StateOption } from "../../api/directory-models";
import type { MyTerritoriesResponse } from "../../api/read-models";
import type { AreaOption } from "../directory/area-switcher";
import { buildDirectoryEntries, ENTITY_TYPE_FILTERS, filterEntries, type DirectoryEntry, type DirectoryFilters, type EntityTypeFilter } from "../directory/entries";
import { LINK_TIER_LABEL, type DirectoryChemist, type DirectoryDoctor, type LocalSync, type Submitter, type TieredLink } from "../directory/models";
import type { ApprovalCopy, SubmitNotice, SubmitOutcome } from "../directory/submit-entity";
import { buildTerritoryTree, type PickerArea, type PickerCity, type TerritoryTree } from "../directory/territory-picker";
import { formatZoneCode } from "./asm-areas";

/**
 * ASM Directory (pure, no React). The ASM sees every doctor and chemist across their zones, but:
 *  - the Approved views (All, Linked Pairs, Dispensing Doctors, Independent Chemists) hold ACTIVE rows only;
 *  - `My Pending` holds only the ASM's own PENDING_APPROVAL submissions plus this phone's queued ones. Team MRs'
 *    submissions are reviewed in the Approvals tab, never here.
 * An ASM's own submission is approved by their RBM (the ASM cannot approve or edit it), so every approval line says RBM.
 */

type AsmTerritory = Extract<MyTerritoriesResponse, { role: "ASM" }>;
type AsmZone = AsmTerritory["zones"][number];

const zonesOf = (territory: MyTerritoriesResponse | null | undefined): readonly AsmZone[] => (territory?.role === "ASM" ? territory.zones : []);

/** Every Back on an ASM Directory screen (Add, profiles) lands here when nothing is beneath it. */
export const ASM_DIRECTORY_HREF = "/(asm)/directory" as const;
export const resolveAsmBackFallback = (): typeof ASM_DIRECTORY_HREF => ASM_DIRECTORY_HREF;

/* -------------------------------------------------------------------------- */
/* Territory                                                                  */
/* -------------------------------------------------------------------------- */

/** Area switcher rows straight from the ASM's territory: exact id / code / name, vacant Areas included, server order. */
export function buildAsmAreaOptions(territory: MyTerritoriesResponse | null | undefined): AreaOption[] {
  const seen = new Set<string>();
  const options: AreaOption[] = [];
  for (const zone of zonesOf(territory)) {
    for (const area of zone.areas) {
      if (seen.has(area.id)) continue;
      seen.add(area.id);
      options.push({ id: area.id, code: area.code, name: area.name });
    }
  }
  return options;
}

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, "en", { sensitivity: "base" });

/**
 * The Add Doctor / Add Chemist territory tree from the ASM's zones (vacant Areas included). Each zone's region stands
 * in for the City. With the geography lists the State is filled in too; without them (offline) only the City shows,
 * and submitting still works because it needs the Micro-Area alone. Null when the ASM has no Area yet.
 */
export function buildAsmTerritoryTree(
  territory: MyTerritoriesResponse | null | undefined,
  geography: { states: readonly StateOption[]; cities: readonly PickerCity[] } | null = null,
): TerritoryTree | null {
  const zones = zonesOf(territory);
  const areas: PickerArea[] = [];
  const regionCities = new Map<string, PickerCity>();
  const seen = new Set<string>();
  for (const zone of zones) {
    if (!regionCities.has(zone.region.id)) regionCities.set(zone.region.id, { id: zone.region.id, name: zone.region.name ?? "", state_id: null });
    for (const area of zone.areas) {
      if (seen.has(area.id)) continue;
      seen.add(area.id);
      areas.push({ id: area.id, code: area.code, name: area.name, cityId: zone.region.id, microAreas: [...area.micro_areas].sort(byName) });
    }
  }
  if (areas.length === 0) return null;
  if (!geography) return { states: [], cities: [...regionCities.values()], areas };
  const known = new Map(geography.cities.map((city) => [city.id, city]));
  const cities = [...regionCities.values()].map((city) => known.get(city.id) ?? city);
  return buildTerritoryTree(geography.states, cities, areas);
}

/** The chosen Area while it is still one of the ASM's; otherwise null, which means All Areas. */
export function resolveAsmAreaId(areas: readonly AreaOption[], chosenId: string | null): string | null {
  if (areas.length === 1) return areas[0]!.id;
  return areas.some((area) => area.id === chosenId) ? chosenId : null;
}

/* -------------------------------------------------------------------------- */
/* Approved vs My Pending                                                     */
/* -------------------------------------------------------------------------- */

type ApprovalRow = { id: string; status: string; localSync: LocalSync | null; submittedBy?: Submitter | null };

export const isApprovedRow = (row: ApprovalRow): boolean => row.status === "ACTIVE" && row.localSync === null;

/**
 * The ASM's own row still waiting for the RBM: a server PENDING_APPROVAL row they submitted, or a local outbox preview
 * (this phone's database only ever holds the signed-in user's submissions: another user gets a fresh database).
 */
export function isOwnPendingRow(row: ApprovalRow, currentUserId: string | null): boolean {
  if (row.localSync !== null) return true;
  return row.status === "PENDING_APPROVAL" && currentUserId !== null && row.submittedBy?.id === currentUserId;
}

export type AsmDirectoryRecords = {
  approvedDoctors: DirectoryDoctor[];
  approvedChemists: DirectoryChemist[];
  myPendingDoctors: DirectoryDoctor[];
  myPendingChemists: DirectoryChemist[];
};

/** REJECTED, INACTIVE, PIN_REDROP_REQUIRED and team MRs' pending rows land in neither list. */
export function partitionAsmDirectoryRecords(input: {
  doctors: readonly DirectoryDoctor[];
  chemists: readonly DirectoryChemist[];
  currentUserId: string | null;
}): AsmDirectoryRecords {
  const { doctors, chemists, currentUserId } = input;
  return {
    approvedDoctors: doctors.filter(isApprovedRow),
    approvedChemists: chemists.filter(isApprovedRow),
    myPendingDoctors: doctors.filter((doctor) => isOwnPendingRow(doctor, currentUserId)),
    myPendingChemists: chemists.filter((chemist) => isOwnPendingRow(chemist, currentUserId)),
  };
}

const activeLinks = (links: readonly TieredLink[]): TieredLink[] => links.filter((link) => link.status === "ACTIVE");

const entryMemberIds = (entry: DirectoryEntry): string[] => {
  if (entry.type === "independent_chemist") return [entry.chemist.id];
  if (entry.type === "dispensing_doctor") return [entry.doctor.id];
  return [entry.doctor.id, ...entry.chemists.map((chemist) => chemist.id)];
};

export type AsmDirectoryEntries = { approved: DirectoryEntry[]; myPending: DirectoryEntry[] };

/**
 * Card lists for both views. Approved pairs only follow ACTIVE links (an MR's link request waiting in Approvals never
 * pairs two cards). My Pending keeps every card holding one of the ASM's own pending rows; an approved partner on such
 * a card is context only, so an own pending doctor linked to an approved chemist never reads as `Dispensing`.
 */
export function buildAsmDirectoryEntries(records: AsmDirectoryRecords): AsmDirectoryEntries {
  const approved = buildDirectoryEntries(
    records.approvedDoctors.map((doctor) => ({ ...doctor, linkedChemists: activeLinks(doctor.linkedChemists) })),
    records.approvedChemists.map((chemist) => ({ ...chemist, linkedDoctors: activeLinks(chemist.linkedDoctors) })),
  );
  const ownIds = new Set([...records.myPendingDoctors, ...records.myPendingChemists].map((row) => row.id));
  const combined = buildDirectoryEntries([...records.approvedDoctors, ...records.myPendingDoctors], [...records.approvedChemists, ...records.myPendingChemists]);
  return { approved, myPending: combined.filter((entry) => entryMemberIds(entry).some((id) => ownIds.has(id))) };
}

export const asmEntriesFor = (entries: AsmDirectoryEntries, type: EntityTypeFilter): DirectoryEntry[] =>
  type === "MY_PENDING" ? entries.myPending : entries.approved;

export const filterAsmEntries = (entries: AsmDirectoryEntries, filters: DirectoryFilters): DirectoryEntry[] =>
  filterEntries(asmEntriesFor(entries, filters.type), filters);

/** Entity-type menu counts: the four Approved views from the approved list, `My Pending` from the own-pending list. */
export function asmEntityTypeCounts(entries: AsmDirectoryEntries): Partial<Record<EntityTypeFilter, number>> {
  const counts: Partial<Record<EntityTypeFilter, number>> = {};
  for (const type of ENTITY_TYPE_FILTERS) counts[type] = filterAsmEntries(entries, { type, chip: "ALL", query: "" }).length;
  return counts;
}

/* -------------------------------------------------------------------------- */
/* Copy                                                                       */
/* -------------------------------------------------------------------------- */

export const ASM_DIRECTORY_COPY = {
  reviewer: "your RBM",
  reviewedBy: "Reviewed by your RBM",
  pendingApproval: "Pending RBM approval",
  pendingPill: "Pending RBM Approval",
  onlyRbmApproves: "Submitted for RBM approval — only your RBM can approve this entry.",
  addSubtitle: "Reviewed by your RBM — new entries can be visited once your RBM approves them.",
  myPendingBanner: "Entries you added, waiting for your RBM. Only your RBM can approve them.",
  doctorPendingNote: "The doctor is saved as Pending RBM approval and is not routable until your RBM approves it.",
  chemistPendingNote: "The chemist is saved as Pending RBM approval and is not routable until your RBM approves it.",
  missingMicroAreaNote: "Micro-Area missing? It has to be added to the Area first; reopen this screen once it is.",
  emptyApproved: "No approved doctors or chemists here yet.",
  emptyMyPending: "Nothing waiting for your RBM. Entries you add show here until they are approved.",
  noMatch: "Nothing matches these filters. Try clearing the search or choosing All.",
  linkRequestCaption: "Link request waiting for approval",
} as const;

/** Toast after Submit for Approval on the ASM Add screens. */
export function asmSubmitNotice(name: string, outcome: SubmitOutcome): SubmitNotice {
  const who = name.trim().replace(/\s+/g, " ") || "The entry";
  if (outcome.status === "QUEUED") {
    return { message: `No signal, so ${who} was saved securely on this phone. It is sent for RBM approval automatically once you are back online.`, tone: "info" };
  }
  if (!outcome.consentQueued) {
    return { message: `${who} was submitted for RBM approval. Consent could not be queued, so please re-confirm it with your RBM.`, tone: "warning" };
  }
  return { message: `${who} was submitted for RBM approval. Only your RBM can approve this entry.`, tone: "info" };
}

export function asmApprovalCopy(kind: "doctor" | "chemist"): ApprovalCopy {
  return {
    pendingNote: kind === "doctor" ? ASM_DIRECTORY_COPY.doctorPendingNote : ASM_DIRECTORY_COPY.chemistPendingNote,
    notice: asmSubmitNotice,
    reviewer: ASM_DIRECTORY_COPY.reviewer,
    missingMicroAreaNote: ASM_DIRECTORY_COPY.missingMicroAreaNote,
  };
}

/* -------------------------------------------------------------------------- */
/* Read-only profile                                                          */
/* -------------------------------------------------------------------------- */

export type AsmStatusTone = "success" | "warning" | "danger" | "info";

export type AsmProfileStatus = {
  label: string;
  tone: AsmStatusTone;
  /** One calm line under the pill explaining what the status means for the ASM. */
  detail: string;
  /** `Submitted by Asha Rao (MR)`; null when the API did not say. */
  submittedByLabel: string | null;
  /** Only for REJECTED rows with a stated reason. */
  rejectionReason: string | null;
};

const ROLE_LABEL: Record<string, string> = { MR: "MR", ASM: "ASM", RBM: "RBM", SENIOR_MANAGER: "Senior Manager", CEO: "CEO" };

const clean = (value: string | null | undefined): string | null => {
  const text = value?.replace(/\s+/g, " ").trim();
  return text ? text : null;
};

export function submittedByLabel(submitter: Submitter | null | undefined): string | null {
  const name = clean(submitter?.fullName);
  if (!submitter || !name) return null;
  return `Submitted by ${name} (${ROLE_LABEL[submitter.role] ?? submitter.role})`;
}

function statusLine(entity: ApprovalRow): Pick<AsmProfileStatus, "label" | "tone" | "detail"> {
  if (entity.localSync?.state === "PENDING_SYNC") {
    return { label: "Pending Sync", tone: "info", detail: "Saved on this phone. It is sent for RBM approval automatically once you are back online." };
  }
  if (entity.localSync?.state === "SYNC_FAILED") {
    return { label: "Sync Failed", tone: "danger", detail: entity.localSync.reason ?? "The server did not accept this entry. Please add it again." };
  }
  switch (entity.status) {
    case "ACTIVE":
      return { label: "Approved", tone: "success", detail: "Approved and ready to visit." };
    case "PENDING_APPROVAL":
      return entity.submittedBy?.role === "MR"
        ? { label: "Pending Approval", tone: "warning", detail: "Added by an MR in your team. Review it in the Approvals tab." }
        : { label: ASM_DIRECTORY_COPY.pendingPill, tone: "warning", detail: ASM_DIRECTORY_COPY.onlyRbmApproves };
    case "PIN_REDROP_REQUIRED":
      return { label: "Pin Redrop Required", tone: "warning", detail: "The GPS pin has to be dropped again before this entry can be approved." };
    case "REJECTED":
      return { label: "Rejected", tone: "danger", detail: "This entry was not approved and cannot be visited." };
    case "INACTIVE":
      return { label: "Inactive", tone: "info", detail: "This entry has been deactivated and cannot be visited." };
    default:
      return { label: entity.status, tone: "info", detail: "This entry cannot be visited yet." };
  }
}

/** Status pill, explanation, submitter and rejection reason for the read-only ASM profile header. */
export function asmProfileStatusMeta(entity: ApprovalRow & { rejectionReason?: string | null }): AsmProfileStatus {
  return {
    ...statusLine(entity),
    submittedByLabel: submittedByLabel(entity.submittedBy),
    rejectionReason: entity.status === "REJECTED" && entity.localSync === null ? clean(entity.rejectionReason) : null,
  };
}

export type AsmTerritoryRow = { key: "zone" | "area" | "micro_area"; label: string; value: string | null };

/** Zone / Area / Micro-Area for the profile's Territory card. The Zone comes from the ASM's own territory. */
export function asmTerritoryRows(
  place: Pick<DirectoryDoctor, "areaId" | "areaCode" | "areaName" | "microAreaName">,
  territory: MyTerritoriesResponse | null | undefined,
): AsmTerritoryRow[] {
  const zone = place.areaId === null ? undefined : zonesOf(territory).find((candidate) => candidate.areas.some((area) => area.id === place.areaId));
  const zoneValue = zone ? [formatZoneCode(zone), clean(zone.region.name)].filter((part): part is string => part !== null).join(" · ") : null;
  const areaValue = [clean(place.areaName), clean(place.areaCode)].filter((part): part is string => part !== null).join(" · ");
  return [
    { key: "zone", label: "Zone", value: zoneValue },
    { key: "area", label: "Area", value: areaValue || null },
    { key: "micro_area", label: "Micro-Area", value: clean(place.microAreaName) },
  ];
}

const joinDot = (parts: readonly (string | null)[]): string | null => {
  const kept = parts.map(clean).filter((part): part is string => part !== null);
  return kept.length > 0 ? kept.join(" · ") : null;
};

const LINK_PENDING = "Link pending approval";

/** Linked row subtitle on the ASM profile: `Cardiologist · Dev 4th Block`, plus `Link pending approval` when it is one. */
export function asmLinkedSubtitle(link: Pick<TieredLink, "status">, parts: readonly (string | null)[]): string | null {
  return joinDot([...parts, link.status === "PENDING_APPROVAL" ? LINK_PENDING : null]);
}

/** Plain-text link summary for accessibility labels and out-of-directory notes: `Primary · 35m · Indiranagar`. */
export function asmLinkSummary(link: Pick<TieredLink, "tier" | "distanceMeters" | "status">, place: string | null): string {
  const distance = Number.isFinite(link.distanceMeters) && link.distanceMeters > 0 ? `${Math.round(link.distanceMeters)}m` : null;
  return joinDot([LINK_TIER_LABEL[link.tier], distance, place, link.status === "PENDING_APPROVAL" ? LINK_PENDING : null]) ?? "";
}

export type AsmPinView = { pin: { latitude: number; longitude: number; accuracyMeters: number }; label: string };

/** The saved facility pin for the profile map: `12.97123, 77.59123 · 8m accuracy`; null when the row has no usable pin. */
export function asmPinView(place: Pick<DirectoryDoctor, "latitude" | "longitude" | "pinAccuracyMeters">): AsmPinView | null {
  const { latitude, longitude, pinAccuracyMeters } = place;
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || (latitude === 0 && longitude === 0)) return null;
  const accuracy = Number.isFinite(pinAccuracyMeters) && pinAccuracyMeters > 0 ? `${Math.round(pinAccuracyMeters)}m accuracy` : null;
  return {
    pin: { latitude, longitude, accuracyMeters: Number.isFinite(pinAccuracyMeters) ? pinAccuracyMeters : 0 },
    label: joinDot([`${latitude.toFixed(5)}, ${longitude.toFixed(5)}`, accuracy]) ?? "",
  };
}
