import {
  NOT_OBSERVED_OPTION_CODE,
  OTHER_OPTION_CODE,
  OTHER_TEXT_MAX_LENGTH,
  OTHER_TEXT_MIN_LENGTH,
  PRIVATE_NOTE_MAX_LENGTH,
  PRODUCTS_DETAILED_MAX,
  PROFILING_VISIT_STAGE_MAX,
  SAMPLE_UNITS_MAX,
  type DoctorVisitExecution,
  type NextStepAgreed,
  type TimeSpent,
} from "@dravya/shared";
import {
  buildValidatedDoctorPayload,
  questionsForStage,
  type DoctorAnswerDraft,
} from "./execution-engine";
import { cleanAmount, isRecord, parseRupees, parseShelfDrafts, readShelf, uniqueStrings, type ShelfDraft } from "./form-values";
import { TIME_SPENT_OPTIONS, WHATSAPP_NUMBER_PATTERN, NEXT_STEP_OPTIONS } from "./components/visit-form-options";

export type StageAnswerDraft = {
  optionCode: string;
  sourceTag: string;
  otherText: string;
  capturedWhatsappNumber: string;
};

export type SampleDraft = { productId: string; units: number };

export type DoctorFormState = {
  step: 1 | 2;
  timeSpent: TimeSpent | null;
  evidenceLadder: number | null;
  productsDetailedIds: string[];
  samplesChoice: "NO" | "YES" | null;
  samples: SampleDraft[];
  nextStepAgreed: NextStepAgreed | null;
  clinicStock: ShelfDraft[];
  pobChoice: "NO" | "YES" | null;
  pobAmount: string;
  answers: Record<string, StageAnswerDraft>;
  visit9Choice: "CONFIRM" | "DISPUTE" | null;
  visit9Reason: string;
  privateNote: string;
};

const TIME_SPENT = new Set<string>(TIME_SPENT_OPTIONS.map((option) => option.value));
const NEXT_STEP = new Set<string>(NEXT_STEP_OPTIONS.map((option) => option.value));

export function blankAnswer(): StageAnswerDraft {
  return { optionCode: "", sourceTag: "", otherText: "", capturedWhatsappNumber: "" };
}

export function withSelectedOption(current: StageAnswerDraft, optionCode: string): StageAnswerDraft {
  if (optionCode === current.optionCode) return current;
  if (optionCode === NOT_OBSERVED_OPTION_CODE) {
    return { optionCode, sourceTag: "NOT_OBSERVED", otherText: "", capturedWhatsappNumber: "" };
  }
  return {
    optionCode,
    sourceTag: current.sourceTag === "NOT_OBSERVED" ? "" : current.sourceTag,
    otherText: "",
    capturedWhatsappNumber: "",
  };
}

export function answerErrorKey(code: string, field: "option" | "sourceTag" | "otherText" | "capturedWhatsappNumber"): string {
  return `answer.${code}.${field}`;
}

export function doctorForm(partial: Partial<DoctorFormState> = {}): DoctorFormState {
  return {
    step: partial.step === 2 ? 2 : 1,
    timeSpent: partial.timeSpent ?? null,
    evidenceLadder: partial.evidenceLadder ?? null,
    productsDetailedIds: partial.productsDetailedIds ?? [],
    samplesChoice: partial.samplesChoice ?? null,
    samples: partial.samples ?? [],
    nextStepAgreed: partial.nextStepAgreed ?? null,
    clinicStock: partial.clinicStock ?? [],
    pobChoice: partial.pobChoice ?? null,
    pobAmount: partial.pobAmount ?? "",
    answers: partial.answers ?? {},
    visit9Choice: partial.visit9Choice ?? null,
    visit9Reason: partial.visit9Reason ?? "",
    privateNote: partial.privateNote ?? "",
  };
}

function isTimeSpent(value: unknown): value is TimeSpent {
  return typeof value === "string" && TIME_SPENT.has(value);
}

function isNextStep(value: unknown): value is NextStepAgreed {
  return typeof value === "string" && NEXT_STEP.has(value);
}

