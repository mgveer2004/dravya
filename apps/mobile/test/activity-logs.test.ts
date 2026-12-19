import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import type { ChemistVisitRecapsResponse, DoctorVisitRecapsResponse } from "@dravya/shared";
import { createInitialState } from "expo-router/build/react-navigation/core/createInitialState";
import { StackRouter } from "expo-router/build/react-navigation/routers/StackRouter";
import type { z } from "zod";
import type { ApiClient } from "../src/api/client";
import { createDirectoryEndpoints } from "../src/api/directory-endpoints";
import { createEndpoints } from "../src/api/endpoints";
import { ApiError, NetworkError } from "../src/api/errors";
import { MyTerritoriesResponseSchema, type MyTerritoriesResponse } from "../src/api/read-models";
import {
  ALL_MICRO_AREAS,
  buildMicroAreaChips,
  clampRecapIndex,
  countByKind,
  filterActivityEntities,
  filtersActive,
  formatRecapDate,
  formatRecapTime,
  recapCounterLabel,
  recapStepState,
  resolveMicroAreaChip,
  stepNewer,
  stepOlder,
  type ActivityEntity,
} from "../src/features/activity-logs/activity-logs-helpers";
import { ALL_AREAS, areaCountsLine, assignedAreas, resolveAreaSelection, scopeToAreaSelection } from "../src/features/activity-logs/area-scope";
import { buildDetailHeader, buildLinkedChemistRows, fetchDetailEntity, resolveDetailEntity } from "../src/features/activity-logs/detail-model";
import { ACTIVITY_LOG_DETAIL_PATHNAME, activityLogDetailHref, guardedDetailOpener, parseDetailParams, type ActivityLogDetailHref } from "../src/features/activity-logs/detail-route";
import { buildActivityListView, chooseArea, chooseMicroArea, INITIAL_AREA_SCOPE, type AreaScopeChoice } from "../src/features/activity-logs/list-view";
import { createRecapLoader, fetchVisitRecaps, type RecapState } from "../src/features/activity-logs/recap-loader";
import {
  buildActivityEntities,
  buildRecapCard,
  emptyRecapMessage,
  MICRO_AREA_FALLBACK,
  NO_VISITS_TITLE,
  RECAP_LOAD_FAILED,
  RECAP_OFFLINE,
  resolveListState,
  toRecapTarget,
  visitHistoryCaption,
  type RecapTarget,
  type VisitRecapList,
} from "../src/features/activity-logs/screen-model";
import type { DirectoryChemist, DirectoryDoctor, TieredLink } from "../src/features/directory/models";
import { createPressGate } from "../src/utils/press-gate";

const src = fileURLToPath(new URL("../src", import.meta.url));
const PRIVATE = /profiling_summary|coaching_notes|conflict_codes|quarantine_reasons|quality_multiplier_q|CX_/;

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const MA_JAYANAGAR = id(901);
const MA_BTM = id(902);
const MA_ADUGODI = id(903);

const place = (microAreaId: string, microAreaName: string | null) => ({
  microAreaId,
  microAreaName,
  areaId: id(800),
  areaCode: "BLR-SOU-01",
  areaName: "Bengaluru South",
  latitude: 12.93,
  longitude: 77.58,
  pinAccuracyMeters: 8,
  address: null,
  phone: null,
  whatsappNumber: null,
  email: null,
  visitsThisMonth: 0,
  totalCareerVisits: 0,
  lastVisitedAt: null,
});

function doctor(n: number, name: string, microAreaId: string, microAreaName: string | null, over: Partial<DirectoryDoctor> = {}): DirectoryDoctor {
  return {
    ...place(microAreaId, microAreaName),
    kind: "doctor",
    id: id(n),
    code: null,
    name,
    specialty: "Cardiologist",
    qualification: null,
    gender: null,
    opdWindow: null,
    medicalRegNumber: null,
    category: "A",
    facilityType: "FRONT_DOOR",
    facilityName: null,
    isDispensing: false,
    sharedFacilityId: null,
    status: "ACTIVE",
    isPending: false,
    localSync: null,
    totalVisitCount: 0,
    linkedChemists: [],
    pendingLinks: [],
    ...over,
  };
}

function chemist(n: number, name: string, microAreaId: string, microAreaName: string | null, over: Partial<DirectoryChemist> = {}): DirectoryChemist {
  return {
    ...place(microAreaId, microAreaName),
    kind: "chemist",
    id: id(n),
    code: null,
    name,
    ownerName: null,
    drugLicenseNumber: null,
    customerStatus: "EXISTING",
    linkedDoctorId: null,
    linkedDoctorName: null,
    linkedDoctors: [],
    status: "ACTIVE",
    isPending: false,
    localSync: null,
    totalVisitCount: 0,
    pendingLinks: [],
    ...over,
  };
}

const DOCTORS = [
  doctor(1, "Dr. Vikram Shetty", MA_JAYANAGAR, "Jayanagar 4th Block"),
  doctor(2, "Dr. Anita Rao", MA_BTM, "BTM Layout"),
  doctor(3, "Dr. Meera Iyer", MA_JAYANAGAR, "Jayanagar 4th Block", { category: null, specialty: null }),
  doctor(4, "Dr. Local Pending", MA_BTM, "BTM Layout", { localSync: { state: "PENDING_SYNC", reason: null } }),
  doctor(5, "Dr. Inactive", MA_BTM, "BTM Layout", { status: "INACTIVE" }),
];
const CHEMISTS = [
  chemist(11, "Sri Ganesh Medicals", MA_JAYANAGAR, "Jayanagar 4th Block"),
  chemist(12, "Apollo Pharmacy", MA_ADUGODI, "Adugodi", { customerStatus: "NEW" }),
  chemist(13, "Unmapped Chemist", id(904), null),
];

const entities = buildActivityEntities(DOCTORS, CHEMISTS);
const names = (rows: { name: string }[]) => rows.map((row) => row.name);

function doctorRecaps(count: number, over: Partial<DoctorVisitRecapsResponse> = {}): DoctorVisitRecapsResponse {
  return {
    doctor_id: id(1),
    doctor_name: "Dr. Vikram Shetty",
    micro_area_name: "Jayanagar 4th Block",
    total_returned: count,
    recaps: Array.from({ length: count }, (_, i) => ({
      visit_id: id(100 + i),
      occurred_at: new Date(Date.parse("2026-12-18T18:19:00.000Z") - i * 86_400_000).toISOString(),
      outcome: i % 3 === 2 ? ("DID_NOT_MEET" as const) : ("MET" as const),
      core_summary: i === 0 ? "Another MR met Dr. Vikram Shetty and detailed Dravcal D3. He asked for samples next week." : `Visit ${i + 1} summary.`,
      private_note: i === 0 ? "  Prefers visits before 11 AM.  " : i === 1 ? "   " : null,
    })),
    ...over,
  };
}

