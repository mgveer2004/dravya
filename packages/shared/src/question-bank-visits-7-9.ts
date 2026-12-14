import { defineQuestion as q, option as o, type Question } from "./question-bank-types.ts";

/** Visits 7 to 9: what will make the doctor switch, how we stay connected, and the final handover. */

export const VISIT_7_QUESTIONS: readonly Question[] = [
  q("V7_Q1", "BEHAVIOUR", "Which type of patient is the doctor most open to trying Dravya on first?", [
    o("BRAND_NEW_PATIENTS", "Brand-new patients", "Patients starting treatment for the first time"),
    o("NON_RESPONDING_PATIENTS", "Patients not responding to the current brand", "Patients who are not getting better"),
    o("MILD_ROUTINE_CASES", "Mild routine cases", "Simple cases where the risk is low"),
    o("BUDGET_CONSCIOUS_PATIENTS", "Budget-conscious patients", "Patients who care most about cost"),
    o("NOT_OPEN_YET", "Not open yet", "The doctor does not want to try Dravya on any patient yet"),
  ]),
  q("V7_Q2", "BEHAVIOUR", "What is the main thing the doctor likes most about their current brand?", [
    o("PROVEN_RESULTS", "Proven results", "It has worked well for patients"),
    o("PATIENT_FAMILIARITY", "Patient familiarity", "Patients already know and ask for it"),
    o("TASTE_EASY_DOSING", "Taste and easy dosing", "Patients find it pleasant and simple to take"),
    o("ALWAYS_AVAILABLE", "Always available", "It is easy to find at chemist shops"),
    o("BOND_WITH_COMPETITOR_MR", "Bond with the competitor's representative", "The doctor likes the person who visits from that company"),
  ]),
  q("V7_Q3", "BEHAVIOUR", "How does the doctor react when you compare Dravya to their current brand?", [
    o("LIKES_DIRECT_COMPARISONS", "Likes direct comparisons", "Welcomes a side-by-side comparison"),
    o("DISLIKES_COMPETITOR_TALK", "Dislikes talk about competitors", "Does not want you to speak about other brands"),
    o("WANTS_UNIQUE_UPGRADES", "Wants unique benefits", "Wants to hear what is new or better, not a comparison"),
    o("NO_STRONG_PREFERENCE", "No strong preference", "Does not mind either way"),
  ]),
  q("V7_Q4", "BEHAVIOUR", "How does the doctor react when asked for a small trial commitment?", [
    o("AGREES_READILY", "Agrees readily", "Says yes to a small trial without much discussion"),
    o("HESITANT_NO_FIRM_YES", "Hesitant, no firm yes", "Does not refuse but does not commit either"),
    o("REFUSES_DIRECT_ASKS", "Refuses direct requests", "Says no when asked to commit"),
    o("ALREADY_PRESCRIBING", "Already prescribing", "Already writes a Dravya product"),
  ]),
  q("V7_Q5", "JUDGEMENT", "How likely is this doctor to write Dravya in the next 30 days?", [
    o("HIGH", "High", "Very likely to start writing Dravya within 30 days"),
    o("MEDIUM", "Medium", "Might start writing Dravya within 30 days"),
    o("LOW", "Low", "Unlikely to start within 30 days"),
    o("VERY_LOW", "Very low", "Almost certainly will not start within 30 days"),
  ]),
];

