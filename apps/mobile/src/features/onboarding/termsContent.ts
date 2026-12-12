/**
 * Dravya Terms and Conditions of Use (v1.0): the copy shown in the Terms & Location Consent modal and its full reader.
 * Pure data, no UI imports. Bump `TERMS_VERSION` (and the persisted notice version in `session/dpdp-notice.ts`) when
 * the legal text changes so every user is asked to re-accept.
 */

export const TERMS_VERSION = "1.0";
export const TERMS_TITLE = "Dravya – Terms and Conditions of Use";
export const TERMS_VERSION_LABEL = `Version ${TERMS_VERSION}`;
export const TERMS_INTRO =
  'Please read these Terms and Conditions ("Terms") carefully. By tapping "I Agree" or by logging in and using Dravya, you confirm that you have read, understood and accepted these Terms, including your consent to location tracking in Section 5.';

export const ACKNOWLEDGMENT_LEAD = 'By tapping "I Agree", I confirm that:';

/** The four acknowledgment bullets shown in the compact consent view. */
export const ACKNOWLEDGMENT_BULLETS: readonly string[] = [
  "I have read and accept the Dravya Terms and Conditions;",
  "I consent to Dravya collecting and using my Device's location, including in the background, during my working routes, for the purposes in Section 5;",
  "I understand that the Company is not responsible for any problem affecting my Device, as set out in Section 9; and",
  "I will use Dravya honestly and keep all Company and customer information confidential.",
];

export const CONSENT_CHECKBOX_LABEL = "I have read and agree to the Terms and Conditions and consent to location tracking.";

export type TermsClause = {
  /** Sub-clause number such as "4.1"; omitted for plain paragraphs and list items. */
  ref?: string;
  /** Optional bold run-in heading, e.g. "Weekly route plan." */
  heading?: string;
  text: string;
};

export type TermsSection = {
  number: number;
  title: string;
  clauses: readonly TermsClause[];
};