function chemistRecaps(count: number): ChemistVisitRecapsResponse {
  return {
    chemist_id: id(11),
    chemist_name: "Sri Ganesh Medicals",
    micro_area_name: "Jayanagar 4th Block",
    total_returned: count,
    recaps: Array.from({ length: count }, (_, i) => ({
      visit_id: id(200 + i),
      occurred_at: new Date(Date.parse("2026-12-17T06:00:00.000Z") - i * 86_400_000).toISOString(),
      outcome: i === 1 ? ("DID_NOT_MEET" as const) : ("MET" as const),
      audit_summary: i === 0 ? "Another MR audited Sri Ganesh Medicals: Dravcal D3 in stock, Neurodrav low." : `Audit ${i + 1} summary.`,
    })),
  };
}

/** A fake transport that validates each body with the endpoint's own schema (shared or tolerant read model). */
function fakeRequest(respond: (path: string, signal: AbortSignal | undefined) => Promise<unknown>) {
  const paths: string[] = [];
  const signals: AbortSignal[] = [];
  const request = (async (path: string, options: { schema: z.ZodType; signal?: AbortSignal }) => {
    paths.push(path);
    if (options.signal) signals.push(options.signal);
    return options.schema.parse(await respond(path, options.signal));
  }) as ApiClient["request"];
  return { request, paths, signals };
}

/** Real `createEndpoints` over the fake transport. */
function liveEndpoints(respond: (path: string, signal: AbortSignal | undefined) => Promise<unknown>) {
  const fake = fakeRequest(respond);
  return { endpoints: createEndpoints({ request: fake.request }), paths: fake.paths, signals: fake.signals };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function loaderOver(fetchRecaps: (target: RecapTarget, signal: AbortSignal) => Promise<VisitRecapList>) {
  const states: RecapState[] = [];
  const loader = createRecapLoader({ fetchRecaps, onChange: (state) => states.push(state) });
  return { loader, states };
}

const DOCTOR_A: RecapTarget = { kind: "doctor", id: id(1), name: "Dr. Vikram Shetty", microAreaName: "Jayanagar 4th Block" };
const CHEMIST_A: RecapTarget = { kind: "chemist", id: id(11), name: "Sri Ganesh Medicals", microAreaName: "Jayanagar 4th Block" };

const recapList = (entityName: string, occurredAt: readonly string[]): VisitRecapList => ({
  entityId: id(1),
  entityName,
  microAreaName: null,
  recaps: occurredAt.map((at, i) => ({ visitId: id(300 + i), occurredAt: at, outcome: "MET", summary: `Visit ${i + 1}.`, note: null })),
});

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return walk(path);
    return entry.name.endsWith(".ts") || entry.name.endsWith(".tsx") ? [path] : [];
  });
}

describe("Activity Logs entity list", () => {
  it("lists only server doctors and chemists the MR can see, with Micro-Area and detail", () => {
    assert.equal(entities.length, 6);
    assert.ok(!names(entities).includes("Dr. Local Pending"), "outbox-only rows have no visit history");
    assert.ok(!names(entities).includes("Dr. Inactive"));
    const vikram = entities.find((row) => row.id === id(1));
    assert.equal(vikram?.detail, "Cardiologist · Class A");
    assert.equal(entities.find((row) => row.id === id(3))?.detail, null);
    assert.equal(entities.find((row) => row.id === id(12))?.detail, "New customer");
    assert.equal(entities.find((row) => row.id === id(13))?.microAreaName, MICRO_AREA_FALLBACK);
  });

  it("builds `All` + one chip per Micro-Area with counts, A -> Z", () => {
    const chips = buildMicroAreaChips(entities);
    assert.deepEqual(
      chips.map((chip) => [chip.label, chip.count]),
      [
        ["All", 6],
        ["Adugodi", 1],
        ["BTM Layout", 1],
        ["Jayanagar 4th Block", 3],
        [MICRO_AREA_FALLBACK, 1],
      ],
    );
    assert.equal(chips[0]?.value, ALL_MICRO_AREAS);
    assert.equal(resolveMicroAreaChip(chips, MA_BTM), MA_BTM);
    assert.equal(resolveMicroAreaChip(chips, id(999)), ALL_MICRO_AREAS, "a chip that vanished on refresh falls back to All");
  });

  it("filters by Micro-Area, Doctors / Chemists and a trimmed case-insensitive name search, sorted by name", () => {
    const all = filterActivityEntities(entities, { microArea: ALL_MICRO_AREAS, kind: "ALL", query: "" });
    assert.deepEqual(names(all), ["Dr. Anita Rao", "Apollo Pharmacy", "Dr. Meera Iyer", "Sri Ganesh Medicals", "Unmapped Chemist", "Dr. Vikram Shetty"]);

    const jayanagar = filterActivityEntities(entities, { microArea: MA_JAYANAGAR, kind: "ALL", query: "" });
    assert.deepEqual(names(jayanagar), ["Dr. Meera Iyer", "Sri Ganesh Medicals", "Dr. Vikram Shetty"]);

    const jayanagarDoctors = filterActivityEntities(entities, { microArea: MA_JAYANAGAR, kind: "DOCTOR", query: "" });
    assert.deepEqual(names(jayanagarDoctors), ["Dr. Meera Iyer", "Dr. Vikram Shetty"], "honorifics are ignored when sorting");

    const chemists = filterActivityEntities(entities, { microArea: ALL_MICRO_AREAS, kind: "CHEMIST", query: "" });
    assert.deepEqual(names(chemists), ["Apollo Pharmacy", "Sri Ganesh Medicals", "Unmapped Chemist"]);

    assert.deepEqual(names(filterActivityEntities(entities, { microArea: ALL_MICRO_AREAS, kind: "ALL", query: "  VIKRAM   shetty " })), ["Dr. Vikram Shetty"]);
    assert.deepEqual(filterActivityEntities(entities, { microArea: MA_BTM, kind: "CHEMIST", query: "" }), []);

    assert.deepEqual(countByKind(entities, ALL_MICRO_AREAS), { ALL: 6, DOCTOR: 3, CHEMIST: 3 });
    assert.deepEqual(countByKind(entities, MA_JAYANAGAR), { ALL: 3, DOCTOR: 2, CHEMIST: 1 });
    assert.equal(filtersActive({ microArea: ALL_MICRO_AREAS, kind: "ALL", query: "   " }), false);
    assert.equal(filtersActive({ microArea: ALL_MICRO_AREAS, kind: "CHEMIST", query: "" }), true);
  });

  it("counts line and list states: loading, error, empty, no matches", () => {
    const view = buildActivityListView({ entities, territory: null, choice: INITIAL_AREA_SCOPE, kind: "ALL", query: "", loading: false, failed: false });
    assert.equal(view.summary.label, "Bengaluru South", "before /api/my-territories is cached, Areas come from the entities");
    assert.equal(view.summaryLine, "4 Micro-Areas · 3 Doctors · 3 Chemists");
    assert.equal(view.multiArea, false);
    assert.equal(areaCountsLine({ microAreaCount: 1, doctorCount: 1, chemistCount: 0 }), "1 Micro-Area · 1 Doctor · 0 Chemists");
    assert.equal(areaCountsLine({ microAreaCount: 0, doctorCount: 0, chemistCount: 0 }), "No doctors or chemists yet");

    assert.equal(resolveListState({ loading: true, failed: false, total: 0, shown: 0 }), "loading");
    assert.equal(resolveListState({ loading: false, failed: true, total: 0, shown: 0 }), "error");
    assert.equal(resolveListState({ loading: false, failed: false, total: 0, shown: 0 }), "empty");
    assert.equal(resolveListState({ loading: false, failed: true, total: 6, shown: 0 }), "no-matches", "a cached list still shows when a refresh fails");
    assert.equal(resolveListState({ loading: true, failed: false, total: 6, shown: 2 }), "list");
  });
});

