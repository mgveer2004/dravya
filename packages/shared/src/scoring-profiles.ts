/**
 * Step 5A doctor profiling vocabulary: the 7 canonical doctor profiles with their pitch guidance and the Visit 10+
 * playbook, plus the tier / Dravya relationship stage / confidence domains stored in `doctor_profile_snapshots`.
 * Pure constants (no IO) so the mobile app, the web dashboard and the API read the exact same text.
 */

export const DOCTOR_PROFILES = [
  "EVIDENCE_DRIVEN",
  "HIGH_VOLUME_PRAGMATIST",
  "BRAND_LOYAL_TRADITIONALIST",
  "PRICE_VALUE_FOCUSED",
  "PATIENT_OUTCOME_CENTRIC",
  "EARLY_ADOPTER_TRIALIST",
  "RELATIONSHIP_SERVICE_DRIVEN",
] as const;
export type DoctorProfile = (typeof DOCTOR_PROFILES)[number];

export const DOCTOR_TIERS = ["A", "B", "C"] as const;
export type DoctorTier = (typeof DOCTOR_TIERS)[number];

export const DRAVYA_RELATIONSHIP_STAGES = ["UNAWARE", "AWARE", "TRIALING", "ADOPTING", "ADVOCATE", "AT_RISK"] as const;
export type DravyaRelationshipStage = (typeof DRAVYA_RELATIONSHIP_STAGES)[number];

export const PROFILE_CONFIDENCE_LEVELS = ["INSUFFICIENT_DATA", "EMERGING", "ESTABLISHED"] as const;
export type ProfileConfidence = (typeof PROFILE_CONFIDENCE_LEVELS)[number];

/** How the primary profile moved on this recompute (the hysteresis decision). */
export const PROFILE_HYSTERESIS_STATES = ["NONE", "ENTERED", "RETAINED", "SWITCHED", "DROPPED"] as const;
export type ProfileHysteresisState = (typeof PROFILE_HYSTERESIS_STATES)[number];

export interface DoctorProfileGuide {
  title: string;
  /** One paragraph the MR reads before the call. */
  pitchGuidance: string;
  /** Concrete actions for Visit 10 onward. */
  visit10Playbook: readonly string[];
}

export const DOCTOR_PROFILE_GUIDES: Readonly<Record<DoctorProfile, DoctorProfileGuide>> = {
  EVIDENCE_DRIVEN: {
    title: "Evidence-Driven Clinician",
    pitchGuidance:
      "Lead with data, not adjectives. Bring the study, the dose rationale and the safety profile, and let the doctor challenge it. Never overstate a claim.",
    visit10Playbook: [
      "Share one new clinical paper or guideline update per visit",
      "Offer a head-to-head comparison table against the current brand",
      "Invite the doctor to a Continuing Medical Education talk or round table",
      "Follow up on specific patient outcomes from the trial",
    ],
  },
  HIGH_VOLUME_PRAGMATIST: {
    title: "High-Volume Pragmatist",
    pitchGuidance:
      "Time is the scarcest resource. One crisp line on what changes for the patient, one on availability, then leave. Make writing Dravya the easiest option.",
    visit10Playbook: [
      "Keep every call under 60 seconds with a single message",
      "Confirm stock at the linked chemists before every visit",
      "Leave prescription pads and short reminders, not long leave-behinds",
      "Visit at the quietest slot of the clinic day",
    ],
  },
  BRAND_LOYAL_TRADITIONALIST: {
    title: "Brand-Loyal Traditionalist",
    pitchGuidance:
      "Do not attack the current brand. Build trust slowly, ask for one small trial on a narrow patient group, and lean on familiar company credentials and peer usage.",
    visit10Playbook: [
      "Ask for a trial on one patient type only (for example non-responders)",
      "Mention respected local doctors who already write Dravya",
      "Stay consistent: same day, same MR, same message",
      "Track and report the trial patients back personally",
    ],
  },
  PRICE_VALUE_FOCUSED: {
    title: "Price and Value Focused",
    pitchGuidance:
      "Talk about cost per course and value for the patient. Show the price comparison openly and connect it to compliance: an affordable course is a completed course.",
    visit10Playbook: [
      "Show cost-per-course against the current brand",
      "Highlight patient-friendly pack sizes and schemes at the chemist",
      "Target budget-conscious patients first",
      "Confirm the chemist price matches what you quoted",
    ],
  },
  PATIENT_OUTCOME_CENTRIC: {
    title: "Patient-Outcome Centric",
    pitchGuidance:
      "Frame everything around the patient: faster relief, easier dosing, better taste, fewer side effects. Patient education material lands better than brand talk.",
    visit10Playbook: [
      "Bring patient education leaflets for the waiting area",
      "Ask about specific patients who struggle with compliance",
      "Share dosing and taste advantages with real examples",
      "Close the loop on trial patients' recovery",
    ],
  },
  EARLY_ADOPTER_TRIALIST: {
    title: "Early Adopter and Trialist",
    pitchGuidance:
      "This doctor likes what is new. Position Dravya as the modern upgrade, offer samples early and make them part of the first wave for every launch.",
    visit10Playbook: [
      "Offer first access to new launches and line extensions",
      "Leave samples for a defined trial and agree a review date",
      "Introduce a second Dravya product once the first is written",
      "Ask for feedback and use it to refine the pitch",
    ],
  },
  RELATIONSHIP_SERVICE_DRIVEN: {
    title: "Relationship and Service Driven",
    pitchGuidance:
      "The relationship is the product. Be reliable, remember details, solve small problems quickly and keep regular contact between visits.",
    visit10Playbook: [
      "Keep a steady visit rhythm and never miss a promised follow-up",
      "Send short WhatsApp updates between visits where allowed",
      "Resolve stock or service issues within the week",
      "Bring the ASM on a Joint Visit to deepen the relationship",
    ],
  },
};
