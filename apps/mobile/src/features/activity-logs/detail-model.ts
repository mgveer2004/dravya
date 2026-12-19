import type { DirectoryEndpoints } from "../../api/directory-endpoints";
import {
  CLINIC_TIER_LABEL,
  isDirectoryVisible,
  LINK_TIER_LABEL,
  toDirectoryChemist,
  toDirectoryDoctor,
  type DirectoryChemist,
  type DirectoryDoctor,
} from "../directory/models";
import { chemistsLinkedTo } from "../directory/profile";
import { orderLinked } from "../directory/profile-view";
import type { ActivityEntity, ActivityEntityKind } from "./activity-logs-helpers";
import { MICRO_AREA_FALLBACK, typeLabel, type RecapTarget, type VisitRecapList } from "./screen-model";

export type DetailEntity = DirectoryDoctor | DirectoryChemist;

/** GET /api/doctors/:id or GET /api/chemists/:id, in the same shape the Directory (and the MR profile screens) read. */
export async function fetchDetailEntity(api: Pick<DirectoryEndpoints, "getDoctor" | "getChemist">, target: RecapTarget, signal: AbortSignal): Promise<DetailEntity> {
  return target.kind === "doctor" ? toDirectoryDoctor(await api.getDoctor(target.id, signal)) : toDirectoryChemist(await api.getChemist(target.id, signal));
}

/** The live row when it loaded, otherwise the cached Directory row (offline), otherwise null (header uses route params). */
export function resolveDetailEntity(
  target: RecapTarget,
  live: DetailEntity | null | undefined,
  doctors: readonly DirectoryDoctor[],
  chemists: readonly DirectoryChemist[],
): DetailEntity | null {
  if (live && live.kind === target.kind && live.id === target.id) return live;
  const rows: readonly DetailEntity[] = target.kind === "doctor" ? doctors : chemists;
  return rows.find((row) => row.id === target.id && row.localSync === null) ?? null;
}

/* -------------------------------------------------------------------------- */
/* Header card                                                                */
/* -------------------------------------------------------------------------- */

export type DetailBadge = { label: string; tone: "tier" | "new" | "existing" };
export type DetailFactKey = "clinic" | "specialty" | "owner" | "microArea" | "address";
export type DetailFact = { key: DetailFactKey; label: string; value: string };

export type DetailHeaderView = {
  kind: ActivityEntityKind;
  name: string;
  typeLabel: "Doctor" | "Chemist";
  /** Doctor: MR-visible clinic tier (`Class A`). Chemist: `Existing Customer` / `New Prospect`. Null when not captured. */
  badge: DetailBadge | null;
  facts: DetailFact[];
};

const clean = (value: string | null | undefined): string | null => {
  const text = value?.replace(/\s+/g, " ").trim();
  return text ? text : null;
};

const fact = (key: DetailFactKey, label: string, value: string | null): DetailFact[] => (value === null ? [] : [{ key, label, value }]);

/**
 * Name, type pill, badge and facts. Doctor: Clinic, Specialty, Micro-Area (the fields the MR Doctor Profile shows).
 * Chemist: Owner, Micro-Area, Address (the MR Chemist Profile's). Missing fields are left out, never `null` text.
 */
export function buildDetailHeader(target: RecapTarget, entity: DetailEntity | null, recaps: VisitRecapList | null): DetailHeaderView {
  const microArea = clean(entity?.microAreaName) ?? clean(target.microAreaName) ?? clean(recaps?.microAreaName) ?? (entity ? MICRO_AREA_FALLBACK : null);
  const name = clean(entity?.name) ?? clean(recaps?.entityName) ?? clean(target.name) ?? typeLabel(target.kind);
  const base = { kind: target.kind, name, typeLabel: typeLabel(target.kind) };

  if (entity?.kind === "doctor") {
    return {
      ...base,
      badge: entity.category ? { label: CLINIC_TIER_LABEL[entity.category], tone: "tier" } : null,
      facts: [...fact("clinic", "Clinic", clean(entity.facilityName)), ...fact("specialty", "Specialty", clean(entity.specialty)), ...fact("microArea", "Micro-Area", microArea)],
    };
  }
  if (entity?.kind === "chemist") {
    return {
      ...base,
      badge: entity.customerStatus === "EXISTING" ? { label: "Existing Customer", tone: "existing" } : { label: "New Prospect", tone: "new" },
      facts: [...fact("owner", "Owner", clean(entity.ownerName)), ...fact("microArea", "Micro-Area", microArea), ...fact("address", "Address", clean(entity.address))],
    };
  }
  return { ...base, badge: null, facts: fact("microArea", "Micro-Area", microArea) };
}

/* -------------------------------------------------------------------------- */
/* Linked Chemists (doctor only)                                              */
/* -------------------------------------------------------------------------- */

/**
 * ACTIVE linked chemists the MR can open (server rows in their Directory, so their visit history is in scope), PRIMARY ->
 * SECONDARY -> TERRITORY then nearest. Each row carries `Primary` / `Secondary` / `Territory` as its detail line.
 * Empty for a chemist or for a doctor with no such link, so the section is not rendered at all.
 */
export function buildLinkedChemistRows(entity: DetailEntity | null, chemists: readonly DirectoryChemist[]): ActivityEntity[] {
  if (entity?.kind !== "doctor") return [];
  const seen = new Set<string>();
  const rows: ActivityEntity[] = [];
  for (const { link, partner } of orderLinked(chemistsLinkedTo(entity, chemists))) {
    if (!partner || link.status !== "ACTIVE" || partner.localSync !== null || !isDirectoryVisible(partner.status) || seen.has(partner.id)) continue;
    seen.add(partner.id);
    rows.push({
      key: `linked-chemist:${partner.id}`,
      kind: "chemist",
      id: partner.id,
      name: partner.name,
      microAreaId: partner.microAreaId,
      microAreaName: clean(partner.microAreaName) ?? MICRO_AREA_FALLBACK,
      areaId: partner.areaId,
      areaName: partner.areaName,
      detail: LINK_TIER_LABEL[link.tier],
    });
  }
  return rows;
}
