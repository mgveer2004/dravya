import { SYNC_ERROR_CODES } from "@dravya/shared";
import type { OutboxInspection, OutboxInspectRow } from "../../storage/outbox-inspect";
import { formatIstDateTime, formatIstTime } from "../../utils/ist-date";
import { describeCreateErrorCode } from "../directory/submit-errors";

/**
 * Plain-English view of the offline outbox for the Sync Issues sheet. Field records (visits, route events, diverts,
 * new doctors / chemists…) are listed one by one, rejected first; background GPS pings and app records are only
 * summarized, so hundreds of pings never bury a stuck visit. Raw errors and payloads never reach the screen.
 */

export type SyncIssueTone = "error" | "warning" | "info";

export type SyncIssueItem = {
  id: string;
  /** `Doctor Visit`, `End Route`, `New Chemist`… */
  title: string;
  /** The doctor / chemist name when the phone knows it. */
  subtitle: string | null;
  status: { label: string; tone: SyncIssueTone };
  /** One line under the title. */
  headline: string;
  /** Shown when the row is expanded: the full reason and what to do. */
  detail: string;
  createdText: string;
  attemptsText: string;
  nextRetryText: string | null;
  /** A known machine code to quote to the ASM; never free text. */
  reference: string | null;
  canRetry: boolean;
};

export type SyncSummaryRow = { key: string; icon: "navigate-outline" | "phone-portrait-outline"; text: string; tone: SyncIssueTone };

export type SyncIssuesView = {
  counts: { needsAttention: number; waiting: number; gps: number };
  /** Rejected field records, newest first. */
  attention: SyncIssueItem[];
  /** Field records still waiting to upload, in send order. */
  waiting: SyncIssueItem[];
  /** One compact line per background group (GPS pings, app records). */
  background: SyncSummaryRow[];
  allSynced: boolean;
};

export const ALL_SYNCED_TITLE = "All Synced";
export const ALL_SYNCED_MESSAGE = "Every visit, route event and new entry on this phone has reached the Dravya server.";
export const REJECTED_HEADLINE = "Server rejected this record — tap to inspect";
export const OFFLINE_HEADLINE = "No internet connection — will retry automatically";
export const QUEUED_HEADLINE = "Saved on this phone — waiting to upload";

/** Never itemized: automatic records the MR did not create by hand. */
const BACKGROUND_EVENTS: ReadonlySet<string> = new Set(["DLP_INCIDENT", "YELLOW_ALERT", "LEFT_WITHOUT_SUBMIT"]);

/** Rejections that can succeed on a later send (the route start lands first; a server fault clears). */
const RETRYABLE_FAILURES: ReadonlySet<string> = new Set(["ROUTE_NOT_STARTED", "INTERNAL_ERROR"]);

export const isRetryableFailure = (code: string | null): boolean => code !== null && RETRYABLE_FAILURES.has(code);

const EVENT_LABEL: Record<string, string> = {
  ROUTE_START: "Start Route",
  ROUTE_ENDED: "End Route",
  MR_DIVERTED: "Divert Stop",
  EOD_AUTO_DIVERT: "End-of-Day Auto-Divert",
  AD_HOC_STOP_ADDED: "Ad-hoc Stop Request",
  JOINT_VISIT_ANSWER: "Joint Visit Answer",
  CREATE_DOCTOR: "New Doctor",
  CREATE_CHEMIST: "New Chemist",
};

