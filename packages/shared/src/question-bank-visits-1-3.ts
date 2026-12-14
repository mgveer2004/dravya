import { defineQuestion as q, option as o, type Question } from "./question-bank-types.ts";

/** Visits 1 to 3: who the doctor is, what the practice looks like, and what the doctor prescribes now. */

export const VISIT_1_QUESTIONS: readonly Question[] = [
  q("V1_Q1", "BEHAVIOUR", "How does the doctor speak to you and patients?", [
    o("CLINICAL_FORMAL", "Clinical and formal", "Speaks briefly and professionally and sticks to medical topics"),
    o("RUSHED_TRANSACTIONAL", "Rushed and transactional", "Wants to finish quickly and only talks about the business at hand"),
    o("WARM_CONVERSATIONAL", "Warm and conversational", "Chats comfortably, asks about you, and seems relaxed"),
  ]),
  q("V1_Q2", "OBSERVABLE", "What is most visible on the doctor's desk and cabin?", [
    o("COMPETITOR_ITEMS", "Competitor items", "Gifts, pens, calendars, or sample packs from rival companies"),
    o("ACADEMIC_MATERIAL", "Academic material", "Medical journals, textbooks, or clinical guidelines on display"),
    o("CLEAN_MINIMALIST", "Clean and minimal", "Very few items and a mostly empty desk"),
  ]),
  q("V1_Q3", "OBSERVABLE", "How easy is it to meet the doctor?", [
    o("EASY_ACCESS", "Easy to meet", "You are seen right away or after a short wait"),
    o("MANAGED_ACCESSIBLE", "Managed but accessible", "Staff or a token system controls entry, but you can still get in"),
    o("HIGH_FRICTION", "Hard to meet", "Long waits, repeated refusals, or staff who block the meeting"),
  ]),
  q("V1_Q4", "BEHAVIOUR", "How does the doctor treat patients?", [
    o("EMPATHETIC_COMFORTING", "Empathetic and comforting", "Listens patiently and reassures patients"),
    o("FAST_CLINICAL", "Fast and clinical", "Examines and prescribes quickly with little conversation"),
    o("AUTHORITATIVE_STRICT", "Authoritative and strict", "Gives firm instructions and expects patients to follow them"),
  ]),
  q("V1_Q5", "BEHAVIOUR", "How did the doctor react on your first visit?", [
    o("ACTIVELY_ENGAGED", "Actively engaged", "Listened closely and asked questions"),
    o("PASSIVE_POLITE", "Passive but polite", "Listened quietly without much interest or questions"),
    o("RUSHED_RESTLESS", "Rushed and restless", "Kept looking at the clock or at patients and wanted you to finish"),
    o("COMPLETELY_DISMISSIVE", "Completely dismissive", "Refused to listen or sent you away"),
  ]),
];