describe("Activity Logs top-right Area selector (multi-Area MR)", () => {
  const AREA_JAY = id(810);
  const AREA_BAS = id(820);
  const MA_J4 = id(911);
  const MA_J5 = id(912);
  const MA_B1 = id(921);
  const inJay = { areaId: AREA_JAY, areaName: "Dev Jayanagar", areaCode: "DEV-JAY-01" };
  const inBas = { areaId: AREA_BAS, areaName: "Dev Basavanagudi", areaCode: "DEV-BAS-01" };

  const territory: MyTerritoriesResponse = MyTerritoriesResponseSchema.parse({
    role: "MR",
    areas: [
      {
        id: AREA_JAY,
        code: "DEV-JAY-01",
        name: "Dev Jayanagar",
        region: { id: id(700), code: "BLR", name: "Bengaluru" },
        assigned_at: "2026-01-05T04:30:00.000Z",
        micro_areas: [
          { id: MA_J4, name: "Dev 4th Block" },
          { id: MA_J5, name: "Dev 5th Block" },
        ],
      },
      {
        id: AREA_BAS,
        code: "DEV-BAS-01",
        name: "Dev Basavanagudi",
        region: { id: id(700), code: "BLR", name: "Bengaluru" },
        assigned_at: "2026-02-10T04:30:00.000Z",
        micro_areas: [{ id: MA_B1, name: "Bull Temple Road" }],
      },
    ],
  });

  const multi = buildActivityEntities(
    [
      doctor(21, "Dr. Kavya Rao", MA_J4, "Dev 4th Block", inJay),
      doctor(22, "Dr. Arun Kumar", MA_J5, "Dev 5th Block", inJay),
      doctor(23, "Dr. Suresh Bhat", MA_B1, "Bull Temple Road", inBas),
    ],
    [
      chemist(31, "Jayanagar Medicals", MA_J4, "Dev 4th Block", inJay),
      chemist(32, "Gandhi Bazaar Pharma", MA_B1, "Bull Temple Road", inBas),
      chemist(33, "Bull Temple Chemist", MA_B1, "Bull Temple Road", inBas),
    ],
  );

  const viewFor = (choice: AreaScopeChoice, over: { kind?: "ALL" | "DOCTOR" | "CHEMIST"; query?: string } = {}) =>
    buildActivityListView({ entities: multi, territory, choice, kind: over.kind ?? "ALL", query: over.query ?? "", loading: false, failed: false });

  it("defaults to the first assigned Area with that Area's exact counts", () => {
    const areas = assignedAreas(territory, multi);
    assert.deepEqual(
      areas.map((area) => area.name),
      ["Dev Jayanagar", "Dev Basavanagudi"],
      "served order, not alphabetical",
    );
    assert.equal(resolveAreaSelection(areas, null), AREA_JAY);

    const view = viewFor(INITIAL_AREA_SCOPE);
    assert.equal(view.area, AREA_JAY);
    assert.equal(view.summary.label, "Dev Jayanagar");
    assert.equal(view.summaryLine, "2 Micro-Areas · 2 Doctors · 1 Chemist");
    assert.equal(view.multiArea, true);
    assert.deepEqual(
      view.chips.map((chip) => [chip.label, chip.count]),
      [
        ["All", 3],
        ["Dev 4th Block", 2],
        ["Dev 5th Block", 1],
      ],
    );
    assert.deepEqual(names(view.visible), ["Dr. Arun Kumar", "Jayanagar Medicals", "Dr. Kavya Rao"]);
    assert.deepEqual(view.kindCounts, { ALL: 3, DOCTOR: 2, CHEMIST: 1 });
  });

  it("the picker lists `All Areas` first, then each Area with its Micro-Area / Doctor / Chemist counts", () => {
    const view = viewFor(INITIAL_AREA_SCOPE);
    assert.deepEqual(
      view.areaOptions.map((option) => [option.label, areaCountsLine(option)]),
      [
        ["All Areas", "3 Micro-Areas · 3 Doctors · 3 Chemists"],
        ["Dev Jayanagar", "2 Micro-Areas · 2 Doctors · 1 Chemist"],
        ["Dev Basavanagudi", "1 Micro-Area · 1 Doctor · 2 Chemists"],
      ],
    );
    assert.equal(view.areaOptions[0]?.value, ALL_AREAS);
  });

  it("switching Jayanagar -> Basavanagudi updates the pill, counts, chips and list, and resets the chip to All", () => {
    let choice = chooseMicroArea(INITIAL_AREA_SCOPE, MA_J5);
    assert.deepEqual(names(viewFor(choice).visible), ["Dr. Arun Kumar"]);

    choice = chooseArea(AREA_BAS);
    assert.equal(choice.microArea, ALL_MICRO_AREAS);
    const view = viewFor(choice);
    assert.equal(view.area, AREA_BAS);
    assert.equal(view.summary.label, "Dev Basavanagudi");
    assert.equal(view.summaryLine, "1 Micro-Area · 1 Doctor · 2 Chemists");
    assert.equal(view.microArea, ALL_MICRO_AREAS);
    assert.deepEqual(
      view.chips.map((chip) => chip.label),
      ["All", "Bull Temple Road"],
    );
    assert.deepEqual(names(view.visible), ["Bull Temple Chemist", "Gandhi Bazaar Pharma", "Dr. Suresh Bhat"], "A -> Z, honorifics ignored");
    assert.ok(!view.visible.some((row) => row.areaId === AREA_JAY), "Areas never mix");
  });

  it("an explicit reset to All happens even when the old chip would still exist (All Areas -> Jayanagar)", () => {
    const fromAll = chooseMicroArea(chooseArea(ALL_AREAS), MA_J4);
    assert.deepEqual(names(viewFor(fromAll).visible), ["Jayanagar Medicals", "Dr. Kavya Rao"]);
    const view = viewFor(chooseArea(AREA_JAY));
    assert.equal(view.microArea, ALL_MICRO_AREAS);
    assert.equal(view.visible.length, 3);
  });

  it("`All Areas` merges every Area's chips and rows; filters still apply on top", () => {
    const view = viewFor(chooseArea(ALL_AREAS));
    assert.equal(view.area, ALL_AREAS);
    assert.equal(view.summary.label, "All Areas");
    assert.equal(view.summaryLine, "3 Micro-Areas · 3 Doctors · 3 Chemists");
    assert.deepEqual(
      view.chips.map((chip) => chip.label),
      ["All", "Bull Temple Road", "Dev 4th Block", "Dev 5th Block"],
    );
    assert.equal(view.visible.length, 6);
    assert.deepEqual(names(viewFor(chooseArea(ALL_AREAS), { kind: "CHEMIST", query: "bazaar" }).visible), ["Gandhi Bazaar Pharma"]);
  });

  it("a stale or unassigned Area choice falls back to the first Area; a single-Area MR gets no `All Areas`", () => {
    assert.equal(viewFor(chooseArea(id(999))).area, AREA_JAY);
    const single = MyTerritoriesResponseSchema.parse({ ...territory, areas: territory.role === "MR" ? territory.areas.slice(0, 1) : [] });
    const areas = assignedAreas(single, multi);
    assert.equal(resolveAreaSelection(areas, ALL_AREAS), AREA_JAY, "All Areas needs 2+ Areas");
    assert.equal(scopeToAreaSelection(multi, areas, AREA_JAY).length, multi.length, "one Area: nothing is filtered out");
    const view = buildActivityListView({ entities: multi, territory: single, choice: INITIAL_AREA_SCOPE, kind: "ALL", query: "", loading: false, failed: false });
    assert.equal(view.multiArea, false);
    assert.deepEqual(
      view.areaOptions.map((option) => option.label),
      ["Dev Jayanagar"],
    );
  });

  it("an Area with no doctors or chemists yet is an empty state, not an error", () => {
    const emptyArea = buildActivityListView({ entities: [], territory, choice: chooseArea(AREA_BAS), kind: "ALL", query: "", loading: false, failed: false });
    assert.equal(emptyArea.listState, "empty");
    assert.equal(emptyArea.summaryLine, "1 Micro-Area · 0 Doctors · 0 Chemists");
  });
});

