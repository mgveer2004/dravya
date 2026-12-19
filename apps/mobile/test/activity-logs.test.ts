import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import type { ChemistVisitRecapsResponse, DoctorVisitRecapsResponse } from "@dravya/shared";
import type { z } from "zod";
import type { ApiClient } from "../src/api/client";
import { createEndpoints } from "../src/api/endpoints";
import { ApiError, NetworkError } from "../src/api/errors";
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
} from "../src/features/activity-logs/activity-logs-helpers";
import { createRecapLoader, fetchVisitRecaps, type RecapSheetState } from "../src/features/activity-logs/recap-loader";
import {
  buildActivityEntities,
  buildRecapCard,
  buildTerritoryHeader,
  emptyRecapMessage,
  MICRO_AREA_FALLBACK,
  RECAP_LOAD_FAILED,
  RECAP_OFFLINE,
  resolveListState,
  TERRITORY_FALLBACK,
  type RecapTarget,
  type VisitRecapList,
} from "../src/features/activity-logs/screen-model";
import type { DirectoryChemist, DirectoryDoctor } from "../src/features/directory/models";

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

/** Real `createEndpoints` over a fake transport that validates each body with the endpoint's own shared schema. */
function liveEndpoints(respond: (path: string, signal: AbortSignal | undefined) => Promise<unknown>) {
  const paths: string[] = [];
  const signals: AbortSignal[] = [];
  const request = (async (path: string, options: { schema: z.ZodType; signal?: AbortSignal }) => {
    paths.push(path);
    if (options.signal) signals.push(options.signal);
    return options.schema.parse(await respond(path, options.signal));
  }) as ApiClient["request"];
  return { endpoints: createEndpoints({ request }), paths, signals };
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
  const states: RecapSheetState[] = [];
  const loader = createRecapLoader({ fetchRecaps, onChange: (state) => states.push(state) });
  return { loader, states };
}