const FAILURE_REASON: Record<string, string> = {
  VALIDATION_FAILED: "This record didn't pass the server's checks, so it can't be saved.",
  FORBIDDEN: "Your account isn't allowed to save this record any more.",
  NOT_FOUND: "The route, doctor or chemist this record belongs to no longer exists on the server.",
  ROUTE_NOT_STARTED: "The server hasn't received your Start Route for this day yet.",
  ROUTE_NOT_TODAY: "This record belongs to a route from a different day.",
  ROUTE_ALREADY_ENDED: "This route had already ended on the server.",
  OCCURRED_AT_IN_FUTURE: "Your phone's clock was ahead of the real time when this was saved.",
  TARGET_ALREADY_CLOSED: "This stop was already closed on the server (visited, diverted or closed at day end).",
  TARGET_NOT_ACTIVE: "This doctor or chemist is no longer active.",
  TARGET_NOT_IN_MR_AREA: "This doctor or chemist is no longer in your assigned Areas.",
  TARGET_ALREADY_ON_ROUTE: "This doctor or chemist is already on today's route.",
  QUESTION_BANK_INCOMPLETE: "The visit questions on this phone didn't match the server's question set.",
  ALL_QUESTIONS_UNANSWERED: "The visit was sent without any answered questions.",
  QUESTIONNAIRE_MISMATCH: "The visit questions on this phone didn't match the server's question set.",
  SNIPER_TOO_FAR: "The server couldn't verify the check-in for this visit.",
  STOCK_CHECK_NOT_ALLOWED: "A shelf stock check isn't allowed for this chemist.",
  JOINT_ALREADY_DECIDED: "This joint visit was already answered.",
  JOINT_WINDOW_EXPIRED: "The time to answer this joint visit had passed.",
  JOINT_NOTE_REQUIRED: "This joint visit answer needed a note.",
  JOINT_STAMP_INCOMPLETE: "This joint visit answer was incomplete.",
  JOINT_CAPTURE_OUT_OF_WINDOW: "This joint visit answer was captured outside its time window.",
  JOINT_ACCURACY_TOO_LOW: "This joint visit answer couldn't be verified.",
  JOINT_OUT_OF_RANGE: "This joint visit answer couldn't be verified.",
  INTERNAL_ERROR: "The Dravya server had a problem saving this record.",
};

const KNOWN_SYNC_CODES: ReadonlySet<string> = new Set(SYNC_ERROR_CODES);
const NETWORK_ERRORS: ReadonlySet<string> = new Set(["NetworkError", "AbortError", "TimeoutError"]);
const AUTH_ERRORS: ReadonlySet<string> = new Set(["AUTH", "SessionExpiredError"]);

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

function titleOf(row: OutboxInspectRow): string {
  const type = row.subject?.type ?? null;
  if (row.event_type === "VISIT_SUBMISSION") return type === "DOCTOR" ? "Doctor Visit" : type === "CHEMIST" ? "Chemist Audit" : "Visit";
  if (row.event_type === "CONSENT_RECORD") return type === "DOCTOR" ? "Doctor Consent" : type === "CHEMIST" ? "Chemist Consent" : "Consent Record";
  return EVENT_LABEL[row.event_type] ?? "Offline Record";
}

/** Only machine codes from the known contracts are ever quoted; anything else stays hidden. */
function referenceOf(code: string | null): string | null {
  if (!code) return null;
  return KNOWN_SYNC_CODES.has(code) || describeCreateErrorCode(code) !== null ? code : null;
}

const isEntitySubmission = (row: OutboxInspectRow) => row.event_type === "CREATE_DOCTOR" || row.event_type === "CREATE_CHEMIST";

function failureDetail(row: OutboxInspectRow, canRetry: boolean): string {
  const code = row.last_error;
  const reason =
    (code ? (FAILURE_REASON[code] ?? describeCreateErrorCode(code)) : null) ?? "The server could not accept this record.";
  if (canRetry) return `${reason} Tap Retry to send it again.`;
  if (isEntitySubmission(row)) return `${reason} Add it again from the Directory if it's still needed.`;
  return `${reason} It can't be sent again from this phone. Contact your ASM if this record needs fixing.`;
}

function waitingHeadline(row: OutboxInspectRow, isOnline: boolean | null): string {
  if (row.sync_status === "IN_FLIGHT") return "Sending now…";
  if (isOnline === false) return OFFLINE_HEADLINE;
  const code = row.last_error;
  if (code === null) return QUEUED_HEADLINE;
  if (NETWORK_ERRORS.has(code)) return OFFLINE_HEADLINE;
  if (AUTH_ERRORS.has(code)) return "Waiting for you to sign in again";
  if (code === "NO_RESULT") return "The server didn't confirm it — will resend automatically";
  return "The server couldn't take it yet — will retry automatically";
}

const attemptsText = (count: number): string => (count <= 0 ? "Not sent yet" : `Tried ${plural(count, "time", "times")}`);

