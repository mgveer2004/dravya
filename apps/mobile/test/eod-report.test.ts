import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { MrSummaryResponseSchema, type EodDetail, type EodDivertedStop, type KpiCounts, type MrSummaryResponse } from "@dravya/shared";
import type { z } from "zod";
import type { ApiClient } from "../src/api/client";
import { createEndpoints } from "../src/api/endpoints";
import { createEodReportLoader, fetchEodReport, type EodReportState } from "../src/features/eod/report-loader";
import {
  AREA_FALLBACK,
  AUTO_DIVERT_AT_CLOSE,
  AUTO_DIVERT_AT_END_ROUTE,
  buildEodView,
  DIVERT_NO_REASON,
  EOD_LOAD_FAILED,
  EOD_REFRESH_FAILED,
  NO_CHEMIST_AUDITS_MESSAGE,
  NO_DOCTOR_VISITS_MESSAGE,
  NO_POB_MESSAGE,
  NO_SAMPLES_MESSAGE,
  pendingSyncMessage,
} from "../src/features/eod/screen-model";

const src = fileURLToPath(new URL("../src", import.meta.url));
const TODAY = "2026-12-18";
const YESTERDAY = "2026-12-17";
const PRIVATE = /profiling_summary|coaching_notes|conflict_codes|CX_/;

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const kpi = (over: Partial<KpiCounts> = {}): KpiCounts => ({
  planned: 10,
  completed: 8,
  did_not_meet: 1,
  mr_diverted: 1,
  left_without_submit: 0,
  eod_auto_divert: 1,
  still_planned: 0,
  ad_hoc_approved: 1,
  ad_hoc_pending: 1,
  ad_hoc_rejected: 0,
  unanswered_warnings: 0,
  ...over,
});

function detail(date: string, over: Partial<EodDetail> = {}): EodDetail {
  return {
    day_header: {
      date,
      area_names: ["Jayanagar", "BTM Layout"],
      route_plan_id: id(1),
      route_status: "COMPLETED",
      started_at: `${date}T04:05:00.000Z`,
      ended_at: `${date}T13:15:00.000Z`,
      eod_note: "  Dr. Rao asked for the new brochure.  ",
    },
    day_kpis: { doctors_met: 6, doctors_did_not_meet: 1, chemists_audited: 2, chemists_did_not_meet: 0 },
    bag_rollup: {
      samples: [
        { product_id: id(11), product_name: "Dravcal D3", total_units: 8 },
        { product_id: id(12), product_name: "Neurodrav Forte Plus Extended Release 500", total_units: 4 },
      ],
      pob: { doctor_total_inr: 1250, chemist_total_inr: 123750 },
    },
    doctor_visits: [
      {
        visit_id: id(21),
        visit_log_id: id(31),
        doctor_id: id(41),
        doctor_name: "Dr. Anita Rao",
        micro_area_name: "4th Block",
        outcome: "MET",
        visit_status: "ON_SITE",
        occurred_at: `${date}T04:45:00.000Z`,
        core_summary: "You met Dr. Anita Rao and detailed Dravcal D3.",
        private_note: "Prefers visits before 11 AM.",
      },
      {
        visit_id: id(22),
        visit_log_id: null,
        doctor_id: id(42),
        doctor_name: null,
        micro_area_name: null,
        outcome: "DID_NOT_MEET",
        visit_status: "DID_NOT_MEET",
        occurred_at: `${date}T06:00:00.000Z`,
        core_summary: "You could not meet the doctor: clinic closed.",
        private_note: "   ",
      },
    ],
    chemist_audits: [
      {
        visit_id: id(51),
        audit_id: id(61),
        chemist_id: id(71),
        chemist_name: "Sri Sai Medicals",
        micro_area_name: "9th Block",
        outcome: "MET",
        visit_status: "ON_SITE",
        occurred_at: `${date}T08:30:00.000Z`,
        audit_summary: "You audited Sri Sai Medicals: Dravcal D3 in stock. POB recorded: ₹1,23,750.",
      },
    ],
    diverted_stops: [],
    ...over,
  };
}