function parseSamples(value: unknown): SampleDraft[] {
  if (!Array.isArray(value)) return [];
  const rows: SampleDraft[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (!isRecord(item) || typeof item.productId !== "string" || seen.has(item.productId)) continue;
    const units = typeof item.units === "number" && Number.isInteger(item.units) ? item.units : 1;
    seen.add(item.productId);
    rows.push({ productId: item.productId, units: Math.min(SAMPLE_UNITS_MAX, Math.max(1, units)) });
  }
  return rows;
}

function parseAnswer(value: unknown): StageAnswerDraft | null {
  if (!isRecord(value)) return null;
  return {
    optionCode: typeof value.optionCode === "string" ? value.optionCode.slice(0, 160) : "",
    sourceTag: typeof value.sourceTag === "string" ? value.sourceTag.slice(0, 32) : "",
    otherText: typeof value.otherText === "string" ? value.otherText.slice(0, OTHER_TEXT_MAX_LENGTH) : "",
    capturedWhatsappNumber: typeof value.capturedWhatsappNumber === "string" ? value.capturedWhatsappNumber.slice(0, 20) : "",
  };
}

function parseAnswers(value: unknown): Record<string, StageAnswerDraft> {
  if (!isRecord(value)) return {};
  const answers: Record<string, StageAnswerDraft> = {};
  for (const [code, raw] of Object.entries(value)) {
    const answer = parseAnswer(raw);
    if (answer) answers[code] = answer;
  }
  return answers;
}

export function doctorFormFromJson(json: string): DoctorFormState {
  try {
    const value = JSON.parse(json) as unknown;
    if (!isRecord(value)) return doctorForm();
    const ladder = typeof value.evidenceLadder === "number" && Number.isInteger(value.evidenceLadder) ? value.evidenceLadder : null;
    return doctorForm({
      step: value.step === 2 ? 2 : 1,
      timeSpent: isTimeSpent(value.timeSpent) ? value.timeSpent : null,
      evidenceLadder: ladder !== null && ladder >= 0 && ladder <= 4 ? ladder : null,
      productsDetailedIds: uniqueStrings(Array.isArray(value.productsDetailedIds) ? value.productsDetailedIds.filter((id): id is string => typeof id === "string") : []),
      samplesChoice: value.samplesChoice === "YES" || value.samplesChoice === "NO" ? value.samplesChoice : null,
      samples: parseSamples(value.samples),
      nextStepAgreed: isNextStep(value.nextStepAgreed) ? value.nextStepAgreed : null,
      clinicStock: parseShelfDrafts(value.clinicStock),
      pobChoice: value.pobChoice === "YES" || value.pobChoice === "NO" ? value.pobChoice : null,
      pobAmount: cleanAmount(value.pobAmount),
      answers: parseAnswers(value.answers),
      visit9Choice: value.visit9Choice === "CONFIRM" || value.visit9Choice === "DISPUTE" ? value.visit9Choice : null,
      visit9Reason: typeof value.visit9Reason === "string" ? value.visit9Reason.slice(0, OTHER_TEXT_MAX_LENGTH) : "",
      privateNote: typeof value.privateNote === "string" ? value.privateNote.slice(0, PRIVATE_NOTE_MAX_LENGTH) : "",
    });
  } catch {
    return doctorForm();
  }
}

export function doctorFormToJson(state: DoctorFormState): string {
  return JSON.stringify(doctorForm(state));
}

function put(errors: Record<string, string>, key: string, message: string): void {
  if (!errors[key]) errors[key] = message;
}

