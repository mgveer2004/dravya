import type { CreateUserResponse } from "@dravya/shared";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ApiError, NetworkError } from "../src/api/errors";
import type { MyTerritoriesResponse } from "../src/api/read-models";
import {
  ALL_OCCUPIED_NOTE,
  areaChipLabel,
  assignAreasSequentially,
  buildAddMrOutcome,
  describeAddMrError,
  emailSentNote,
  extractVacantAreas,
  formatMrCredentialsShareText,
  partitionStillVacant,
  validateAddMrForm,
  vacantAreasNotice,
} from "../src/features/asm/asm-add-mr";
import { asmZoneSummary, type AsmZoneArea } from "../src/features/asm/asm-areas";
import type { TeamRosterRow } from "../src/features/asm/asm-team-roster";
import {
  assignCandidates,
  canManageMr,
  describeAreaAssignmentError,
  describeMrStatusError,
  filterTerritoryGroups,
  mrStatusAction,
  swapConfirmMessage,
  territoryCounts,
  unassignConfirmMessage,
} from "../src/features/asm/asm-territories";
import { uuid } from "./support/home-fixtures";

type AsmTerritory = Extract<MyTerritoriesResponse, { role: "ASM" }>;
type Area = AsmTerritory["zones"][number]["areas"][number];

const ASHA = { id: uuid(), full_name: "Asha Rao", employee_code: "DRV-0007" };
const BHARAT = { id: uuid(), full_name: "Bharat Shah", employee_code: "DRV-0009" };

const area = (code: string, name: string, mr: { id: string; full_name: string; employee_code: string | null } | null): Area => ({
  id: uuid(),
  code,
  name,
  micro_areas: [],
  mr,
  needs_mr: mr === null,
});

const territory = (...zones: Area[][]): AsmTerritory => ({
  role: "ASM",
  zones: zones.map((areas, index) => ({ id: uuid(), name: `Zone ${index + 1}`, region: { id: uuid(), code: "BLR", name: "Bengaluru" }, areas })),
});

const jay = area("BLR-JAY-01", "Jayanagar", ASHA);
const btm = area("BLR-BTM-02", "BTM Layout", null);
const kor = area("BLR-KOR-03", "Koramangala", BHARAT);
const hsr = area("BLR-HSR-04", "HSR Layout", null);
const mixed = territory([jay, btm, kor], [hsr]);

describe("validateAddMrForm", () => {
  it("accepts valid input and emits exactly the CreateUserRequestSchema body", () => {
    const result = validateAddMrForm({ fullName: "  Asha   Rao ", phone: "9876543210", email: "  Asha.Rao@Example.COM " });
    assert.deepEqual(result, { ok: true, body: { full_name: "Asha Rao", email: "asha.rao@example.com", phone: "+919876543210" } });
  });

  it("normalizes every common Indian mobile format to +91XXXXXXXXXX", () => {
    for (const phone of ["9876543210", "+91 98765 43210", "+91-98765-43210", "09876543210", "919876543210"]) {
      const result = validateAddMrForm({ fullName: "Asha Rao", phone, email: "asha@example.com" });
      assert.ok(result.ok, phone);
      assert.equal(result.body.phone, "+919876543210", phone);
    }
  });

  it("rejects short or overlong names, bad email and bad phone, field by field", () => {
    const bad = validateAddMrForm({ fullName: "A", phone: "12345", email: "not-an-email" });
    assert.equal(bad.ok, false);
    assert.ok(!bad.ok && bad.errors.fullName && bad.errors.phone && bad.errors.email);

    const long = validateAddMrForm({ fullName: "A".repeat(121), phone: "9876543210", email: "a@b.co" });
    assert.ok(!long.ok && long.errors.fullName && !long.errors.phone && !long.errors.email);

    for (const phone of ["5876543210", "98765 4321", "+1 9876543210", ""]) {
      const result = validateAddMrForm({ fullName: "Asha Rao", phone, email: "asha@example.com" });
      assert.ok(!result.ok && result.errors.phone, phone);
    }
    const blankEmail = validateAddMrForm({ fullName: "Asha Rao", phone: "9876543210", email: "  " });
    assert.ok(!blankEmail.ok && blankEmail.errors.email);
  });
});

