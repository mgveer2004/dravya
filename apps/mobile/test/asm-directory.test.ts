import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ChemistDtoSchema, DoctorDtoSchema } from "../src/api/directory-models";
import type { MyTerritoriesResponse } from "../src/api/read-models";
import {
  ASM_DIRECTORY_COPY,
  asmApprovalCopy,
  asmEntityTypeCounts,
  asmLinkedSubtitle,
  asmLinkSummary,
  asmPinView,
  asmProfileStatusMeta,
  asmSubmitNotice,
  asmTerritoryRows,
  buildAsmAreaOptions,
  buildAsmDirectoryEntries,
  buildAsmTerritoryTree,
  filterAsmEntries,
  partitionAsmDirectoryRecords,
  resolveAsmAreaId,
  resolveAsmBackFallback,
} from "../src/features/asm/asm-directory";
import { toDirectoryChemist, toDirectoryDoctor, type Submitter, type TieredLink } from "../src/features/directory/models";
import { chemist, doctor } from "./support/directory-fixtures";

const ME = "0a000000-0000-4000-8000-000000000001";
const TEAM_MR = "0b000000-0000-4000-8000-000000000002";
const me: Submitter = { id: ME, fullName: "Kiran Shetty", employeeCode: "ASM-007", role: "ASM" };
const teamMr: Submitter = { id: TEAM_MR, fullName: "Asha Rao", employeeCode: "MR-101", role: "MR" };

const id = (n: number) => `${String(n).padStart(8, "0")}-0000-4000-8000-000000000000`;
const REGION = { id: id(900), code: "KA", name: "Karnataka South" };

function asmTerritory(): MyTerritoriesResponse {
  return {
    role: "ASM",
    zones: [
      {
        id: id(1),
        name: "BLR-N",
        region: REGION,
        areas: [
          {
            id: id(11),
            code: "HEBBAL",
            name: "HEBBAL",
            micro_areas: [
              { id: id(111), name: "Sahakar Nagar" },
              { id: id(112), name: "Amruthahalli" },
            ],
            mr: { id: TEAM_MR, full_name: "Asha Rao", employee_code: "MR-101" },
            needs_mr: false,
          },
          { id: id(12), code: "YLK-01", name: "Yelahanka", micro_areas: [{ id: id(121), name: "New Town" }], mr: null, needs_mr: true },
        ],
      },
      {
        id: id(2),
        name: "BLR-E",
        region: { id: id(901), code: "KA", name: "Karnataka East" },
        areas: [{ id: id(21), code: "WFD-01", name: "Whitefield", micro_areas: [], mr: null, needs_mr: true }],
      },
    ],
  };
}

describe("ASM areas come straight from GET /api/my-territories", () => {
  it("flattens every zone's areas in server order, keeping code even when code === name, vacant Areas included", () => {
    assert.deepEqual(buildAsmAreaOptions(asmTerritory()), [
      { id: id(11), code: "HEBBAL", name: "HEBBAL" },
      { id: id(12), code: "YLK-01", name: "Yelahanka" },
      { id: id(21), code: "WFD-01", name: "Whitefield" },
    ]);
  });

  it("returns nothing for null, an MR payload, or an ASM with no zones", () => {
    assert.deepEqual(buildAsmAreaOptions(null), []);
    assert.deepEqual(buildAsmAreaOptions(undefined), []);
    assert.deepEqual(buildAsmAreaOptions({ role: "MR", areas: [] }), []);
    assert.deepEqual(buildAsmAreaOptions({ role: "ASM", zones: [] }), []);
  });

  it("drops a repeated Area id", () => {
    const territory = asmTerritory();
    if (territory.role !== "ASM") throw new Error("fixture");
    territory.zones[1]!.areas.push({ ...territory.zones[0]!.areas[0]! });
    assert.equal(buildAsmAreaOptions(territory).length, 3);
  });

  it("keeps the chosen Area while it is still one of the ASM's; a single Area is always active", () => {
    const areas = buildAsmAreaOptions(asmTerritory());
    assert.equal(resolveAsmAreaId(areas, id(12)), id(12));
    assert.equal(resolveAsmAreaId(areas, "gone"), null);
    assert.equal(resolveAsmAreaId(areas, null), null);
    assert.equal(resolveAsmAreaId(areas.slice(0, 1), null), id(11));
  });
});