const DOCTOR_A: RecapTarget = { kind: "doctor", id: id(1), name: "Dr. Vikram Shetty", microAreaName: "Jayanagar 4th Block" };
const DOCTOR_B: RecapTarget = { kind: "doctor", id: id(2), name: "Dr. Anita Rao", microAreaName: "BTM Layout" };
const CHEMIST_A: RecapTarget = { kind: "chemist", id: id(11), name: "Sri Ganesh Medicals", microAreaName: "Jayanagar 4th Block" };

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

  it("header and list states: loading, error, empty, no matches", () => {
    const header = buildTerritoryHeader(null, entities);
    assert.equal(header.title, "Bengaluru South");
    assert.equal(header.summary, "4 Micro-Areas · 3 doctors · 3 chemists");
    assert.deepEqual(buildTerritoryHeader(null, []), { title: TERRITORY_FALLBACK, summary: "No doctors or chemists yet" });

    assert.equal(resolveListState({ loading: true, failed: false, total: 0, shown: 0 }), "loading");
    assert.equal(resolveListState({ loading: false, failed: true, total: 0, shown: 0 }), "error");
    assert.equal(resolveListState({ loading: false, failed: false, total: 0, shown: 0 }), "empty");
    assert.equal(resolveListState({ loading: false, failed: true, total: 6, shown: 0 }), "no-matches", "a cached list still shows when a refresh fails");
    assert.equal(resolveListState({ loading: true, failed: false, total: 6, shown: 2 }), "list");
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

  it("labels `Latest · 1 of 8` then `X of Y`, with the IST date and time", () => {
    assert.equal(recapCounterLabel(0, 8), "Latest · 1 of 8");
    assert.equal(recapCounterLabel(2, 8), "3 of 8");
    assert.equal(recapCounterLabel(7, 8), "8 of 8");
    assert.equal(recapCounterLabel(0, 0), "");
    assert.equal(formatRecapDate("2026-12-18T18:19:00.000Z"), "Fri, 18 Dec 2026");
    assert.equal(formatRecapTime("2026-12-18T18:19:00.000Z"), "11:49 PM");
    assert.equal(formatRecapDate("2026-12-18T19:00:00.000Z"), "Sat, 19 Dec 2026", "after 18:30 UTC it is already the next IST day");
    assert.equal(formatRecapDate("not a date"), "—");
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
    const oldest = buildRecapCard(list, 2);
    assert.deepEqual(oldest?.outcome, { label: "Did Not Meet", tone: "warning" });
    assert.equal(oldest?.canGoOlder, false);
    assert.equal(buildRecapCard({ ...list, recaps: [] }, 0), null);
    assert.equal(emptyRecapMessage("doctor"), "No visits recorded for this doctor yet.");
    assert.equal(emptyRecapMessage("chemist"), "No visits recorded for this chemist yet.");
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
  });

  it("GET /api/chemists/:id/visit-recaps?limit=8 maps audit_summary and never carries a note", async () => {
    const live = liveEndpoints(async () => chemistRecaps(2));
    const list = await fetchVisitRecaps(live.endpoints, CHEMIST_A, new AbortController().signal);
    assert.deepEqual(live.paths, [`/api/chemists/${id(11)}/visit-recaps?limit=8`]);
    assert.match(list.recaps[0]?.summary ?? "", /^Another MR audited Sri Ganesh Medicals/);
    assert.deepEqual(list.recaps.map((recap) => recap.note), [null, null]);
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
    await loader.open(DOCTOR_A);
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

  it("switching from Doctor A to Doctor B ignores A's slow response and aborts it", async () => {
    const slowA = deferred<VisitRecapList>();
    const fastB = deferred<VisitRecapList>();
    const signals = new Map<string, AbortSignal>();
    const { loader } = loaderOver((target, signal) => {
      signals.set(target.id, signal);
      return target.id === DOCTOR_A.id ? slowA.promise : fastB.promise;
    });
    const openA = loader.open(DOCTOR_A);
    const openB = loader.open(DOCTOR_B);
    assert.equal(signals.get(DOCTOR_A.id)?.aborted, true);
    fastB.resolve({ entityId: id(2), entityName: "Dr. Anita Rao", microAreaName: "BTM Layout", recaps: [] });
    await openB;
    slowA.resolve({ entityId: id(1), entityName: "Dr. Vikram Shetty", microAreaName: null, recaps: [] });
    await openA;
    assert.equal(loader.getState().target?.id, DOCTOR_B.id);
    assert.equal(loader.getState().list?.entityName, "Dr. Anita Rao");
  });

  it("closing the sheet drops a response that lands later", async () => {
    const slow = deferred<VisitRecapList>();
    const { loader, states } = loaderOver(() => slow.promise);
    const open = loader.open(DOCTOR_A);
    loader.close();
    slow.resolve({ entityId: id(1), entityName: "Dr. Vikram Shetty", microAreaName: null, recaps: [] });
    await open;
    assert.equal(loader.getState().status, "closed");
    assert.equal(states.at(-1)?.status, "closed");
  });

  it("empty history is a ready state with no card", async () => {
    const live = liveEndpoints(async () => doctorRecaps(0));
    const { loader } = loaderOver((target, signal) => fetchVisitRecaps(live.endpoints, target, signal));
    await loader.open(DOCTOR_A);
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
    await loader.open(DOCTOR_A);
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
    await gone.loader.open(CHEMIST_A);
    assert.equal(gone.loader.getState().message, "This chemist is no longer in your territory.");
    const broken = loaderOver(async () => {
      throw new Error("SQL syntax error near SELECT");
    });
    await broken.loader.open(DOCTOR_A);
    assert.equal(broken.loader.getState().message, RECAP_LOAD_FAILED);
  });
});

describe("Activity Logs wiring and privacy", () => {
  const read = (path: string) => readFileSync(path, "utf8");

  it("the route renders ActivityLogsScreen, not ComingSoon", () => {
    const route = read(join(src, "app", "(mr)", "activity-logs.tsx"));
    assert.match(route, /ActivityLogsScreen/);
    assert.doesNotMatch(route, /ComingSoon/);
  });

  it("no Activity Logs source references private coaching, profiling or audit fields", () => {
    const files = [...walk(join(src, "features", "activity-logs")), join(src, "app", "(mr)", "activity-logs.tsx")];
    assert.ok(files.length >= 10);
    for (const file of files) assert.doesNotMatch(read(file), PRIVATE, file);
  });
});