describe("extractVacantAreas", () => {
  it("returns only needsMr === true Areas, labelled `CODE · Name`", () => {
    const vacant = extractVacantAreas(mixed);
    assert.deepEqual(
      vacant.map((a) => [a.id, a.label]),
      [
        [btm.id, "BLR-BTM-02 · BTM Layout"],
        [hsr.id, "BLR-HSR-04 · HSR Layout"],
      ],
    );
    assert.equal(vacantAreasNotice(mixed), null);
  });

  it("is empty when every Area is occupied, with the calm all-assigned note", () => {
    const full = territory([jay, kor]);
    assert.deepEqual(extractVacantAreas(full), []);
    assert.equal(vacantAreasNotice(full), "ALL_OCCUPIED");
    assert.match(ALL_OCCUPIED_NOTE, /You can add this MR now and assign or swap an area later\./);
  });

  it("never offers an Area that still has an MR, even with a blank MR name", () => {
    const ghost = area("BLR-GHO-05", "Ghost", { id: uuid(), full_name: "  ", employee_code: null });
    assert.deepEqual(extractVacantAreas(territory([ghost])), []);
  });

  it("is empty before the territory is known and for an empty zone", () => {
    assert.deepEqual(extractVacantAreas(null), []);
    assert.equal(vacantAreasNotice(null), null);
    assert.equal(vacantAreasNotice(territory([])), "NO_AREAS");
  });

  it("drops a selected Area another MR took meanwhile, and keeps the selection without a fresh read", () => {
    const selected = extractVacantAreas(mixed);
    const fresh = territory([jay, { ...btm, mr: BHARAT, needs_mr: false }, kor], [hsr]);
    const { stillVacant, taken } = partitionStillVacant(selected, fresh);
    assert.deepEqual(stillVacant.map((a) => a.id), [hsr.id]);
    assert.deepEqual(taken.map((a) => a.id), [btm.id]);
    assert.deepEqual(partitionStillVacant(selected, null).stillVacant, selected);
  });

  it("assigns sequentially and keeps going past a failure", async () => {
    const calls: string[] = [];
    const summary = await assignAreasSequentially(
      extractVacantAreas(mixed),
      async (areaId) => {
        calls.push(areaId);
        if (areaId === btm.id) throw new ApiError(409, "AREA_MR_CHANGED_CONCURRENTLY");
      },
      (err) => describeAreaAssignmentError(err).message,
    );
    assert.deepEqual(calls, [btm.id, hsr.id]);
    assert.deepEqual(summary.assigned.map((a) => a.id), [hsr.id]);
    assert.deepEqual(summary.failed.map((f) => [f.area.id, f.reason]), [[btm.id, "Area assignment changed — refreshing."]]);
  });
});

const created = (overrides: Partial<CreateUserResponse> = {}): CreateUserResponse => ({
  user: {
    id: uuid(),
    employee_code: "DRV-0042",
    full_name: "Chitra Iyer",
    email: "chitra@example.com",
    phone: "+919876543210",
    role: "MR",
    status: "ACTIVE",
    manager_id: uuid(),
    must_change_password: true,
    created_at: "2026-12-21T04:46:00.000Z",
  },
  temporary_password: "Tmp#7kQ2-xY",
  email_delivery: { sent: false, mode: "dev_noop" },
  ...overrides,
});

