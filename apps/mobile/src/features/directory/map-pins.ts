import type { DirectoryEntry } from "./entries";
import { formatPlace, type DirectoryChemist, type DirectoryDoctor } from "./models";

/** Pin palette (design system): gold Front Door / dispensing, crimson Main Gate, indigo chemists, amber pending. */
export const PIN_COLORS = {
  FRONT_DOOR: "#D4A426",
  MAIN_GATE: "#C83E32",
  CHEMIST: "#3655B3",
  PENDING: "#D97706",
} as const;

export type PinKind = "FRONT_DOOR" | "MAIN_GATE" | "CHEMIST";

export type MapPin = {
  id: string;
  kind: PinKind;
  /** Every member still waiting for approval: drawn amber and non-routable. */
  pending: boolean;
  color: string;
  title: string;
  subtitle: string;
  /** `Micro-Area · Area code`. */
  place: string;
  latitude: number;
  longitude: number;
  /** Doctors sharing this pin (Main Gate hospitals); 0 for chemists. */
  doctorCount: number;
  /** `Linked to Sri Sai Medicals` / `Linked to Dr. Rao`, or null. */
  linkedLabel: string | null;
  /** What `View Profile →` opens. */
  target: { type: "doctor" | "chemist"; id: string };
};

/** ~1.1 m resolution: doctors dropped on the same Main Gate pin share exactly the same fix. */
const coordKey = (latitude: number, longitude: number): string => `${latitude.toFixed(5)},${longitude.toFixed(5)}`;

const pinColor = (kind: PinKind, pending: boolean): string => (pending ? PIN_COLORS.PENDING : PIN_COLORS[kind]);

const listNames = (names: readonly string[]): string => {
  if (names.length <= 2) return names.join(" & ");
  return `${names.slice(0, 2).join(", ")} +${names.length - 2}`;
};

function doctorPins(doctors: readonly DirectoryDoctor[], chemistsByDoctor: ReadonlyMap<string, readonly DirectoryChemist[]>): MapPin[] {
  const pins: MapPin[] = [];
  const gateGroups = new Map<string, DirectoryDoctor[]>();

  for (const doctor of doctors) {
    if (doctor.facilityType === "MAIN_GATE") {
      const key = coordKey(doctor.latitude, doctor.longitude);
      gateGroups.set(key, [...(gateGroups.get(key) ?? []), doctor]);
      continue;
    }
    const linked = chemistsByDoctor.get(doctor.id) ?? [];
    pins.push({
      id: `doctor:${doctor.id}`,
      kind: "FRONT_DOOR",
      pending: doctor.isPending,
      color: pinColor("FRONT_DOOR", doctor.isPending),
      title: doctor.name,
      subtitle: [doctor.specialty, doctor.isPending ? "Pending Approval" : linked.length === 0 ? "Dispensing" : null].filter(Boolean).join(" · "),
      place: formatPlace(doctor),
      latitude: doctor.latitude,
      longitude: doctor.longitude,
      doctorCount: 1,
      linkedLabel: linked.length > 0 ? `Linked to ${listNames(linked.map((c) => c.name))}` : null,
      target: { type: "doctor", id: doctor.id },
    });
  }

  for (const [key, group] of gateGroups) {
    const first = group[0]!;
    const pending = group.every((doctor) => doctor.isPending);
    const linkedNames = group.flatMap((doctor) => (chemistsByDoctor.get(doctor.id) ?? []).map((chemist) => chemist.name));
    pins.push({
      id: `gate:${key}`,
      kind: "MAIN_GATE",
      pending,
      color: pinColor("MAIN_GATE", pending),
      title: first.facilityName ?? first.name,
      subtitle: group.length === 1 ? [first.specialty, pending ? "Pending Approval" : null].filter(Boolean).join(" · ") : `${group.length} doctors · ${listNames(group.map((d) => d.name))}`,
      place: formatPlace(first),
      latitude: first.latitude,
      longitude: first.longitude,
      doctorCount: group.length,
      linkedLabel: linkedNames.length > 0 ? `Linked to ${listNames([...new Set(linkedNames)])}` : null,
      target: { type: "doctor", id: first.id },
    });
  }
  return pins;
}

