import type { AsmHomeSource, EntityDetail, MorningPrefetchPayload, RoutePlan, RouteStop, RouteTarget } from "../../src/api/read-models";

export const TODAY = "2026-12-07";
export const USER_ID = "11111111-1111-4111-8111-111111111111";

let counter = 0;
/** Deterministic v4-shaped UUIDs (Zod v4 `z.uuid()` checks the version / variant nibbles). */
export const uuid = (): string => {
  counter += 1;
  return `00000000-0000-4000-8000-${String(counter).padStart(12, "0")}`;
};

export function target(overrides: Partial<RouteTarget> & { kind?: "DOCTOR" | "CHEMIST" } = {}): RouteTarget {
  const { kind = "DOCTOR", ...rest } = overrides;
  return {
    id: uuid(),
    target_type: kind,
    doctor_id: kind === "DOCTOR" ? uuid() : null,
    chemist_id: kind === "CHEMIST" ? uuid() : null,
    is_linked_chemist: false,
    status: "PLANNED",
    name: kind === "DOCTOR" ? "Dr. Mehta" : "Apollo Pharmacy",
    code: null,
    facility_type: null,
    clinic_name: null,
    address: null,
    latitude: null,
    longitude: null,
    total_visit_count: 0,
    questionnaire: null,
    ...rest,
  };
}

export function stop(sequence: number, targets: RouteTarget[], overrides: Partial<RouteStop> = {}): RouteStop {
  return { id: uuid(), sequence, origin: "ASM_PLANNED", status: "PLANNED", deviation_status: null, targets, ...overrides };
}

export function plan(stops: RouteStop[], overrides: Partial<RoutePlan> = {}): RoutePlan {
  return {
    id: uuid(),
    mr: { id: USER_ID, full_name: "Asha Rao", employee_code: "MR-001" },
    plan_date: TODAY,
    day_type: "WORKDAY",
    status: "PUBLISHED",
    route_started_at: null,
    navigation_started_at: null,
    route_ended_at: null,
    stops,
    ...overrides,
  };
}

export function payload(plans: RoutePlan[], overrides: Partial<MorningPrefetchPayload> = {}): MorningPrefetchPayload {
  return {
    ist_date: TODAY,
    route_plans: plans,
    products: [],
    territory: {
      role: "MR",
      areas: [
        {
          id: uuid(),
          code: "AR-1",
          name: "Andheri West",
          region: { id: uuid(), code: "R1", name: "Mumbai" },
          assigned_at: "2026-11-01T00:00:00.000Z",
          micro_areas: [
            { id: uuid(), name: "Lokhandwala" },
            { id: uuid(), name: "Versova" },
          ],
        },
      ],
    },
    entity_details: {},
    ...overrides,
  };
}

export const detail = (overrides: Partial<EntityDetail> = {}): EntityDetail => ({
  area_name: "Andheri West",
  micro_area_name: "Lokhandwala",
  customer_status: null,
  ...overrides,
});

export function asmSource(overrides: Partial<AsmHomeSource> = {}): AsmHomeSource {
  const mrA = uuid();
  const mrB = uuid();
  const mrC = uuid();
  return {
    ist_date: TODAY,
    team_today: {
      planned: 30,
      completed: 12,
      ad_hoc_pending: 2,
      mr_count: 3,
      mrs: [
        { mr_id: mrA, full_name: "Asha Rao", employee_code: "MR-001", assigned_area_count: 2, planned: 10, completed: 10, did_not_meet: 0, mr_diverted: 0 },
        { mr_id: mrB, full_name: "Bharat Shah", employee_code: "MR-002", assigned_area_count: 1, planned: 20, completed: 2, did_not_meet: 1, mr_diverted: 3 },
        { mr_id: mrC, full_name: "Chitra Nair", employee_code: "MR-003", assigned_area_count: 0, planned: 0, completed: 0, did_not_meet: 0, mr_diverted: 0 },
      ],
      mrs_truncated: false,
    },
    team_mtd: { planned: 120, completed: 90, did_not_meet: 10 },
    routes_today: [
      { mr_id: mrA, day_type: "WORKDAY", published: true, route_started_at: "2026-12-07T03:00:00.000Z", route_ended_at: "2026-12-07T10:00:00.000Z", stop_total: 10, stop_completed: 10 },
      { mr_id: mrB, day_type: "WORKDAY", published: true, route_started_at: "2026-12-07T03:30:00.000Z", route_ended_at: null, stop_total: 20, stop_completed: 2 },
    ],
    routes_truncated: false,
    entity_approvals: { pending: 4, has_more: false },
    link_approvals: { pending: 1, has_more: false },
    bell_cards: [],
    field_alerts: [],
    upcoming: [],
    upcoming_has_more: false,
    ...overrides,
  };
}

/** Area names per MR id, in the shape `mrAreasFromTerritory` produces (the fixture's first two MRs). */
export function asmMrAreas(source: AsmHomeSource): Record<string, string[]> {
  const [a, b] = source.team_today.mrs;
  return { ...(a ? { [a.mr_id]: ["Andheri West", "Bandra"] } : {}), ...(b ? { [b.mr_id]: ["Powai"] } : {}) };
}