describe("Visit recap `<` / `>` paging", () => {
  it("opens on the latest visit; `>` is disabled there and `<` walks to the oldest, never out of bounds", () => {
    const total = 8;
    assert.deepEqual(recapStepState(0, total), { canGoOlder: true, canGoNewer: false });
    assert.equal(stepNewer(0, total), 0);
    let index = 0;
    for (let i = 0; i < 20; i += 1) index = stepOlder(index, total);
    assert.equal(index, total - 1);
    assert.deepEqual(recapStepState(index, total), { canGoOlder: false, canGoNewer: true });
    assert.equal(stepNewer(index, total), total - 2);
    assert.equal(clampRecapIndex(-3, total), 0);
    assert.equal(clampRecapIndex(99, total), total - 1);
    assert.equal(clampRecapIndex(Number.NaN, total), 0);
    assert.deepEqual(recapStepState(0, 1), { canGoOlder: false, canGoNewer: false });
    assert.equal(stepOlder(0, 0), 0);
  });

  it("labels `Latest · 1 of N` then `X of N` for 2, 3 and 8 visits, with the IST date and time", () => {
    assert.equal(recapCounterLabel(0, 2), "Latest · 1 of 2");
    assert.equal(recapCounterLabel(1, 2), "2 of 2");
    assert.equal(recapCounterLabel(0, 3), "Latest · 1 of 3");
    assert.equal(recapCounterLabel(2, 3), "3 of 3");
    assert.equal(recapCounterLabel(0, 8), "Latest · 1 of 8");
    assert.equal(recapCounterLabel(2, 8), "3 of 8");
    assert.equal(recapCounterLabel(7, 8), "8 of 8");
    assert.equal(recapCounterLabel(0, 0), "");
    assert.equal(formatRecapDate("2026-12-18T18:19:00.000Z"), "Fri, 18 Dec 2026");
    assert.equal(formatRecapTime("2026-12-18T18:19:00.000Z"), "11:49 PM");
    assert.equal(formatRecapDate("2026-12-18T19:00:00.000Z"), "Sat, 19 Dec 2026", "after 18:30 UTC it is already the next IST day");
    assert.equal(formatRecapDate("not a date"), "—");
  });

  it("the stepper header reads `Sat, 19 Dec 2026` / `10:46 AM · Latest · 1 of 2`, then `11:49 PM · 2 of 2`", () => {
    const list = recapList("Dr. Vikram Shetty", ["2026-12-19T05:16:00.000Z", "2026-12-18T18:19:00.000Z"]);
    const latest = buildRecapCard(list, 0);
    assert.equal(latest?.dateText, "Sat, 19 Dec 2026");
    assert.equal(`${latest?.timeText} · ${latest?.counterText}`, "10:46 AM · Latest · 1 of 2");
    const older = buildRecapCard(list, stepOlder(0, 2));
    assert.equal(older?.dateText, "Fri, 18 Dec 2026");
    assert.equal(`${older?.timeText} · ${older?.counterText}`, "11:49 PM · 2 of 2");
    assert.equal(older?.canGoOlder, false);
    assert.equal(older?.canGoNewer, true);
  });

  it("`<` / `>` jump only between real visit dates (never the empty calendar days in between)", () => {
    const visits = ["2026-12-19T05:16:00.000Z", "2026-12-14T06:00:00.000Z", "2026-12-02T09:30:00.000Z"];
    const list = recapList("Dr. Vikram Shetty", visits);
    const seen: string[] = [];
    let index = 0;
    for (let i = 0; i < 5; i += 1) {
      seen.push(buildRecapCard(list, index)?.dateText ?? "missing");
      index = stepOlder(index, visits.length);
    }
    const expected = visits.map(formatRecapDate);
    assert.deepEqual(seen, [...expected, expected[2], expected[2]], "stops on the oldest real visit");
    const back: string[] = [];
    for (let i = 0; i < 4; i += 1) {
      index = stepNewer(index, visits.length);
      back.push(buildRecapCard(list, index)?.dateText ?? "missing");
    }
    assert.deepEqual(back, [expected[1], expected[0], expected[0], expected[0]], "stops on the latest visit");
  });

  it("builds the card: outcome badge, plain-English summary, trimmed `Note:` only when non-empty", () => {
    const list: VisitRecapList = {
      entityId: id(1),
      entityName: "Dr. Vikram Shetty",
      microAreaName: "Jayanagar 4th Block",
      recaps: doctorRecaps(3).recaps.map((recap) => ({
        visitId: recap.visit_id,
        occurredAt: recap.occurred_at,
        outcome: recap.outcome,
        summary: recap.core_summary,
        note: recap.private_note?.trim() || null,
      })),
    };
    const latest = buildRecapCard(list, 0);
    assert.equal(latest?.counterText, "Latest · 1 of 3");
    assert.deepEqual(latest?.outcome, { label: "Met", tone: "success" });
    assert.equal(latest?.note, "Prefers visits before 11 AM.");
    assert.equal(latest?.canGoNewer, false);
    assert.equal(buildRecapCard(list, 1)?.note, null, "a blank note renders no Note box");
    const oldest = buildRecapCard(list, 2);
    assert.deepEqual(oldest?.outcome, { label: "Did Not Meet", tone: "warning" });
    assert.equal(oldest?.canGoOlder, false);
    assert.equal(buildRecapCard({ ...list, recaps: [] }, 0), null);
    assert.equal(NO_VISITS_TITLE, "No visits recorded yet.");
    assert.equal(emptyRecapMessage("doctor"), "Visits to this doctor by any MR will appear here.");
    assert.equal(emptyRecapMessage("chemist"), "Visits to this chemist by any MR will appear here.");
  });

  it("captions the Visit History heading with the loaded count", () => {
    assert.equal(visitHistoryCaption(2), "Last 2 visits");
    assert.equal(visitHistoryCaption(8), "Last 8 visits");
    assert.equal(visitHistoryCaption(1), "1 visit");
    assert.equal(visitHistoryCaption(0), null);
    assert.equal(visitHistoryCaption(null), null);
  });
});