describe("buildAsmTerritoryTree", () => {
  it("builds every Area (vacant ones too) with sorted Micro-Areas, each zone's region standing in for the City", () => {
    const tree = buildAsmTerritoryTree(asmTerritory());
    assert.ok(tree);
    assert.deepEqual(tree.states, []);
    assert.deepEqual(tree.cities, [
      { id: REGION.id, name: "Karnataka South", state_id: null },
      { id: id(901), name: "Karnataka East", state_id: null },
    ]);
    assert.deepEqual(
      tree.areas.map((area) => [area.id, area.code, area.name, area.cityId, area.microAreas.map((micro) => micro.name)]),
      [
        [id(11), "HEBBAL", "HEBBAL", REGION.id, ["Amruthahalli", "Sahakar Nagar"]],
        [id(12), "YLK-01", "Yelahanka", REGION.id, ["New Town"]],
        [id(21), "WFD-01", "Whitefield", id(901), []],
      ],
    );
  });

  it("uses the geography lists for States and named Cities when they are available", () => {
    const states = [
      { id: id(700), code: "KA", name: "Karnataka" },
      { id: id(701), code: "TN", name: "Tamil Nadu" },
    ];
    const cities = [{ id: REGION.id, name: "Bengaluru", state_id: id(700) }];
    const tree = buildAsmTerritoryTree(asmTerritory(), { states, cities });
    assert.ok(tree);
    assert.deepEqual(
      tree.states.map((state) => state.name),
      ["Karnataka"],
    );
    assert.deepEqual(
      tree.cities.map((city) => city.name),
      ["Bengaluru", "Karnataka East"],
    );
    assert.equal(tree.areas.length, 3);
  });

  it("is null when there is no territory or no Area", () => {
    assert.equal(buildAsmTerritoryTree(null), null);
    assert.equal(buildAsmTerritoryTree({ role: "MR", areas: [] }), null);
    assert.equal(buildAsmTerritoryTree({ role: "ASM", zones: [] }), null);
    assert.equal(buildAsmTerritoryTree({ role: "ASM", zones: [{ id: id(1), name: "Z", region: REGION, areas: [] }] }), null);
  });
});

