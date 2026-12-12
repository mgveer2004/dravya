import { DOCTOR_CATEGORIES, linkTierRank, SPECIALTIES, type ChemistLinkTier, type DoctorCategory } from "@dravya/shared";
import { CLINIC_TIER_FULL_LABEL, isDirectoryVisible, type DirectoryChemist, type DirectoryDoctor } from "./models";
import { chemistsLinkedTo } from "./profile";

/** A chemist inside a linked pair, carrying the tier of its link to that pair's doctor. */
export type PairChemist = DirectoryChemist & { linkTier: ChemistLinkTier; linkPending: boolean };

/**
 * The three connected-card shapes of the Directory (`Doctor -----> Chemist`):
 *  - linked_pair: a doctor with 1+ linked chemists (Primary first),
 *  - dispensing_doctor: a doctor with zero linked chemists (dispenses medicines from the clinic itself),
 *  - independent_chemist: a retail chemist linked to no doctor.
 */
export type DirectoryEntry =
  | { type: "linked_pair"; key: string; doctor: DirectoryDoctor; chemists: PairChemist[] }
  | { type: "dispensing_doctor"; key: string; doctor: DirectoryDoctor }
  | { type: "independent_chemist"; key: string; chemist: DirectoryChemist };

/* -------------------------------------------------------------------------- */
/* A -> Z ordering                                                            */
/* -------------------------------------------------------------------------- */

const compareText = (a: string, b: string): number => a.localeCompare(b, "en", { sensitivity: "base", numeric: true });

/** `Dr. Anita Rao` / `DR Anita Rao` / `Dr Anita Rao` all sort as `Anita Rao`, so the honorific never clusters the list. */
export const sortableName = (name: string): string =>
  name
    .trim()
    .replace(/^dr\.?\s+/i, "")
    .replace(/\s+/g, " ");

/** Case-insensitive A -> Z on the sortable name, then the full name and id so the order never depends on input order. */
export const compareByName = (a: { name: string; id: string }, b: { name: string; id: string }): number =>
  compareText(sortableName(a.name), sortableName(b.name)) || compareText(a.name, b.name) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * A pair's chemists: PRIMARY -> SECONDARY -> TERRITORY; inside a tier an approved chemist on an active link comes before
 * a pending one (a pending chemist never pushes an active Primary behind it), then A -> Z.
 */
export function comparePairChemists(a: PairChemist, b: PairChemist): number {
  const pendingRank = (chemist: PairChemist) => (chemist.isPending || chemist.linkPending ? 1 : 0);
  return linkTierRank(a.linkTier) - linkTierRank(b.linkTier) || pendingRank(a) - pendingRank(b) || compareByName(a, b);
}

const entryName = (entry: DirectoryEntry): { name: string; id: string } => (entry.type === "independent_chemist" ? entry.chemist : entry.doctor);

/** One deterministic A -> Z list: doctor cards by doctor name, independent chemists by shop name. */
const compareEntries = (a: DirectoryEntry, b: DirectoryEntry): number => compareByName(entryName(a), entryName(b));

/**
 * Pairs the (already RLS-scoped) doctors and chemists through the tiered links (a chemist serving several doctors
 * appears under each). Rejected / inactive rows are dropped. A chemist with no visible linked doctor (outside the MR's
 * territory, rejected, inactive) is shown as an independent chemist so it never silently disappears.
 */
export function buildDirectoryEntries(doctors: readonly DirectoryDoctor[], chemists: readonly DirectoryChemist[]): DirectoryEntry[] {
  const visibleDoctors = doctors.filter((doctor) => isDirectoryVisible(doctor.status));
  const visibleChemists = chemists.filter((chemist) => isDirectoryVisible(chemist.status));

  const linkedIds = new Set<string>();
  const entries: DirectoryEntry[] = [];
  for (const doctor of visibleDoctors) {
    const linked: PairChemist[] = [];
    for (const { link, partner } of chemistsLinkedTo(doctor, visibleChemists)) {
      if (partner === null) continue;
      linked.push({ ...partner, linkTier: link.tier, linkPending: link.status === "PENDING_APPROVAL" });
      linkedIds.add(partner.id);
    }
    entries.push(
      linked.length > 0
        ? { type: "linked_pair", key: `pair:${doctor.id}`, doctor, chemists: linked.sort(comparePairChemists) }
        : { type: "dispensing_doctor", key: `doctor:${doctor.id}`, doctor },
    );
  }
  for (const chemist of visibleChemists) {
    if (!linkedIds.has(chemist.id)) entries.push({ type: "independent_chemist", key: `chemist:${chemist.id}`, chemist });
  }
  return entries.sort(compareEntries);
}

/* -------------------------------------------------------------------------- */
/* `+1` chemist switcher (Linked Pair card)                                   */
/* -------------------------------------------------------------------------- */