describe("Visit recap data flow", () => {
  it("GET /api/doctors/:id/visit-recaps?limit=8 is validated by the shared schema (handover summary + private note)", async () => {
    const live = liveEndpoints(async () => doctorRecaps(8));
    const list = await fetchVisitRecaps(live.endpoints, DOCTOR_A, new AbortController().signal);
    assert.deepEqual(live.paths, [`/api/doctors/${id(1)}/visit-recaps?limit=8`]);
    assert.equal(list.recaps.length, 8);
    assert.match(list.recaps[0]?.summary ?? "", /^Another MR met Dr\. Vikram Shetty/);
    assert.equal(list.recaps[0]?.note, "Prefers visits before 11 AM.");
    assert.equal(list.recaps[1]?.note, null, "a blank note is not shown");
    assert.equal(live.signals.length, 1);
    assert.equal(buildRecapCard(list, 0)?.counterText, "Latest · 1 of 8");
  });

  it("GET /api/chemists/:id/visit-recaps?limit=8 maps audit_summary and never carries a note", async () => {
    const live = liveEndpoints(async () => chemistRecaps(2));
    const list = await fetchVisitRecaps(live.endpoints, CHEMIST_A, new AbortController().signal);
    assert.deepEqual(live.paths, [`/api/chemists/${id(11)}/visit-recaps?limit=8`]);
    assert.match(list.recaps[0]?.summary ?? "", /^Another MR audited Sri Ganesh Medicals/);
    assert.deepEqual(
      list.recaps.map((recap) => recap.note),
      [null, null],
    );
    assert.equal(buildRecapCard(list, 1)?.outcome.label, "Did Not Meet");
  });

  it("rejects a body with unknown or private fields (strict shared schema)", async () => {
    const leaky = doctorRecaps(1);
    const live = liveEndpoints(async () => ({ ...leaky, recaps: [{ ...leaky.recaps[0], profiling_summary: "x" }] }));
    await assert.rejects(fetchVisitRecaps(live.endpoints, DOCTOR_A, new AbortController().signal));
    const tooMany = liveEndpoints(async () => doctorRecaps(9));
    await assert.rejects(fetchVisitRecaps(tooMany.endpoints, DOCTOR_A, new AbortController().signal));
  });

  it("paging `<` / `>` never sends another request", async () => {
    const live = liveEndpoints(async () => doctorRecaps(8));
    const { loader } = loaderOver((target, signal) => fetchVisitRecaps(live.endpoints, target, signal));
    await loader.load(DOCTOR_A);
    assert.equal(loader.getState().status, "ready");
    assert.equal(loader.getState().index, 0);
    loader.newer();
    assert.equal(loader.getState().index, 0);
    for (let i = 0; i < 10; i += 1) loader.older();
    assert.equal(loader.getState().index, 7);
    loader.newer();
    assert.equal(loader.getState().index, 6);
    assert.equal(live.paths.length, 1);
  });

  it("a second load supersedes a slow first one: the first is aborted and its response ignored", async () => {
    const slow = deferred<VisitRecapList>();
    const fast = deferred<VisitRecapList>();
    const signals: AbortSignal[] = [];
    let calls = 0;
    const { loader } = loaderOver((_target, signal) => {
      signals.push(signal);
      calls += 1;
      return calls === 1 ? slow.promise : fast.promise;
    });
    const first = loader.load(DOCTOR_A);
    const second = loader.load(DOCTOR_A);
    assert.equal(signals[0]?.aborted, true);
    fast.resolve(recapList("Fresh", ["2026-12-19T05:16:00.000Z"]));
    await second;
    slow.resolve(recapList("Stale", []));
    await first;
    assert.equal(loader.getState().list?.entityName, "Fresh");
  });

  it("leaving the page drops a response that lands later and aborts it", async () => {
    const slow = deferred<VisitRecapList>();
    let signal: AbortSignal | null = null;
    const { loader, states } = loaderOver((_target, s) => {
      signal = s;
      return slow.promise;
    });
    const pending = loader.load(DOCTOR_A);
    const emitted = states.length;
    loader.cancel();
    assert.equal((signal as AbortSignal | null)?.aborted, true);
    slow.resolve(recapList("Dr. Vikram Shetty", []));
    await pending;
    assert.equal(states.length, emitted, "nothing is emitted after unmount");
    assert.equal(loader.getState().status, "loading");
  });

  it("pull-to-refresh keeps the shown visit until fresh data lands, then opens on the latest visit", async () => {
    let round = 0;
    const next = [deferred<VisitRecapList>(), deferred<VisitRecapList>()];
    const { loader } = loaderOver(() => next[round++]!.promise);
    const first = loader.load(DOCTOR_A);
    next[0]!.resolve(recapList("Dr. Vikram Shetty", ["2026-12-18T18:19:00.000Z", "2026-12-17T06:00:00.000Z"]));
    await first;
    loader.older();
    assert.equal(loader.getState().index, 1);

    const refresh = loader.refresh();
    assert.equal(loader.getState().status, "ready");
    assert.equal(loader.getState().refreshing, true);
    assert.equal(loader.getState().list?.recaps.length, 2, "the loaded visits stay on screen while refreshing");
    next[1]!.resolve(recapList("Dr. Vikram Shetty", ["2026-12-19T05:16:00.000Z", "2026-12-18T18:19:00.000Z", "2026-12-17T06:00:00.000Z"]));
    await refresh;
    assert.equal(loader.getState().refreshing, false);
    assert.equal(loader.getState().index, 0);
    assert.equal(loader.getState().list?.recaps.length, 3);
  });

  it("a refresh that fails offline keeps the loaded visits and says why", async () => {
    let online = true;
    const live = liveEndpoints(async () => {
      if (!online) throw new NetworkError(false);
      return doctorRecaps(2);
    });
    const { loader } = loaderOver((target, signal) => fetchVisitRecaps(live.endpoints, target, signal));
    await loader.load(DOCTOR_A);
    online = false;
    await loader.refresh();
    assert.equal(loader.getState().status, "ready");
    assert.equal(loader.getState().list?.recaps.length, 2);
    assert.equal(loader.getState().message, RECAP_OFFLINE);
    assert.equal(loader.getState().refreshing, false);
  });

  it("empty history is a ready state with no card", async () => {
    const live = liveEndpoints(async () => doctorRecaps(0));
    const { loader } = loaderOver((target, signal) => fetchVisitRecaps(live.endpoints, target, signal));
    await loader.load(DOCTOR_A);
    const state = loader.getState();
    assert.equal(state.status, "ready");
    assert.equal(state.list?.recaps.length, 0);
    assert.equal(state.list ? buildRecapCard(state.list, state.index) : "missing", null);
  });

  it("offline shows a plain error and Retry loads the history", async () => {
    let online = false;
    const live = liveEndpoints(async () => {
      if (!online) throw new NetworkError(false);
      return doctorRecaps(2);
    });
    const { loader } = loaderOver((target, signal) => fetchVisitRecaps(live.endpoints, target, signal));
    await loader.load(DOCTOR_A);
    assert.equal(loader.getState().status, "error");
    assert.equal(loader.getState().message, RECAP_OFFLINE);
    online = true;
    await loader.retry();
    assert.equal(loader.getState().status, "ready");
    assert.equal(loader.getState().list?.recaps.length, 2);
  });

  it("a 404 says the entity left the territory; anything else is a generic message", async () => {
    const gone = loaderOver(async () => {
      throw new ApiError(404, "NOT_FOUND");
    });
    await gone.loader.load(CHEMIST_A);
    assert.equal(gone.loader.getState().message, "This chemist is no longer in your territory.");
    const broken = loaderOver(async () => {
      throw new Error("SQL syntax error near SELECT");
    });
    await broken.loader.load(DOCTOR_A);
    assert.equal(broken.loader.getState().message, RECAP_LOAD_FAILED);
  });
});