/** Core Visit Log only. Step 2 can open once this is empty. */
export function doctorCoreErrors(state: DoctorFormState, isDispensingDoctor: boolean): Record<string, string> {
  const errors: Record<string, string> = {};
  if (!state.timeSpent) put(errors, "timeSpent", "Choose how long you spent with the doctor.");
  if (state.evidenceLadder === null) put(errors, "evidenceLadder", "Choose the highest doctor action.");
  const products = uniqueStrings(state.productsDetailedIds);
  if (products.length > PRODUCTS_DETAILED_MAX) put(errors, "productsDetailedIds", "You can detail up to 3 products.");
  else if ((state.evidenceLadder ?? 0) > 0 && products.length < 1) {
    put(errors, "productsDetailedIds", "Pick at least one product you detailed (only a cut short or refused visit may have none).");
  }
  if (!state.samplesChoice) put(errors, "samplesGiven", "Say whether you gave samples.");
  else if (state.samplesChoice === "YES") {
    if (state.samples.length < 1) put(errors, "samplesGiven", "Add the samples you gave, or choose No.");
    else if (state.samples.some((row) => !Number.isInteger(row.units) || row.units < 1 || row.units > SAMPLE_UNITS_MAX)) {
      put(errors, "samplesGiven", "Each sample needs a quantity from 1 to 500.");
    }
  }
  if (!state.nextStepAgreed) put(errors, "nextStepAgreed", "Choose the next step you agreed.");
  if (state.privateNote.trim().length > PRIVATE_NOTE_MAX_LENGTH) put(errors, "privateNote", "Keep the private note to 100 characters.");

  if (isDispensingDoctor) {
    const stock = readShelf(state.clinicStock);
    if (!stock.ok) put(errors, "dispensingClinicStock", stock.message);
    if (!state.pobChoice) put(errors, "dispensingPobAmountInr", "Say whether you booked an order today.");
    else if (state.pobChoice === "YES" && parseRupees(state.pobAmount) === "invalid") {
      put(errors, "dispensingPobAmountInr", "Enter the order amount in rupees, or leave it blank.");
    }
  }
  return errors;
}

function stageErrors(state: DoctorFormState, visitStage: number): Record<string, string> {
  const errors: Record<string, string> = {};
  if (visitStage > PROFILING_VISIT_STAGE_MAX) return errors;
  for (const question of questionsForStage(visitStage)) {
    const answer = state.answers[question.code];
    if (!answer?.optionCode) {
      put(errors, answerErrorKey(question.code, "option"), "Choose an answer.");
      continue;
    }
    if (answer.optionCode === NOT_OBSERVED_OPTION_CODE) continue;
    if (!answer.sourceTag || answer.sourceTag === "NOT_OBSERVED") put(errors, answerErrorKey(question.code, "sourceTag"), "Say how you know.");
    if (answer.optionCode === OTHER_OPTION_CODE && answer.otherText.trim().length < OTHER_TEXT_MIN_LENGTH) {
      put(errors, answerErrorKey(question.code, "otherText"), 'Please type the name for "Other".');
    }
    const chosen = question.options.find((option) => option.code === answer.optionCode);
    const phone = answer.capturedWhatsappNumber.trim();
    if (chosen?.capturesWhatsapp && phone && !WHATSAPP_NUMBER_PATTERN.test(phone)) {
      put(errors, answerErrorKey(question.code, "capturedWhatsappNumber"), "Enter a valid WhatsApp number, or leave it blank.");
    }
  }
  if (visitStage === PROFILING_VISIT_STAGE_MAX) {
    if (state.visit9Choice === null) put(errors, "visit9", "Confirm or dispute the Visit 1–8 summary.");
    else if (state.visit9Choice === "DISPUTE" && state.visit9Reason.trim().length < 1) put(errors, "visit9", "Add a short reason for the dispute.");
  }
  return errors;
}

function toAnswerDrafts(state: DoctorFormState, visitStage: number): DoctorAnswerDraft[] {
  if (visitStage > PROFILING_VISIT_STAGE_MAX) return [];
  const drafts: DoctorAnswerDraft[] = [];
  for (const question of questionsForStage(visitStage)) {
    const answer = state.answers[question.code];
    if (!answer?.optionCode) continue;
    if (answer.optionCode === NOT_OBSERVED_OPTION_CODE) {
      drafts.push({ questionCode: question.code, optionCode: NOT_OBSERVED_OPTION_CODE, sourceTag: "NOT_OBSERVED" });
      continue;
    }
    const draft: DoctorAnswerDraft = { questionCode: question.code, optionCode: answer.optionCode };
    if (answer.sourceTag) draft.sourceTag = answer.sourceTag;
    const text = answer.otherText.trim();
    if (text) draft.otherText = text;
    const phone = answer.capturedWhatsappNumber.trim();
    if (phone) draft.capturedWhatsappNumber = phone;
    drafts.push(draft);
  }
  return drafts;
}

function isStageKey(key: string): boolean {
  return key === "answers" || key.startsWith("answer.") || key === "visit9";
}

export function doctorErrorStep(errors: Record<string, string>, visitStage: number): 1 | 2 {
  if (visitStage > PROFILING_VISIT_STAGE_MAX) return 1;
  if (Object.keys(errors).some((key) => !isStageKey(key))) return 1;
  return 2;
}