describe("Add MR outcome and credentials", () => {
  it("shows the one-time password only when the welcome email was not sent", () => {
    const unsent = buildAddMrOutcome(created());
    assert.equal(unsent.mode, "CREDENTIALS");
    assert.equal(unsent.temporaryPassword, "Tmp#7kQ2-xY");
    assert.equal(unsent.loginId, "DRV-0042");

    const sent = buildAddMrOutcome(created({ temporary_password: undefined, email_delivery: { sent: true, mode: "resend" } }));
    assert.equal(sent.mode, "EMAIL_SENT");
    assert.equal(sent.temporaryPassword, null);
    assert.equal(emailSentNote(sent.email), "Welcome email sent to chitra@example.com with login ID and temporary password.");

    const echoed = buildAddMrOutcome(created({ email_delivery: { sent: true, mode: "smtp" } }));
    assert.equal(echoed.temporaryPassword, null, "a delivered email never surfaces a password");
  });

  it("keeps the created MR and lists Areas that still need manual assignment", () => {
    const [first, second] = extractVacantAreas(mixed);
    assert.ok(first && second);
    const outcome = buildAddMrOutcome(created(), { assigned: [first], failed: [{ area: second, reason: "This MR is suspended and cannot be assigned an area." }] });
    assert.equal(outcome.fullName, "Chitra Iyer");
    assert.deepEqual(outcome.assignedAreas, ["BLR-BTM-02 · BTM Layout"]);
    assert.deepEqual(outcome.failedAreas.map((f) => f.label), ["BLR-HSR-04 · HSR Layout"]);
  });

  it("share text carries name, employee code and temporary password, with or without Areas", () => {
    const text = formatMrCredentialsShareText({ fullName: "Chitra Iyer", employeeCode: "DRV-0042", temporaryPassword: "Tmp#7kQ2-xY", areas: [] });
    assert.match(text, /Name: Chitra Iyer/);
    assert.match(text, /Login ID: DRV-0042/);
    assert.match(text, /Temporary password: Tmp#7kQ2-xY/);
    assert.equal(text.includes("Area"), false);
    const withAreas = formatMrCredentialsShareText({ fullName: "Chitra Iyer", employeeCode: null, email: "chitra@example.com", temporaryPassword: "x", areas: ["BLR-BTM-02 · BTM Layout"] });
    assert.match(withAreas, /Login ID: chitra@example\.com/);
    assert.match(withAreas, /Area: BLR-BTM-02 · BTM Layout/);
    assert.doesNotThrow(() => formatMrCredentialsShareText({ fullName: "X", employeeCode: null, temporaryPassword: "y" }));
  });

  it("maps create errors calmly", () => {
    assert.deepEqual(describeAddMrError(new ApiError(409, "EMAIL_ALREADY_EXISTS")), {
      message: "An account with this email or mobile number already exists.",
      field: "email",
    });
    assert.match(describeAddMrError(new ApiError(400, "VALIDATION_ERROR")).message, /Check the name, mobile number and email/);
    assert.match(describeAddMrError(new NetworkError(false)).message, /No connection/);
    assert.match(describeAddMrError(new NetworkError(true)).message, /timed out/);
    assert.match(describeAddMrError(new Error("boom")).message, /couldn't add the MR/);
  });
});

describe("Territory & Handovers model", () => {
  const groups = asmZoneSummary(mixed)?.groups ?? [];
  const codes = (list: ReturnType<typeof filterTerritoryGroups>) => list.flatMap((g) => g.areas.map((a) => a.code));

  it("counts total, occupied and vacant Areas", () => {
    assert.deepEqual(territoryCounts(groups), { total: 4, occupied: 2, vacant: 2 });
    assert.deepEqual(territoryCounts([]), { total: 0, occupied: 0, vacant: 0 });
  });

  it("filters by pill and case-insensitive search over code, name and MR", () => {
    assert.deepEqual(codes(filterTerritoryGroups(groups, "ALL", "")).sort(), ["BLR-BTM-02", "BLR-HSR-04", "BLR-JAY-01", "BLR-KOR-03"]);
    assert.deepEqual(codes(filterTerritoryGroups(groups, "OCCUPIED", "")).sort(), ["BLR-JAY-01", "BLR-KOR-03"]);
    assert.deepEqual(codes(filterTerritoryGroups(groups, "VACANT", "")).sort(), ["BLR-BTM-02", "BLR-HSR-04"]);
    assert.deepEqual(codes(filterTerritoryGroups(groups, "ALL", "blr-kor")), ["BLR-KOR-03"]);
    assert.deepEqual(codes(filterTerritoryGroups(groups, "ALL", "LAYOUT")).sort(), ["BLR-BTM-02", "BLR-HSR-04"]);
    assert.deepEqual(codes(filterTerritoryGroups(groups, "ALL", "asha")), ["BLR-JAY-01"]);
    assert.deepEqual(codes(filterTerritoryGroups(groups, "VACANT", "asha")), []);
    assert.equal(filterTerritoryGroups(groups, "VACANT", "").length, 2, "zone 2 keeps its vacant Area");
    assert.equal(filterTerritoryGroups(groups, "OCCUPIED", "").length, 1, "a zone with no match is dropped");
  });

  it("carries the occupant's mrId on every Area", () => {
    const byCode = new Map(groups.flatMap((g) => g.areas).map((a): [string | null, AsmZoneArea] => [a.code, a]));
    assert.equal(byCode.get("BLR-JAY-01")?.mrId, ASHA.id);
    assert.equal(byCode.get("BLR-BTM-02")?.mrId, null);
  });

  it("Swap candidates exclude the current occupant; Assign offers every MR, including MRs with no Area", () => {
    const row = (mrId: string, fullName: string): TeamRosterRow => ({
      mrId,
      fullName,
      initials: "",
      employeeCode: null,
      areas: [],
      areaCodeLabel: "Unassigned",
      searchableAreas: [],
      stats: { periodLabel: "Today", visitsMet: null, visitsPlanned: null, pobTotalInr: null, pobOrdersCount: null },
    });
    const chitra = uuid();
    const rows = [row(ASHA.id, "Asha Rao"), row(BHARAT.id, "Bharat Shah"), row(chitra, "Chitra Iyer")];
    assert.deepEqual(assignCandidates(rows, ASHA.id, "").map((r) => r.mrId), [BHARAT.id, chitra]);
    assert.deepEqual(assignCandidates(rows, null, "").map((r) => r.mrId), [ASHA.id, BHARAT.id, chitra]);
    assert.deepEqual(assignCandidates(rows, ASHA.id, "chi").map((r) => r.mrId), [chitra]);
  });

  it("confirmation copy names the Area and both MRs", () => {
    assert.equal(
      swapConfirmMessage({ code: "BLR-JAY-01", name: "Jayanagar" }, "Asha Rao", "Bharat Shah"),
      "Move BLR-JAY-01 (Jayanagar) from Asha Rao to Bharat Shah? Asha Rao will no longer see this area's doctors or chemists.",
    );
    assert.equal(
      unassignConfirmMessage({ code: "BLR-JAY-01", name: "Jayanagar" }, "Asha Rao"),
      "Make BLR-JAY-01 (Jayanagar) vacant? Asha Rao will no longer have access to this area.",
    );
    assert.equal(areaChipLabel({ code: null, name: "KOR-03" }), "KOR-03");
  });
});

describe("Lifecycle error mapping", () => {
  it("maps Area assignment codes", () => {
    assert.deepEqual(describeAreaAssignmentError(new ApiError(400, "MR_NOT_ACTIVE")), {
      message: "This MR is suspended and cannot be assigned an area.",
      refresh: false,
    });
    assert.deepEqual(describeAreaAssignmentError(new ApiError(409, "AREA_MR_CHANGED_CONCURRENTLY")), { message: "Area assignment changed — refreshing.", refresh: true });
    assert.deepEqual(describeAreaAssignmentError(new ApiError(403, "MR_NOT_DIRECT_REPORT")), {
      message: "You can only assign MRs in your direct team.",
      refresh: false,
    });
    assert.equal(describeAreaAssignmentError(new ApiError(404, "AREA_NOT_FOUND")).refresh, true);
    assert.match(describeAreaAssignmentError(new NetworkError(false)).message, /No connection/);
  });

  it("maps MR status codes", () => {
    assert.equal(
      describeMrStatusError(new ApiError(403, "SUSPENDED_BY_HIGHER_AUTHORITY")).message,
      "Suspended by a senior manager — only they can reactivate this MR.",
    );
    assert.equal(describeMrStatusError(new ApiError(409, "USER_ALREADY_EXITED")).message, "This MR has already been marked as exited.");
    assert.match(describeMrStatusError(new ApiError(403, "EXIT_REQUIRES_HIGHER_ROLE")).message, /Only an RBM or above/);
    assert.match(describeMrStatusError(new ApiError(403, "NOT_DIRECT_MANAGER")).message, /direct team/);
  });

  it("offers Suspend for ACTIVE, Reactivate for SUSPENDED, nothing for an exited MR", () => {
    assert.equal(mrStatusAction("ACTIVE"), "SUSPEND");
    assert.equal(mrStatusAction("SUSPENDED"), "REACTIVATE");
    assert.equal(mrStatusAction("EXITED"), null);
    assert.equal(canManageMr("EXITED"), false);
    assert.equal(canManageMr("SUSPENDED"), true);
  });
});