/** One pin per Front Door doctor, per Main Gate (doctors on the same fix merge), and per chemist. */
export function buildMapPins(entries: readonly DirectoryEntry[]): MapPin[] {
  const doctors = new Map<string, DirectoryDoctor>();
  const chemists = new Map<string, DirectoryChemist>();
  const chemistsByDoctor = new Map<string, DirectoryChemist[]>();

  for (const entry of entries) {
    if (entry.type === "independent_chemist") {
      chemists.set(entry.chemist.id, entry.chemist);
      continue;
    }
    doctors.set(entry.doctor.id, entry.doctor);
    if (entry.type === "linked_pair") {
      chemistsByDoctor.set(entry.doctor.id, entry.chemists);
      for (const chemist of entry.chemists) chemists.set(chemist.id, chemist);
    }
  }
  return pinsFor([...doctors.values()], [...chemists.values()], chemistsByDoctor);
}

/** Pins for an already pin-accurate selection (see `selectMapEntities`): exactly the given doctors and chemists, nothing else. */
export function buildMapPinsFor(selection: { doctors: readonly DirectoryDoctor[]; chemists: readonly DirectoryChemist[]; linkedChemistsByDoctor: ReadonlyMap<string, readonly DirectoryChemist[]> }): MapPin[] {
  return pinsFor(selection.doctors, selection.chemists, selection.linkedChemistsByDoctor);
}

function pinsFor(
  doctors: readonly DirectoryDoctor[],
  chemists: readonly DirectoryChemist[],
  chemistsByDoctor: ReadonlyMap<string, readonly DirectoryChemist[]>,
): MapPin[] {
  const pins = doctorPins(doctors, chemistsByDoctor);
  for (const chemist of chemists) {
    pins.push({
      id: `chemist:${chemist.id}`,
      kind: "CHEMIST",
      pending: chemist.isPending,
      color: pinColor("CHEMIST", chemist.isPending),
      title: chemist.name,
      subtitle: [chemist.customerStatus === "NEW" ? "New Chemist" : "Existing Chemist", chemist.isPending ? "Pending Approval" : null]
        .filter(Boolean)
        .join(" · "),
      place: formatPlace(chemist),
      latitude: chemist.latitude,
      longitude: chemist.longitude,
      doctorCount: 0,
      linkedLabel: chemist.linkedDoctorName ? `Linked to ${chemist.linkedDoctorName}` : null,
      target: { type: "chemist", id: chemist.id },
    });
  }
  return pins;
}

/* -------------------------------------------------------------------------- */
/* Camera                                                                     */
/* -------------------------------------------------------------------------- */

export type MapRegion = { latitude: number; longitude: number; latitudeDelta: number; longitudeDelta: number };

const MIN_DELTA = 0.01;
const EDGE_PADDING = 1.45;
/** Zoom of the fallback camera (about 9 km across). */
const FALLBACK_DELTA = 0.08;

const BENGALURU = { latitude: 12.9716, longitude: 77.5946 };

/**
 * Camera that fits every pin with padding. With no pins it centres on the MR's current GPS fix when known, otherwise on
 * Bengaluru. A single pin (or a tight cluster) never zooms tighter than ~1 km across.
 */
export function computeMapRegion(
  pins: readonly Pick<MapPin, "latitude" | "longitude">[],
  fallbackCenter: { latitude: number; longitude: number } | null = null,
): MapRegion {
  if (pins.length === 0) {
    const center = fallbackCenter ?? BENGALURU;
    return { ...center, latitudeDelta: FALLBACK_DELTA, longitudeDelta: FALLBACK_DELTA };
  }
  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLng = Infinity;
  let maxLng = -Infinity;
  for (const pin of pins) {
    minLat = Math.min(minLat, pin.latitude);
    maxLat = Math.max(maxLat, pin.latitude);
    minLng = Math.min(minLng, pin.longitude);
    maxLng = Math.max(maxLng, pin.longitude);
  }
  return {
    latitude: (minLat + maxLat) / 2,
    longitude: (minLng + maxLng) / 2,
    latitudeDelta: Math.max((maxLat - minLat) * EDGE_PADDING, MIN_DELTA),
    longitudeDelta: Math.max((maxLng - minLng) * EDGE_PADDING, MIN_DELTA),
  };
}