function divertedStop(n: number, over: Partial<EodDivertedStop> = {}): EodDivertedStop {
  return {
    target_id: id(80 + n),
    visit_id: id(90 + n),
    entity_type: "DOCTOR",
    entity_id: id(100 + n),
    entity_name: `Dr. Divert ${n}`,
    micro_area_name: "4th Block",
    status: "MR_DIVERTED",
    reason_code: null,
    reason: "Clinic Closed: shutter down",
    occurred_at: `${TODAY}T05:30:00.000Z`,
    ...over,
  };
}

function summary(date: string, eod: EodDetail | null = detail(date), totals: KpiCounts = kpi()): MrSummaryResponse {
  return MrSummaryResponseSchema.parse({
    from: date,
    to: date,
    mr: null,
    mr_count: 1,
    totals,
    days: [{ date, ...totals }],
    ...(eod ? { eod_detail: eod } : {}),
  });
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

/** Real `createEndpoints` over a fake transport that validates each body with the endpoint's own shared schema. */
function liveEndpoints(respond: (path: string) => Promise<unknown>) {
  const paths: string[] = [];
  const signals: AbortSignal[] = [];
  const request = (async (path: string, options: { schema: z.ZodType; signal?: AbortSignal }) => {
    paths.push(path);
    if (options.signal) signals.push(options.signal);
    return options.schema.parse(await respond(path));
  }) as ApiClient["request"];
  return { endpoints: createEndpoints({ request }), paths, signals };
}

function loaderOver(endpoints: ReturnType<typeof createEndpoints>, initialDate = TODAY) {
  const states: EodReportState[] = [];
  const loader = createEodReportLoader({
    fetchReport: (date, signal) => fetchEodReport(endpoints, date, signal),
    onChange: (state) => states.push(state),
    initialDate,
  });
  return { loader, states };
}

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return walk(path);
    return entry.name.endsWith(".ts") || entry.name.endsWith(".tsx") ? [path] : [];
  });
}