function schemaKey(path: string, answers: readonly DoctorAnswerDraft[]): string {
  if (path === "visit9Confirmation" || path.startsWith("visit9Confirmation.")) return "visit9";
  if (path.startsWith("samplesGiven")) return "samplesGiven";
  if (path.startsWith("dispensingClinicStock")) return "dispensingClinicStock";
  const match = /^answers\.(\d+)\.(.+)$/.exec(path);
  if (!match) return path === "answers" ? "answers" : path;
  const answer = answers[Number(match[1])];
  const raw = match[2] ?? "option";
  const field = raw === "optionCode" || raw === "questionCode" ? "option" : raw;
  if (!answer || (field !== "option" && field !== "sourceTag" && field !== "otherText" && field !== "capturedWhatsappNumber")) return path;
  return answerErrorKey(answer.questionCode, field);
}

function soften(key: string, message: string): string {
  if (key === "timeSpent") return "Choose how long you spent with the doctor.";
  if (key === "evidenceLadder") return "Choose the highest doctor action.";
  if (key === "nextStepAgreed") return "Choose the next step you agreed.";
  if (key.endsWith(".sourceTag")) return "Say how you know.";
  if (key.endsWith(".capturedWhatsappNumber")) return "Enter a valid WhatsApp number, or leave it blank.";
  if (key === "privateNote") return "Keep the private note to 100 characters.";
  if (key === "formSubmittedAt") return "The phone clock moved backwards. Close this form and open it again.";
  return message;
}

export type BuiltDoctorForm =
  | { ok: true; payload: DoctorVisitExecution }
  | { ok: false; errors: Record<string, string>; step: 1 | 2 };

export function buildDoctorForm(
  state: DoctorFormState,
  input: { visitStage: number; isDispensingDoctor: boolean; formOpenedAt: string; formSubmittedAt: string },
): BuiltDoctorForm {
  const errors = { ...doctorCoreErrors(state, input.isDispensingDoctor), ...stageErrors(state, input.visitStage) };
  if (Object.keys(errors).length > 0) return { ok: false, errors, step: doctorErrorStep(errors, input.visitStage) };

  const stock = input.isDispensingDoctor ? readShelf(state.clinicStock) : { ok: true as const, rows: [] };
  const amount = input.isDispensingDoctor && state.pobChoice === "YES" ? parseRupees(state.pobAmount) : null;
  const answers = toAnswerDrafts(state, input.visitStage);
  const note = state.privateNote.trim();
  const dispute = state.visit9Reason.trim();
  const built = buildValidatedDoctorPayload(
    {
      visitStage: input.visitStage,
      timeSpent: state.timeSpent ?? "",
      evidenceLadder: state.evidenceLadder ?? 0,
      productsDetailedIds: uniqueStrings(state.productsDetailedIds),
      samplesGiven: state.samplesChoice === "YES" ? state.samples.map((row) => ({ productId: row.productId, units: row.units })) : [],
      nextStepAgreed: state.nextStepAgreed ?? "",
      ...(input.isDispensingDoctor && stock.ok && stock.rows.length > 0 ? { dispensingClinicStock: stock.rows } : {}),
      ...(typeof amount === "number" ? { dispensingPobAmountInr: amount } : {}),
      answers,
      ...(input.visitStage === PROFILING_VISIT_STAGE_MAX && state.visit9Choice === "CONFIRM"
        ? { visit9Confirmation: { agreesWithProposedProfile: true } }
        : {}),
      ...(input.visitStage === PROFILING_VISIT_STAGE_MAX && state.visit9Choice === "DISPUTE" && dispute
        ? { visit9Confirmation: { agreesWithProposedProfile: false, disputeReason: dispute } }
        : {}),
      ...(note ? { privateNote: note } : {}),
      formOpenedAt: input.formOpenedAt,
    },
    { isDispensingDoctor: input.isDispensingDoctor, formSubmittedAt: input.formSubmittedAt },
  );
  if (built.ok) return { ok: true, payload: built.payload };
  const schemaErrors: Record<string, string> = {};
  for (const error of built.errors) put(schemaErrors, schemaKey(error.path, answers), soften(schemaKey(error.path, answers), error.message));
  return { ok: false, errors: schemaErrors, step: doctorErrorStep(schemaErrors, input.visitStage) };
}
