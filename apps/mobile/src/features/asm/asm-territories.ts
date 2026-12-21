import type { UserStatus } from "@dravya/shared";
import { ApiError, NetworkError } from "../../api/errors";
import type { AsmZoneArea, AsmZoneGroup } from "./asm-areas";
import { filterTeamRoster, type TeamRosterRow } from "./asm-team-roster";

/**
 * Pure view-model for the ASM `Territory & Handovers` screen and the MR status sheet (no React, unit-tested in Node):
 * summary counts, filter pills + search, the MR picker for Assign / Swap, confirmation copy and error messages.
 */

export type TerritoryStatusFilter = "ALL" | "OCCUPIED" | "VACANT";

export const TERRITORY_FILTERS: { value: TerritoryStatusFilter; label: string }[] = [
  { value: "ALL", label: "All" },
  { value: "OCCUPIED", label: "Occupied" },
  { value: "VACANT", label: "Vacant" },
];

/** Occupied means the server has an active MR on the Area; anything else is vacant. */
export function isAreaOccupied(area: Pick<AsmZoneArea, "mrId">): boolean {
  return area.mrId !== null;
}

export type TerritoryCounts = { total: number; occupied: number; vacant: number };

export function territoryCounts(groups: readonly AsmZoneGroup[]): TerritoryCounts {
  const areas = groups.flatMap((group) => group.areas);
  const occupied = areas.filter(isAreaOccupied).length;
  return { total: areas.length, occupied, vacant: areas.length - occupied };
}

/** Case-insensitive match on Area code, Area name or the assigned MR's name; a blank query matches everything. */
export function areaMatchesQuery(area: AsmZoneArea, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return [area.code ?? "", area.name, area.mrName ?? ""].some((value) => value.toLowerCase().includes(needle));
}

function matchesFilter(area: AsmZoneArea, filter: TerritoryStatusFilter): boolean {
  if (filter === "ALL") return true;
  return filter === "OCCUPIED" ? isAreaOccupied(area) : !isAreaOccupied(area);
}

/**
 * Zone groups narrowed by the pill and the search. With no pill and no search every zone stays (an empty zone still
 * shows); otherwise zones with no matching Area are dropped.
 */
export function filterTerritoryGroups(groups: readonly AsmZoneGroup[], filter: TerritoryStatusFilter, query: string): AsmZoneGroup[] {
  const narrowing = filter !== "ALL" || query.trim().length > 0;
  return groups
    .map((group) => ({ ...group, areas: group.areas.filter((area) => matchesFilter(area, filter) && areaMatchesQuery(area, query)) }))
    .filter((group) => !narrowing || group.areas.length > 0);
}

/** `BLR-JAY-01 (Jayanagar)`, or just the name when the Area has no separate code. */
export function areaRef(area: Pick<AsmZoneArea, "code" | "name">): string {
  return area.code ? `${area.code} (${area.name})` : area.name;
}

/** Direct-report MRs for the picker (MRs with no Area included), minus the Area's current MR, filtered by the search. */
export function assignCandidates(rows: readonly TeamRosterRow[], currentMrId: string | null, query: string): TeamRosterRow[] {
  return filterTeamRoster(
    rows.filter((row) => row.mrId !== currentMrId),
    query,
  );
}

export function swapConfirmMessage(area: Pick<AsmZoneArea, "code" | "name">, currentMrName: string, nextMrName: string): string {
  return `Move ${areaRef(area)} from ${currentMrName} to ${nextMrName}? ${currentMrName} will no longer see this area's doctors or chemists.`;
}

export function unassignConfirmMessage(area: Pick<AsmZoneArea, "code" | "name">, currentMrName: string): string {
  return `Make ${areaRef(area)} vacant? ${currentMrName} will no longer have access to this area.`;
}

/* -------------------------------------------------------------------------- */
/* Error messages                                                             */
/* -------------------------------------------------------------------------- */

