import {
  chemistHaystack,
  doctorHaystack,
  filterEntries,
  matchesAllWords,
  parseSearch,
  requiredTiers,
  ALL_CHIP,
  type DirectoryEntry,
  type DirectoryFilters,
} from "./entries";
import type { DirectoryChemist, DirectoryDoctor } from "./models";

export type MapEntities = {
  doctors: DirectoryDoctor[];
  chemists: DirectoryChemist[];
  /** Every chemist a kept doctor is linked to (kept or not): only used to word the pin (`Dispensing`, `Linked to ...`). */
  linkedChemistsByDoctor: Map<string, DirectoryChemist[]>;
};

/**
 * The individual doctors and chemists the Territory Map may draw for the active Directory filters. Unlike the list (which
 * keeps a whole Doctor -> Chemist card when any member matches), the map is pin-accurate:
 *  - a search word must be found on the doctor / chemist itself, so searching one doctor's name never drags in its
 *    unrelated linked chemists (and vice versa);
 *  - a specialty chip or a Clinic Tier (`Tier ▾` or `Class A` in the search) only matches doctors (no chemist pins);
 *  - a New / Existing chip only matches chemists;
 *  - `My Pending` only keeps the pending members.
 * The caller scopes the entries to the active Area first, so the map never mixes Areas.
 */
export function selectMapEntities(entries: readonly DirectoryEntry[], filters: DirectoryFilters): MapEntities {
  const { words } = parseSearch(filters.query);
  const doctorsOnly = (filters.chip !== ALL_CHIP && filters.type !== "INDEPENDENT_CHEMISTS") || requiredTiers(filters).length > 0;
  const pendingOnly = filters.type === "MY_PENDING";

  const doctors = new Map<string, DirectoryDoctor>();
  const chemists = new Map<string, DirectoryChemist>();
  const linkedChemistsByDoctor = new Map<string, DirectoryChemist[]>();

  const keepDoctor = (doctor: DirectoryDoctor) => (!pendingOnly || doctor.isPending) && matchesAllWords(doctorHaystack(doctor), words);
  const keepChemist = (chemist: DirectoryChemist) =>
    !doctorsOnly && (!pendingOnly || chemist.isPending) && matchesAllWords(chemistHaystack(chemist), words);

  for (const entry of filterEntries(entries, filters)) {
    if (entry.type === "independent_chemist") {
      if (keepChemist(entry.chemist)) chemists.set(entry.chemist.id, entry.chemist);
      continue;
    }
    if (keepDoctor(entry.doctor)) {
      doctors.set(entry.doctor.id, entry.doctor);
      if (entry.type === "linked_pair") linkedChemistsByDoctor.set(entry.doctor.id, entry.chemists);
    }
    if (entry.type === "linked_pair") {
      for (const chemist of entry.chemists) if (keepChemist(chemist)) chemists.set(chemist.id, chemist);
    }
  }
  return { doctors: [...doctors.values()], chemists: [...chemists.values()], linkedChemistsByDoctor };
}
