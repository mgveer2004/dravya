import {
  BRAND_NAME_MAX_LENGTH,
  PRIVATE_NOTE_MAX_LENGTH,
  type CategoryMovement,
  type ChemistAuditExecution,
  type CompetitorIssue,
  type DravyaCounterIssue,
  type SalesDriver,
  type StockingInterest,
  type WritesDravya,
} from "@dravya/shared";
import { buildValidatedChemistPayload } from "./execution-engine";
import { cleanAmount, isRecord, parseRupees, parseShelfDrafts, readShelf, uniqueStrings, type ShelfDraft } from "./form-values";
import {
  CATEGORY_MOVEMENT_OPTIONS,
  COMPETITOR_ISSUE_OPTIONS,
  DRAVYA_ISSUE_OPTIONS,
  SALES_DRIVER_OPTIONS,
  STOCKING_INTEREST_OPTIONS,
  WRITES_DRAVYA_OPTIONS,
} from "./components/visit-form-options";

export type ChemistFormState = {
  rcpa: Record<string, WritesDravya | null>;
  competitorChoice: string | null;
  competitorOther: string;
  competitorIssue: CompetitorIssue | null;
  shelf: ShelfDraft[];
  dravyaIssue: DravyaCounterIssue | null;
  pobChoice: "NO" | "YES";
  pobAmount: string;
  pobDoctorIds: string[];
  surveyId: string | null;
  categoryMovement: CategoryMovement | null;
  leadingChoice: string | null;
  leadingOther: string;
  salesDriver: SalesDriver | null;
  stockingInterest: StockingInterest | null;
  privateNote: string;
};

const enumSet = (options: readonly { value: string }[]) => new Set(options.map((option) => option.value));
const WRITES = enumSet(WRITES_DRAVYA_OPTIONS);
const COMPETITOR_ISSUE = enumSet(COMPETITOR_ISSUE_OPTIONS);
const DRAVYA_ISSUE = enumSet(DRAVYA_ISSUE_OPTIONS);
const MOVEMENT = enumSet(CATEGORY_MOVEMENT_OPTIONS);
const DRIVER = enumSet(SALES_DRIVER_OPTIONS);
const STOCKING = enumSet(STOCKING_INTEREST_OPTIONS);

function oneOf<T extends string>(set: Set<string>, value: unknown): T | null {
  return typeof value === "string" && set.has(value) ? (value as T) : null;
}

export function chemistForm(partial: Partial<ChemistFormState> = {}): ChemistFormState {
  return {
    rcpa: partial.rcpa ?? {},
    competitorChoice: partial.competitorChoice ?? null,
    competitorOther: partial.competitorOther ?? "",
    competitorIssue: partial.competitorIssue ?? null,
    shelf: partial.shelf ?? [],
    dravyaIssue: partial.dravyaIssue ?? null,
    pobChoice: partial.pobChoice === "YES" ? "YES" : "NO",
    pobAmount: partial.pobAmount ?? "",
    pobDoctorIds: partial.pobDoctorIds ?? [],
    surveyId: partial.surveyId ?? null,
    categoryMovement: partial.categoryMovement ?? null,
    leadingChoice: partial.leadingChoice ?? null,
    leadingOther: partial.leadingOther ?? "",
    salesDriver: partial.salesDriver ?? null,
    stockingInterest: partial.stockingInterest ?? null,
    privateNote: partial.privateNote ?? "",
  };
}

function parseRcpa(value: unknown): Record<string, WritesDravya | null> {
  if (!isRecord(value)) return {};
  const rcpa: Record<string, WritesDravya | null> = {};
  for (const [id, raw] of Object.entries(value)) rcpa[id] = oneOf<WritesDravya>(WRITES, raw);
  return rcpa;
}

export function chemistFormFromJson(json: string): ChemistFormState {
  try {
    const value = JSON.parse(json) as unknown;
    if (!isRecord(value)) return chemistForm();
    return chemistForm({
      rcpa: parseRcpa(value.rcpa),
      competitorChoice: typeof value.competitorChoice === "string" ? value.competitorChoice.slice(0, BRAND_NAME_MAX_LENGTH) : null,
      competitorOther: typeof value.competitorOther === "string" ? value.competitorOther.slice(0, BRAND_NAME_MAX_LENGTH) : "",
      competitorIssue: oneOf<CompetitorIssue>(COMPETITOR_ISSUE, value.competitorIssue),
      shelf: parseShelfDrafts(value.shelf),
      dravyaIssue: oneOf<DravyaCounterIssue>(DRAVYA_ISSUE, value.dravyaIssue),
      pobChoice: value.pobChoice === "YES" ? "YES" : "NO",
      pobAmount: cleanAmount(value.pobAmount),
      pobDoctorIds: uniqueStrings(Array.isArray(value.pobDoctorIds) ? value.pobDoctorIds.filter((id): id is string => typeof id === "string") : []),
      surveyId: typeof value.surveyId === "string" ? value.surveyId : null,
      categoryMovement: oneOf<CategoryMovement>(MOVEMENT, value.categoryMovement),
      leadingChoice: typeof value.leadingChoice === "string" ? value.leadingChoice.slice(0, BRAND_NAME_MAX_LENGTH) : null,
      leadingOther: typeof value.leadingOther === "string" ? value.leadingOther.slice(0, BRAND_NAME_MAX_LENGTH) : "",
      salesDriver: oneOf<SalesDriver>(DRIVER, value.salesDriver),
      stockingInterest: oneOf<StockingInterest>(STOCKING, value.stockingInterest),
      privateNote: typeof value.privateNote === "string" ? value.privateNote.slice(0, PRIVATE_NOTE_MAX_LENGTH) : "",
    });
  } catch {
    return chemistForm();
  }
}