/** Next / previous visible chemist of a pair, wrapping Primary -> Secondary -> Territory -> Primary. */
export function cycleIndex(current: number, count: number, step: 1 | -1 = 1): number {
  if (count <= 1) return 0;
  const safe = Number.isInteger(current) && current >= 0 && current < count ? current : 0;
  return (safe + step + count) % count;
}

/** Switcher pill text: `+1` / `+2` while on the Primary, `2/3` once the MR has cycled away from it. */
export function switcherLabel(index: number, count: number): string | null {
  if (count <= 1) return null;
  return index === 0 ? `+${count - 1}` : `${index + 1}/${count}`;
}

/** A horizontal swipe past this distance (and more sideways than vertical) flips to the next / previous chemist. */
export const SWIPE_THRESHOLD_DP = 28;

export function swipeStep(dx: number, dy: number): 1 | -1 | 0 {
  if (!Number.isFinite(dx) || !Number.isFinite(dy) || Math.abs(dx) < SWIPE_THRESHOLD_DP || Math.abs(dx) <= Math.abs(dy)) return 0;
  return dx < 0 ? 1 : -1;
}

/* -------------------------------------------------------------------------- */
/* Filters                                                                    */
/* -------------------------------------------------------------------------- */

export const ENTITY_TYPE_FILTERS = ["ALL", "LINKED_PAIRS", "DISPENSING_DOCTORS", "INDEPENDENT_CHEMISTS", "MY_PENDING"] as const;
export type EntityTypeFilter = (typeof ENTITY_TYPE_FILTERS)[number];

export const ENTITY_TYPE_OPTIONS: readonly { value: EntityTypeFilter; label: string; hint: string }[] = [
  { value: "ALL", label: "All Entities", hint: "Linked pairs, dispensing doctors and independent chemists" },
  { value: "LINKED_PAIRS", label: "Linked Pairs", hint: "Doctors with one or more linked chemists" },
  { value: "DISPENSING_DOCTORS", label: "Dispensing Doctors", hint: "Doctors with no linked chemist" },
  { value: "INDEPENDENT_CHEMISTS", label: "Independent Chemists", hint: "Retail chemists not linked to a doctor" },
  { value: "MY_PENDING", label: "My Pending", hint: "Added by you, waiting for ASM approval" },
];

export const ALL_CHIP = "ALL";
export const NEW_CHEMIST_CHIP = "NEW";
export const EXISTING_CHEMIST_CHIP = "EXISTING";

/** Always-offered filter chips: the first six canonical specialties; distinct specialties from the MR's data are appended. */
export const BASE_SPECIALTIES: readonly string[] = SPECIALTIES.slice(0, 6);

export type Chip = { value: string; label: string };

export const normalize = (text: string): string => text.trim().toLowerCase().replace(/\s+/g, " ");

/** Chemist chips for `Independent Chemists`; otherwise `All` + base specialties + every distinct specialty in the data. */
export function chipOptionsFor(type: EntityTypeFilter, entries: readonly DirectoryEntry[]): Chip[] {
  if (type === "INDEPENDENT_CHEMISTS") {
    return [
      { value: ALL_CHIP, label: "All" },
      { value: NEW_CHEMIST_CHIP, label: "New Chemist" },
      { value: EXISTING_CHEMIST_CHIP, label: "Existing Chemist" },
    ];
  }
  const seen = new Set<string>(BASE_SPECIALTIES.map(normalize));
  const extra: string[] = [];
  for (const entry of entries) {
    if (entry.type === "independent_chemist") continue;
    const specialty = entry.doctor.specialty?.trim();
    if (!specialty || seen.has(normalize(specialty))) continue;
    seen.add(normalize(specialty));
    extra.push(specialty);
  }
  extra.sort((a, b) => a.localeCompare(b, "en", { sensitivity: "base" }));
  return [{ value: ALL_CHIP, label: "All" }, ...[...BASE_SPECIALTIES, ...extra].map((label) => ({ value: label, label }))];
}

/** The active chip falls back to `All` when it no longer exists for the chosen entity type. */
export function resolveChip(type: EntityTypeFilter, chip: string, entries: readonly DirectoryEntry[]): string {
  return chipOptionsFor(type, entries).some((option) => option.value === chip) ? chip : ALL_CHIP;
}

export const isEntryPending = (entry: DirectoryEntry): boolean =>
  entry.type === "independent_chemist"
    ? entry.chemist.isPending
    : entry.doctor.isPending || (entry.type === "linked_pair" && entry.chemists.some((chemist) => chemist.isPending));

function matchesType(entry: DirectoryEntry, type: EntityTypeFilter): boolean {
  switch (type) {
    case "ALL":
      return true;
    case "LINKED_PAIRS":
      return entry.type === "linked_pair";
    case "DISPENSING_DOCTORS":
      return entry.type === "dispensing_doctor";
    case "INDEPENDENT_CHEMISTS":
      return entry.type === "independent_chemist";
    case "MY_PENDING":
      return isEntryPending(entry);
  }
}

