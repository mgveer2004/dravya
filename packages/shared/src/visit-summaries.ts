import type { WritesDravya } from "./chemist-audit.ts";
import { SHELF_STOCK_STATUSES, type ShelfStockStatus } from "./execution-common.ts";
import { COMPETITOR_PRESET_PREFIX, getQuestionsForStage, isCompetitorPresetOptionCode } from "./question-bank.ts";
import { PROFILING_VISIT_STAGE_MAX, type NextStepAgreed, type TimeSpent } from "./visit-execution.ts";
import {
  didNotMeetReasonText,
  formatInr,
  joinList,
  NEXT_STEP_LABELS,
  pluralUnits,
  SHELF_STOCK_STATUS_LABELS,
  TIME_SPENT_PHRASES,
  WRITES_DRAVYA_PHRASES,
} from "./visit-summary-labels.ts";

export * from "./visit-summary-labels.ts";

/**
 * Plain-English visit summaries for the EOD report and the territory handover recaps. Pure and deterministic.
 *
 *   perspective "MR"       2nd person, for the MR reading their own visit ("... with you").
 *   perspective "MANAGER"  3rd person, named after `mrName` (falls back to "The MR"). Also used when an MR reads a
 *                          visit another MR made, with a neutral `mrName` such as "Another MR".
 *
 * Summaries never mention profiling answers, quality flags, GPS or reliability signals.
 */

export type SummaryPerspective = "MR" | "MANAGER";
export interface SummaryOptions {
  perspective: SummaryPerspective;
  mrName?: string | null;
}

export type VisitSummaryOutcome = "MET" | "DID_NOT_MEET";

export interface ProductUnits {
  productName: string;
  units: number;
}

export interface CoreVisitSummaryInput {
  outcome: VisitSummaryOutcome;
  doctorName?: string | null;
  timeSpent?: TimeSpent | null;
  /** 0 = Cut short / Refused, 1 = Received, 2 = Engaged, 3 = Sampled, 4 = Committed. */
  evidenceLadder?: number | null;
  productsDiscussed?: readonly string[];
  samples?: readonly ProductUnits[];
  /** A Dispensing Doctor's POB, in rupees (the only doctor POB the form records). */
  pobAmountInr?: number | null;
  nextStep?: NextStepAgreed | null;
  didNotMeetReasonCode?: string | null;
  didNotMeetNote?: string | null;
}

export interface ShelfStockSummaryItem {
  productName: string;
  status: ShelfStockStatus;
  shelfUnits?: number | null;
}

export interface RcpaSummaryItem {
  /** Null when the doctor is not visible to the reader. */
  doctorName: string | null;
  writesDravya: WritesDravya;
}

export interface ChemistAuditSummaryInput {
  outcome: VisitSummaryOutcome;
  chemistName?: string | null;
  shelfStocks?: readonly ShelfStockSummaryItem[];
  rcpa?: readonly RcpaSummaryItem[];
  /**
   * The audit's POB, in rupees: null / 0 prints "No POB recorded.". Leave it undefined when the source does not
   * carry the amount (the handover recaps), so the summary never claims a POB was not taken.
   */
  pobAmountInr?: number | null;
  didNotMeetReasonCode?: string | null;
  didNotMeetNote?: string | null;
}

/** MR-perspective clauses after "spent <time> with you", by evidence ladder step. */
const MR_LADDER_CLAUSES: Readonly<Record<number, readonly string[]>> = {
  0: ["cut the visit short"],
  1: ["took your card or brochure only"],
  2: ["engaged well"],
  3: ["engaged well", "accepted samples for specific patient types"],
  4: ["engaged well", "committed to a trial"],
};

/** Manager-perspective bracket text, by evidence ladder step. */
const MANAGER_LADDER_TAGS: Readonly<Record<number, string>> = {
  0: "cut short or refused",
  1: "received the card or brochure only",
  2: "engaged",
  3: "engaged, accepted samples for specific patient types",
  4: "engaged, committed to a trial",
};

const managerSubject = (options: SummaryOptions) => options.mrName?.trim() || "The MR";
const nameOr = (name: string | null | undefined, fallback: string) => name?.trim() || fallback;

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

function didNotMeetSentence(partyName: string, input: { didNotMeetReasonCode?: string | null; didNotMeetNote?: string | null }, options: SummaryOptions) {
  const reason = didNotMeetReasonText(input.didNotMeetReasonCode, input.didNotMeetNote);
  return options.perspective === "MR"
    ? `Could not meet ${partyName} (${reason}).`
    : `${managerSubject(options)} could not meet ${partyName} (${reason}).`;
}

function meetingSentence(input: CoreVisitSummaryInput, doctor: string, options: SummaryOptions): string {
  const time = input.timeSpent ? TIME_SPENT_PHRASES[input.timeSpent] : null;
  const ladder = input.evidenceLadder ?? null;
  if (options.perspective === "MR") {
    const clauses = ladder === null ? [] : (MR_LADDER_CLAUSES[ladder] ?? []);
    return `${capitalize(doctor)} ${joinList([time ? `spent ${time} with you` : "met you", ...clauses])}.`;
  }
  const tag = ladder === null ? undefined : MANAGER_LADDER_TAGS[ladder];
  const verb = time ? `spent ${time} with ${doctor}` : `met ${doctor}`;
  return `${managerSubject(options)} ${verb}${tag ? ` (${tag})` : ""}.`;
}