export const VISIT_2_QUESTIONS: readonly Question[] = [
  q("V2_Q1", "OBSERVABLE", "Roughly how many patients does the doctor see in a day?", [
    o("LOW_UNDER_20", "Low: fewer than 20 patients a day", "A quiet clinic with only a few patients"),
    o("MODERATE_20_50", "Moderate: 20 to 50 patients a day", "A steady clinic with a regular flow of patients"),
    o("HIGH_50_100", "High: 50 to 100 patients a day", "A busy clinic with a full waiting area"),
    o("VERY_HIGH_100_PLUS", "Very high: more than 100 patients a day", "A very crowded clinic with patients waiting all day"),
  ]),
  q("V2_Q2", "OBSERVABLE", "Who are most of this doctor's patients?", [
    o("PAEDIATRIC", "Children", "Mostly babies, children, and teenagers"),
    o("GERIATRIC", "Older adults", "Mostly patients above 60 years of age"),
    o("WOMEN_MATERNAL", "Women and mothers", "Mostly women's health and pregnancy care"),
    o("WORKING_PROFESSIONALS", "Working adults", "Mostly office workers and busy professionals"),
    o("GENERAL_MIXED", "General mix", "No single group; all ages and types of patients"),
  ]),
  q("V2_Q3", "OBSERVABLE", "What type of cases does the doctor see most?", [
    o("MOSTLY_ACUTE", "Mostly short-term illness", "Fevers, infections, and sudden health problems"),
    o("MOSTLY_CHRONIC", "Mostly long-term conditions", "Patients who return regularly for ongoing treatment"),
    o("EQUAL_MIX", "Equal mix", "About the same number of short-term and long-term cases"),
    o("PREVENTIVE_ROUTINE", "Mostly check-ups and prevention", "Routine check-ups, vaccines, and wellness advice"),
  ]),
  q("V2_Q4", "OBSERVABLE", "Where do patients buy medicines from?", [
    o("ATTACHED_SINGLE_CHEMIST", "One attached chemist", "Patients are sent to one particular chemist shop"),
    o("MULTIPLE_LOCAL_CHEMISTS", "Several local chemists", "Patients buy from different chemist shops nearby"),
    o("HOSPITAL_PHARMACY", "Hospital or clinic pharmacy", "Patients buy inside the same building"),
    o("ONLINE_PHARMACIES", "Online pharmacies", "Patients order through websites or mobile applications"),
  ]),
  q("V2_Q5", "BEHAVIOUR", "How open is the doctor to trying new companies?", [
    o("VERY_LOYAL", "Very loyal", "Stays with the same few companies and rarely tries new ones"),
    o("SELECTIVE", "Selective", "Tries a new company only when given strong reasons"),
    o("FLEXIBLE", "Flexible", "Happy to try a new company when the product looks good"),
    o("VERY_OPEN", "Very open", "Actively looks for new companies and products"),
  ]),
];

export const VISIT_3_QUESTIONS: readonly Question[] = [
  q(
    "V3_Q1",
    "OBSERVABLE",
    "Which competitor brand does the doctor write most in your category?",
    [
      o("NO_SINGLE_MAIN_BRAND", "No single main brand", "Writes many different brands with no clear favourite"),
      o("OTHER", "Other brand", "Type the brand name if it is not in the list", { allowsOtherText: true }),
    ],
    { usesDynamicCompetitorPresets: true },
  ),
  q("V3_Q2", "OBSERVABLE", "Does the doctor prefer big-brand or low-cost medicines?", [
    o("STRICTLY_BIG_BRANDS", "Strictly big brands", "Only well-known, higher-priced company brands"),
    o("MIX_BRANDED_AFFORDABLE", "Mix of brands and affordable options", "Writes both branded and lower-cost medicines"),
    o("MOSTLY_GENERICS", "Mostly low-cost generic medicines", "Writes plain-name or low-cost labels most of the time"),
    o("SALT_NAME_ONLY", "Writes only the salt name", "Writes the chemical name and lets the chemist choose the brand"),
  ]),
  q("V3_Q3", "BEHAVIOUR", "How tightly does the doctor stick to their current main brand?", [
    o("LOCKED_IN", "Locked in", "Almost always writes the same brand"),
    o("ROTATES_2_3_BRANDS", "Rotates two to three brands", "Keeps a small group of brands and switches between them"),
    o("SWITCHES_EASILY", "Switches easily", "Changes brand often with little hesitation"),
  ]),
  q(
    "V3_Q4",
    "OBSERVABLE",
    "How many rival pharma representatives visit this clinic?",
    [
      o("VERY_CROWDED", "Very crowded", "Many representatives wait at the clinic every day"),
      o("MODERATE_ACTIVITY", "Moderate activity", "A few representatives visit every week"),
      o("LOW_RARELY_SEEN", "Low, rarely seen", "Hardly any representatives are seen at the clinic"),
    ],
    { optionalOtherTextPrompt: "Name the most active rival company (optional)" },
  ),
  q("V3_Q5", "OBSERVABLE", "Is the doctor currently prescribing any Dravya product?", [
    o("YES_REGULARLY", "Yes, regularly", "Writes a Dravya product often"),
    o("YES_OCCASIONALLY", "Yes, occasionally", "Writes a Dravya product now and then"),
    o("NEVER_PRESCRIBED", "Never prescribed", "Has never written a Dravya product"),
    o("USED_TO_STOPPED", "Used to, but stopped", "Wrote Dravya before but no longer does; add the reason if you know it", {
      allowsOtherText: true,
    }),
  ]),
];