describe("Full-screen Activity Log detail", () => {
  const doctorDto = {
    id: id(1),
    code: "DR-0001",
    full_name: "Dr. Vikram Shetty",
    clinic_name: "Shetty Heart Clinic",
    specialty: "Cardiologist",
    category: "A",
    facility_type: "FRONT_DOOR",
    address: "12 9th Main, Jayanagar",
    latitude: 12.93,
    longitude: 77.58,
    pin_accuracy_meters: 8,
    status: "ACTIVE",
    total_visit_count: 4,
    linked_chemists: [{ link_id: id(501), link_tier: "PRIMARY", distance_meters: 35, status: "ACTIVE", chemist: { id: id(11), code: null, name: "Sri Ganesh Medicals" } }],
    territory: { region: null, area: { id: id(800), code: "BLR-SOU-01", name: "Bengaluru South" }, micro_area: { id: MA_JAYANAGAR, name: "Jayanagar 4th Block" } },
    created_at: "2026-01-01T00:00:00.000Z",
    profiling_summary: "manager-only",
    quality_multiplier_q: 0.4,
  };
  const chemistDto = {
    id: id(11),
    code: "CH-0011",
    name: "Sri Ganesh Medicals",
    owner_name: "K. Lakshmi",
    address: "4th Block Market Road",
    linked_doctor: null,
    latitude: 12.93,
    longitude: 77.58,
    pin_accuracy_meters: 6,
    status: "ACTIVE",
    total_visit_count: 2,
    customer_status: "EXISTING",
    territory: { region: null, area: { id: id(800), code: "BLR-SOU-01", name: "Bengaluru South" }, micro_area: { id: MA_JAYANAGAR, name: "Jayanagar 4th Block" } },
    created_at: "2026-01-01T00:00:00.000Z",
  };

  it("route params parse into a target; malformed links are rejected", () => {
    assert.deepEqual(parseDetailParams({ entityType: "DOCTOR", entityId: id(1), name: "Dr. Vikram Shetty", microAreaName: "Jayanagar 4th Block" }), DOCTOR_A);
    assert.deepEqual(parseDetailParams({ entityType: ["CHEMIST"], entityId: [id(11)] }), { kind: "chemist", id: id(11), name: "Chemist", microAreaName: null });
    assert.equal(parseDetailParams({ entityType: "MR", entityId: id(1) }), null);
    assert.equal(parseDetailParams({ entityType: "DOCTOR", entityId: "1 OR 1=1" }), null);
    assert.equal(parseDetailParams({ entityType: "DOCTOR" }), null);
  });

  it("the href carries the type, uuid and instant-display name / Micro-Area (omitted when unknown)", () => {
    assert.deepEqual(activityLogDetailHref(DOCTOR_A), {
      pathname: ACTIVITY_LOG_DETAIL_PATHNAME,
      params: { entityType: "DOCTOR", entityId: id(1), name: "Dr. Vikram Shetty", microAreaName: "Jayanagar 4th Block" },
    });
    assert.deepEqual(activityLogDetailHref({ ...CHEMIST_A, microAreaName: null }).params, { entityType: "CHEMIST", entityId: id(11), name: "Sri Ganesh Medicals" });
    const row = entities.find((entity) => entity.id === id(11)) as ActivityEntity;
    assert.deepEqual(parseDetailParams(activityLogDetailHref(toRecapTarget(row)).params), toRecapTarget(row), "href round-trips");
  });

  it("GET /api/doctors/:id and GET /api/chemists/:id map into the Directory shape; unknown private keys are stripped", async () => {
    const fake = fakeRequest(async (path) => (path.startsWith("/api/doctors/") ? { doctor: doctorDto } : { chemist: chemistDto }));
    const api = createDirectoryEndpoints({ request: fake.request });
    const raw = await api.getDoctor(id(1));
    assert.equal("profiling_summary" in raw, false);
    assert.equal("quality_multiplier_q" in raw, false);
    const doc = await fetchDetailEntity(api, DOCTOR_A, new AbortController().signal);
    const chem = await fetchDetailEntity(api, CHEMIST_A, new AbortController().signal);
    assert.deepEqual(fake.paths, [`/api/doctors/${id(1)}`, `/api/doctors/${id(1)}`, `/api/chemists/${id(11)}`]);
    assert.equal(doc.kind, "doctor");
    assert.equal(chem.kind, "chemist");
    assert.equal(fake.signals.length, 2, "both detail fetches are abortable");
  });

  it("Doctor header: name, Doctor pill, MR-visible Class badge, Clinic, Specialty, Micro-Area", () => {
    const vikram = doctor(1, "Dr. Vikram Shetty", MA_JAYANAGAR, "Jayanagar 4th Block", { facilityName: "Shetty Heart Clinic" });
    const header = buildDetailHeader(DOCTOR_A, vikram, null);
    assert.equal(header.name, "Dr. Vikram Shetty");
    assert.equal(header.typeLabel, "Doctor");
    assert.deepEqual(header.badge, { label: "Class A", tone: "tier" });
    assert.deepEqual(
      header.facts.map((fact) => [fact.label, fact.value]),
      [
        ["Clinic", "Shetty Heart Clinic"],
        ["Specialty", "Cardiologist"],
        ["Micro-Area", "Jayanagar 4th Block"],
      ],
    );
    const bare = buildDetailHeader(DOCTOR_A, doctor(1, "Dr. Vikram Shetty", MA_JAYANAGAR, "Jayanagar 4th Block", { category: null, specialty: "  " }), null);
    assert.equal(bare.badge, null, "no class captured: the badge is omitted");
    assert.deepEqual(
      bare.facts.map((fact) => fact.key),
      ["microArea"],
      "missing clinic / specialty leave no empty rows",
    );
  });

  it("Chemist header: name, Chemist pill, customer badge, Owner, Micro-Area, Address", () => {
    const shop = chemist(11, "Sri Ganesh Medicals", MA_JAYANAGAR, "Jayanagar 4th Block", { ownerName: "K. Lakshmi", address: "4th Block Market Road" });
    const header = buildDetailHeader(CHEMIST_A, shop, null);
    assert.equal(header.typeLabel, "Chemist");
    assert.deepEqual(header.badge, { label: "Existing Customer", tone: "existing" });
    assert.deepEqual(
      header.facts.map((fact) => [fact.label, fact.value]),
      [
        ["Owner", "K. Lakshmi"],
        ["Micro-Area", "Jayanagar 4th Block"],
        ["Address", "4th Block Market Road"],
      ],
    );
    assert.deepEqual(buildDetailHeader(CHEMIST_A, { ...shop, customerStatus: "NEW" }, null).badge, { label: "New Prospect", tone: "new" });
  });

  it("live details win; offline falls back to the cached Directory row, then to the route params", () => {
    const cached = doctor(1, "Dr. Vikram Shetty", MA_JAYANAGAR, "Jayanagar 4th Block", { facilityName: "Old Clinic Name" });
    const live = { ...cached, facilityName: "Shetty Heart Clinic" };
    assert.equal(resolveDetailEntity(DOCTOR_A, live, [cached], []), live);
    assert.equal(resolveDetailEntity(DOCTOR_A, undefined, [cached], []), cached, "offline: cached Directory fields");
    assert.equal(resolveDetailEntity(DOCTOR_A, { ...live, id: id(2) }, [cached], []), cached, "a row for another id is never shown");
    assert.equal(resolveDetailEntity(DOCTOR_A, undefined, [{ ...cached, localSync: { state: "PENDING_SYNC", reason: null } }], []), null);

    const fromParams = buildDetailHeader(DOCTOR_A, null, null);
    assert.equal(fromParams.name, "Dr. Vikram Shetty");
    assert.equal(fromParams.badge, null);
    assert.deepEqual(fromParams.facts, [{ key: "microArea", label: "Micro-Area", value: "Jayanagar 4th Block" }]);
    const fromRecaps = buildDetailHeader({ ...DOCTOR_A, microAreaName: null }, null, { ...recapList("Dr. Vikram Shetty", []), microAreaName: "Jayanagar 4th Block" });
    assert.equal(fromRecaps.facts[0]?.value, "Jayanagar 4th Block");
  });
});