describe("EOD report data flow", () => {
  it("loads today with GET /api/reports/mr-summary?from=<today>&to=<today> and validates the body", async () => {
    const live = liveEndpoints(async (path) => summary(path.includes(TODAY) ? TODAY : YESTERDAY));
    const { loader, states } = loaderOver(live.endpoints);
    assert.equal(loader.getState().status, "loading");
    await loader.load(TODAY);
    assert.deepEqual(live.paths, [`/api/reports/mr-summary?from=${TODAY}&to=${TODAY}`]);
    assert.equal(states[0]?.status, "loading");
    const ready = loader.getState();
    assert.equal(ready.status, "ready");
    assert.equal(ready.date, TODAY);
    assert.equal(ready.response?.eod_detail?.day_header.date, TODAY);
  });

  it("rejects a body that does not match MrSummaryResponseSchema and shows the load error", async () => {
    const live = liveEndpoints(async () => ({ from: TODAY, to: TODAY, unexpected: true }));
    const { loader } = loaderOver(live.endpoints);
    await loader.load(TODAY);
    assert.equal(loader.getState().status, "error");
    assert.equal(loader.getState().message, EOD_LOAD_FAILED);
  });

  it("switching days requests the new date and clears the old day's content", async () => {
    const live = liveEndpoints(async (path) => summary(path.includes(TODAY) ? TODAY : YESTERDAY));
    const { loader, states } = loaderOver(live.endpoints);
    await loader.load(TODAY);
    const pending = loader.load(YESTERDAY);
    assert.deepEqual(loader.getState(), { date: YESTERDAY, status: "loading", response: null, refreshing: false, message: null });
    await pending;
    assert.equal(live.paths[1], `/api/reports/mr-summary?from=${YESTERDAY}&to=${YESTERDAY}`);
    assert.equal(loader.getState().response?.eod_detail?.day_header.date, YESTERDAY);
    assert.ok(states.every((state) => state.response === null || state.response.from === state.date));
  });

  it("ignores a slower, older response that lands after the newer day", async () => {
    const gates = new Map<string, ReturnType<typeof deferred<unknown>>>();
    const live = liveEndpoints((path) => {
      const gate = deferred<unknown>();
      gates.set(path, gate);
      return gate.promise;
    });
    const { loader, states } = loaderOver(live.endpoints);
    const first = loader.load(TODAY);
    const second = loader.load(YESTERDAY);
    const third = loader.load("2026-12-16");
    assert.equal(live.signals[0]?.aborted, true);
    assert.equal(live.signals[1]?.aborted, true);
    assert.equal(live.signals[2]?.aborted, false);

    gates.get(`/api/reports/mr-summary?from=2026-12-16&to=2026-12-16`)?.resolve(summary("2026-12-16"));
    await third;
    gates.get(`/api/reports/mr-summary?from=${TODAY}&to=${TODAY}`)?.resolve(summary(TODAY));
    gates.get(`/api/reports/mr-summary?from=${YESTERDAY}&to=${YESTERDAY}`)?.reject(new Error("late failure"));
    await Promise.all([first, second]);

    assert.equal(loader.getState().date, "2026-12-16");
    assert.equal(loader.getState().status, "ready");
    assert.equal(loader.getState().response?.from, "2026-12-16");
    assert.equal(states.filter((state) => state.status === "ready").length, 1);
    assert.equal(states.some((state) => state.status === "error"), false);
  });

  it("pull-to-refresh keeps the loaded report, and a failed refresh keeps it with a soft message", async () => {
    let fail = false;
    const live = liveEndpoints(async () => {
      if (fail) throw new Error("offline");
      return summary(TODAY);
    });
    const { loader, states } = loaderOver(live.endpoints);
    await loader.load(TODAY);
    const loaded = loader.getState().response;

    const refreshing = loader.refresh(TODAY);
    assert.equal(loader.getState().refreshing, true);
    assert.equal(loader.getState().response, loaded);
    await refreshing;
    assert.equal(loader.getState().refreshing, false);
    assert.equal(loader.getState().status, "ready");

    fail = true;
    await loader.refresh(TODAY);
    assert.equal(loader.getState().status, "ready");
    assert.ok(loader.getState().response);
    assert.equal(loader.getState().message, EOD_REFRESH_FAILED);
    assert.equal(states.some((state) => state.status === "loading" && states.indexOf(state) > 0), false);
  });

  it("shows the load error and recovers on Retry", async () => {
    let calls = 0;
    const live = liveEndpoints(async () => {
      calls += 1;
      if (calls === 1) throw new Error("Network request failed");
      return summary(TODAY);
    });
    const { loader } = loaderOver(live.endpoints);
    await loader.load(TODAY);
    assert.deepEqual(loader.getState(), { date: TODAY, status: "error", response: null, refreshing: false, message: EOD_LOAD_FAILED });
    assert.equal(EOD_LOAD_FAILED, "Could not load EOD report. Check your connection and try again.");
    await loader.load(TODAY);
    assert.equal(loader.getState().status, "ready");
    assert.equal(loader.getState().message, null);
    assert.equal(live.paths.length, 2);
  });

  it("drops the in-flight response after the screen unmounts", async () => {
    const gate = deferred<unknown>();
    const live = liveEndpoints(() => gate.promise);
    const { loader, states } = loaderOver(live.endpoints);
    const pending = loader.load(TODAY);
    loader.cancel();
    assert.equal(live.signals[0]?.aborted, true);
    gate.resolve(summary(TODAY));
    await pending;
    assert.equal(states.at(-1)?.status, "loading");
  });
});

