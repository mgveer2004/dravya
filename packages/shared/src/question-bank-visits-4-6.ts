import { defineQuestion as q, option as o, type Question } from "./question-bank-types.ts";

/** Visits 4 to 6: how the doctor decides, what is blocking a switch, and how the trial went. */

export const VISIT_4_QUESTIONS: readonly Question[] = [
  q("V4_Q1", "BEHAVIOUR", "What matters most to this doctor when choosing a medicine?", [
    o("CLINICAL_PROOF", "Clinical proof", "Study results and medical evidence"),
    o("PATIENT_AFFORDABILITY", "Patient affordability", "Whether patients can pay for it comfortably"),
    o("BRAND_TRUST", "Brand trust", "A company name the doctor already trusts"),
    o("PERSONAL_TRUST_MR", "Trust in the Medical Representative", "Faith in the person who visits and explains the product"),
    o("PEER_INFLUENCE", "Peer influence", "What other doctors recommend"),
  ]),
  q("V4_Q2", "BEHAVIOUR", "How does this doctor prefer to test a new product?", [
    o("TRY_SAMPLES_FIRST", "Try samples first", "Wants to use it on a few patients before deciding"),
    o("READ_CLINICAL_DATA", "Read clinical data", "Wants to study published results first"),
    o("HEAR_PEER_EXPERIENCES", "Hear from other doctors", "Wants to know what colleagues have seen"),
    o("QUICK_VERBAL_SUMMARY", "Quick spoken summary", "A short talk from you is enough"),
  ]),
  q("V4_Q3", "BEHAVIOUR", "How much time does the doctor usually give for a product talk?", [
    o("UNDER_30_SEC", "Under 30 seconds", "Only a very quick hello and one line"),
    o("ONE_TO_THREE_MIN", "One to three minutes", "A short but real conversation"),
    o("FIVE_PLUS_MIN", "Five minutes or more", "A relaxed conversation with time for questions"),
    o("ALMOST_NO_TIME", "Almost no time", "Waves you off before you can finish speaking"),
  ]),
  q("V4_Q4", "BEHAVIOUR", "What kind of questions does the doctor usually ask?", [
    o("DEEP_CLINICAL", "Deep clinical questions", "How it works, doses, safety, and evidence"),
    o("PRACTICAL_PATIENT", "Practical patient questions", "Taste, dose schedule, and how patients will take it"),
    o("COMMERCIAL_PRICE", "Price and business questions", "Cost, Maximum Retail Price, margins, and offers"),
    o("DOES_NOT_ASK", "Does not ask questions", "Listens or ignores without asking anything"),
  ]),
  q("V4_Q5", "BEHAVIOUR", "How does the doctor usually react when you share a new product?", [
    o("GENUINELY_INTERESTED", "Genuinely interested", "Asks follow-up questions and wants to know more"),
    o("POLITELY_NODS", "Politely nods", "Listens and agrees but shows no real interest"),
    o("PUSHES_BACK_CHALLENGES", "Pushes back and challenges", "Questions your claims or argues with them"),
    o("CUTS_SHORT_IGNORES", "Cuts you short or ignores", "Ends the talk early or pays no attention"),
  ]),
];

