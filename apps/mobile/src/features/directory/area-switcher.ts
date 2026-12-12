/**
 * Multi-Area territory switcher (Directory header). An MR can be assigned several Areas; the Directory list and the
 * Territory Map always show exactly one of them (zero mixing). Pure helpers, no React.
 */

export type AreaOption = { id: string; code: string; name: string };

export const areaOptionLabel = (area: AreaOption): string => `${area.name} · ${area.code}`;

/** The chosen Area when it is still assigned, otherwise the first one (null when the MR has no Area yet). */
export function resolveActiveAreaId(areas: readonly AreaOption[], chosenId: string | null): string | null {
  if (areas.length === 0) return null;
  return areas.some((area) => area.id === chosenId) ? chosenId : areas[0]!.id;
}

/**
 * Header pill text: `DEV-TST-01` for a single Area, `BLR-JAY-01 + 1` (active code + the other Areas) for 2+ Areas,
 * null when there is nothing to show.
 */
export function areaPillLabel(areas: readonly AreaOption[], activeId: string | null): string | null {
  const active = areas.find((area) => area.id === activeId) ?? areas[0];
  if (!active) return null;
  return areas.length <= 1 ? active.code : `${active.code} + ${areas.length - 1}`;
}

/** Only an MR with 2+ Areas gets the chevron and the dropdown. */
export const isMultiArea = (areas: readonly AreaOption[]): boolean => areas.length > 1;

/**
 * Rows of the active Area only. With a single Area nothing is filtered (every row already belongs to it); with 2+ Areas a
 * row from any other Area, or with no resolvable Area, is dropped so Areas never mix.
 */
export function scopeToArea<T extends { areaId: string | null }>(rows: readonly T[], areas: readonly AreaOption[], activeId: string | null): T[] {
  if (!isMultiArea(areas) || activeId === null) return [...rows];
  return rows.filter((row) => row.areaId === activeId);
}
