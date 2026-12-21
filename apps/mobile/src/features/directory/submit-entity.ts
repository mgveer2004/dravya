import type { CreateChemistRequest, CreateDoctorRequest } from "@dravya/shared";
import { AccountSuspendedError, ApiError, SessionExpiredError } from "../../api/errors";
import { enqueueEntitySubmission, type EntityPreview, type QueuedEntity } from "../../storage/entity-outbox";
import type { SqlDatabase } from "../../storage/sql";
import type { ConsentDraft } from "./add-entity";

/**
 * "Submit for Approval" (Option 4A). The validated request already carries the form's client_uuid:
 *   - online: POST /api/doctors|chemists straight away;
 *   - offline, or the request dies in transit (no response, timeout, 5xx, 429): the same request is written atomically
 *     to the encrypted local_outbox_queue and replayed later with the same client_uuid, so the MR's work is never lost
 *     and the server can never create it twice;
 *   - a 4xx verdict (validation, duplicate, scope) is final: it is thrown back to the form and nothing is queued.
 */

export type SubmitTarget =
  | { kind: "doctor"; request: CreateDoctorRequest & { client_uuid: string }; consent: ConsentDraft; preview: EntityPreview }
  | { kind: "chemist"; request: CreateChemistRequest & { client_uuid: string }; consent: ConsentDraft; preview: EntityPreview };

export type SubmitOutcome = { status: "CREATED"; id: string; consentQueued: boolean } | { status: "QUEUED"; clientUuid: string };

export type SubmitDeps = {
  getDb: () => Promise<SqlDatabase>;
  isOnline: () => Promise<boolean>;
  createDoctor: (body: CreateDoctorRequest) => Promise<{ id: string }>;
  createChemist: (body: CreateChemistRequest) => Promise<{ id: string }>;
  /** Appends the CONSENT_RECORD sync items once the server id exists; false when nothing could be queued. */
  queueConsent: (target: { kind: "doctor" | "chemist"; id: string }, consent: ConsentDraft) => Promise<boolean>;
  now?: () => Date;
};

/** Errors that must reach the form (or the session) instead of falling back to the outbox. */
function isVerdict(err: unknown): boolean {
  if (err instanceof AccountSuspendedError || err instanceof SessionExpiredError) return true;
  return err instanceof ApiError && err.status >= 400 && err.status < 500 && err.status !== 408 && err.status !== 429;
}

const toQueued = (target: SubmitTarget): QueuedEntity => {
  const consent = { data_processing: true as const };
  return target.kind === "doctor"
    ? { kind: "doctor", request: target.request, consent, preview: target.preview }
    : { kind: "chemist", request: target.request, consent, preview: target.preview };
};

async function enqueue(target: SubmitTarget, deps: SubmitDeps): Promise<SubmitOutcome> {
  if (!target.consent.dataProcessing) throw new Error("DPDP data-processing consent is required");
  await enqueueEntitySubmission(await deps.getDb(), toQueued(target), (deps.now ?? (() => new Date()))());
  return { status: "QUEUED", clientUuid: target.request.client_uuid };
}

export type SubmitNotice = { message: string; tone: "info" | "warning" };

/** Approval wording on the Add Doctor / Add Chemist forms for a submitter whose approver is not the ASM. */
export type ApprovalCopy = {
  /** Under Submit once the pin is ready. */
  pendingNote: string;
  /** Toast after Submit for Approval. */
  notice: (name: string, outcome: SubmitOutcome) => SubmitNotice;
  /** Who reviews a possible duplicate, e.g. `your RBM`. */
  reviewer: string;
  /** Hint under the Micro-Area picker. */
  missingMicroAreaNote: string;
};

/** Toast copy after Submit for Approval: sent now, sent without consent rows, or saved offline for automatic retry. */
export function submitNotice(name: string, outcome: SubmitOutcome): SubmitNotice {
  const who = name.trim().replace(/\s+/g, " ") || "The entry";
  if (outcome.status === "QUEUED") {
    return { message: `No signal, so ${who} was saved securely on this phone. It is sent for ASM approval automatically once you are back online.`, tone: "info" };
  }
  if (!outcome.consentQueued) {
    return { message: `${who} was submitted for ASM approval. Consent could not be queued, so please re-confirm it with your ASM.`, tone: "warning" };
  }
  return { message: `${who} was submitted for ASM approval.`, tone: "info" };
}

export async function submitEntity(target: SubmitTarget, deps: SubmitDeps): Promise<SubmitOutcome> {
  if (!(await deps.isOnline().catch(() => false))) return enqueue(target, deps);
  try {
    const created = target.kind === "doctor" ? await deps.createDoctor(target.request) : await deps.createChemist(target.request);
    const consentQueued = await deps.queueConsent({ kind: target.kind, id: created.id }, target.consent).catch(() => false);
    return { status: "CREATED", id: created.id, consentQueued };
  } catch (err) {
    if (isVerdict(err)) throw err;
    return enqueue(target, deps);
  }
}