describe("Linked Chemists on a Doctor's Activity Log", () => {
  const link = (partner: DirectoryChemist | { id: string; name: string }, tier: TieredLink["tier"], distanceMeters: number, status: TieredLink["status"] = "ACTIVE"): TieredLink => ({
    linkId: `link:${partner.id}`,
    partnerId: partner.id,
    partnerName: partner.name,
    partnerCode: null,
    tier,
    distanceMeters,
    status,
  });
  const [sriGanesh, apollo, unmapped] = CHEMISTS as [DirectoryChemist, DirectoryChemist, DirectoryChemist];
  const linkedDoctor = doctor(40, "Dr. Linked", MA_JAYANAGAR, "Jayanagar 4th Block", {
    linkedChemists: [
      link(sriGanesh, "SECONDARY", 80),
      link(apollo, "PRIMARY", 30),
      link({ id: id(99), name: "Outside Chemist" }, "TERRITORY", 10),
      link(unmapped, "PRIMARY", 5, "PENDING_APPROVAL"),
    ],
  });

  it("lists ACTIVE linked chemists the MR can open, PRIMARY first, with Micro-Area and tier", () => {
    const rows = buildLinkedChemistRows(linkedDoctor, CHEMISTS);
    assert.deepEqual(
      rows.map((row) => [row.name, row.microAreaName, row.detail]),
      [
        ["Apollo Pharmacy", "Adugodi", "Primary"],
        ["Sri Ganesh Medicals", "Jayanagar 4th Block", "Secondary"],
      ],
    );
    assert.ok(rows.every((row) => row.kind === "chemist"));
  });

  it("is empty (section hidden) for a doctor with no linked chemist, and for a chemist", () => {
    assert.deepEqual(buildLinkedChemistRows(doctor(41, "Dr. Solo", MA_BTM, "BTM Layout"), CHEMISTS), []);
    assert.deepEqual(buildLinkedChemistRows(sriGanesh, CHEMISTS), []);
    assert.deepEqual(buildLinkedChemistRows(null, CHEMISTS), []);
  });

  it("tapping a linked chemist pushes that chemist's own Activity Log with exact params, once per double tap", () => {
    const pushed: ActivityLogDetailHref[] = [];
    const open = guardedDetailOpener((href) => pushed.push(href), createPressGate({ now: () => 0 }));
    const [first] = buildLinkedChemistRows(linkedDoctor, CHEMISTS);
    assert.ok(first);
    assert.equal(open(toRecapTarget(first)), true);
    assert.equal(open(toRecapTarget(first)), false);
    assert.deepEqual(pushed, [
      { pathname: ACTIVITY_LOG_DETAIL_PATHNAME, params: { entityType: "CHEMIST", entityId: id(12), name: "Apollo Pharmacy", microAreaName: "Adugodi" } },
    ]);
  });

  it("Doctor -> Linked Chemist stacks a second detail page; Back returns to the Doctor's page", () => {
    const routeNames = ["(tabs)", "activity-logs", "activity-log-detail"];
    const router = StackRouter({});
    const config = { routeNames, routeParamList: {}, routeGetIdList: {} };
    let state: unknown = { ...createInitialState({ routeNames, initialRouteName: "(tabs)", parentChain: "" }), type: "stack", stale: false, preloadedRoutes: [] };
    const dispatch = (action: { type: string; payload?: { name: string; params?: object } }) => {
      const result = router.getStateForAction(state as never, action as never, config as never);
      assert.ok(typeof result === "object" && result !== null && "state" in result, `${action.type} was not handled`);
      state = result.state;
    };
    const top = () => {
      const routes = (state as { routes: { name: string; params?: Record<string, string> }[] }).routes;
      return { names: routes.map((route) => route.name), params: routes.at(-1)?.params };
    };
    const name = (href: ActivityLogDetailHref) => href.pathname.replace("/(mr)/", "");

    dispatch({ type: "PUSH", payload: { name: "activity-logs" } });
    const doctorHref = activityLogDetailHref(toRecapTarget(entities.find((row) => row.id === id(1)) as ActivityEntity));
    dispatch({ type: "PUSH", payload: { name: name(doctorHref), params: doctorHref.params } });
    const [linked] = buildLinkedChemistRows(linkedDoctor, CHEMISTS);
    const chemistHref = activityLogDetailHref(toRecapTarget(linked as ActivityEntity));
    dispatch({ type: "PUSH", payload: { name: name(chemistHref), params: chemistHref.params } });
    assert.deepEqual(top().names, ["(tabs)", "activity-logs", "activity-log-detail", "activity-log-detail"]);
    assert.equal(top().params?.entityType, "CHEMIST");

    dispatch({ type: "GO_BACK" });
    assert.deepEqual(top().names, ["(tabs)", "activity-logs", "activity-log-detail"]);
    assert.equal(top().params?.entityType, "DOCTOR");
    assert.equal(top().params?.entityId, id(1));
  });
});

