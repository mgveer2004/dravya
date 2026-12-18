import type { EodDetail, MrSummaryResponse } from "@dravya/shared";
import { formatInr } from "../performance/format";
import { eodDayLabel, formatEodTime, formatUnits, getRouteStatusDisplay, type EodTone, type RouteStatusDisplay } from "./eod-helpers";

export const EOD_LOAD_FAILED = "Could not load EOD report. Check your connection and try again.";
export const EOD_REFRESH_FAILED = "Couldn't refresh. Showing the last loaded report.";
export const EOD_DETAIL_MISSING = "This day's report is not available yet. Try again in a moment.";
export const NO_ROUTE_MESSAGE = "No route scheduled or visits logged for this day.";
export const NO_SAMPLES_MESSAGE = "No samples given on this day.";
export const NO_POB_MESSAGE = "No POB recorded on this day.";
export const NO_DOCTOR_VISITS_MESSAGE = "No doctor visits recorded yet.";
export const NO_CHEMIST_AUDITS_MESSAGE = "No chemist audits recorded on this day.";
export const AREA_FALLBACK = "Assigned Area";
export const DIVERT_NO_REASON = "No reason recorded.";
export const AUTO_DIVERT_AT_CLOSE = "Auto-diverted when route closed at 11:30 PM.";
export const AUTO_DIVERT_AT_END_ROUTE = "Auto-diverted when you ended the route.";

export type EodHeaderView = {
  dateLabel: string;
  areaText: string;
  status: RouteStatusDisplay;
  startedText: string;
  endedText: string;
  note: string | null;
};

export type EodKpi = {
  key: "doctors" | "dnm" | "diverted" | "chemists" | "adhoc";
  label: string;
  value: string;
  detail: string | null;
};

export type EodSampleLine = { id: string; name: string; unitsText: string };

export type EodBagView = {
  samples: EodSampleLine[];
  samplesTotal: string | null;
  samplesEmpty: string | null;
  pob: { doctorsText: string; chemistsText: string; totalText: string } | null;
  pobEmpty: string | null;
};

export type EodOutcomeBadge = { label: string; tone: EodTone };

export type EodVisitCard = {
  id: string;
  name: string;
  microArea: string | null;
  time: string;
  outcome: EodOutcomeBadge;
  summary: string;
  note: string | null;
};

export type EodDivertedCard = {
  id: string;
  name: string;
  /** `Doctor` / `Chemist`. */
  kindLabel: string;
  microArea: string | null;
  /** IST time, or null when the server has no stamp. */
  time: string | null;
  badge: EodOutcomeBadge;
  reason: string;
};

export type EodView =
  | { kind: "unavailable" }
  | { kind: "no-route"; header: EodHeaderView }
  | {
      kind: "report";
      header: EodHeaderView;
      kpis: EodKpi[];
      bag: EodBagView;
      doctorVisits: EodVisitCard[];
      chemistAudits: EodVisitCard[];
      /** Empty on a day with nothing diverted; the section is then not rendered. */
      divertedStops: EodDivertedCard[];
      doctorsEmpty: string | null;
      chemistsEmpty: string | null;
    };

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

const textOrNull = (value: string | null): string | null => {
  const trimmed = value?.trim() ?? "";
  return trimmed.length > 0 ? trimmed : null;
};

function headerOf(detail: EodDetail, todayIst: string): EodHeaderView {
  const header = detail.day_header;
  return {
    dateLabel: eodDayLabel(header.date, todayIst),
    areaText: header.area_names.length > 0 ? header.area_names.join(", ") : AREA_FALLBACK,
    status: getRouteStatusDisplay(header.route_status),
    startedText: formatEodTime(header.started_at),
    endedText: formatEodTime(header.ended_at),
    note: textOrNull(header.eod_note),
  };
}

/** `planned` / `completed` count every ASM-planned stop (doctors and chemists), so the detail says "total stops". */
function kpisOf(totals: MrSummaryResponse["totals"], day: EodDetail["day_kpis"]): EodKpi[] {
  const didNotMeet = day.doctors_did_not_meet + day.chemists_did_not_meet;
  const diverted = totals.mr_diverted + totals.eod_auto_divert;
  const adHoc = totals.ad_hoc_approved + totals.ad_hoc_pending + totals.ad_hoc_rejected;
  return [
    {
      key: "doctors",
      label: "Doctors Met",
      value: String(day.doctors_met),
      detail: totals.planned > 0 ? `${totals.completed} / ${totals.planned} total stops met (incl. chemists)` : "No planned stops",
    },
    {
      key: "dnm",
      label: "Did Not Meet",
      value: String(didNotMeet),
      detail: didNotMeet > 0 ? `${plural(day.doctors_did_not_meet, "doctor", "doctors")} · ${plural(day.chemists_did_not_meet, "chemist", "chemists")}` : null,
    },
    {
      key: "diverted",
      label: "Diverted / Auto-Diverted",
      value: String(diverted),
      detail: diverted > 0 ? `${totals.mr_diverted} diverted · ${totals.eod_auto_divert} auto-diverted` : null,
    },
    { key: "chemists", label: "Chemists Audited", value: String(day.chemists_audited), detail: null },
    {
      key: "adhoc",
      label: "Ad-hoc Visits",
      value: String(adHoc),
      detail:
        adHoc > 0 ? `${totals.ad_hoc_approved} approved · ${totals.ad_hoc_pending} pending · ${totals.ad_hoc_rejected} rejected` : null,
    },
  ];
}

