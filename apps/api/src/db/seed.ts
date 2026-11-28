/**
 * Idempotent static reference data: states/cities, system_settings thresholds, and the Phase 1
 * Layer-1 question_bank (visits 1–9, DOCTOR + CHEMIST). Never seeds users, doctors, chemists, or
 * routes. Re-running inserts nothing new (ON CONFLICT DO NOTHING); edits to existing rows are
 * deliberately NOT applied, because questionnaire snapshots must stay stable.
 *
 *   pnpm --filter api db:seed
 */
import { count, inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import type { QuestionType, TargetType } from "@dravya/shared";
import { logger } from "../logger.ts";
import { pgConnectionParams } from "./connection.ts";
import { cities, questionBank, states, systemSettings } from "./schema.ts";

/* -------------------------------------------------------------------------- */
/* Territory reference                                                         */
/* -------------------------------------------------------------------------- */

const STATES = [
  { code: "KA", name: "Karnataka" },
  { code: "TN", name: "Tamil Nadu" },
  { code: "KL", name: "Kerala" },
  { code: "MH", name: "Maharashtra" },
  { code: "TG", name: "Telangana" },
  { code: "AP", name: "Andhra Pradesh" },
  { code: "DL", name: "Delhi" },
  { code: "GJ", name: "Gujarat" },
  { code: "RJ", name: "Rajasthan" },
  { code: "WB", name: "West Bengal" },
] as const;

type StateCode = (typeof STATES)[number]["code"];

/** Cities are Regions; their codes are the first segment of Area codes (e.g. BLR-JAY-01). */
const CITIES: readonly { code: string; name: string; state: StateCode }[] = [
  { code: "BLR", name: "Bengaluru", state: "KA" },
  { code: "MYS", name: "Mysore", state: "KA" },
  { code: "HBL", name: "Hubli", state: "KA" },
  { code: "MLR", name: "Mangalore", state: "KA" },
  { code: "CHN", name: "Chennai", state: "TN" },
  { code: "CBE", name: "Coimbatore", state: "TN" },
  { code: "COK", name: "Kochi", state: "KL" },
  { code: "MUM", name: "Mumbai", state: "MH" },
  { code: "PUN", name: "Pune", state: "MH" },
  { code: "HYD", name: "Hyderabad", state: "TG" },
  { code: "DEL", name: "New Delhi", state: "DL" },
  { code: "AMD", name: "Ahmedabad", state: "GJ" },
  { code: "JAI", name: "Jaipur", state: "RJ" },
  { code: "KOL", name: "Kolkata", state: "WB" },
];

/* -------------------------------------------------------------------------- */
/* Runtime thresholds (dravya_mr_tracker_master_guide.md)                      */
/* -------------------------------------------------------------------------- */

const SYSTEM_SETTINGS: readonly { key: string; value: number; description: string }[] = [
  { key: "arrival_radius_android_m", value: 120, description: "Active-stop arrival circle on Android (m)." },
  { key: "arrival_radius_ios_m", value: 200, description: "Active-stop arrival circle on iPhone (m)." },
  { key: "doorstep_radius_m", value: 50, description: "Doorstep lock radius around a doctor/chemist pin (m)." },
  { key: "doorstep_dwell_sec", value: 60, description: "Continuous doorstep dwell that unlocks a form (s)." },
  { key: "yellow_alert_minutes", value: 30, description: "Gray-zone time at a stop before a Yellow Alert (min)." },
  { key: "leave_radius_m", value: 250, description: "Distance from a pin that starts the Red Alert clock (m)." },
  { key: "leave_dwell_sec", value: 60, description: "Time beyond the leave radius before LEFT_WITHOUT_SUBMIT (s)." },
  { key: "gps_accuracy_max_m", value: 20, description: "Accuracy bar for Save Pin, watermark, Sniper Ping and joint snapshot (m)." },
  { key: "watermark_expiry_front_door_m", value: 100, description: "Watermark expiry distance for FRONT_DOOR doctor pins (m)." },
  { key: "watermark_expiry_chemist_m", value: 100, description: "Watermark expiry distance for chemist pins (m)." },
  { key: "watermark_expiry_main_gate_m", value: 250, description: "Watermark expiry distance for MAIN_GATE pins (m)." },
  { key: "sniper_ping_timeout_sec", value: 10, description: "High-accuracy Sniper Ping timeout at submit (s)." },
  { key: "heartbeat_android_min", value: 5, description: "Route heartbeat inside the Android foreground service (min)." },
  { key: "heartbeat_ios_min", value: 15, description: "Route heartbeat via expo-background-task on iPhone (min)." },
  { key: "stale_android_min", value: 15, description: "Missed-heartbeat threshold before an Android dot turns Stale (min)." },
  { key: "stale_ios_min", value: 20, description: "Missed-heartbeat threshold before an iPhone dot turns Stale (min)." },
  { key: "joint_visit_radius_m", value: 250, description: "Max ASM distance from the card pin for a joint stamp (m)." },
  { key: "joint_visit_window_min", value: 30, description: "Joint-visit bell card answer window (min)." },
  { key: "joint_visit_snapshot_sec", value: 3, description: "ASM high-accuracy joint snapshot duration (s)." },
  { key: "tracking_distance_filter_m", value: 20, description: "Movement that wakes high-accuracy route tracking (m)." },
];

/* -------------------------------------------------------------------------- */
/* Layer-1 question bank (questionnaire_form_offline_prefetch_blueprint.md)    */
/* -------------------------------------------------------------------------- */

type Option = readonly [value: string, label: string];

interface QuestionSpec {
  key: string;
  text: string;
  type: Exclude<QuestionType, "TEXT">;
  options: readonly Option[];
  allowOther?: boolean;
}

const WEEKDAYS: readonly Option[] = [
  ["MON", "Monday"],
  ["TUE", "Tuesday"],
  ["WED", "Wednesday"],
  ["THU", "Thursday"],
  ["FRI", "Friday"],
  ["SAT", "Saturday"],
  ["SUN", "Sunday"],
];

const COMPANIES: readonly Option[] = [
  ["SUN_PHARMA", "Sun Pharma"],
  ["CIPLA", "Cipla"],
  ["LUPIN", "Lupin"],
  ["DR_REDDYS", "Dr. Reddy's"],
  ["MANKIND", "Mankind"],
  ["ALKEM", "Alkem"],
  ["TORRENT", "Torrent"],
  ["ZYDUS", "Zydus"],
  ["GLENMARK", "Glenmark"],
  ["INTAS", "Intas"],
  ["MICRO_LABS", "Micro Labs"],
  ["ABBOTT", "Abbott"],
  ["MACLEODS", "Macleods"],
  ["NO_CLEAR_PREFERENCE", "No clear preference"],
];

const THERAPY_AREAS: readonly Option[] = [
  ["DIABETES", "Diabetes"],
  ["HYPERTENSION", "Hypertension"],
  ["CARDIAC", "Cardiac"],
  ["RESPIRATORY", "Respiratory"],
  ["GASTRO", "Gastro / acidity"],
  ["INFECTIONS", "Infections / antibiotics"],
  ["PAIN_ORTHO", "Pain / ortho"],
  ["DERMA", "Dermatology"],
  ["NEURO_PSYCH", "Neuro / psychiatry"],
  ["WOMENS_HEALTH", "Women's health"],
  ["PAEDIATRIC", "Paediatric care"],
  ["VITAMINS_NUTRITION", "Vitamins / nutrition"],
];

const VISIT_FREQUENCY: readonly Option[] = [
  ["DAILY", "Daily"],
  ["WEEKLY", "Weekly"],
  ["FORTNIGHTLY", "Fortnightly"],
  ["MONTHLY", "Monthly"],
  ["RARELY", "Rarely"],
];

const HIGH_MEDIUM_LOW: readonly Option[] = [
  ["HIGH", "High"],
  ["MEDIUM", "Medium"],
  ["LOW", "Low"],
];

const UPDATE_CHANNELS: readonly Option[] = [
  ["WHATSAPP", "WhatsApp"],
  ["EMAIL", "Email"],
  ["PHONE_CALL", "Phone call"],
  ["IN_PERSON_ONLY", "In person only"],
];

const UPDATE_FREQUENCY: readonly Option[] = [
  ["WEEKLY", "Weekly"],
  ["FORTNIGHTLY", "Fortnightly"],
  ["MONTHLY", "Monthly"],
];

const RELATIONSHIP_STAGES: readonly Option[] = [
  ["NEW_CONTACT", "New contact"],
  ["WARMING_UP", "Warming up"],
  ["RECEPTIVE", "Receptive"],
  ["ADVOCATE", "Advocate"],
];

const SWITCH_TIMELINE: readonly Option[] = [
  ["IMMEDIATELY", "Immediately"],
  ["WITHIN_A_MONTH", "Within a month"],
  ["WITHIN_A_QUARTER", "Within a quarter"],
  ["UNSURE", "Unsure"],
];

/* WhatsApp interest is a profiling signal only; DPDP consent is captured via consent_records. */
const WHATSAPP_INTEREST: readonly Option[] = [
  ["YES", "Yes"],
  ["NO", "No"],
  ["ASK_LATER", "Ask again later"],
];

const DOCTOR_VISITS: Record<number, readonly QuestionSpec[]> = {
  1: [
    { key: "d_v1_available_days", text: "Which days is the doctor available to meet MRs?", type: "MULTI_SELECT", options: WEEKDAYS },
    {
      key: "d_v1_best_time_slot",
      text: "Best time slot to meet the doctor?",
      type: "RADIO",
      options: [
        ["BEFORE_10", "Before 10 AM"],
        ["MORNING_OPD", "Morning OPD (10 AM – 1 PM)"],
        ["AFTERNOON", "Afternoon (1 – 4 PM)"],
        ["EVENING_OPD", "Evening OPD (4 – 8 PM)"],
        ["AFTER_8", "After 8 PM"],
      ],
    },
    {
      key: "d_v1_daily_patient_volume",
      text: "How many patients does the doctor see per day?",
      type: "DROPDOWN",
      options: [
        ["70_PLUS", "70+ patients (Category A)"],
        ["30_TO_70", "30 – 70 patients (Category B)"],
        ["UNDER_30", "Under 30 patients (Category C)"],
      ],
    },
    {
      key: "d_v1_practice_setting",
      text: "Where does the doctor mainly practise?",
      type: "RADIO",
      options: [
        ["OWN_CLINIC", "Own clinic"],
        ["HOSPITAL", "Hospital"],
        ["NURSING_HOME", "Nursing home"],
        ["POLYCLINIC", "Polyclinic"],
        ["MULTIPLE_LOCATIONS", "Multiple locations"],
      ],
      allowOther: true,
    },
    {
      key: "d_v1_meeting_preference",
      text: "How does the doctor prefer to meet MRs?",
      type: "RADIO",
      options: [
        ["BEFORE_OPD", "Before OPD"],
        ["BETWEEN_PATIENTS", "Between patients"],
        ["AFTER_OPD", "After OPD"],
        ["BY_APPOINTMENT", "By appointment only"],
      ],
    },
  ],
  2: [
    {
      key: "d_v2_patient_age_groups",
      text: "Which patient age groups does the doctor treat most?",
      type: "MULTI_SELECT",
      options: [
        ["CHILDREN_0_12", "Children (0 – 12)"],
        ["TEENS_13_19", "Teens (13 – 19)"],
        ["ADULTS_20_40", "Adults (20 – 40)"],
        ["MIDDLE_AGE_41_60", "Middle-aged (41 – 60)"],
        ["SENIORS_60_PLUS", "Seniors (60+)"],
      ],
    },
    { key: "d_v2_top_therapy_areas", text: "Top conditions the doctor treats?", type: "MULTI_SELECT", options: THERAPY_AREAS, allowOther: true },
    {
      key: "d_v2_patient_economic_profile",
      text: "Typical economic profile of the doctor's patients?",
      type: "RADIO",
      options: [
        ["LOW_INCOME", "Low income"],
        ["LOWER_MIDDLE", "Lower middle"],
        ["MIDDLE", "Middle"],
        ["UPPER_MIDDLE_HIGH", "Upper middle / high"],
        ["MIXED", "Mixed"],
      ],
    },
    {
      key: "d_v2_patient_chemist_source",
      text: "Where do the doctor's patients mostly buy medicines?",
      type: "RADIO",
      options: [
        ["IN_CLINIC_PHARMACY", "In-clinic pharmacy"],
        ["ATTACHED_CHEMIST", "Attached / next-door chemist"],
        ["NEARBY_CHEMISTS", "Nearby chemists"],
        ["HOSPITAL_PHARMACY", "Hospital pharmacy"],
        ["SCATTERED", "Scattered / no fixed chemist"],
      ],
    },
    {
      key: "d_v2_dispenses_medicines",
      text: "Does the doctor dispense medicines directly?",
      type: "RADIO",
      options: [
        ["YES", "Yes"],
        ["PARTLY", "Partly"],
        ["NO", "No"],
      ],
    },
  ],
  3: [
    { key: "d_v3_top_competitor_company", text: "Which company does the doctor trust most right now?", type: "DROPDOWN", options: COMPANIES, allowOther: true },
    {
      key: "d_v3_competitor_loyalty",
      text: "How loyal is the doctor to that company?",
      type: "RADIO",
      options: [
        ["VERY_LOYAL", "Very loyal"],
        ["MODERATE", "Moderate"],
        ["OPEN_TO_SWITCH", "Open to switching"],
      ],
    },
    {
      key: "d_v3_brands_rotated",
      text: "How many brands does the doctor rotate per molecule?",
      type: "RADIO",
      options: [
        ["ONE", "One brand"],
        ["TWO_TO_THREE", "Two to three"],
        ["FOUR_PLUS", "Four or more"],
      ],
    },
    { key: "d_v3_competitor_mr_frequency", text: "How often do competitor MRs visit this doctor?", type: "RADIO", options: VISIT_FREQUENCY },
    {
      key: "d_v3_our_brand_awareness",
      text: "Doctor's familiarity with our brands?",
      type: "RADIO",
      options: [
        ["PRESCRIBES_REGULARLY", "Prescribes regularly"],
        ["PRESCRIBES_OCCASIONALLY", "Prescribes occasionally"],
        ["AWARE_NOT_PRESCRIBING", "Aware, not prescribing"],
        ["NOT_AWARE", "Not aware"],
      ],
    },
  ],
  4: [
    {
      key: "d_v4_primary_decision_driver",
      text: "What drives the doctor's prescribing decisions most?",
      type: "RADIO",
      options: [
        ["CLINICAL_EVIDENCE", "Clinical evidence"],
        ["PATIENT_AFFORDABILITY", "Low patient price"],
        ["COMPANY_RELATIONSHIP", "Company relationship"],
        ["BRAND_REPUTATION", "Brand reputation"],
        ["PRODUCT_AVAILABILITY", "Product availability"],
        ["PATIENT_FEEDBACK", "Patient feedback"],
      ],
    },
    {
      key: "d_v4_information_sources",
      text: "Where does the doctor get new drug information?",
      type: "MULTI_SELECT",
      options: [
        ["MEDICAL_JOURNALS", "Medical journals"],
        ["CME_CONFERENCES", "CMEs / conferences"],
        ["MR_DETAILING", "MR detailing"],
        ["PEER_DOCTORS", "Peer doctors"],
        ["ONLINE_PORTALS", "Online medical portals"],
        ["KOL_ADVICE", "Key opinion leaders"],
      ],
      allowOther: true,
    },
    {
      key: "d_v4_prescribing_style",
      text: "How does the doctor adopt new brands?",
      type: "RADIO",
      options: [
        ["EARLY_ADOPTER", "Early adopter"],
        ["EVIDENCE_FOLLOWER", "Waits for evidence"],
        ["CONSERVATIVE", "Conservative, sticks to known brands"],
      ],
    },
    {
      key: "d_v4_communication_style",
      text: "What detailing style works best with this doctor?",
      type: "RADIO",
      options: [
        ["DATA_DRIVEN", "Data and studies"],
        ["BRIEF", "Brief and to the point"],
        ["CONVERSATIONAL", "Relationship / conversational"],
        ["VISUAL_AIDS", "Visual aids"],
      ],
    },
    {
      key: "d_v4_time_given_to_mrs",
      text: "How much time does the doctor usually give an MR?",
      type: "RADIO",
      options: [
        ["UNDER_2_MIN", "Under 2 minutes"],
        ["TWO_TO_5_MIN", "2 – 5 minutes"],
        ["OVER_5_MIN", "Over 5 minutes"],
      ],
    },
  ],
  5: [
    { key: "d_v5_patient_price_sensitivity", text: "How price-sensitive are the doctor's patients?", type: "RADIO", options: HIGH_MEDIUM_LOW },
    {
      key: "d_v5_generic_preference",
      text: "Doctor's stance on generics?",
      type: "RADIO",
      options: [
        ["PREFERS_BRANDED", "Prefers branded"],
        ["OPEN_TO_BRANDED_GENERICS", "Open to branded generics"],
        ["PREFERS_GENERICS", "Prefers generics"],
      ],
    },
    {
      key: "d_v5_therapy_duration_focus",
      text: "Mostly acute or chronic prescriptions?",
      type: "RADIO",
      options: [
        ["ACUTE", "Mostly acute"],
        ["CHRONIC", "Mostly chronic"],
        ["BOTH", "Both equally"],
      ],
    },
    { key: "d_v5_compliance_concern", text: "How concerned is the doctor about patient compliance?", type: "RADIO", options: HIGH_MEDIUM_LOW },
    {
      key: "d_v5_preferred_dosage_forms",
      text: "Dosage forms the doctor prefers?",
      type: "MULTI_SELECT",
      options: [
        ["TABLETS", "Tablets"],
        ["CAPSULES", "Capsules"],
        ["SYRUPS", "Syrups"],
        ["INJECTABLES", "Injectables"],
        ["TOPICALS", "Topicals"],
        ["SACHETS", "Sachets"],
      ],
    },
  ],
  6: [
    {
      key: "d_v6_local_stock_shortage",
      text: "Does the doctor face stock shortages of prescribed brands locally?",
      type: "RADIO",
      options: [
        ["FREQUENT", "Frequently"],
        ["OCCASIONAL", "Occasionally"],
        ["NEVER", "Never"],
        ["NOT_SURE", "Not sure"],
      ],
    },
    {
      key: "d_v6_main_blockers",
      text: "What is stopping the doctor from prescribing our brands?",
      type: "MULTI_SELECT",
      options: [
        ["PRICE_TOO_HIGH", "Price too high"],
        ["STOCK_NOT_AVAILABLE", "Stock not available"],
        ["SATISFIED_WITH_CURRENT", "Satisfied with current brand"],
        ["LACK_OF_EVIDENCE", "Lack of evidence"],
        ["PAST_BAD_EXPERIENCE", "Past bad experience"],
        ["LOW_COMPANY_ENGAGEMENT", "Low company engagement"],
        ["NONE", "No blockers"],
      ],
      allowOther: true,
    },
    {
      key: "d_v6_chemist_substitution",
      text: "Do chemists substitute the doctor's prescribed brands?",
      type: "RADIO",
      options: [
        ["OFTEN", "Often"],
        ["SOMETIMES", "Sometimes"],
        ["RARELY", "Rarely"],
        ["UNKNOWN", "Doctor doesn't know"],
      ],
    },
    {
      key: "d_v6_sample_usage",
      text: "What does the doctor do with samples?",
      type: "RADIO",
      options: [
        ["GIVES_TO_PATIENTS", "Gives to patients"],
        ["TRIALS_PERSONALLY", "Trials personally"],
        ["RARELY_USES", "Rarely uses"],
        ["DOES_NOT_ACCEPT", "Does not accept samples"],
      ],
    },
    {
      key: "d_v6_top_objection",
      text: "Main objection raised in today's discussion?",
      type: "DROPDOWN",
      options: [
        ["NONE", "No objection"],
        ["PRICE", "Price"],
        ["EFFICACY", "Efficacy"],
        ["SIDE_EFFECTS", "Side effects"],
        ["AVAILABILITY", "Availability"],
        ["BRAND_TRUST", "Brand trust"],
      ],
      allowOther: true,
    },
  ],
  7: [
    {
      key: "d_v7_switch_trigger",
      text: "What would make the doctor switch to our brand?",
      type: "RADIO",
      options: [
        ["NEW_CLINICAL_DATA", "New clinical data"],
        ["LOWER_PATIENT_PRICE", "Lower patient price"],
        ["ASSURED_AVAILABILITY", "Assured local availability"],
        ["PATIENT_SUPPORT_PROGRAM", "Patient support program"],
        ["CME_ACADEMIC_SUPPORT", "CME / academic support"],
        ["PEER_KOL_ENDORSEMENT", "Peer / KOL endorsement"],
      ],
      allowOther: true,
    },
    {
      key: "d_v7_trial_willingness",
      text: "Is the doctor willing to trial our brand?",
      type: "RADIO",
      options: [
        ["READY_NOW", "Ready now"],
        ["AFTER_MORE_DATA", "After more data"],
        ["SELECT_PATIENTS_ONLY", "Only for select patients"],
        ["NOT_INTERESTED", "Not interested"],
      ],
    },
    {
      key: "d_v7_trial_patient_segment",
      text: "Which patients would the doctor try it on first?",
      type: "MULTI_SELECT",
      options: [
        ["NEW_PATIENTS", "New patients"],
        ["NON_RESPONDERS", "Non-responders on current therapy"],
        ["PRICE_SENSITIVE", "Price-sensitive patients"],
        ["SIDE_EFFECT_INTOLERANT", "Side-effect intolerant patients"],
        ["ALL_PATIENTS", "All patients"],
      ],
    },
    {
      key: "d_v7_support_requested",
      text: "What support did the doctor ask for?",
      type: "MULTI_SELECT",
      options: [
        ["SAMPLES", "Samples"],
        ["CLINICAL_LITERATURE", "Clinical literature"],
        ["CME_INVITE", "CME invite"],
        ["PATIENT_EDUCATION", "Patient education material"],
        ["DIGITAL_UPDATES", "Digital updates"],
        ["NONE", "None"],
      ],
      allowOther: true,
    },
    { key: "d_v7_switch_timeline", text: "When could the doctor realistically switch?", type: "RADIO", options: SWITCH_TIMELINE },
  ],
  8: [
    {
      key: "d_v8_whatsapp_updates_interest",
      text: "Is the doctor interested in WhatsApp medical updates? (Record formal consent on the Consent screen.)",
      type: "RADIO",
      options: WHATSAPP_INTEREST,
    },
    { key: "d_v8_preferred_update_channel", text: "Doctor's preferred channel for updates?", type: "RADIO", options: UPDATE_CHANNELS },
    {
      key: "d_v8_preferred_content",
      text: "What content does the doctor want to receive?",
      type: "MULTI_SELECT",
      options: [
        ["CLINICAL_STUDIES", "Clinical studies"],
        ["PRODUCT_UPDATES", "Product updates"],
        ["TREATMENT_GUIDELINES", "Treatment guidelines"],
        ["PATIENT_LEAFLETS", "Patient leaflets"],
        ["CME_EVENTS", "CME events"],
      ],
    },
    { key: "d_v8_update_frequency", text: "How often does the doctor want updates?", type: "RADIO", options: UPDATE_FREQUENCY },
    {
      key: "d_v8_cme_interest",
      text: "Would the doctor attend a company CME?",
      type: "RADIO",
      options: [
        ["YES", "Yes"],
        ["MAYBE", "Maybe"],
        ["NO", "No"],
      ],
    },
  ],
  9: [
    {
      key: "d_v9_prescribing_motivation",
      text: "What ultimately motivates the doctor's prescribing?",
      type: "RADIO",
      options: [
        ["PATIENT_OUTCOMES", "Patient outcomes"],
        ["PATIENT_AFFORDABILITY", "Affordability for patients"],
        ["TRUST_IN_COMPANY", "Trust in the company"],
        ["SCIENTIFIC_INNOVATION", "Scientific innovation"],
        ["CONVENIENCE_AVAILABILITY", "Convenience / availability"],
      ],
    },
    { key: "d_v9_relationship_stage", text: "Current relationship stage with the doctor?", type: "RADIO", options: RELATIONSHIP_STAGES },
    {
      key: "d_v9_prescription_status",
      text: "Doctor's current prescribing status for our brands?",
      type: "RADIO",
      options: [
        ["NOT_PRESCRIBING", "Not prescribing"],
        ["TRIAL_STARTED", "Trial started"],
        ["OCCASIONAL", "Occasional"],
        ["REGULAR", "Regular"],
      ],
    },
    {
      key: "d_v9_potential_rx_per_week",
      text: "Potential prescriptions per week for our brands?",
      type: "DROPDOWN",
      options: [
        ["ZERO", "0"],
        ["ONE_TO_5", "1 – 5"],
        ["SIX_TO_15", "6 – 15"],
        ["SIXTEEN_TO_30", "16 – 30"],
        ["OVER_30", "30+"],
      ],
    },
    {
      key: "d_v9_best_next_step",
      text: "Best next step with this doctor?",
      type: "RADIO",
      options: [
        ["CLINICAL_DISCUSSION", "Clinical discussion"],
        ["SAMPLE_FOLLOW_UP", "Sample follow-up"],
        ["CME_INVITE", "CME invite"],
        ["PATIENT_PROGRAM", "Patient program enrolment"],
        ["MAINTENANCE_VISITS", "Maintenance visits"],
      ],
    },
  ],
};

const CHEMIST_VISITS: Record<number, readonly QuestionSpec[]> = {
  1: [
    {
      key: "c_v1_shop_type",
      text: "What type of outlet is this?",
      type: "RADIO",
      options: [
        ["STANDALONE_RETAIL", "Standalone retail"],
        ["CHAIN_OUTLET", "Chain outlet"],
        ["HOSPITAL_PHARMACY", "Hospital pharmacy"],
        ["CLINIC_ATTACHED", "Clinic-attached"],
        ["WHOLESALE_CUM_RETAIL", "Wholesale-cum-retail"],
      ],
    },
    {
      key: "c_v1_best_visit_time",
      text: "Best time to visit the chemist?",
      type: "RADIO",
      options: [
        ["MORNING", "Morning"],
        ["AFTERNOON", "Afternoon"],
        ["EVENING", "Evening"],
        ["ANY_TIME", "Any time"],
      ],
    },
    {
      key: "c_v1_daily_footfall",
      text: "Approximate daily customer footfall?",
      type: "DROPDOWN",
      options: [
        ["UNDER_50", "Under 50"],
        ["50_TO_150", "50 – 150"],
        ["150_TO_300", "150 – 300"],
        ["OVER_300", "300+"],
      ],
    },
    {
      key: "c_v1_decision_maker",
      text: "Who decides what the shop stocks?",
      type: "RADIO",
      options: [
        ["OWNER", "Owner"],
        ["PHARMACIST", "Pharmacist"],
        ["MANAGER", "Manager"],
        ["CHAIN_HQ", "Chain head office"],
      ],
    },
    { key: "c_v1_weekly_off", text: "Weekly off day?", type: "DROPDOWN", options: [...WEEKDAYS, ["NONE", "Open all week"]] },
  ],
  2: [
    {
      key: "c_v2_prescription_sources",
      text: "Where do most prescriptions come from?",
      type: "MULTI_SELECT",
      options: [
        ["NEARBY_CLINICS", "Nearby clinics"],
        ["HOSPITAL", "Hospital"],
        ["WALK_IN_OTC", "Walk-in / OTC"],
        ["ONLINE_ORDERS", "Online orders"],
      ],
    },
    {
      key: "c_v2_linked_doctors_count",
      text: "How many doctors send regular prescriptions here?",
      type: "DROPDOWN",
      options: [
        ["NONE", "None"],
        ["ONE_TO_2", "1 – 2"],
        ["THREE_TO_5", "3 – 5"],
        ["SIX_PLUS", "6+"],
      ],
    },
    { key: "c_v2_top_therapy_areas", text: "Top-selling therapy areas?", type: "MULTI_SELECT", options: THERAPY_AREAS, allowOther: true },
    {
      key: "c_v2_supply_sources",
      text: "Where does the chemist buy stock from?",
      type: "MULTI_SELECT",
      options: [
        ["AUTHORISED_STOCKIST", "Authorised stockist"],
        ["MULTIPLE_STOCKISTS", "Multiple stockists"],
        ["DIRECT_FROM_COMPANY", "Direct from company"],
        ["B2B_APP", "B2B ordering app"],
      ],
      allowOther: true,
    },
    {
      key: "c_v2_order_frequency",
      text: "How often does the chemist place orders?",
      type: "RADIO",
      options: [
        ["DAILY", "Daily"],
        ["TWICE_WEEKLY", "Twice a week"],
        ["WEEKLY", "Weekly"],
        ["FORTNIGHTLY", "Fortnightly"],
      ],
    },
  ],
  3: [
    { key: "c_v3_top_competitor_company", text: "Which company's brands sell fastest here?", type: "DROPDOWN", options: COMPANIES, allowOther: true },
    {
      key: "c_v3_our_brands_stocked",
      text: "Are our brands stocked?",
      type: "RADIO",
      options: [
        ["ALWAYS", "Always in stock"],
        ["SOMETIMES", "Sometimes"],
        ["NOT_STOCKED", "Not stocked"],
      ],
    },
    {
      key: "c_v3_shelf_visibility",
      text: "Shelf visibility of our brands?",
      type: "RADIO",
      options: [
        ["PROMINENT", "Prominent"],
        ["AVERAGE", "Average"],
        ["NOT_VISIBLE", "Not visible"],
      ],
    },
    {
      key: "c_v3_competitor_schemes",
      text: "Are competitor trade schemes active here?",
      type: "RADIO",
      options: [
        ["YES_ATTRACTIVE", "Yes, attractive"],
        ["YES_AVERAGE", "Yes, average"],
        ["NONE_SEEN", "None seen"],
      ],
    },
    { key: "c_v3_competitor_mr_frequency", text: "How often do competitor MRs visit this chemist?", type: "RADIO", options: VISIT_FREQUENCY },
  ],
  4: [
    {
      key: "c_v4_substitution_practice",
      text: "How often does the chemist substitute prescribed brands?",
      type: "RADIO",
      options: [
        ["OFTEN", "Often"],
        ["SOMETIMES", "Sometimes"],
        ["RARELY", "Rarely"],
        ["NEVER", "Never"],
      ],
    },
    {
      key: "c_v4_substitution_driver",
      text: "Main reason for substituting?",
      type: "RADIO",
      options: [
        ["HIGHER_MARGIN", "Higher margin"],
        ["AVAILABILITY", "Availability"],
        ["PATIENT_PRICE_REQUEST", "Patient asks for cheaper option"],
        ["COMPANY_SCHEME", "Company scheme"],
        ["DOES_NOT_SUBSTITUTE", "Does not substitute"],
      ],
    },
    {
      key: "c_v4_stocking_driver",
      text: "What decides which brands the chemist stocks?",
      type: "RADIO",
      options: [
        ["DOCTOR_PRESCRIPTIONS", "Doctor prescriptions"],
        ["TRADE_MARGIN", "Trade margin"],
        ["SCHEMES_OFFERS", "Schemes / offers"],
        ["CREDIT_TERMS", "Credit terms"],
        ["CUSTOMER_DEMAND", "Customer brand demand"],
      ],
    },
    {
      key: "c_v4_margin_expectation",
      text: "Expected retail margin?",
      type: "DROPDOWN",
      options: [
        ["UNDER_10", "Under 10%"],
        ["10_TO_15", "10 – 15%"],
        ["15_TO_20", "15 – 20%"],
        ["OVER_20", "Over 20%"],
      ],
    },
    {
      key: "c_v4_otc_recommendation",
      text: "Does the chemist recommend brands to walk-in customers?",
      type: "RADIO",
      options: [
        ["OFTEN", "Often"],
        ["SOMETIMES", "Sometimes"],
        ["RARELY", "Rarely"],
      ],
    },
  ],
  5: [
    { key: "c_v5_customer_price_sensitivity", text: "How price-sensitive are the customers?", type: "RADIO", options: HIGH_MEDIUM_LOW },
    { key: "c_v5_generic_share", text: "Share of generics in sales?", type: "RADIO", options: HIGH_MEDIUM_LOW },
    { key: "c_v5_chronic_refill_share", text: "Share of chronic monthly refills?", type: "RADIO", options: HIGH_MEDIUM_LOW },
    {
      key: "c_v5_credit_terms_expected",
      text: "Credit terms the chemist expects?",
      type: "DROPDOWN",
      options: [
        ["CASH", "Cash"],
        ["SEVEN_DAYS", "7 days"],
        ["FIFTEEN_DAYS", "15 days"],
        ["THIRTY_DAYS", "30 days"],
      ],
    },
    {
      key: "c_v5_home_delivery",
      text: "Does the chemist offer home delivery?",
      type: "RADIO",
      options: [
        ["YES", "Yes"],
        ["PLANNED", "Planned"],
        ["NO", "No"],
      ],
    },
  ],
  6: [
    {
      key: "c_v6_stock_out_frequency",
      text: "How often do our brands go out of stock here?",
      type: "RADIO",
      options: [
        ["FREQUENT", "Frequently"],
        ["OCCASIONAL", "Occasionally"],
        ["RARE", "Rarely"],
        ["NEVER", "Never"],
      ],
    },
    {
      key: "c_v6_stock_out_reasons",
      text: "Main reasons for stock-outs?",
      type: "MULTI_SELECT",
      options: [
        ["STOCKIST_DELAY", "Stockist delay"],
        ["LOW_DEMAND", "Low demand"],
        ["CREDIT_HOLD", "Credit hold"],
        ["COMPANY_SUPPLY_ISSUE", "Company supply issue"],
        ["NO_STOCK_OUTS", "No stock-outs"],
      ],
      allowOther: true,
    },
    {
      key: "c_v6_expiry_returns_issue",
      text: "Are expiry returns a problem?",
      type: "RADIO",
      options: [
        ["MAJOR", "Major issue"],
        ["MINOR", "Minor issue"],
        ["NONE", "No issue"],
      ],
    },
    {
      key: "c_v6_main_blockers",
      text: "What stops the chemist from pushing our brands?",
      type: "MULTI_SELECT",
      options: [
        ["LOW_MARGIN", "Low margin"],
        ["NO_DOCTOR_DEMAND", "No doctor demand"],
        ["PAYMENT_TERMS", "Payment terms"],
        ["RETURN_POLICY", "Return policy"],
        ["SUPPLY_GAPS", "Supply gaps"],
        ["NONE", "No blockers"],
      ],
      allowOther: true,
    },
    {
      key: "c_v6_stockist_service_rating",
      text: "How does the chemist rate our stockist's service?",
      type: "RADIO",
      options: [
        ["EXCELLENT", "Excellent"],
        ["GOOD", "Good"],
        ["AVERAGE", "Average"],
        ["POOR", "Poor"],
      ],
    },
  ],
  7: [
    {
      key: "c_v7_switch_trigger",
      text: "What would make the chemist stock or push our brands?",
      type: "RADIO",
      options: [
        ["BETTER_MARGIN", "Better margin"],
        ["TRADE_SCHEME", "Trade scheme"],
        ["DOCTOR_DEMAND", "Doctor demand"],
        ["ASSURED_SUPPLY", "Assured supply"],
        ["EASIER_RETURNS", "Easier returns"],
        ["BETTER_CREDIT", "Better credit terms"],
      ],
      allowOther: true,
    },
    {
      key: "c_v7_trial_order_willingness",
      text: "Is the chemist willing to place a trial order?",
      type: "RADIO",
      options: [
        ["READY_NOW", "Ready now"],
        ["AFTER_DOCTOR_DEMAND", "After doctor demand"],
        ["WITH_SCHEME_ONLY", "Only with a scheme"],
        ["NOT_INTERESTED", "Not interested"],
      ],
    },
    {
      key: "c_v7_preferred_scheme",
      text: "Preferred scheme type?",
      type: "RADIO",
      options: [
        ["BONUS_UNITS", "Bonus units"],
        ["CASH_DISCOUNT", "Cash discount"],
        ["DISPLAY_INCENTIVE", "Display incentive"],
        ["NO_SCHEME_NEEDED", "No scheme needed"],
      ],
    },
    {
      key: "c_v7_support_requested",
      text: "What support did the chemist ask for?",
      type: "MULTI_SELECT",
      options: [
        ["DISPLAY_MATERIAL", "Display material"],
        ["PATIENT_LEAFLETS", "Patient leaflets"],
        ["STOCK_ASSURANCE", "Stock assurance"],
        ["PRODUCT_TRAINING", "Product training"],
        ["NONE", "None"],
      ],
      allowOther: true,
    },
    { key: "c_v7_switch_timeline", text: "When could the chemist start stocking?", type: "RADIO", options: SWITCH_TIMELINE },
  ],
  8: [
    {
      key: "c_v8_whatsapp_updates_interest",
      text: "Is the chemist interested in WhatsApp updates? (Record formal consent on the Consent screen.)",
      type: "RADIO",
      options: WHATSAPP_INTEREST,
    },
    { key: "c_v8_preferred_update_channel", text: "Chemist's preferred channel for updates?", type: "RADIO", options: UPDATE_CHANNELS },
    {
      key: "c_v8_preferred_content",
      text: "What content does the chemist want to receive?",
      type: "MULTI_SELECT",
      options: [
        ["NEW_LAUNCHES", "New launches"],
        ["SCHEMES_OFFERS", "Schemes / offers"],
        ["STOCK_ALERTS", "Stock alerts"],
        ["PRODUCT_INFO", "Product information"],
      ],
    },
    { key: "c_v8_update_frequency", text: "How often does the chemist want updates?", type: "RADIO", options: UPDATE_FREQUENCY },
    {
      key: "c_v8_reorder_reminders",
      text: "Would the chemist like reorder reminders?",
      type: "RADIO",
      options: [
        ["YES", "Yes"],
        ["NO", "No"],
      ],
    },
  ],
  9: [
    {
      key: "c_v9_partnership_motivation",
      text: "What ultimately motivates the chemist to partner with us?",
      type: "RADIO",
      options: [
        ["PROFIT_MARGIN", "Profit margin"],
        ["CUSTOMER_TRUST", "Customer trust"],
        ["RELIABLE_SUPPLY", "Reliable supply"],
        ["COMPANY_RELATIONSHIP", "Company relationship"],
        ["DOCTOR_DEMAND", "Doctor demand"],
      ],
    },
    { key: "c_v9_relationship_stage", text: "Current relationship stage with the chemist?", type: "RADIO", options: RELATIONSHIP_STAGES },
    {
      key: "c_v9_stocking_status",
      text: "Chemist's current stocking status for our brands?",
      type: "RADIO",
      options: [
        ["NOT_STOCKING", "Not stocking"],
        ["TRIAL_STOCK", "Trial stock"],
        ["OCCASIONAL", "Occasional"],
        ["REGULAR", "Regular"],
      ],
    },
    {
      key: "c_v9_monthly_potential",
      text: "Monthly purchase potential for our brands?",
      type: "DROPDOWN",
      options: [
        ["UNDER_5K", "Under ₹5,000"],
        ["5K_TO_20K", "₹5,000 – ₹20,000"],
        ["20K_TO_50K", "₹20,000 – ₹50,000"],
        ["OVER_50K", "Over ₹50,000"],
      ],
    },
    {
      key: "c_v9_influence_on_doctors",
      text: "Does the chemist influence nearby doctors' brand choices?",
      type: "RADIO",
      options: [
        ["HIGH", "Strongly"],
        ["SOME", "Somewhat"],
        ["NONE", "Not at all"],
      ],
    },
  ],
};

function questionRows(targetType: TargetType, visits: Record<number, readonly QuestionSpec[]>) {
  return Object.entries(visits).flatMap(([visit, specs]) =>
    specs.map((spec, index) => ({
      targetType,
      layer: 1,
      visitNumber: Number(visit),
      questionKey: spec.key,
      questionText: spec.text,
      questionType: spec.type,
      options: spec.options.map(([value, label]) => ({ value, label })),
      allowOther: spec.allowOther ?? false,
      isRequired: true,
      sortOrder: index + 1,
    })),
  );
}

/* -------------------------------------------------------------------------- */
/* Runner                                                                      */
/* -------------------------------------------------------------------------- */

async function main(): Promise<void> {
  const url = process.env.MIGRATION_DATABASE_URL;
  if (!url) throw new Error("MIGRATION_DATABASE_URL is not set.");

  const client = new pg.Client({ ...pgConnectionParams(url, "5432"), connectionTimeoutMillis: 10_000 });
  await client.connect();
  try {
    const db = drizzle(client);
    const inserted = await db.transaction(async (tx) => {
      const stateRows = await tx
        .insert(states)
        .values(STATES.map(({ code, name }) => ({ code, name })))
        .onConflictDoNothing()
        .returning({ id: states.id });

      const stateIds = new Map(
        (
          await tx
            .select({ id: states.id, code: states.code })
            .from(states)
            .where(inArray(states.code, STATES.map((s) => s.code)))
        ).map((s) => [s.code, s.id]),
      );
      const cityRows = await tx
        .insert(cities)
        .values(
          CITIES.map(({ code, name, state }) => {
            const stateId = stateIds.get(state);
            if (!stateId) throw new Error(`State ${state} missing after insert.`);
            return { code, name, stateId };
          }),
        )
        .onConflictDoNothing()
        .returning({ id: cities.id });

      const settingRows = await tx
        .insert(systemSettings)
        .values(SYSTEM_SETTINGS.map(({ key, value, description }) => ({ key, value, description })))
        .onConflictDoNothing()
        .returning({ key: systemSettings.key });

      const questionInsertRows = await tx
        .insert(questionBank)
        .values([...questionRows("DOCTOR", DOCTOR_VISITS), ...questionRows("CHEMIST", CHEMIST_VISITS)])
        .onConflictDoNothing()
        .returning({ id: questionBank.id });

      return {
        states: stateRows.length,
        cities: cityRows.length,
        system_settings: settingRows.length,
        question_bank: questionInsertRows.length,
      };
    });

    const totals = {
      states: (await db.select({ n: count() }).from(states))[0]?.n ?? 0,
      cities: (await db.select({ n: count() }).from(cities))[0]?.n ?? 0,
      system_settings: (await db.select({ n: count() }).from(systemSettings))[0]?.n ?? 0,
      question_bank: (await db.select({ n: count() }).from(questionBank))[0]?.n ?? 0,
    };
    for (const table of Object.keys(totals) as (keyof typeof totals)[]) {
      logger.info({ table, inserted: inserted[table], total: totals[table] }, "seed");
    }
  } finally {
    await client.end();
  }
}

main().catch((err: unknown) => {
  logger.error({ err }, "seed failed");
  process.exitCode = 1;
});