describe("partitionAsmDirectoryRecords", () => {
  const rows = () => {
    const doctors = [
      doctor({ id: id(1), status: "ACTIVE", submittedBy: teamMr }),
      doctor({ id: id(2), status: "PENDING_APPROVAL", isPending: true, submittedBy: me }),
      doctor({ id: id(3), status: "PENDING_APPROVAL", isPending: true, submittedBy: teamMr }),
      doctor({ id: id(4), status: "PENDING_APPROVAL", isPending: true }),
      doctor({ id: id(5), status: "REJECTED", submittedBy: me, rejectionReason: "Duplicate" }),
      doctor({ id: id(6), status: "INACTIVE", submittedBy: me }),
      doctor({ id: id(7), status: "PIN_REDROP_REQUIRED", isPending: true, submittedBy: me }),
      doctor({ id: id(8), status: "PENDING_APPROVAL", isPending: true, localSync: { state: "PENDING_SYNC", reason: null } }),
    ];
    const chemists = [
      chemist({ id: id(21), status: "ACTIVE" }),
      chemist({ id: id(22), status: "PENDING_APPROVAL", isPending: true, submittedBy: me }),
      chemist({ id: id(23), status: "PENDING_APPROVAL", isPending: true, submittedBy: teamMr }),
      chemist({ id: id(24), status: "REJECTED", submittedBy: me }),
      chemist({ id: id(25), status: "PIN_REDROP_REQUIRED", submittedBy: teamMr }),
    ];
    return { doctors, chemists };
  };
  const ids = (list: readonly { id: string }[]) => list.map((row) => row.id);

  it("Approved holds ACTIVE server rows only", () => {
    const records = partitionAsmDirectoryRecords({ ...rows(), currentUserId: ME });
    assert.deepEqual(ids(records.approvedDoctors), [id(1)]);
    assert.deepEqual(ids(records.approvedChemists), [id(21)]);
  });

  it("My Pending holds only the ASM's own PENDING_APPROVAL rows and this phone's queued submissions", () => {
    const records = partitionAsmDirectoryRecords({ ...rows(), currentUserId: ME });
    assert.deepEqual(ids(records.myPendingDoctors), [id(2), id(8)]);
    assert.deepEqual(ids(records.myPendingChemists), [id(22)]);
  });

  it("without a signed-in user only queued local rows count as own", () => {
    const records = partitionAsmDirectoryRecords({ ...rows(), currentUserId: null });
    assert.deepEqual(ids(records.myPendingDoctors), [id(8)]);
    assert.deepEqual(ids(records.myPendingChemists), []);
  });

  it("an ACTIVE local preview never counts as Approved", () => {
    const records = partitionAsmDirectoryRecords({
      doctors: [doctor({ id: id(9), status: "ACTIVE", localSync: { state: "SYNC_FAILED", reason: "Duplicate pin" } })],
      chemists: [],
      currentUserId: ME,
    });
    assert.deepEqual(ids(records.approvedDoctors), []);
    assert.deepEqual(ids(records.myPendingDoctors), [id(9)]);
  });
});

describe("ASM Directory cards", () => {
  const link = (partnerId: string, status: TieredLink["status"]): TieredLink => ({
    linkId: `${partnerId}-link`,
    partnerId,
    partnerName: "Partner",
    partnerCode: null,
    tier: "PRIMARY",
    distanceMeters: 40,
    status,
  });

  it("Approved views never pair cards through a pending link; My Pending keeps every card holding an own pending row", () => {
    const approvedDoctor = doctor({ id: id(1), name: "Dr. Approved", linkedChemists: [link(id(22), "PENDING_APPROVAL")] });
    const ownChemist = chemist({ id: id(22), name: "Own Pending Medicals", status: "PENDING_APPROVAL", isPending: true, submittedBy: me, linkedDoctors: [link(id(1), "PENDING_APPROVAL")] });
    const teamChemist = chemist({ id: id(23), name: "Team Pending", status: "PENDING_APPROVAL", isPending: true, submittedBy: teamMr });
    const entries = buildAsmDirectoryEntries(partitionAsmDirectoryRecords({ doctors: [approvedDoctor], chemists: [ownChemist, teamChemist], currentUserId: ME }));

    assert.deepEqual(
      entries.approved.map((entry) => entry.key),
      [`doctor:${id(1)}`],
    );
    assert.deepEqual(
      entries.myPending.map((entry) => (entry.type === "linked_pair" ? [entry.doctor.id, entry.chemists.map((row) => row.id)] : entry.key)),
      [[id(1), [id(22)]]],
    );
    assert.equal(JSON.stringify(entries).includes("Team Pending"), false);

    const counts = asmEntityTypeCounts(entries);
    assert.equal(counts.MY_PENDING, entries.myPending.length);
    assert.equal(counts.ALL, entries.approved.length);
    assert.deepEqual(filterAsmEntries(entries, { type: "MY_PENDING", chip: "ALL", query: "" }), entries.myPending);
  });
});