function bagOf(bag: EodDetail["bag_rollup"]): EodBagView {
  const totalUnits = bag.samples.reduce((sum, line) => sum + line.total_units, 0);
  const { doctor_total_inr: doctors, chemist_total_inr: chemists } = bag.pob;
  const hasPob = doctors + chemists > 0;
  return {
    samples: bag.samples.map((line) => ({ id: line.product_id, name: line.product_name, unitsText: formatUnits(line.total_units) })),
    samplesTotal:
      bag.samples.length > 0 ? `${formatUnits(totalUnits)} across ${plural(bag.samples.length, "product", "products")}` : null,
    samplesEmpty: bag.samples.length === 0 ? NO_SAMPLES_MESSAGE : null,
    pob: hasPob ? { doctorsText: formatInr(doctors), chemistsText: formatInr(chemists), totalText: formatInr(doctors + chemists) } : null,
    pobEmpty: hasPob ? null : NO_POB_MESSAGE,
  };
}

function doctorCardsOf(visits: EodDetail["doctor_visits"]): EodVisitCard[] {
  return visits.map((visit) => ({
    id: visit.visit_id,
    name: visit.doctor_name ?? "Doctor (no longer in your territory)",
    microArea: visit.micro_area_name,
    time: formatEodTime(visit.occurred_at),
    outcome: visit.outcome === "MET" ? { label: "Met", tone: "success" } : { label: "Did Not Meet", tone: "warning" },
    summary: visit.core_summary,
    note: textOrNull(visit.private_note),
  }));
}

function chemistCardsOf(audits: EodDetail["chemist_audits"]): EodVisitCard[] {
  return audits.map((audit) => ({
    id: audit.visit_id,
    name: audit.chemist_name ?? "Chemist (no longer in your territory)",
    microArea: audit.micro_area_name,
    time: formatEodTime(audit.occurred_at),
    outcome: audit.outcome === "MET" ? { label: "Audited", tone: "success" } : { label: "Did Not Meet", tone: "warning" },
    summary: audit.audit_summary,
    note: null,
  }));
}

/** MR_DIVERTED shows the MR's reason; EOD_AUTO_DIVERT says whether the 11:30 PM auto-close or End Route closed it. */
function divertedCardsOf(stops: EodDetail["diverted_stops"]): EodDivertedCard[] {
  return stops.map((stop) => {
    const isDoctor = stop.entity_type === "DOCTOR";
    const kindLabel = isDoctor ? "Doctor" : "Chemist";
    const manual = stop.status === "MR_DIVERTED";
    const atEndRoute = stop.reason_code === "ROUTE_ENDED";
    const fallback = manual ? DIVERT_NO_REASON : atEndRoute ? AUTO_DIVERT_AT_END_ROUTE : AUTO_DIVERT_AT_CLOSE;
    return {
      id: stop.target_id,
      name: stop.entity_name ?? `${kindLabel} (no longer in your territory)`,
      kindLabel,
      microArea: stop.micro_area_name,
      time: stop.occurred_at ? formatEodTime(stop.occurred_at) : null,
      badge: manual
        ? { label: "Diverted", tone: "warning" }
        : { label: atEndRoute ? "Auto-Diverted" : "Auto-Diverted · 11:30 PM", tone: "neutral" },
      reason: textOrNull(stop.reason) ?? fallback,
    };
  });
}

/** A no-route day with nothing logged collapses to one friendly card instead of a page of zeros. */
export function buildEodView(response: MrSummaryResponse, todayIst: string): EodView {
  const detail = response.eod_detail;
  if (!detail) return { kind: "unavailable" };
  const header = headerOf(detail, todayIst);
  const nothingLogged = detail.doctor_visits.length === 0 && detail.chemist_audits.length === 0;
  if (detail.day_header.route_status === "NO_ROUTE" && nothingLogged) return { kind: "no-route", header };
  return {
    kind: "report",
    header,
    kpis: kpisOf(response.totals, detail.day_kpis),
    bag: bagOf(detail.bag_rollup),
    doctorVisits: doctorCardsOf(detail.doctor_visits),
    chemistAudits: chemistCardsOf(detail.chemist_audits),
    divertedStops: divertedCardsOf(detail.diverted_stops),
    doctorsEmpty: detail.doctor_visits.length === 0 ? NO_DOCTOR_VISITS_MESSAGE : null,
    chemistsEmpty: detail.chemist_audits.length === 0 ? NO_CHEMIST_AUDITS_MESSAGE : null,
  };
}

/**
 * Today only: work records still in the local outbox (GPS points excluded) have not reached the server's EOD yet.
 * Past days never show it.
 */
export function pendingSyncMessage(input: { selectedDate: string; todayIst: string; pendingOutbox: number; pendingGps: number }): string | null {
  if (input.selectedDate !== input.todayIst) return null;
  const work = Math.max(0, input.pendingOutbox - Math.max(0, Math.min(input.pendingGps, input.pendingOutbox)));
  if (work === 0) return null;
  return `${plural(work, "offline record", "offline records")} pending sync — server EOD updates once synced.`;
}
