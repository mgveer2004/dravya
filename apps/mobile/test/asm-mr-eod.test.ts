import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MrSummaryResponseSchema, type CoachingNote, type EodDetail, type KpiCounts, type MrSummaryResponse } from "@dravya/shared";
import { ApiError, NetworkError } from "../src/api/errors";
import {
  asmMrEodQueryKey,
  buildAsmEodView,
  describeAsmEodError,
  formatCoachingNotes,
  MR_NOT_ON_TEAM_MESSAGE,
  resolveActiveMrMeta,
  resolveInitialEodDate,
  retryAsmEod,
} from "../src/features/asm/asm-mr-eod";
import type { TeamRosterRow } from "../src/features/asm/asm-team-roster";
import { eodSummaryStaleTime } from "../src/features/eod/report-loader";
import {
  AUTO_DIVERT_AT_END_ROUTE,
  AUTO_DIVERT_AT_END_ROUTE_MANAGER,
  buildEodView,
  EOD_LOAD_FAILED,
  visitDeviationBadge,
} from "../src/features/eod/screen-model";

const TODAY = "2026-12-18";
const MR_ID = "00000000-0000-4000-8000-000000000001";
const OTHER_MR = "00000000-0000-4000-8000-000000000002";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const kpi = (over: Partial<KpiCounts> = {}): KpiCounts => ({
  planned: 6,
  completed: 4,
  did_not_meet: 1,
  mr_diverted: 0,
  left_without_submit: 0,
  eod_auto_divert: 1,
  still_planned: 0,
  ad_hoc_approved: 1,
  ad_hoc_pending: 1,
  ad_hoc_rejected: 1,
  unanswered_warnings: 0,
  ...over,
});

type DoctorVisit = EodDetail["doctor_visits"][number];

function doctorVisit(n: number, over: Partial<DoctorVisit> = {}): DoctorVisit {
  return {
    visit_id: id(20 + n),
    visit_log_id: id(30 + n),
    doctor_id: id(40 + n),
    doctor_name: `Dr. Visit ${n}`,
    micro_area_name: "4th Block",
    outcome: "MET",
    visit_status: "ON_SITE",
    occurred_at: `${TODAY}T04:45:00.000Z`,
    core_summary: `Dev MR met Dr. Visit ${n}.`,
    private_note: null,
    is_ad_hoc: false,
    deviation_status: null,
    ...over,
  };
}

const managerDetail = (): EodDetail => ({
  day_header: {
    date: TODAY,
    area_names: ["Jayanagar"],
    route_plan_id: id(1),
    route_status: "COMPLETED",
    started_at: `${TODAY}T04:05:00.000Z`,
    ended_at: `${TODAY}T13:15:00.000Z`,
    eod_note: "Covered Jayanagar.",
  },
  day_kpis: { doctors_met: 3, doctors_did_not_meet: 1, chemists_audited: 1, chemists_did_not_meet: 0 },
  bag_rollup: { samples: [], pob: { doctor_total_inr: 0, chemist_total_inr: 0 } },
  doctor_visits: [
    doctorVisit(1, {
      private_note: "Prefers visits before 11 AM.",
      profiling_summary: [
        { question_code: "V1_Q1", question: "Primary specialty focus?", answer: "Diabetology" },
        { question_code: "V1_Q2", question: "Weekly patient load?", answer: "120+" },
      ],
    }),
    doctorVisit(2, { is_ad_hoc: true, deviation_status: "APPROVED", profiling_summary: [] }),
    doctorVisit(3, { is_ad_hoc: true, deviation_status: "UNAPPROVED_DEVIATION" }),
    doctorVisit(4, { is_ad_hoc: true, deviation_status: "REJECTED" }),
    doctorVisit(5, {
      doctor_name: null,
      outcome: "DID_NOT_MEET",
      visit_status: "DID_NOT_MEET",
      visit_log_id: null,
      is_ad_hoc: true,
      deviation_status: "INVALIDATED",
    }),
  ],
  chemist_audits: [
    {
      visit_id: id(51),
      audit_id: null,
      chemist_id: id(71),
      chemist_name: null,
      micro_area_name: "9th Block",
      outcome: "MET",
      visit_status: "ON_SITE",
      occurred_at: `${TODAY}T08:30:00.000Z`,
      audit_summary: "Dev MR audited the chemist.",
      is_ad_hoc: true,
      deviation_status: "REJECTED",
    },
  ],
  diverted_stops: [
    {
      target_id: id(81),
      visit_id: null,
      entity_type: "DOCTOR",
      entity_id: id(101),
      entity_name: null,
      micro_area_name: null,
      status: "EOD_AUTO_DIVERT",
      reason_code: "ROUTE_ENDED",
      reason: null,
      occurred_at: null,
    },
  ],
});