export function chemistFormToJson(state: ChemistFormState): string {
  return JSON.stringify(chemistForm(state));
}

function put(errors: Record<string, string>, key: string, message: string): void {
  if (!errors[key]) errors[key] = message;
}

function brandText(choice: string | null, other: string, emptyMessage: string, shortMessage: string): { brand: string; error: string | null } {
  if (!choice) return { brand: "", error: emptyMessage };
  if (choice !== "OTHER") {
    const brand = choice.trim();
    return brand ? { brand, error: null } : { brand: "", error: emptyMessage };
  }
  const brand = other.trim();
  if (brand.length < 2) return { brand, error: shortMessage };
  if (brand.length > BRAND_NAME_MAX_LENGTH) return { brand, error: "That brand name is too long." };
  return { brand, error: null };
}

export type BuiltChemistForm = { ok: true; payload: ChemistAuditExecution } | { ok: false; errors: Record<string, string> };

export function buildChemistForm(
  state: ChemistFormState,
  input: { linkedDoctorIds: readonly string[]; surveyId: string | null; formOpenedAt: string; formSubmittedAt: string },
): BuiltChemistForm {
  const errors: Record<string, string> = {};
  const rcpa: { doctorId: string; writesDravya: WritesDravya }[] = [];
  for (const doctorId of input.linkedDoctorIds) {
    const choice = state.rcpa[doctorId];
    if (!choice) put(errors, `rcpa.${doctorId}`, "Choose what you saw for this doctor.");
    else rcpa.push({ doctorId, writesDravya: choice });
  }

  const competitor = brandText(state.competitorChoice, state.competitorOther, "Choose the top competitor brand.", "Type the competitor brand name.");
  if (competitor.error) put(errors, "topCompetitorBrand", competitor.error);
  if (!state.competitorIssue) put(errors, "competitorIssue", "Say whether there is an issue with this competitor.");

  const stock = readShelf(state.shelf);
  if (!stock.ok) put(errors, "shelfStocks", stock.message);
  else if (stock.rows.length < 1) put(errors, "shelfStocks", "Add at least one Dravya product on the shelf.");
  if (!state.dravyaIssue) put(errors, "dravyaCounterIssue", "Say whether there is an issue with Dravya at this counter.");

  const amount = state.pobChoice === "YES" ? parseRupees(state.pobAmount) : null;
  if (amount === "invalid") put(errors, "pobAmount", "Enter the order amount in rupees, or leave it blank.");
  if (state.pobChoice === "YES" && state.pobDoctorIds.length > 0 && typeof amount !== "number") {
    put(errors, "pobAmount", "Enter the order amount before crediting a doctor.");
  }

  let leadingBrand = "";
  if (input.surveyId) {
    if (!state.categoryMovement) put(errors, "categoryMovement", "Choose how this category is moving.");
    const leading = brandText(state.leadingChoice, state.leadingOther, "Choose the leading brand in this category.", "Type the leading brand name.");
    if (leading.error) put(errors, "leadingBrand", leading.error);
    else leadingBrand = leading.brand;
    if (!state.salesDriver) put(errors, "salesDriver", "Choose what drives sales here.");
    if (!state.stockingInterest) put(errors, "stockingInterest", "Choose whether this shop will stock the launch product.");
  }
  if (state.privateNote.trim().length > PRIVATE_NOTE_MAX_LENGTH) put(errors, "privateNote", "Keep the private note to 100 characters.");
  if (Object.keys(errors).length > 0) return { ok: false, errors };

  const note = state.privateNote.trim();
  const pobAmount = typeof amount === "number" ? amount : undefined;
  const built = buildValidatedChemistPayload(
    {
      linkedDoctorRcpa: rcpa,
      topCompetitorBrand: competitor.brand,
      competitorIssue: state.competitorIssue ?? "NONE",
      shelfStocks: stock.ok ? stock.rows : [],
      dravyaCounterIssue: state.dravyaIssue ?? "NONE",
      ...(pobAmount !== undefined ? { pobAmountInr: pobAmount } : {}),
      ...(pobAmount !== undefined && state.pobDoctorIds.length > 0 ? { pobAttributedDoctorIds: uniqueStrings(state.pobDoctorIds) } : {}),
      ...(input.surveyId && state.categoryMovement && leadingBrand && state.salesDriver && state.stockingInterest
        ? {
            launchSurveyResponse: {
              surveyId: input.surveyId,
              categoryMovement: state.categoryMovement,
              leadingBrand,
              salesDriver: state.salesDriver,
              stockingInterest: state.stockingInterest,
            },
          }
        : {}),
      ...(note ? { privateNote: note } : {}),
      formOpenedAt: input.formOpenedAt,
    },
    { formSubmittedAt: input.formSubmittedAt },
  );
  if (built.ok) return { ok: true, payload: built.payload };
  const schemaErrors: Record<string, string> = {};
  for (const error of built.errors) {
    const key = error.path.startsWith("shelfStocks")
      ? "shelfStocks"
      : error.path.startsWith("launchSurveyResponse")
        ? "leadingBrand"
        : error.path.startsWith("pob")
          ? "pobAmount"
          : error.path || "form";
    put(schemaErrors, key, error.path === "formSubmittedAt" ? "The phone clock moved backwards. Close this form and open it again." : error.message);
  }
  return { ok: false, errors: schemaErrors };
}