export const FULL_TERMS_SECTIONS: readonly TermsSection[] = [
  {
    number: 1,
    title: "Definitions",
    clauses: [
      { text: '"Company", "we" or "us" means the company that employs or engages you and provides Dravya to you.' },
      { text: '"Dravya" or "the App" means the Dravya field force mobile application and related services.' },
      {
        text: '"User" or "you" means the person using Dravya, including a Medical Representative (MR), Area Sales Manager (ASM), Regional Business Manager (RBM), Senior Manager or the CEO.',
      },
      { text: '"Device" means the mobile phone or tablet on which you install and use Dravya.' },
      {
        text: '"Field Data" means everything created or captured in Dravya, including visits, questionnaire answers, notes, location data, route plans, orders and sales entries, and information about doctors, chemists, hospitals and territories.',
      },
    ],
  },
  {
    number: 2,
    title: "Acceptance and Eligibility",
    clauses: [
      { text: "These Terms form a binding agreement between you and the Company. You must accept them before you can use Dravya." },
      { text: "You must be at least 18 years old and employed or engaged by the Company to use Dravya." },
      {
        text: "Your acceptance, including the date, time, App version and Terms version, is recorded as proof of your consent.",
      },
      {
        text: "If you do not agree to these Terms, do not use Dravya and contact your reporting manager.",
      },
      { text: "These Terms govern your use of Dravya alongside your employment or engagement agreement with the Company." },
    ],
  },
  {
    number: 3,
    title: "Your Account",
    clauses: [
      { text: "Your Dravya account is personal to you. Do not share your credentials, one-time passwords (OTPs) or tokens with anyone." },
      { text: "You are responsible for all activity carried out through your account." },
      { text: "Keep your Device secured with a screen lock." },
      { text: "Report a lost, stolen or compromised Device to the Company immediately." },
      {
        text: "Your access is scoped by your role and territory. If no territory is assigned to you, your directory will appear empty until your ASM assigns one.",
      },
    ],
  },
  {
    number: 4,
    title: "How Dravya Works: Rules You Agree to Follow",
    clauses: [
      {
        ref: "4.1",
        heading: "Route plans.",
        text: "Your ASM publishes your weekly route plan. Future days are read-only. As an MR, you cannot delete, replace or reorder the stops your ASM has set. You may only append approved doctors or chemists from your assigned Area, and these are recorded as an Unapproved Deviation. A deviation does not count toward your KPIs until your ASM approves it, and it is automatically invalidated if it is not approved or rejected by the cutoff. Your ASM may add urgent mid-day stops without removing stops you have already arrived at or submitted. On a Joint Visit Day your ASM verifies the joint visit. Leave and Off-Duty days, including Sundays by default, block you from starting a route.",
      },
      {
        ref: "4.2",
        heading: "Visits.",
        text: "Geofence arrival and doorstep dwell checks unlock visit forms, so you must be physically present at the doctor's clinic or chemist's shop. Doctor visits, linked-chemist visits and independent-chemist visits use separate forms. During a joint visit your ASM's GPS check and a permanent coaching note are recorded.",
      },
      {
        ref: "4.3",
        heading: "Questionnaires.",
        text: "You must answer progressive questionnaires honestly. Only a completed, successful, met visit advances the questionnaire stage. Diverted, auto-closed and not-met visits do not advance it.",
      },
      {
        ref: "4.4",
        heading: "Offline use and syncing.",
        text: "Dravya stores your work on your Device when you are offline and syncs it when a connection returns. You are responsible for keeping the App open to the internet often enough for your records to sync.",
      },
    ],
  },
  {
    number: 5,
    title: "Location Tracking: Your Consent",
    clauses: [
      {
        ref: "5.1",
        heading: "What we collect.",
        text: "Dravya collects your Device's location when you start a route, arrive at and depart from a stop, in the background from Start Navigation until your route ends together with periodic heartbeats, and when you submit a visit, divert, or take part in a joint visit. Each point includes a timestamp and accuracy. On Android a persistent foreground-service notification is shown while tracking, and iOS shows its location indicator. You must keep the required battery and permission settings enabled.",
      },
      {
        ref: "5.2",
        heading: "Why we collect it.",
        text: "We use location to verify visits, run geofence arrival and dwell timers, support joint visits and the live team trail, prevent false reporting, calculate KPIs, attendance and coverage, and keep the App secure.",
      },
      {
        ref: "5.3",
        heading: "Who can see it.",
        text: "Your location is visible strictly along your reporting chain: your ASM, RBM, Senior Manager, the CEO and authorized administrators. It is never sold. It is shared only with hosting and support providers, or where the law requires.",
      },
      {
        ref: "5.4",
        heading: "When tracking runs.",
        text: "Tracking runs only during an active route, from Start Navigation until you End Route or the route is closed. It does not run on Leave or Off-Duty days or after your route has ended.",
      },
      {
        ref: "5.5",
        heading: "Your consent.",
        text: 'You expressly and voluntarily consent to the collection and use of your Device\'s location, including background location. This is a core requirement of your role and requires the highest permission level ("Allow all the time" on Android or "Always" on iOS, with precise location). Disabling or restricting these permissions may block you from starting routes or recording visits. You may withdraw your consent at any time through Section 13; withdrawal may prevent you from using field features and does not affect processing that was lawful before you withdrew.',
      },
      {
        ref: "5.6",
        heading: "No tampering.",
        text: "Mock locations, GPS spoofing, fake-location VPNs, and using a rooted or jailbroken Device to tamper with location are strictly prohibited.",
      },
    ],
  },
  {
    number: 6,
    title: "Other Data We Collect and How We Use It",
    clauses: [
      {
        text: "Besides location, we collect your account data, Field Data, Device and usage information and security events (such as screenshot or screen-recording attempts), and audit records of actions taken in Dravya.",
      },
      {
        text: "We process this data in line with Indian law, including the Digital Personal Data Protection Act, 2023 and the Information Technology Act, 2000.",
      },
      {
        text: "You may access your data, correct it, request its erasure, and nominate another person to exercise your rights, by contacting us as set out in Section 13.",
      },
      { text: "Your data is protected with encrypted on-device storage, role-based access controls and activity logs." },
    ],
  },
  {
    number: 7,
    title: "Confidential Information and Data Protection Rules",
    clauses: [
      {
        text: "Doctor, chemist, hospital, territory, pricing, sales, strategy, AI pitch and questionnaire data in Dravya is confidential to the Company.",
      },
      {
        text: "You must not copy, export, photograph, screenshot, screen-record or forward this information outside Dravya. Attempts may be logged and reported.",
      },
      {
        text: "You must handle doctors' and chemists' personal data lawfully and record WhatsApp and doctor consents accurately.",
      },
      { text: "These duties continue after your account is closed or your employment or engagement ends." },
    ],
  },
  {
    number: 8,
    title: "Prohibited Conduct",
    clauses: [
      {
        text: "You must not: share your account; create fake or copied visits; spoof your location or tamper with geofencing, syncing or security; harass anyone; access data outside your scope; upload malicious content; or use Dravya for personal purposes or for an external employer.",
      },
      { text: "A breach may result in suspension, invalidation of your records, and disciplinary or legal action." },
    ],
  },
  {
    number: 9,
    title: "Devices, Network and Third-Party Services",
    clauses: [
      {
        text: "You are responsible for your own Device, including its updates, storage, battery, mobile data, security and backups.",
      },
      {
        text: "The Company is not liable for Device loss, damage or malfunction, battery drain, overheating, data usage, or any GPS, network, operating system or third-party service outage.",
      },
      { text: "Never use the App while driving, and follow all traffic laws." },
      { text: "Devices provided by the Company remain the Company's property." },
    ],
  },
  {
    number: 10,
    title: "Availability, Updates and Suspension",
    clauses: [
      { text: 'Dravya is provided "as is" and "as available".' },
      {
        text: "Features and thresholds, such as geofence distances, dwell times and cutoffs, may be updated without prior notice.",
      },
      {
        text: "If your account is suspended or terminated, the App may stop tracking and permanently clear the data on your Device, including entries that have not yet synced.",
      },
    ],
  },
  {
    number: 11,
    title: "Limitation of Liability and Indemnity",
    clauses: [
      {
        text: "To the maximum extent permitted by law, the Company and its affiliates are not liable for any direct, indirect or consequential loss arising from technical, Device, network, GPS or sync issues.",
      },
      { text: "Nothing in these Terms limits any personal-data or employment right you have by law that cannot be excluded." },
      { text: "You indemnify the Company for loss arising from your breach or misuse of Dravya, as permitted by law." },
    ],
  },
  {
    number: 12,
    title: "Intellectual Property",
    clauses: [
      { text: "The Dravya software, design, content, data structures and logos belong to the Company." },
      {
        text: "You receive a limited, non-transferable, revocable license to use Dravya for the Company's business only.",
      },
      { text: "Field Data belongs to the Company." },
    ],
  },
  {
    number: 13,
    title: "Grievances and Contact",
    clauses: [
      {
        text: "For privacy requests, withdrawal of consent or complaints, contact the Grievance Officer / Data Protection Officer through the Company's HR / Compliance Administrator. We will respond within the applicable statutory timelines.",
      },
    ],
  },
  {
    number: 14,
    title: "Changes to These Terms",
    clauses: [{ text: "If we make a material update to these Terms, you will be asked to review it in the App and accept it again." }],
  },
  {
    number: 15,
    title: "General",
    clauses: [
      { text: "These Terms are governed by the laws of India." },
      { text: "The courts at Bengaluru, Karnataka have exclusive jurisdiction." },
      { text: "If any provision is found invalid, the rest of these Terms stays in force (severability)." },
      { text: "A failure to enforce a provision is not a waiver of it." },
      { text: "These Terms are the entire agreement between you and the Company about the use of Dravya." },
      { text: "Your electronic acceptance is valid under the Information Technology Act, 2000." },
    ],
  },
];