export const VISIT_8_QUESTIONS: readonly Question[] = [
  q("V8_Q1", "BEHAVIOUR", "How can we send updates between visits?", [
    o("WHATSAPP", "WhatsApp", "The doctor is happy to receive messages on WhatsApp", { capturesWhatsapp: true }),
    o("PHONE_OR_SMS", "Phone call or text message", "The doctor prefers calls or text messages"),
    o("EMAIL_ONLY", "Email only", "The doctor prefers email"),
    o("IN_PERSON_ONLY", "In person only", "The doctor wants updates only during visits"),
  ]),
  q("V8_Q2", "BEHAVIOUR", "What extra material does this doctor actually like?", [
    o("CLINICAL_UPDATES", "Clinical updates", "New studies and medical news"),
    o("PATIENT_EDUCATION", "Patient education material", "Leaflets and guides for patients"),
    o("CME_INVITES", "Invitations to Continuing Medical Education events", "Medical talks, workshops, and conferences"),
    o("PRODUCT_STOCK_UPDATES", "Product and stock updates", "News about availability, prices, and new launches"),
    o("NONE", "None", "The doctor does not want any extra material"),
  ]),
  q("V8_Q3", "OBSERVABLE", "Besides their main specialty, what other cases do they see often?", [
    o("CHRONIC_CARE", "Long-term condition care", "For example blood sugar, blood pressure, or joint problems"),
    o("RESPIRATORY_ALLERGY", "Breathing problems and allergy", "Coughs, asthma, and seasonal allergies"),
    o("WOMENS_MATERNAL", "Women's and maternal health", "Pregnancy care and women's health problems"),
    o("PAEDIATRIC_IMMUNITY", "Children's health and immunity", "Child health, growth, and immunity care"),
    o("GENERAL_WELLNESS", "General wellness", "Vitamins, energy, and everyday health"),
    o("NO_EXTRA_FOCUS", "No extra focus", "Mostly sticks to the main specialty"),
  ]),
  q("V8_Q4", "JUDGEMENT", "Compared to Visit 1, how does the doctor treat you now?", [
    o("CLEARLY_WARMING_UP", "Clearly warming up", "Friendlier and more open than at Visit 1"),
    o("STEADY_SAME", "Steady and the same", "About the same as at Visit 1"),
    o("COOLING_DOWN", "Cooling down", "Less friendly than at Visit 1"),
    o("STILL_COLD_GUARDED", "Still cold and guarded", "Still distant, as at Visit 1"),
  ]),
  q("V8_Q5", "JUDGEMENT", "How does the doctor talk to you now?", [
    o("STRONG_RECOGNIZES_NAME", "Strong bond; knows you by name", "Greets you by name and talks comfortably"),
    o("GOOD_PROFESSIONAL", "Good and professional", "Polite and respectful, with a good working relationship"),
    o("FORMAL_DISTANT", "Formal and distant", "Correct but cold, with no personal warmth"),
    o("TENSE_DIFFICULT", "Tense or difficult", "Conversations feel uncomfortable or hard"),
  ]),
];

export const VISIT_9_QUESTIONS: readonly Question[] = [
  q("V9_Q1", "JUDGEMENT", "Your call: what priority tier is this doctor?", [
    o("TIER_A", "Tier A", "Highest priority doctor; visit most often"),
    o("TIER_B", "Tier B", "Medium priority doctor; visit regularly"),
    o("TIER_C", "Tier C", "Lower priority doctor; visit less often"),
  ]),
  q("V9_Q2", "BEHAVIOUR", "After 8 visits, what moves this doctor most?", [
    o("CLINICAL_PROOF", "Clinical proof", "Study results and medical evidence"),
    o("PATIENT_AFFORDABILITY", "Patient affordability", "Whether patients can pay for it comfortably"),
    o("TRUST_RELATIONSHIP", "Trust and relationship", "Personal trust built over many visits"),
    o("PATIENT_COMFORT_STOCK", "Patient comfort and stock", "Easy to take and always available"),
    o("PEER_INFLUENCE", "Peer influence", "What other doctors recommend"),
  ]),
  q("V9_Q3", "BEHAVIOUR", "Has this doctor started writing Dravya?", [
    o("REGULAR_PRESCRIBER", "Regular prescriber", "Writes Dravya often"),
    o("OCCASIONAL_PRESCRIBER", "Occasional prescriber", "Writes Dravya now and then"),
    o("PROSPECT_NOT_PRESCRIBING", "Prospect, not prescribing yet", "Interested but has not started writing Dravya"),
    o("STOPPED_OR_REFUSED", "Stopped or refused", "Stopped writing Dravya or refuses to"),
  ]),
  q("V9_Q4", "BEHAVIOUR", "How often should we visit this doctor next?", [
    o("WEEKLY", "Every week", "One visit each week"),
    o("EVERY_2_WEEKS", "Every two weeks", "One visit every second week"),
    o("MONTHLY", "Every month", "One visit each month"),
    o("EVERY_3_MONTHS", "Every three months", "One visit every quarter"),
  ]),
  q("V9_Q5", "BEHAVIOUR", "What should our main focus be from Visit 10 onward?", [
    o("WIN_FIRST_TRIAL", "Win the first trial", "Get the doctor to try Dravya for the first time"),
    o("OCCASIONAL_TO_REGULAR", "Move from occasional to regular", "Turn occasional writing into regular writing"),
    o("CROSS_SELL_SECOND_PRODUCT", "Introduce a second product", "Add another Dravya product for this doctor"),
    o("REBUILD_TRUST_WIN_BACK", "Rebuild trust and win back", "Repair the relationship and bring the doctor back"),
    o("LIGHT_MAINTENANCE", "Light maintenance", "Stay in touch without pushing for more"),
  ]),
];
