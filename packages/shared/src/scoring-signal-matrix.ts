import { COMPETITOR_PRESET_PREFIX } from "./question-bank.ts";
import type { DoctorProfile } from "./scoring-profiles.ts";

/**
 * Option-to-profile signal matrix (Step 5A). Each option of every OBSERVABLE / BEHAVIOUR question maps to how
 * strongly it points at each doctor profile (0 < s <= 1; 1 = a defining trait). An empty object means the option
 * is profile-neutral (it still feeds the tier and the Dravya stage). JUDGEMENT questions are absent on purpose:
 * they never move the profile or the tier. Any change here needs a new `PROFILE_SIGNAL_MATRIX_VERSION`.
 */
export const PROFILE_SIGNAL_MATRIX_VERSION = "v1" as const;

export type ProfileSignals = Readonly<Partial<Record<DoctorProfile, number>>>;

const EV = "EVIDENCE_DRIVEN";
const HV = "HIGH_VOLUME_PRAGMATIST";
const BL = "BRAND_LOYAL_TRADITIONALIST";
const PV = "PRICE_VALUE_FOCUSED";
const PO = "PATIENT_OUTCOME_CENTRIC";
const EA = "EARLY_ADOPTER_TRIALIST";
const RS = "RELATIONSHIP_SERVICE_DRIVEN";

/** V3_Q1 competitor presets (`PRESET:<brand>`) all read this entry. */
export const COMPETITOR_PRESET_SIGNAL_KEY = "PRESET";