describe("directory DTOs carry who submitted a row", () => {
  const territory = { region: null, area: null, micro_area: { id: id(111), name: "Sahakar Nagar" } };
  const doctorDto = {
    id: id(1),
    code: "DR-1",
    full_name: "Dr. Anita Rao",
    clinic_name: null,
    specialty: null,
    category: null,
    facility_type: "FRONT_DOOR",
    address: null,
    latitude: 12.97,
    longitude: 77.59,
    pin_accuracy_meters: 8,
    status: "PENDING_APPROVAL",
    total_visit_count: 0,
    territory,
    created_at: "2026-12-21T06:00:00.000Z",
  };
  const chemistDto = {
    id: id(2),
    code: null,
    name: "Sri Sai Medicals",
    owner_name: null,
    address: null,
    linked_doctor: null,
    latitude: 12.97,
    longitude: 77.59,
    pin_accuracy_meters: 8,
    status: "REJECTED",
    total_visit_count: 0,
    customer_status: "NEW",
    territory,
    created_at: "2026-12-21T06:00:00.000Z",
  };

  it("parses submitted_by (employee_code null) and rejection_reason", () => {
    const submitted_by = { id: ME, full_name: "Kiran Shetty", employee_code: null, role: "ASM" };
    const parsedDoctor = toDirectoryDoctor(DoctorDtoSchema.parse({ ...doctorDto, submitted_by, rejection_reason: null }));
    assert.deepEqual(parsedDoctor.submittedBy, { id: ME, fullName: "Kiran Shetty", employeeCode: null, role: "ASM" });
    assert.equal(parsedDoctor.rejectionReason, null);
    const parsedChemist = toDirectoryChemist(ChemistDtoSchema.parse({ ...chemistDto, submitted_by, rejection_reason: "Pin is inside a residence" }));
    assert.equal(parsedChemist.submittedBy?.role, "ASM");
    assert.equal(parsedChemist.rejectionReason, "Pin is inside a residence");
  });

  it("still parses payloads without those keys (older API builds, MR payloads)", () => {
    const parsedDoctor = DoctorDtoSchema.parse(doctorDto);
    assert.equal("submitted_by" in parsedDoctor, false);
    assert.equal(toDirectoryDoctor(parsedDoctor).submittedBy, null);
    assert.equal(toDirectoryChemist(ChemistDtoSchema.parse(chemistDto)).rejectionReason, null);
    assert.equal(DoctorDtoSchema.parse({ ...doctorDto, submitted_by: null }).submitted_by, null);
  });

  it("rejects a malformed submitter instead of guessing", () => {
    assert.equal(DoctorDtoSchema.safeParse({ ...doctorDto, submitted_by: { id: "nope", full_name: "X", employee_code: null, role: "ASM" } }).success, false);
  });
});