const coachingNote = (over: Partial<CoachingNote> = {}): CoachingNote => ({
  visit_id: id(21),
  visit_log_id: id(31),
  doctor_id: id(41),
  doctor_name: "Dr. Visit 1",
  mr_id: MR_ID,
  visit_stage: 2,
  code: "CX_1",
  message: "  Patient load and core time look inconsistent; worth a quick check-in.  ",
  occurred_at: `${TODAY}T04:45:00.000Z`,
  ...over,
});

function managerSummary(over: { coaching_notes?: CoachingNote[]; eod_detail?: EodDetail | null } = {}): MrSummaryResponse {
  const detail = over.eod_detail === undefined ? managerDetail() : over.eod_detail;
  return MrSummaryResponseSchema.parse({
    from: TODAY,
    to: TODAY,
    mr: { id: MR_ID, full_name: "Dev MR", employee_code: "EMP-001" },
    mr_count: 1,
    totals: kpi(),
    days: [{ date: TODAY, ...kpi() }],
    ...(over.coaching_notes ? { coaching_notes: over.coaching_notes } : {}),
    ...(detail ? { eod_detail: detail } : {}),
  });
}

const rosterRow = (over: Partial<TeamRosterRow> = {}): TeamRosterRow => ({
  mrId: MR_ID,
  fullName: "Asha Rao",
  initials: "AR",
  employeeCode: "EMP-777",
  areas: [{ code: "BLR-JAY-01", name: "Jayanagar" }],
  areaCodeLabel: "BLR-JAY-01",
  searchableAreas: ["BLR-JAY-01", "Jayanagar"],
  stats: { periodLabel: "Today", visitsMet: null, visitsPlanned: null, pobTotalInr: null, pobOrdersCount: null },
  ...over,
});

describe("Ad-hoc / deviation pills", () => {
  it("maps each deviation state to its exact label and tone", () => {
    assert.deepEqual(visitDeviationBadge(true, "APPROVED"), { label: "Ad-Hoc · Approved", tone: "info" });
    assert.deepEqual(visitDeviationBadge(true, "UNAPPROVED_DEVIATION"), { label: "Ad-Hoc · Pending", tone: "warning" });
    assert.deepEqual(visitDeviationBadge(true, "REJECTED"), { label: "Rejected · Excluded from POB", tone: "error" });
    assert.deepEqual(visitDeviationBadge(false, "REJECTED"), { label: "Rejected · Excluded from POB", tone: "error" });
    assert.deepEqual(visitDeviationBadge(true, "INVALIDATED"), { label: "Invalidated · Excluded", tone: "neutral" });
    assert.equal(visitDeviationBadge(false, null), null, "a planned visit gets no pill");
    assert.equal(visitDeviationBadge(true, null), null);
  });
});