export type MutationError = { message: string; /** The cached territory is out of date: refetch it. */ refresh: boolean };

const offline = (err: NetworkError, what: string): MutationError => ({
  message: err.timedOut ? "The connection timed out. Check your network and try again." : `No connection. ${what} needs internet, so connect and try again.`,
  refresh: false,
});

export function describeAreaAssignmentError(err: unknown): MutationError {
  if (err instanceof NetworkError) return offline(err, "Changing an area");
  if (err instanceof ApiError) {
    if (err.code === "MR_NOT_ACTIVE") return { message: "This MR is suspended and cannot be assigned an area.", refresh: false };
    if (err.code === "AREA_MR_CHANGED_CONCURRENTLY") return { message: "Area assignment changed — refreshing.", refresh: true };
    if (err.code === "MR_NOT_DIRECT_REPORT") return { message: "You can only assign MRs in your direct team.", refresh: false };
    if (err.code === "NOT_AN_MR") return { message: "Only MRs can be assigned an area.", refresh: false };
    if (err.code === "AREA_NOT_FOUND" || err.status === 404) return { message: "This area is no longer in your zone — refreshing.", refresh: true };
    if (err.status === 403) return { message: "You don't have permission to change this area.", refresh: false };
    if (err.status === 429) return { message: "Too many changes. Wait a minute and try again.", refresh: false };
  }
  return { message: "We couldn't update this area. Please try again.", refresh: false };
}

export function describeMrStatusError(err: unknown): MutationError {
  if (err instanceof NetworkError) return offline(err, "Changing an MR's status");
  if (err instanceof ApiError) {
    if (err.code === "SUSPENDED_BY_HIGHER_AUTHORITY") {
      return { message: "Suspended by a senior manager — only they can reactivate this MR.", refresh: false };
    }
    if (err.code === "USER_ALREADY_EXITED") return { message: "This MR has already been marked as exited.", refresh: true };
    if (err.code === "EXIT_REQUIRES_HIGHER_ROLE") return { message: "Only an RBM or above can mark an MR as exited. You can suspend the MR instead.", refresh: false };
    if (err.code === "NOT_DIRECT_MANAGER") return { message: "You can only change the status of MRs in your direct team.", refresh: false };
    if (err.code === "CANNOT_MODIFY_SELF") return { message: "You can't change your own status.", refresh: false };
    if (err.status === 429) return { message: "Too many changes. Wait a minute and try again.", refresh: false };
  }
  return { message: "We couldn't update this MR's status. Please try again.", refresh: false };
}

/* -------------------------------------------------------------------------- */
/* MR status (Suspend / Reactivate)                                           */
/* -------------------------------------------------------------------------- */

export type MrStatusAction = "SUSPEND" | "REACTIVATE";

/** The one status action an ASM can take on this MR, or null when the profile is read-only (exited). */
export function mrStatusAction(status: UserStatus): MrStatusAction | null {
  if (status === "ACTIVE") return "SUSPEND";
  if (status === "SUSPENDED") return "REACTIVATE";
  return null;
}

/** The manage (•••) menu shows for every MR who has not left the company. */
export function canManageMr(status: UserStatus): boolean {
  return mrStatusAction(status) !== null;
}

export const SUSPENDED_BANNER = "Suspended · Login paused — pending RBM exit or reactivation";

export const SUSPEND_CONFIRM_POINTS = [
  "Login access pauses immediately.",
  "All historical visits, POB and EOD reports stay 100% preserved.",
  "Marking them as Left Company permanently requires RBM approval. You can reassign their Area(s) anytime in Territory & Handovers.",
] as const;

export function reactivateConfirmMessage(mrName: string): string {
  return `Reactivate ${mrName}? Their login works again right away, with the same Areas they hold now.`;
}

export function statusChangedToast(action: MrStatusAction, mrName: string): string {
  return action === "SUSPEND" ? `${mrName} is suspended. Login is paused.` : `${mrName} is active again.`;
}