describe("ASM approval copy always names the RBM", () => {
  const mentionsAsmReview = (text: string) => /reviewed by your ASM|ASM approval/i.test(text);

  it("profile status labels", () => {
    const cases = [
      [doctor({ status: "ACTIVE" }), "Approved", "success"],
      [doctor({ status: "PENDING_APPROVAL", submittedBy: me }), "Pending RBM Approval", "warning"],
      [doctor({ status: "PIN_REDROP_REQUIRED" }), "Pin Redrop Required", "warning"],
      [doctor({ status: "REJECTED" }), "Rejected", "danger"],
      [doctor({ status: "INACTIVE" }), "Inactive", "info"],
      [doctor({ status: "PENDING_APPROVAL", localSync: { state: "PENDING_SYNC", reason: null } }), "Pending Sync", "info"],
    ] as const;
    for (const [row, label, tone] of cases) {
      const meta = asmProfileStatusMeta(row);
      assert.equal(meta.label, label);
      assert.equal(meta.tone, tone);
      assert.equal(mentionsAsmReview(`${meta.label} ${meta.detail}`), false, meta.detail);
    }
    assert.match(asmProfileStatusMeta(doctor({ status: "PENDING_APPROVAL", submittedBy: me })).detail, /only your RBM can approve/);
  });

  it("submitted-by text and the rejection reason", () => {
    const own = asmProfileStatusMeta(doctor({ status: "PENDING_APPROVAL", submittedBy: me }));
    assert.equal(own.submittedByLabel, "Submitted by Kiran Shetty (ASM)");
    assert.equal(own.rejectionReason, null);
    const rejected = asmProfileStatusMeta(chemist({ status: "REJECTED", submittedBy: teamMr, rejectionReason: "  Pin is   inside a residence " }));
    assert.equal(rejected.submittedByLabel, "Submitted by Asha Rao (MR)");
    assert.equal(rejected.rejectionReason, "Pin is inside a residence");
    assert.equal(asmProfileStatusMeta(doctor({ status: "ACTIVE", rejectionReason: "stale" })).rejectionReason, null);
    assert.equal(asmProfileStatusMeta(doctor({ submittedBy: { ...me, role: "SENIOR_MANAGER" } })).submittedByLabel, "Submitted by Kiran Shetty (Senior Manager)");
    assert.equal(asmProfileStatusMeta(doctor({ submittedBy: { ...me, fullName: "  " } })).submittedByLabel, null);
    assert.equal(asmProfileStatusMeta(doctor()).submittedByLabel, null);
  });

  it("Add screen copy, toasts and link labels", () => {
    for (const kind of ["doctor", "chemist"] as const) {
      const copy = asmApprovalCopy(kind);
      assert.equal(copy.reviewer, "your RBM");
      assert.match(copy.pendingNote ?? "", /Pending RBM approval/);
    }
    for (const text of Object.values(ASM_DIRECTORY_COPY)) assert.equal(mentionsAsmReview(text), false, text);
    const online = asmSubmitNotice(" Dr.  Anita ", { status: "CREATED", id: id(1), consentQueued: true });
    assert.equal(online.message, "Dr. Anita was submitted for RBM approval. Only your RBM can approve this entry.");
    assert.equal(asmSubmitNotice("Dr. Anita", { status: "CREATED", id: id(1), consentQueued: false }).tone, "warning");
    const queued = asmSubmitNotice("", { status: "QUEUED", clientUuid: id(2) });
    assert.match(queued.message, /^No signal, so The entry was saved securely on this phone\. It is sent for RBM approval/);
    const pendingLink = { tier: "SECONDARY", distanceMeters: 35.4, status: "PENDING_APPROVAL" } as const;
    assert.equal(asmLinkedSubtitle(pendingLink, ["Cardiologist", null, " Dev 4th Block "]), "Cardiologist · Dev 4th Block · Link pending approval");
    assert.equal(asmLinkSummary(pendingLink, "Indiranagar"), "Secondary · 35m · Indiranagar · Link pending approval");
    assert.equal(asmLinkSummary({ tier: "PRIMARY", distanceMeters: 0, status: "ACTIVE" }, null), "Primary");
  });
});

describe("ASM profile territory, pin and back fallback", () => {
  it("Zone / Area / Micro-Area from the ASM's own territory", () => {
    const rows = asmTerritoryRows(doctor({ areaId: id(12), areaCode: "YLK-01", areaName: "Yelahanka", microAreaName: "New Town" }), asmTerritory());
    assert.deepEqual(rows, [
      { key: "zone", label: "Zone", value: "KA-BLR-N · Karnataka South" },
      { key: "area", label: "Area", value: "Yelahanka · YLK-01" },
      { key: "micro_area", label: "Micro-Area", value: "New Town" },
    ]);
    const unknown = asmTerritoryRows(doctor({ areaId: null, areaCode: null, areaName: null, microAreaName: null }), null);
    assert.deepEqual(
      unknown.map((row) => row.value),
      [null, null, null],
    );
  });

  it("the pin view rounds accuracy and refuses an empty pin", () => {
    assert.deepEqual(asmPinView({ latitude: 12.971234, longitude: 77.594567, pinAccuracyMeters: 7.6 }), {
      pin: { latitude: 12.971234, longitude: 77.594567, accuracyMeters: 7.6 },
      label: "12.97123, 77.59457 · 8m accuracy",
    });
    assert.equal(asmPinView({ latitude: 0, longitude: 0, pinAccuracyMeters: 5 }), null);
    assert.equal(asmPinView({ latitude: Number.NaN, longitude: 77.5, pinAccuracyMeters: 5 }), null);
  });

  it("Back always lands on the ASM Directory", () => {
    assert.equal(resolveAsmBackFallback(), "/(asm)/directory");
  });
});