describe("buildEodView manager mode", () => {
  const managerView = () => buildEodView(managerSummary(), TODAY, { viewer: { kind: "MANAGER", mrName: "Dev MR" } });

  it("keeps the MR's own view identical when no viewer (or the MR viewer) is given", () => {
    const response = managerSummary();
    const plain = buildEodView(response, TODAY);
    assert.deepEqual(buildEodView(response, TODAY, { viewer: "MR" }), plain);
    if (plain.kind !== "report") return assert.fail("expected a report");
    for (const card of [...plain.doctorVisits, ...plain.chemistAudits]) {
      for (const key of ["isAdHoc", "deviationStatus", "statusBadge", "profiling", "hasForm"]) assert.equal(key in card, false, key);
    }
    assert.equal(plain.doctorVisits[4]?.name, "Doctor (no longer in your territory)");
    assert.equal(plain.divertedStops[0]?.reason, AUTO_DIVERT_AT_END_ROUTE);
  });

  it("replaces the MR's first-person wording", () => {
    const view = managerView();
    if (view.kind !== "report") return assert.fail("expected a report");
    assert.equal(view.doctorVisits[4]?.name, "Doctor (no longer in Dev MR's territory)");
    assert.equal(view.chemistAudits[0]?.name, "Chemist (no longer in Dev MR's territory)");
    assert.equal(view.divertedStops[0]?.name, "Doctor (no longer in Dev MR's territory)");
    assert.equal(view.divertedStops[0]?.reason, AUTO_DIVERT_AT_END_ROUTE_MANAGER);
    assert.equal(AUTO_DIVERT_AT_END_ROUTE_MANAGER, "Auto-diverted when the route ended.");
    assert.doesNotMatch(JSON.stringify(view), /your territory|you ended/);

    const unnamed = buildEodView(managerSummary(), TODAY, { viewer: { kind: "MANAGER" } });
    assert.equal(unnamed.kind === "report" && unnamed.doctorVisits[4]?.name, "Doctor (no longer in MR's territory)");
  });

  it("keeps the MR's private note on doctor cards", () => {
    const view = managerView();
    if (view.kind !== "report") return assert.fail("expected a report");
    assert.equal(view.doctorVisits[0]?.note, "Prefers visits before 11 AM.");
    assert.equal(view.doctorVisits[1]?.note, null);
  });

  it("sets ad-hoc state, deviation status, badge and form presence on every doctor and chemist card", () => {
    const view = managerView();
    if (view.kind !== "report") return assert.fail("expected a report");
    assert.deepEqual(
      view.doctorVisits.map((card) => [card.isAdHoc, card.deviationStatus, card.statusBadge?.label ?? null, card.hasForm]),
      [
        [false, null, null, true],
        [true, "APPROVED", "Ad-Hoc · Approved", true],
        [true, "UNAPPROVED_DEVIATION", "Ad-Hoc · Pending", true],
        [true, "REJECTED", "Rejected · Excluded from POB", true],
        [true, "INVALIDATED", "Invalidated · Excluded", false],
      ],
    );
    assert.equal(view.doctorVisits[3]?.statusBadge?.tone, "error");
    assert.deepEqual(view.chemistAudits[0]?.statusBadge, { label: "Rejected · Excluded from POB", tone: "error" });
    assert.equal(view.chemistAudits[0]?.hasForm, false);
  });

  it("treats an older server without is_ad_hoc / deviation_status as a planned visit", () => {
    const detail = managerDetail();
    const { is_ad_hoc: _a, deviation_status: _d, ...legacy } = doctorVisit(9);
    detail.doctor_visits = [legacy];
    const view = buildEodView(managerSummary({ eod_detail: detail }), TODAY, { viewer: { kind: "MANAGER" } });
    if (view.kind !== "report") return assert.fail("expected a report");
    assert.deepEqual(
      [view.doctorVisits[0]?.isAdHoc, view.doctorVisits[0]?.deviationStatus, view.doctorVisits[0]?.statusBadge],
      [false, null, null],
    );
  });
});