export const PROFILE_SIGNAL_MATRIX: Readonly<Record<string, Readonly<Record<string, ProfileSignals>>>> = {
  V1_Q1: {
    CLINICAL_FORMAL: { [EV]: 1, [BL]: 0.3 },
    RUSHED_TRANSACTIONAL: { [HV]: 1 },
    WARM_CONVERSATIONAL: { [RS]: 1, [PO]: 0.4 },
  },
  V1_Q2: {
    COMPETITOR_ITEMS: { [BL]: 0.8, [RS]: 0.6 },
    ACADEMIC_MATERIAL: { [EV]: 1, [EA]: 0.3 },
    CLEAN_MINIMALIST: { [HV]: 0.4 },
  },
  V1_Q3: {
    EASY_ACCESS: { [RS]: 0.6, [EA]: 0.3 },
    MANAGED_ACCESSIBLE: { [HV]: 0.4 },
    HIGH_FRICTION: { [HV]: 0.6, [BL]: 0.4 },
  },
  V1_Q4: {
    EMPATHETIC_COMFORTING: { [PO]: 1, [RS]: 0.3 },
    FAST_CLINICAL: { [HV]: 1 },
    AUTHORITATIVE_STRICT: { [BL]: 0.6, [EV]: 0.4 },
  },
  V1_Q5: {
    ACTIVELY_ENGAGED: { [EA]: 0.6, [EV]: 0.5 },
    PASSIVE_POLITE: { [BL]: 0.4 },
    RUSHED_RESTLESS: { [HV]: 0.8 },
    COMPLETELY_DISMISSIVE: { [BL]: 0.7 },
  },
  V2_Q1: {
    LOW_UNDER_20: { [PO]: 0.4, [RS]: 0.3 },
    MODERATE_20_50: { [PO]: 0.2 },
    HIGH_50_100: { [HV]: 0.7 },
    VERY_HIGH_100_PLUS: { [HV]: 1 },
  },
  V2_Q2: {
    PAEDIATRIC: { [PO]: 0.4 },
    GERIATRIC: { [PO]: 0.5 },
    WOMEN_MATERNAL: { [PO]: 0.4 },
    WORKING_PROFESSIONALS: { [HV]: 0.3, [EA]: 0.2 },
    GENERAL_MIXED: {},
  },
  V2_Q3: {
    MOSTLY_ACUTE: { [HV]: 0.5 },
    MOSTLY_CHRONIC: { [PO]: 0.6, [BL]: 0.3 },
    EQUAL_MIX: {},
    PREVENTIVE_ROUTINE: { [PO]: 0.4, [EV]: 0.2 },
  },
  V2_Q4: {
    ATTACHED_SINGLE_CHEMIST: { [RS]: 0.5 },
    MULTIPLE_LOCAL_CHEMISTS: { [PV]: 0.3 },
    HOSPITAL_PHARMACY: { [BL]: 0.3, [EV]: 0.2 },
    ONLINE_PHARMACIES: { [EA]: 0.4, [PV]: 0.3 },
  },
  V2_Q5: {
    VERY_LOYAL: { [BL]: 1 },
    SELECTIVE: { [EV]: 0.6, [BL]: 0.3 },
    FLEXIBLE: { [EA]: 0.6, [PV]: 0.3 },
    VERY_OPEN: { [EA]: 1 },
  },
  V3_Q1: {
    [COMPETITOR_PRESET_SIGNAL_KEY]: { [BL]: 0.4 },
    NO_SINGLE_MAIN_BRAND: { [PV]: 0.4, [EA]: 0.3 },
    OTHER: { [BL]: 0.4 },
  },
  V3_Q2: {
    STRICTLY_BIG_BRANDS: { [BL]: 1, [EV]: 0.3 },
    MIX_BRANDED_AFFORDABLE: { [PV]: 0.4, [PO]: 0.3 },
    MOSTLY_GENERICS: { [PV]: 1 },
    SALT_NAME_ONLY: { [PV]: 0.8, [HV]: 0.4 },
  },
  V3_Q3: {
    LOCKED_IN: { [BL]: 1 },
    ROTATES_2_3_BRANDS: { [PV]: 0.3, [RS]: 0.3 },
    SWITCHES_EASILY: { [EA]: 0.8, [PV]: 0.3 },
  },
  V3_Q4: {
    VERY_CROWDED: { [RS]: 0.5, [HV]: 0.3 },
    MODERATE_ACTIVITY: {},
    LOW_RARELY_SEEN: {},
  },
  V3_Q5: {
    YES_REGULARLY: { [RS]: 0.4, [EA]: 0.4 },
    YES_OCCASIONALLY: { [EA]: 0.4 },
    NEVER_PRESCRIBED: { [BL]: 0.4 },
    USED_TO_STOPPED: { [PO]: 0.3 },
  },
  V4_Q1: {
    CLINICAL_PROOF: { [EV]: 1 },
    PATIENT_AFFORDABILITY: { [PV]: 1, [PO]: 0.3 },
    BRAND_TRUST: { [BL]: 1 },
    PERSONAL_TRUST_MR: { [RS]: 1 },
    PEER_INFLUENCE: { [BL]: 0.4, [EA]: 0.3 },
  },
  V4_Q2: {
    TRY_SAMPLES_FIRST: { [EA]: 0.8, [PO]: 0.4 },
    READ_CLINICAL_DATA: { [EV]: 1 },
    HEAR_PEER_EXPERIENCES: { [BL]: 0.5, [RS]: 0.3 },
    QUICK_VERBAL_SUMMARY: { [HV]: 1 },
  },
  V4_Q3: {
    UNDER_30_SEC: { [HV]: 0.8 },
    ONE_TO_THREE_MIN: { [HV]: 0.3 },
    FIVE_PLUS_MIN: { [RS]: 0.6, [EV]: 0.4 },
    ALMOST_NO_TIME: { [HV]: 0.6, [BL]: 0.4 },
  },
  V4_Q4: {
    DEEP_CLINICAL: { [EV]: 1 },
    PRACTICAL_PATIENT: { [PO]: 1 },
    COMMERCIAL_PRICE: { [PV]: 1 },
    DOES_NOT_ASK: { [HV]: 0.5, [BL]: 0.4 },
  },
  V4_Q5: {
    GENUINELY_INTERESTED: { [EA]: 1 },
    POLITELY_NODS: { [BL]: 0.3, [RS]: 0.3 },
    PUSHES_BACK_CHALLENGES: { [EV]: 0.7, [BL]: 0.3 },
    CUTS_SHORT_IGNORES: { [HV]: 0.5, [BL]: 0.5 },
  },
  V5_Q1: {
    VERY_HIGH: { [PV]: 1 },
    MODERATE: { [PV]: 0.3, [PO]: 0.3 },
    LOW: { [BL]: 0.3, [EV]: 0.2 },
  },
  V5_Q2: {
    FREQUENT_STOCK_OUTS: {},
    OCCASIONAL_SHORTAGE: {},
    RECENT_PRICE_HIKE: { [PV]: 0.3 },
    NO_ISSUES: {},
  },
  V5_Q3: {
    WEAK_SLOW_RESULTS: { [PO]: 0.8, [EV]: 0.3 },
    COMPLIANCE_ISSUES: { [PO]: 1 },
    SIDE_EFFECTS: { [PO]: 0.6, [EV]: 0.4 },
    TOO_EXPENSIVE: { [PV]: 1 },
    NO_COMPLAINT: { [BL]: 0.7 },
  },
  V5_Q4: {
    PURE_HABIT: { [BL]: 1 },
    NEEDS_MORE_PROOF: { [EV]: 1 },
    AVAILABILITY_DOUBT: { [RS]: 0.5, [HV]: 0.3 },
    PRICE_CONCERN: { [PV]: 1 },
    NO_CLEAR_DIFFERENCE: { [EV]: 0.4, [BL]: 0.4 },
  },
  V6_Q1: {
    POSITIVE: { [EA]: 0.5, [PO]: 0.3 },
    NEUTRAL_AVERAGE: {},
    NEGATIVE: { [PO]: 0.3 },
    NOT_USED_YET: { [BL]: 0.3 },
    NO_SAMPLES_GIVEN: {},
  },
  V6_Q2: {
    SLOW_WEAK_RESULTS: { [PO]: 0.6, [EV]: 0.3 },
    TASTE_SIZE_DOSING: { [PO]: 1 },
    SIDE_EFFECT_REPORTED: { [PO]: 0.5, [EV]: 0.4 },
    PRICE_AVAILABILITY: { [PV]: 0.7, [RS]: 0.3 },
    NO_ISSUE: {},
  },
  V6_Q3: {
    MONSOON: {},
    WINTER: {},
    SUMMER: {},
    STEADY_YEAR_ROUND: {},
    MULTIPLE_PEAKS: {},
  },
  V6_Q4: {
    PROPERLY_STOCKED: {},
    PARTIALLY_STOCKED: {},
    NOT_STOCKED_YET: {},
  },
  V6_Q5: {
    READY_TO_TRY: { [EA]: 1 },
    NEEDS_STRONGER_PROOF: { [EV]: 0.8 },
    ALREADY_PRESCRIBING: { [RS]: 0.3, [EA]: 0.3 },
    NOT_INTERESTED: { [BL]: 0.7 },
  },
  V7_Q1: {
    BRAND_NEW_PATIENTS: { [EA]: 0.6 },
    NON_RESPONDING_PATIENTS: { [PO]: 0.8, [EV]: 0.3 },
    MILD_ROUTINE_CASES: { [HV]: 0.4, [BL]: 0.3 },
    BUDGET_CONSCIOUS_PATIENTS: { [PV]: 1 },
    NOT_OPEN_YET: { [BL]: 0.8 },
  },
  V7_Q2: {
    PROVEN_RESULTS: { [EV]: 0.6, [BL]: 0.4 },
    PATIENT_FAMILIARITY: { [BL]: 0.6, [HV]: 0.3 },
    TASTE_EASY_DOSING: { [PO]: 1 },
    ALWAYS_AVAILABLE: { [HV]: 0.5, [RS]: 0.3 },
    BOND_WITH_COMPETITOR_MR: { [RS]: 1 },
  },
  V7_Q3: {
    LIKES_DIRECT_COMPARISONS: { [EV]: 0.7, [PV]: 0.3 },
    DISLIKES_COMPETITOR_TALK: { [RS]: 0.5, [BL]: 0.3 },
    WANTS_UNIQUE_UPGRADES: { [EA]: 1 },
    NO_STRONG_PREFERENCE: {},
  },
  V7_Q4: {
    AGREES_READILY: { [EA]: 0.8, [RS]: 0.3 },
    HESITANT_NO_FIRM_YES: { [BL]: 0.4, [EV]: 0.2 },
    REFUSES_DIRECT_ASKS: { [BL]: 0.7 },
    ALREADY_PRESCRIBING: { [RS]: 0.3 },
  },
  V8_Q1: {
    WHATSAPP: { [RS]: 0.5, [EA]: 0.3 },
    PHONE_OR_SMS: { [RS]: 0.4 },
    EMAIL_ONLY: { [EV]: 0.5 },
    IN_PERSON_ONLY: { [RS]: 0.5, [BL]: 0.3 },
  },
  V8_Q2: {
    CLINICAL_UPDATES: { [EV]: 1 },
    PATIENT_EDUCATION: { [PO]: 1 },
    CME_INVITES: { [EV]: 0.6, [RS]: 0.4 },
    PRODUCT_STOCK_UPDATES: { [HV]: 0.5, [PV]: 0.4 },
    NONE: { [HV]: 0.5, [BL]: 0.3 },
  },
  V8_Q3: {
    CHRONIC_CARE: { [PO]: 0.3 },
    RESPIRATORY_ALLERGY: {},
    WOMENS_MATERNAL: {},
    PAEDIATRIC_IMMUNITY: {},
    GENERAL_WELLNESS: {},
    NO_EXTRA_FOCUS: {},
  },
  V9_Q2: {
    CLINICAL_PROOF: { [EV]: 1 },
    PATIENT_AFFORDABILITY: { [PV]: 1 },
    TRUST_RELATIONSHIP: { [RS]: 1 },
    PATIENT_COMFORT_STOCK: { [PO]: 0.8, [HV]: 0.3 },
    PEER_INFLUENCE: { [BL]: 0.5, [EA]: 0.3 },
  },
  V9_Q3: {
    REGULAR_PRESCRIBER: { [RS]: 0.3, [EA]: 0.3 },
    OCCASIONAL_PRESCRIBER: { [EA]: 0.3 },
    PROSPECT_NOT_PRESCRIBING: {},
    STOPPED_OR_REFUSED: { [BL]: 0.5 },
  },
  V9_Q4: {
    WEEKLY: {},
    EVERY_2_WEEKS: {},
    MONTHLY: {},
    EVERY_3_MONTHS: {},
  },
  V9_Q5: {
    WIN_FIRST_TRIAL: {},
    OCCASIONAL_TO_REGULAR: {},
    CROSS_SELL_SECOND_PRODUCT: { [EA]: 0.4 },
    REBUILD_TRUST_WIN_BACK: { [RS]: 0.5 },
    LIGHT_MAINTENANCE: {},
  },
};

/**
 * The signals of one answered option, or `undefined` when the question never feeds profiling (JUDGEMENT) or the
 * option is unknown. Competitor presets resolve to the shared `PRESET` entry.
 */
export function profileSignalsFor(questionCode: string, optionCode: string): ProfileSignals | undefined {
  const question = PROFILE_SIGNAL_MATRIX[questionCode];
  if (question === undefined) return undefined;
  const key = optionCode.startsWith(COMPETITOR_PRESET_PREFIX) ? COMPETITOR_PRESET_SIGNAL_KEY : optionCode;
  return question[key];
}
