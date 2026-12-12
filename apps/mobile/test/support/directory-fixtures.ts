import type { DirectoryChemist, DirectoryDoctor } from "../../src/features/directory/models";

let counter = 0;
const uuid = (): string => `00000000-0000-4000-8000-${String(++counter).padStart(12, "0")}`;

export const MICRO_AREA_A = "11111111-1111-4111-8111-111111111111";
export const MICRO_AREA_B = "22222222-2222-4222-8222-222222222222";
export const AREA_1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

const place = (microAreaId: string) => ({
  microAreaId,
  microAreaName: microAreaId === MICRO_AREA_A ? "Dev 4th Block" : "Dev 5th Block",
  areaId: AREA_1,
  areaCode: "DEV-TST-01",
  areaName: "Devanahalli Test",
  latitude: 12.97,
  longitude: 77.59,
  pinAccuracyMeters: 8,
  address: null,
  phone: null,
  whatsappNumber: null,
  email: null,
  visitsThisMonth: 0,
  totalCareerVisits: 0,
  lastVisitedAt: null,
});

export function doctor(overrides: Partial<DirectoryDoctor> = {}): DirectoryDoctor {
  return {
    ...place(MICRO_AREA_A),
    kind: "doctor",
    id: uuid(),
    code: "DR-0001",
    name: "Dr. Anita Rao",
    specialty: "Cardiologist",
    qualification: null,
    gender: null,
    opdWindow: null,
    medicalRegNumber: null,
    category: "A",
    facilityType: "FRONT_DOOR",
    facilityName: "Rao Heart Clinic",
    isDispensing: false,
    sharedFacilityId: null,
    status: "ACTIVE",
    isPending: false,
    localSync: null,
    totalVisitCount: 0,
    linkedChemists: [],
    pendingLinks: [],
    ...overrides,
  };
}

export function chemist(overrides: Partial<DirectoryChemist> = {}): DirectoryChemist {
  return {
    ...place(MICRO_AREA_A),
    kind: "chemist",
    id: uuid(),
    code: "CH-0001",
    name: "Sri Sai Medicals",
    ownerName: null,
    drugLicenseNumber: null,
    customerStatus: "NEW",
    linkedDoctorId: null,
    linkedDoctorName: null,
    linkedDoctors: [],
    status: "ACTIVE",
    isPending: false,
    localSync: null,
    totalVisitCount: 0,
    pendingLinks: [],
    ...overrides,
  };
}