export const VISIT_5_QUESTIONS: readonly Question[] = [
  q("V5_Q1", "BEHAVIOUR", "How price-sensitive are this doctor's patients?", [
    o("VERY_HIGH", "Very high", "Patients often cannot afford costlier medicines"),
    o("MODERATE", "Moderate", "Price matters but patients can pay for a good reason"),
    o("LOW", "Low", "Patients rarely complain about price"),
  ]),
  q("V5_Q2", "OBSERVABLE", "Is their current main brand facing supply or price problems lately?", [
    o("FREQUENT_STOCK_OUTS", "Frequent stock shortages", "The brand is often unavailable at chemist shops"),
    o("OCCASIONAL_SHORTAGE", "Occasional shortage", "The brand is sometimes hard to find"),
    o("RECENT_PRICE_HIKE", "Recent price increase", "The brand became more expensive lately"),
    o("NO_ISSUES", "No problems", "The brand is available and its price is stable"),
  ]),
  q("V5_Q3", "BEHAVIOUR", "Does the doctor have any complaint about their current brand?", [
    o("WEAK_SLOW_RESULTS", "Weak or slow results", "Patients take too long to improve"),
    o("COMPLIANCE_ISSUES", "Patients do not follow it properly", "Patients skip doses or stop early because of taste, size, or schedule"),
    o("SIDE_EFFECTS", "Side effects", "Patients report unwanted effects"),
    o("TOO_EXPENSIVE", "Too expensive", "Patients find it costly"),
    o("NO_COMPLAINT", "No complaint", "The doctor is happy with it"),
  ]),
  q("V5_Q4", "BEHAVIOUR", "What is the main reason the doctor has not switched to Dravya yet?", [
    o("PURE_HABIT", "Pure habit", "Simply used to writing the current brand"),
    o("NEEDS_MORE_PROOF", "Needs more proof", "Wants stronger evidence before changing"),
    o("AVAILABILITY_DOUBT", "Doubts availability", "Worried Dravya will not be in stock at chemist shops"),
    o("PRICE_CONCERN", "Price concern", "Worried the price is too high for patients"),
    o("NO_CLEAR_DIFFERENCE", "Sees no clear difference", "Does not see how Dravya is better than the current brand"),
  ]),
  q("V5_Q5", "JUDGEMENT", "How has the doctor responded to your Dravya talks so far?", [
    o("VERY_INTERESTED", "Very interested", "Shows real interest and asks to know more"),
    o("NEUTRAL_POLITE", "Neutral and polite", "Listens politely without a strong reaction"),
    o("HESITANT_DELAYING", "Hesitant and delaying", "Keeps postponing a decision"),
    o("RESISTANT_ANNOYED", "Resistant or annoyed", "Pushes back or seems irritated"),
  ]),
];

export const VISIT_6_QUESTIONS: readonly Question[] = [
  q("V6_Q1", "BEHAVIOUR", "What was the doctor's feedback on Dravya samples or initial trial?", [
    o("POSITIVE", "Positive", "The doctor was happy with how it worked"),
    o("NEUTRAL_AVERAGE", "Neutral or average", "The doctor saw nothing special either way"),
    o("NEGATIVE", "Negative", "The doctor was unhappy with how it worked"),
    o("NOT_USED_YET", "Not used yet", "The doctor has not tried the samples yet"),
    o("NO_SAMPLES_GIVEN", "No samples given", "You have not left any samples with this doctor"),
  ]),
  q("V6_Q2", "BEHAVIOUR", "If feedback was average or negative, what was the exact problem?", [
    o("SLOW_WEAK_RESULTS", "Slow or weak results", "Patients did not improve as expected"),
    o("TASTE_SIZE_DOSING", "Taste, size, or dosing", "Patients disliked the taste, size, or dose schedule"),
    o("SIDE_EFFECT_REPORTED", "Side effect reported", "A patient reported an unwanted effect"),
    o("PRICE_AVAILABILITY", "Price or availability", "Too costly or hard to find at chemist shops"),
    o("NO_ISSUE", "No problem", "Feedback was positive or there was no specific problem"),
  ]),
  q("V6_Q3", "OBSERVABLE", "When does this doctor see the highest patient load in your category?", [
    o("MONSOON", "Monsoon season", "Busiest during the rainy months"),
    o("WINTER", "Winter", "Busiest during the cold months"),
    o("SUMMER", "Summer", "Busiest during the hot months"),
    o("STEADY_YEAR_ROUND", "Steady all year", "No clear busy season"),
    o("MULTIPLE_PEAKS", "More than one busy season", "Two or more busy periods in a year"),
  ]),
  q("V6_Q4", "OBSERVABLE", "Is Dravya currently available at their nearby or linked chemist?", [
    o("PROPERLY_STOCKED", "Properly stocked", "The chemist keeps enough Dravya stock"),
    o("PARTIALLY_STOCKED", "Partly stocked", "Some Dravya products are in stock and some are missing"),
    o("NOT_STOCKED_YET", "Not stocked yet", "The chemist does not keep Dravya yet"),
  ]),
  q("V6_Q5", "BEHAVIOUR", "Is the doctor open to another trial or a different Dravya product?", [
    o("READY_TO_TRY", "Ready to try", "Willing to try again or try another product"),
    o("NEEDS_STRONGER_PROOF", "Needs stronger proof", "Wants more evidence first"),
    o("ALREADY_PRESCRIBING", "Already prescribing", "Already writes a Dravya product"),
    o("NOT_INTERESTED", "Not interested", "Does not want to try Dravya again"),
  ]),
];