describe("buildAsmEodView", () => {
  it("maps each doctor visit's filled questionnaire, empty when absent (Visit 10+ / Did Not Meet)", () => {
    const { view } = buildAsmEodView(managerSummary(), TODAY, "Dev MR");
    if (view.kind !== "report") return assert.fail("expected a report");
    assert.deepEqual(view.doctorVisits[0]?.profiling, [
      { questionCode: "V1_Q1", question: "Primary specialty focus?", answer: "Diabetology" },
      { questionCode: "V1_Q2", question: "Weekly patient load?", answer: "120+" },
    ]);
    assert.deepEqual(view.doctorVisits[1]?.profiling, []);
    assert.deepEqual(view.doctorVisits[4]?.profiling, []);
    assert.equal("profiling" in (view.chemistAudits[0] ?? {}), false, "chemist audits carry no questionnaire");
    assert.equal(view.doctorVisits[0]?.note, "Prefers visits before 11 AM.");
  });

  it("formats coaching notes when present and returns none otherwise", () => {
    const withNotes = buildAsmEodView(managerSummary({ coaching_notes: [coachingNote()] }), TODAY);
    assert.deepEqual(withNotes.coachingNotes, [
      {
        id: `${id(21)}:CX_1`,
        doctorName: "Dr. Visit 1",
        meta: "Visit 2 · 10:15 AM",
        message: "Patient load and core time look inconsistent; worth a quick check-in.",
      },
    ]);
    assert.deepEqual(buildAsmEodView(managerSummary(), TODAY).coachingNotes, []);
    assert.deepEqual(formatCoachingNotes(undefined), []);
    assert.equal(formatCoachingNotes([coachingNote({ doctor_name: null })])[0]?.doctorName, "Doctor (no longer visible)");
  });

  it("passes unavailable and no-route days through untouched", () => {
    assert.deepEqual(buildAsmEodView(managerSummary({ eod_detail: null }), TODAY).view, { kind: "unavailable" });
    const empty = managerDetail();
    empty.day_header = { ...empty.day_header, route_plan_id: null, route_status: "NO_ROUTE", started_at: null, ended_at: null, eod_note: null };
    empty.doctor_visits = [];
    empty.chemist_audits = [];
    empty.diverted_stops = [];
    assert.equal(buildAsmEodView(managerSummary({ eod_detail: empty }), TODAY).view.kind, "no-route");
  });
});

describe("ASM MR EOD helpers", () => {
  it("resolveInitialEodDate keeps a valid past day or today, clamps the future and falls back on junk", () => {
    assert.equal(resolveInitialEodDate("2026-12-10", TODAY), "2026-12-10");
    assert.equal(resolveInitialEodDate(TODAY, TODAY), TODAY);
    assert.equal(resolveInitialEodDate("2026-12-25", TODAY), TODAY, "a future day becomes today");
    assert.equal(resolveInitialEodDate("2025-01-01", TODAY), "2026-10-20", "older than the 60-day window pins to its first day");
    for (const junk of ["", "   ", "yesterday", "2026-02-30", "2026-13-01", "18-12-2026", undefined, null]) {
      assert.equal(resolveInitialEodDate(junk, TODAY), TODAY, String(junk));
    }
  });

  it("resolveActiveMrMeta prefers the cached roster row, then the report's own MR, then a safe fallback", () => {
    assert.deepEqual(resolveActiveMrMeta(MR_ID, [rosterRow()], null), {
      fullName: "Asha Rao",
      initials: "AR",
      areaCodeLabel: "BLR-JAY-01",
      employeeCode: "EMP-777",
    });
    assert.deepEqual(resolveActiveMrMeta(MR_ID, [], managerSummary()), {
      fullName: "Dev MR",
      initials: "DM",
      areaCodeLabel: null,
      employeeCode: "EMP-001",
    });
    assert.deepEqual(resolveActiveMrMeta(OTHER_MR, [rosterRow()], managerSummary()), {
      fullName: "MR",
      initials: "M",
      areaCodeLabel: null,
      employeeCode: null,
    }, "another MR's report or row never labels this one");
  });

  it("keys the query per MR and day, and reuses the EOD stale time", () => {
    assert.deepEqual(asmMrEodQueryKey(MR_ID, TODAY), ["asm-mr-eod", MR_ID, TODAY]);
    assert.notDeepEqual(asmMrEodQueryKey(MR_ID, TODAY), asmMrEodQueryKey(OTHER_MR, TODAY));
    assert.equal(eodSummaryStaleTime("2026-12-17", TODAY), Infinity);
  });

  it("a 403 / 404 is final with a clear message; network and 5xx failures retry", () => {
    assert.deepEqual(describeAsmEodError(new ApiError(403, "FORBIDDEN")), { message: MR_NOT_ON_TEAM_MESSAGE, canRetry: false });
    assert.deepEqual(describeAsmEodError(new ApiError(404, "MR_NOT_FOUND")), { message: MR_NOT_ON_TEAM_MESSAGE, canRetry: false });
    assert.deepEqual(describeAsmEodError(new NetworkError(false)), { message: EOD_LOAD_FAILED, canRetry: true });
    assert.equal(retryAsmEod(0, new ApiError(403, "FORBIDDEN")), false);
    assert.equal(retryAsmEod(0, new ApiError(503, "UNAVAILABLE")), true);
    assert.equal(retryAsmEod(2, new NetworkError(true)), false);
  });
});