function matchesChip(entry: DirectoryEntry, type: EntityTypeFilter, chip: string): boolean {
  if (chip === ALL_CHIP) return true;
  if (type === "INDEPENDENT_CHEMISTS") {
    return entry.type === "independent_chemist" && entry.chemist.customerStatus === chip;
  }
  if (entry.type === "independent_chemist") return false;
  return normalize(entry.doctor.specialty ?? "") === normalize(chip);
}

type Place = { microAreaName: string | null; areaCode: string | null; areaName: string | null };
const placeParts = (place: Place): (string | null)[] => [place.microAreaName, place.areaCode, place.areaName];
const joinParts = (parts: readonly (string | null)[]): string => normalize(parts.filter((part): part is string => part !== null).join(" "));

/** Everything a search word may hit on a doctor: name, code, specialty, clinic / hospital, Micro-Area name, Area code + name. */
export const doctorHaystack = (doctor: DirectoryDoctor): string =>
  joinParts([doctor.name, doctor.code, doctor.specialty, doctor.facilityName, ...placeParts(doctor)]);

/** Everything a search word may hit on a chemist: name, code, owner, Micro-Area name, Area code + name. */
export const chemistHaystack = (chemist: DirectoryChemist): string =>
  joinParts([chemist.name, chemist.code, chemist.ownerName, ...placeParts(chemist)]);

function searchHaystack(entry: DirectoryEntry): string {
  if (entry.type === "independent_chemist") return chemistHaystack(entry.chemist);
  const parts = [doctorHaystack(entry.doctor)];
  if (entry.type === "linked_pair") for (const chemist of entry.chemists) parts.push(chemistHaystack(chemist));
  return parts.join(" ");
}

/** A query split on whitespace: every word has to be found for a row to match. */
export const queryWords = (query: string): string[] => normalize(query).split(" ").filter((word) => word !== "");
export const matchesAllWords = (haystack: string, words: readonly string[]): boolean => words.every((word) => haystack.includes(word));

/* -------------------------------------------------------------------------- */
/* Clinic Tier (`Tier ▾` menu and `Class A` / `Clinic A` / `Tier A` search)    */
/* -------------------------------------------------------------------------- */

export type TierFilter = "ALL" | DoctorCategory;

export const TIER_FILTER_OPTIONS: readonly { value: TierFilter; label: string }[] = [
  { value: "ALL", label: "All Tiers" },
  ...DOCTOR_CATEGORIES.map((value) => ({ value, label: CLINIC_TIER_FULL_LABEL[value] })),
];

/** Independent chemists have no clinic tier, so the Tier filter does not apply (and is hidden) there. */
export const resolveTier = (type: EntityTypeFilter, tier: TierFilter): TierFilter => (type === "INDEPENDENT_CHEMISTS" ? "ALL" : tier);

const TIER_PHRASE = /\b(?:class|clinic|tier)[\s-]+([abc])\b/g;

/** Splits `Class A rao` into the tier phrase (`A`) and the remaining search words (`rao`). */
export function parseSearch(query: string): { words: string[]; tiers: DoctorCategory[] } {
  const text = normalize(query);
  const tiers = [...text.matchAll(TIER_PHRASE)].map((match) => match[1]!.toUpperCase() as DoctorCategory);
  return { words: queryWords(text.replace(TIER_PHRASE, " ")), tiers };
}

export type DirectoryFilters = { type: EntityTypeFilter; chip: string; query: string; tier?: TierFilter };

/** Every tier a doctor must have: the `Tier ▾` choice plus any tier named in the search. Empty means no tier filter. */
export function requiredTiers(filters: DirectoryFilters): DoctorCategory[] {
  const tier = filters.tier ?? "ALL";
  return [...parseSearch(filters.query).tiers, ...(tier === "ALL" ? [] : [tier])];
}

const matchesTiers = (entry: DirectoryEntry, tiers: readonly DoctorCategory[]): boolean =>
  tiers.length === 0 || (entry.type !== "independent_chemist" && tiers.every((tier) => entry.doctor.category === tier));

/**
 * Live filtering by entity type, specialty / customer-status chip, Clinic Tier and a free-text query. A tier phrase
 * in the query (`Class A`, `Clinic B`, `Tier C`) works like the `Tier ▾` menu: only doctors of that tier (and their
 * cards) remain. The other words must each appear somewhere in: doctor name, chemist name, specialty, facility name,
 * Micro-Area name or Area code (and the permanent codes).
 */
export function filterEntries(entries: readonly DirectoryEntry[], filters: DirectoryFilters): DirectoryEntry[] {
  const { words } = parseSearch(filters.query);
  const tiers = requiredTiers(filters);
  return entries.filter((entry) => {
    if (!matchesType(entry, filters.type) || !matchesChip(entry, filters.type, filters.chip) || !matchesTiers(entry, tiers)) return false;
    if (words.length === 0) return true;
    return matchesAllWords(searchHaystack(entry), words);
  });
}