describe("Activity Logs wiring and privacy", () => {
  const read = (path: string) => readFileSync(path, "utf8");
  const feature = join(src, "features", "activity-logs");
  const listRoute = join(src, "app", "(mr)", "activity-logs.tsx");
  const detailRoute = join(src, "app", "(mr)", "activity-log-detail.tsx");

  it("the list route renders ActivityLogsScreen and the detail route renders ActivityLogDetailScreen", () => {
    const route = read(listRoute);
    assert.match(route, /ActivityLogsScreen/);
    assert.doesNotMatch(route, /ComingSoon/);
    const detail = read(detailRoute);
    assert.match(detail, /ActivityLogDetailScreen/);
    assert.match(detail, /parseDetailParams/);
  });

  it("the half-screen recap sheet and the banner card are gone; rows push the full-screen page", () => {
    assert.equal(existsSync(join(feature, "components", "visit-recap-sheet.tsx")), false);
    assert.equal(existsSync(join(feature, "components", "territory-header-card.tsx")), false);
    assert.equal(existsSync(join(feature, "use-visit-recaps.ts")), false);
    for (const file of walk(feature)) assert.doesNotMatch(read(file), /VisitRecapSheet|TerritoryHeaderCard|useVisitRecaps/, file);

    const list = read(join(feature, "activity-logs-screen.tsx"));
    assert.match(list, /useOpenActivityLog/);
    assert.match(list, /AreaSelectorPill/);
    const detail = read(join(feature, "activity-log-detail-screen.tsx"));
    assert.match(detail, /LinkedChemistsSection/);
    assert.match(detail, /VisitHistorySection/);
    assert.doesNotMatch(detail, /SheetModal/);
    const opener = read(join(feature, "use-open-activity-log.ts"));
    assert.match(opener, /router\.push\(href\)/, "a stack push, so a Linked Chemist opens above its Doctor");
    assert.match(opener, /navigationGate/);
  });

  it("no Activity Logs source (list, detail page, routes) references private coaching, profiling or audit fields", () => {
    const files = [...walk(feature), listRoute, detailRoute];
    assert.ok(files.length >= 20);
    for (const file of files) assert.doesNotMatch(read(file), PRIVATE, file);
  });
});