/** One doctor visit: the Core Block of a met visit, or the Did Not Meet reason. */
export function formatCoreVisitSummary(input: CoreVisitSummaryInput, options: SummaryOptions): string {
  const isMr = options.perspective === "MR";
  if (input.outcome === "DID_NOT_MEET") return didNotMeetSentence(nameOr(input.doctorName, "the doctor"), input, options);

  const sentences = [meetingSentence(input, nameOr(input.doctorName, "the doctor"), options)];
  const products = input.productsDiscussed ?? [];
  if (products.length > 0) sentences.push(`${isMr ? "You discussed" : "Discussed"} ${joinList(products)}.`);

  const samples = (input.samples ?? []).filter((s) => s.units > 0);
  sentences.push(
    samples.length > 0
      ? `${isMr ? "You left" : "Left"} ${joinList(samples.map((s) => `${pluralUnits(s.units)} of ${s.productName}`))} as samples.`
      : "No samples were given in this visit.",
  );
  sentences.push(input.pobAmountInr && input.pobAmountInr > 0 ? `POB recorded: ${formatInr(input.pobAmountInr)}.` : "No POB recorded.");

  if (input.nextStep === "NONE") sentences.push("No next step was agreed.");
  else if (input.nextStep) sentences.push(`Next step agreed: ${NEXT_STEP_LABELS[input.nextStep]}.`);
  return sentences.join(" ");
}

const RCPA_ORDER: readonly WritesDravya[] = ["REGULARLY", "SOMETIMES", "NOT_SEEN", "DONT_KNOW"];

/** One chemist visit: the shelf stock check and the linked doctors' prescription check, or the Did Not Meet reason. */
export function formatChemistAuditSummary(input: ChemistAuditSummaryInput, options: SummaryOptions): string {
  const chemist = nameOr(input.chemistName, "the chemist");
  if (input.outcome === "DID_NOT_MEET") return didNotMeetSentence(chemist, input, options);

  const subject = options.perspective === "MR" ? "You" : managerSubject(options);
  const stocks = input.shelfStocks ?? [];
  const sentences: string[] = [];
  if (stocks.length === 0) {
    sentences.push(`${subject} audited ${chemist}.`, "No shelf stock was recorded.");
  } else {
    sentences.push(`${subject} checked shelf stock for ${stocks.length} ${stocks.length === 1 ? "product" : "products"} at ${chemist}.`);
    for (const status of SHELF_STOCK_STATUSES) {
      const items = stocks
        .filter((s) => s.status === status)
        .map((s) => (s.shelfUnits === null || s.shelfUnits === undefined ? s.productName : `${s.productName} (${pluralUnits(s.shelfUnits)})`));
      if (items.length > 0) sentences.push(`${SHELF_STOCK_STATUS_LABELS[status]}: ${joinList(items)}.`);
    }
  }

  const rcpa = input.rcpa ?? [];
  if (rcpa.length === 0) sentences.push("No linked doctors were checked.");
  for (const answer of RCPA_ORDER) {
    const doctors = rcpa.filter((r) => r.writesDravya === answer).map((r) => nameOr(r.doctorName, "a linked doctor"));
    if (doctors.length > 0) sentences.push(`Chemist ${WRITES_DRAVYA_PHRASES[answer]} ${joinList(doctors)}.`);
  }
  if (input.pobAmountInr !== undefined) {
    sentences.push(input.pobAmountInr !== null && input.pobAmountInr > 0 ? `POB recorded: ${formatInr(input.pobAmountInr)}.` : "No POB recorded.");
  }
  return sentences.join(" ");
}

export interface ProfilingAnswerInput {
  questionCode: string;
  optionCode: string;
  otherText?: string | null;
}

/** One answered profiling question in plain English (manager-only). */
export interface ProfilingSummaryItem {
  question_code: string;
  question: string;
  answer: string;
}

/**
 * The stage's answered V1–V9 questions in question-bank order, as question / answer text. Visit 10+ and a visit
 * without profiling answers give an empty list; codes outside the stage or the bank are skipped.
 */
export function formatProfilingSummary(input: {
  visitStage: number;
  answers: readonly ProfilingAnswerInput[];
}): ProfilingSummaryItem[] {
  if (input.visitStage < 1 || input.visitStage > PROFILING_VISIT_STAGE_MAX) return [];
  const byCode = new Map(input.answers.map((a) => [a.questionCode, a]));
  const items: ProfilingSummaryItem[] = [];
  for (const question of getQuestionsForStage(input.visitStage)) {
    const answer = byCode.get(question.code);
    if (!answer) continue;
    const label = isCompetitorPresetOptionCode(answer.optionCode)
      ? answer.optionCode.slice(COMPETITOR_PRESET_PREFIX.length).trim()
      : question.options.find((o) => o.code === answer.optionCode)?.label;
    if (label === undefined) continue;
    const other = answer.otherText?.trim();
    items.push({ question_code: question.code, question: question.prompt, answer: other ? `${label}: ${other}` : label });
  }
  return items;
}
