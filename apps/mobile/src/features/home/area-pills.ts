export type AreaCodeItem = { code: string; name: string };

export type AreaPills = {
  /** Primary Area code shown in the pill, e.g. `DEV-TST-01`; null when the MR has no Area. */
  primary: string | null;
  /** How many more Areas sit behind the `+N` badge. */
  extra: number;
  all: readonly AreaCodeItem[];
};

/** Primary Area code + `+N` overflow badge so multiple Areas never overflow a 360dp header row. */
export function resolveAreaPills(areas: readonly AreaCodeItem[]): AreaPills {
  const first = areas[0];
  return { primary: first ? first.code : null, extra: Math.max(0, areas.length - 1), all: areas };
}