describe("EOD report view", () => {
  it("builds the day header, KPIs, bag rollup and visit recaps from the response", () => {
    const view = buildEodView(summary(TODAY), TODAY);
    assert.equal(view.kind, "report");
    if (view.kind !== "report") return;

    assert.deepEqual(view.header, {
      dateLabel: "Today · Fri, 18 Dec",
      areaText: "Jayanagar, BTM Layout",
      status: { label: "Completed", tone: "success" },
      startedText: "9:35 AM",
      endedText: "6:45 PM",
      note: "Dr. Rao asked for the new brochure.",
    });

    const kpis = Object.fromEntries(view.kpis.map((k) => [k.key, k]));
    assert.equal(kpis.doctors?.value, "6");
    assert.equal(kpis.doctors?.label, "Doctors Met");
    assert.equal(kpis.doctors?.detail, "8 / 10 total stops met (incl. chemists)");
    assert.equal(kpis.dnm?.value, "1");
    assert.equal(kpis.dnm?.detail, "1 doctor · 0 chemists");
    assert.equal(kpis.diverted?.label, "Diverted / Auto-Diverted");
    assert.equal(kpis.diverted?.value, "2");
    assert.equal(kpis.diverted?.detail, "1 diverted · 1 auto-diverted");
    assert.equal(kpis.chemists?.value, "2");
    assert.equal(kpis.adhoc?.value, "2");
    assert.equal(kpis.adhoc?.detail, "1 approved · 1 pending · 0 rejected");

    assert.deepEqual(
      view.bag.samples.map((line) => [line.name, line.unitsText]),
      [
        ["Dravcal D3", "8 units"],
        ["Neurodrav Forte Plus Extended Release 500", "4 units"],
      ],
    );
    assert.equal(view.bag.samplesTotal, "12 units across 2 products");
    assert.equal(view.bag.samplesEmpty, null);
    assert.match(view.bag.pob?.doctorsText ?? "", /^₹\s?1,250$/);
    assert.match(view.bag.pob?.chemistsText ?? "", /^₹\s?1,23,750$/);
    assert.match(view.bag.pob?.totalText ?? "", /^₹\s?1,25,000$/);
    assert.equal(view.bag.pobEmpty, null);

    assert.equal(view.doctorVisits.length, 2);
    assert.deepEqual(view.doctorVisits[0], {
      id: id(21),
      name: "Dr. Anita Rao",
      microArea: "4th Block",
      time: "10:15 AM",
      outcome: { label: "Met", tone: "success" },
      summary: "You met Dr. Anita Rao and detailed Dravcal D3.",
      note: "Prefers visits before 11 AM.",
    });
    assert.equal(view.doctorVisits[1]?.outcome.label, "Did Not Meet");
    assert.equal(view.doctorVisits[1]?.note, null);
    assert.match(view.doctorVisits[1]?.name ?? "", /^Doctor/);
    assert.equal(view.doctorVisits[1]?.time, "11:30 AM");
    assert.deepEqual(view.chemistAudits[0], {
      id: id(51),
      name: "Sri Sai Medicals",
      microArea: "9th Block",
      time: "2:00 PM",
      outcome: { label: "Audited", tone: "success" },
      summary: "You audited Sri Sai Medicals: Dravcal D3 in stock. POB recorded: ₹1,23,750.",
      note: null,
    });
    assert.equal(view.doctorsEmpty, null);
    assert.equal(view.chemistsEmpty, null);
    assert.deepEqual(view.divertedStops, [], "a day with nothing diverted renders no section");
  });

  it("maps diverted stops: the MR's reason, the 11:30 PM auto-close and End Route fallbacks, chemist labels and missing stamps", () => {
    const stops = [
      divertedStop(1),
      divertedStop(2, { reason: "   ", occurred_at: null, micro_area_name: null }),
      divertedStop(3, { status: "EOD_AUTO_DIVERT", visit_id: null, reason_code: "ROUTE_AUTO_CLOSED", reason: null, occurred_at: `${TODAY}T18:00:00.000Z` }),
      divertedStop(4, { status: "EOD_AUTO_DIVERT", entity_type: "CHEMIST", entity_name: "Sri Sai Medicals", reason_code: "ROUTE_ENDED", reason: null }),
      divertedStop(5, { status: "EOD_AUTO_DIVERT", entity_type: "CHEMIST", entity_name: null, reason_code: null, reason: null, occurred_at: null }),
    ];
    const view = buildEodView(summary(TODAY, detail(TODAY, { diverted_stops: stops })), TODAY);
    if (view.kind !== "report") return assert.fail("expected a report");
    assert.deepEqual(view.divertedStops, [
      {
        id: id(81),
        name: "Dr. Divert 1",
        kindLabel: "Doctor",
        microArea: "4th Block",
        time: "11:00 AM",
        badge: { label: "Diverted", tone: "warning" },
        reason: "Clinic Closed: shutter down",
      },
      {
        id: id(82),
        name: "Dr. Divert 2",
        kindLabel: "Doctor",
        microArea: null,
        time: null,
        badge: { label: "Diverted", tone: "warning" },
        reason: DIVERT_NO_REASON,
      },
      {
        id: id(83),
        name: "Dr. Divert 3",
        kindLabel: "Doctor",
        microArea: "4th Block",
        time: "11:30 PM",
        badge: { label: "Auto-Diverted · 11:30 PM", tone: "neutral" },
        reason: AUTO_DIVERT_AT_CLOSE,
      },
      {
        id: id(84),
        name: "Sri Sai Medicals",
        kindLabel: "Chemist",
        microArea: "4th Block",
        time: "11:00 AM",
        badge: { label: "Auto-Diverted", tone: "neutral" },
        reason: AUTO_DIVERT_AT_END_ROUTE,
      },
      {
        id: id(85),
        name: "Chemist (no longer in your territory)",
        kindLabel: "Chemist",
        microArea: "4th Block",
        time: null,
        badge: { label: "Auto-Diverted · 11:30 PM", tone: "neutral" },
        reason: AUTO_DIVERT_AT_CLOSE,
      },
    ]);
    assert.equal(AUTO_DIVERT_AT_CLOSE, "Auto-diverted when route closed at 11:30 PM.");
    assert.doesNotMatch(JSON.stringify(view), PRIVATE);
  });

  it("an eod_detail from an older server without diverted_stops still parses, as an empty list", () => {
    const { diverted_stops: _omitted, ...legacy } = detail(TODAY);
    const parsed = MrSummaryResponseSchema.parse({ from: TODAY, to: TODAY, mr: null, mr_count: 1, totals: kpi(), days: [{ date: TODAY, ...kpi() }], eod_detail: legacy });
    assert.deepEqual(parsed.eod_detail?.diverted_stops, []);
    const view = buildEodView(parsed, TODAY);
    assert.deepEqual(view.kind === "report" && view.divertedStops, []);
  });

  it("rejects a diverted stop carrying fields outside the contract (GPS, quality flags)", () => {
    const leaky = { ...divertedStop(1), sniper_latitude: 12.97 };
    assert.throws(() => summary(TODAY, detail(TODAY, { diverted_stops: [leaky as EodDivertedStop] })));
  });

  it("keeps visit order as served (oldest first)", () => {
    const view = buildEodView(summary(TODAY), TODAY);
    if (view.kind !== "report") return assert.fail("expected a report");
    assert.deepEqual(
      view.doctorVisits.map((visit) => visit.time),
      ["10:15 AM", "11:30 AM"],
    );
  });

  it("uses clean empty lines, a Not Started badge and em-dash times on a route day with nothing logged", () => {
    const quiet = detail(TODAY, {
      day_header: { ...detail(TODAY).day_header, area_names: [], route_status: "NOT_STARTED", started_at: null, ended_at: null, eod_note: null },
      day_kpis: { doctors_met: 0, doctors_did_not_meet: 0, chemists_audited: 0, chemists_did_not_meet: 0 },
      bag_rollup: { samples: [], pob: { doctor_total_inr: 0, chemist_total_inr: 0 } },
      doctor_visits: [],
      chemist_audits: [],
    });
    const zero = kpi({ completed: 0, did_not_meet: 0, mr_diverted: 0, eod_auto_divert: 0, ad_hoc_approved: 0, ad_hoc_pending: 0 });
    const view = buildEodView(summary(TODAY, quiet, zero), TODAY);
    assert.equal(view.kind, "report");
    if (view.kind !== "report") return;
    assert.equal(view.header.areaText, AREA_FALLBACK);
    assert.deepEqual(view.header.status, { label: "Not Started", tone: "neutral" });
    assert.equal(view.header.startedText, "—");
    assert.equal(view.header.endedText, "—");
    assert.equal(view.header.note, null);
    assert.equal(view.bag.samplesEmpty, NO_SAMPLES_MESSAGE);
    assert.equal(view.bag.samplesTotal, null);
    assert.equal(view.bag.pob, null);
    assert.equal(view.bag.pobEmpty, NO_POB_MESSAGE);
    assert.equal(view.doctorsEmpty, NO_DOCTOR_VISITS_MESSAGE);
    assert.equal(view.chemistsEmpty, NO_CHEMIST_AUDITS_MESSAGE);
    assert.equal(view.kpis.find((k) => k.key === "adhoc")?.detail, null);
    assert.equal(view.kpis.find((k) => k.key === "doctors")?.detail, "0 / 10 total stops met (incl. chemists)");
    const unplanned = buildEodView(summary(TODAY, quiet, kpi({ planned: 0, completed: 0 })), TODAY);
    assert.equal(unplanned.kind === "report" && unplanned.kpis.find((k) => k.key === "doctors")?.detail, "No planned stops");
  });

  it("collapses a NO_ROUTE day with no visits into the friendly empty state", () => {
    const sunday = detail("2026-12-13", {
      day_header: { date: "2026-12-13", area_names: ["Jayanagar"], route_plan_id: null, route_status: "NO_ROUTE", started_at: null, ended_at: null, eod_note: null },
      day_kpis: { doctors_met: 0, doctors_did_not_meet: 0, chemists_audited: 0, chemists_did_not_meet: 0 },
      bag_rollup: { samples: [], pob: { doctor_total_inr: 0, chemist_total_inr: 0 } },
      doctor_visits: [],
      chemist_audits: [],
    });
    const view = buildEodView(summary("2026-12-13", sunday, kpi({ planned: 0, completed: 0 })), TODAY);
    assert.equal(view.kind, "no-route");
    if (view.kind !== "no-route") return;
    assert.deepEqual(view.header.status, { label: "No Route", tone: "neutral" });
    assert.equal(view.header.dateLabel, "Sun, 13 Dec");
    assert.equal("kpis" in view, false);
  });

  it("marks an AUTO_CLOSED day and treats a missing eod_detail as unavailable", () => {
    const closed = detail(YESTERDAY, { day_header: { ...detail(YESTERDAY).day_header, route_status: "AUTO_CLOSED", eod_note: null } });
    const view = buildEodView(summary(YESTERDAY, closed), TODAY);
    assert.equal(view.kind === "report" && view.header.status.label, "Auto-Closed · 11:30 PM");
    assert.equal(view.kind === "report" && view.header.dateLabel, "Yesterday · Thu, 17 Dec");
    assert.deepEqual(buildEodView(summary(TODAY, null), TODAY), { kind: "unavailable" });
  });

  it("never carries manager-only profiling answers into the MR view", () => {
    const managerShaped = detail(TODAY);
    const first = managerShaped.doctor_visits[0];
    assert.ok(first);
    managerShaped.doctor_visits[0] = { ...first, profiling_summary: [{ question_code: "V1_Q1", question: "Q?", answer: "SECRET_ANSWER" }] };
    const view = buildEodView(summary(TODAY, managerShaped), TODAY);
    assert.doesNotMatch(JSON.stringify(view), /SECRET_ANSWER|profiling/);
  });
});