function nextRetryText(row: OutboxInspectRow, now: Date): string | null {
  if (row.sync_status !== "PENDING" || !row.next_retry_at) return null;
  const at = Date.parse(row.next_retry_at);
  return Number.isFinite(at) && at > now.getTime() ? `Next automatic try at ${formatIstTime(row.next_retry_at)}` : null;
}

function toItem(row: OutboxInspectRow, isOnline: boolean | null, now: Date): SyncIssueItem {
  const base = {
    id: row.client_uuid,
    title: titleOf(row),
    subtitle: row.subject?.name ?? null,
    createdText: formatIstDateTime(row.created_at),
    attemptsText: attemptsText(row.attempt_count),
  };
  if (row.sync_status === "FAILED") {
    const canRetry = isRetryableFailure(row.last_error);
    return {
      ...base,
      status: { label: canRetry ? "Needs retry" : "Rejected", tone: canRetry ? "warning" : "error" },
      headline: REJECTED_HEADLINE,
      detail: failureDetail(row, canRetry),
      nextRetryText: null,
      reference: referenceOf(row.last_error),
      canRetry,
    };
  }
  const headline = waitingHeadline(row, isOnline);
  const retrying = row.sync_status === "PENDING" && row.last_error !== null;
  return {
    ...base,
    status: row.sync_status === "IN_FLIGHT" ? { label: "Sending", tone: "info" } : retrying ? { label: "Retrying", tone: "warning" } : { label: "Waiting", tone: "info" },
    headline,
    detail:
      headline === QUEUED_HEADLINE
        ? "This record is safely saved on this phone and uploads with the next sync."
        : `${headline}. Nothing is lost: it stays saved on this phone until the server accepts it.`,
    nextRetryText: nextRetryText(row, now),
    reference: null,
    canRetry: false,
  };
}

function backgroundRows(inspection: OutboxInspection, background: readonly OutboxInspectRow[]): SyncSummaryRow[] {
  const rows: SyncSummaryRow[] = [];
  const { waiting: gpsWaiting, failed: gpsFailed } = inspection.gps;
  if (gpsFailed > 0) rows.push({ key: "gps-failed", icon: "navigate-outline", tone: "warning", text: `${plural(gpsFailed, "background location ping", "background location pings")} failed — your visits are not affected` });
  if (gpsWaiting > 0) rows.push({ key: "gps-waiting", icon: "navigate-outline", tone: "info", text: `${plural(gpsWaiting, "background location ping", "background location pings")} queued` });
  const appFailed = background.filter((row) => row.sync_status === "FAILED").length;
  const appWaiting = background.length - appFailed;
  if (appFailed > 0) rows.push({ key: "app-failed", icon: "phone-portrait-outline", tone: "warning", text: `${plural(appFailed, "background app record", "background app records")} failed` });
  if (appWaiting > 0) rows.push({ key: "app-waiting", icon: "phone-portrait-outline", tone: "info", text: `${plural(appWaiting, "background app record", "background app records")} queued` });
  return rows;
}

export function buildSyncIssues(inspection: OutboxInspection, context: { isOnline: boolean | null; now: Date }): SyncIssuesView {
  const field = inspection.rows.filter((row) => !BACKGROUND_EVENTS.has(row.event_type));
  const background = inspection.rows.filter((row) => BACKGROUND_EVENTS.has(row.event_type));
  const attention = field
    .filter((row) => row.sync_status === "FAILED")
    .sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0))
    .map((row) => toItem(row, context.isOnline, context.now));
  const waiting = field.filter((row) => row.sync_status !== "FAILED").map((row) => toItem(row, context.isOnline, context.now));
  const summary = backgroundRows(inspection, background);
  return {
    counts: { needsAttention: attention.length, waiting: waiting.length, gps: inspection.gps.waiting + inspection.gps.failed },
    attention,
    waiting,
    background: summary,
    allSynced: attention.length === 0 && waiting.length === 0 && summary.length === 0,
  };
}

/** Waiting rows held back by an automatic retry delay: `Sync & Retry Now` clears that delay before flushing. */
export function backoffRowIds(inspection: OutboxInspection, now: Date): string[] {
  return inspection.rows
    .filter((row) => row.sync_status === "PENDING" && row.next_retry_at !== null && Date.parse(row.next_retry_at) > now.getTime())
    .map((row) => row.client_uuid);
}
