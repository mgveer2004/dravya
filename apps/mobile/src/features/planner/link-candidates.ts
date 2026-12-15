export type LinkDirectoryDoctor = { id: string; full_name: string; clinic_name: string | null; status: string };
export type LinkDirectoryChemist = { id: string; name: string; owner_name: string | null; status: string };
export type LinkDirectory = { doctors: readonly LinkDirectoryDoctor[]; chemists: readonly LinkDirectoryChemist[] };

export type LinkCandidate = {
  type: "DOCTOR" | "CHEMIST";
  id: string;
  name: string;
  detail: string | null;
};

const HIDDEN = new Set(["REJECTED", "INACTIVE"]);

function hidden(status: string): boolean {
  return HIDDEN.has(status.trim().toUpperCase());
}

function matches(query: string, parts: readonly (string | null | undefined)[]): boolean {
  if (query.length === 0) return true;
  return parts.some((part) => (part ?? "").toLowerCase().includes(query));
}

function distinctDetail(name: string, detail: string | null | undefined): string | null {
  const trimmed = detail?.trim() ?? "";
  if (trimmed.length === 0 || trimmed.toLowerCase() === name.trim().toLowerCase()) return null;
  return trimmed;
}

/** Searchable doctors and chemists from the local caches. Rejected and inactive rows stay out. */
export function searchLinkCandidates(directory: LinkDirectory, query: string, limit = 20): LinkCandidate[] {
  const needle = query.trim().toLowerCase();
  const doctors: LinkCandidate[] = directory.doctors
    .filter((doctor) => !hidden(doctor.status) && matches(needle, [doctor.full_name, doctor.clinic_name]))
    .map((doctor) => ({ type: "DOCTOR", id: doctor.id, name: doctor.full_name, detail: distinctDetail(doctor.full_name, doctor.clinic_name) }));
  const chemists: LinkCandidate[] = directory.chemists
    .filter((chemist) => !hidden(chemist.status) && matches(needle, [chemist.name, chemist.owner_name]))
    .map((chemist) => {
      const name = chemist.owner_name?.trim() || chemist.name;
      return { type: "CHEMIST", id: chemist.id, name, detail: distinctDetail(name, chemist.name) };
    });
  return [...doctors, ...chemists].slice(0, limit);
}