describe("EOD pending-sync banner", () => {
  it("shows on today only when work records (not GPS points) are still queued", () => {
    assert.equal(
      pendingSyncMessage({ selectedDate: TODAY, todayIst: TODAY, pendingOutbox: 5, pendingGps: 3 }),
      "2 offline records pending sync — server EOD updates once synced.",
    );
    assert.equal(
      pendingSyncMessage({ selectedDate: TODAY, todayIst: TODAY, pendingOutbox: 1, pendingGps: 0 }),
      "1 offline record pending sync — server EOD updates once synced.",
    );
    assert.equal(pendingSyncMessage({ selectedDate: TODAY, todayIst: TODAY, pendingOutbox: 4, pendingGps: 4 }), null);
    assert.equal(pendingSyncMessage({ selectedDate: TODAY, todayIst: TODAY, pendingOutbox: 0, pendingGps: 0 }), null);
  });

  it("hides on past dates even with work queued", () => {
    assert.equal(pendingSyncMessage({ selectedDate: YESTERDAY, todayIst: TODAY, pendingOutbox: 9, pendingGps: 0 }), null);
  });
});

describe("EOD Reports screen wiring", () => {
  const eodDir = join(src, "features", "eod");
  const read = (...parts: string[]) => readFileSync(join(...parts), "utf8");

  it("replaces the placeholder route with the live screen", () => {
    const route = read(src, "app", "(mr)", "eod-reports.tsx");
    assert.match(route, /EodReportsScreen/);
    assert.doesNotMatch(route, /ComingSoon/);
  });

  it("defaults to IST today, steps within the window and opens the 60-day picker", () => {
    const screen = read(eodDir, "eod-reports-screen.tsx");
    assert.match(screen, /const todayIst = getCurrentIstDateString\(\)/);
    assert.match(screen, /useState\(todayIst\)/);
    assert.match(screen, /shiftEodDate\(current, delta/);
    assert.match(screen, /canGoOlder=\{steps\.canGoOlder\}/);
    assert.match(screen, /canGoNewer=\{steps\.canGoNewer\}/);
    assert.match(screen, /showToday=\{selected !== todayIst\}/);
    assert.match(screen, /<EodDatePickerSheet/);
    assert.match(screen, /onRefresh=\{eod\.refresh\}/);
    assert.match(screen, /refreshing=\{report\.refreshing\}/);
    assert.match(screen, /onRetry=\{eod\.retry\}/);
    assert.match(screen, /eod\.pendingMessage \? <EodPendingBanner/);
    assert.match(screen, /NO_ROUTE_MESSAGE/);
    assert.match(screen, /view\.divertedStops\.length > 0 \? <EodDivertedList stops=\{view\.divertedStops\} \/> : null/);
    assert.ok(screen.indexOf("<EodDivertedList") > screen.indexOf('title="Chemist Audits"'), "Diverted / Skipped Stops follows Chemist Audits");

    const bar = read(eodDir, "components", "eod-date-bar.tsx");
    assert.match(bar, /disabled=\{!canGoOlder\}/);
    assert.match(bar, /disabled=\{!canGoNewer\}/);
    assert.match(bar, /Previous day/);
    assert.match(bar, /Next day/);
    assert.match(bar, /Jump to today/);

    const picker = read(eodDir, "components", "eod-date-picker-sheet.tsx");
    assert.match(picker, /buildSixtyDayWindow\(todayIst\)/);
    assert.match(picker, /groupEodDaysByMonth/);
    assert.match(picker, /label="Today"/);
    assert.match(picker, /label="Yesterday"/);
    assert.match(picker, /selected: active/);
  });

  it("reads pending counts from the outbox mirror and syncs through the existing flusher", () => {
    const hook = read(eodDir, "use-eod-report.ts");
    assert.match(hook, /fetchEodReport\(endpoints, day, signal\)/);
    assert.match(hook, /session\.pendingOutboxCount/);
    assert.match(hook, /session\.pendingGpsCount/);
    assert.match(hook, /flusher\.flushNow\(\)/);
    assert.match(hook, /loader\.cancel\(\)/);
  });

  it("never references manager-only or contradiction data anywhere in the MR EOD feature", () => {
    const files = [...walk(eodDir), join(src, "app", "(mr)", "eod-reports.tsx")];
    assert.ok(files.length >= 10);
    for (const file of files) assert.doesNotMatch(read(file), PRIVATE, file);
  });
});
