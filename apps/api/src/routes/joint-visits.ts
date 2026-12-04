import {
  JointVisitParamsSchema,
  JointVisitRespondRequestSchema,
  ListJointVisitsQuerySchema,
  type Role,
  type SyncErrorCode,
} from "@dravya/shared";
import type { RequestHandler } from "express";
import type { Sessions } from "../db/session.ts";
import type { DbClient } from "../db/types.ts";
import { HttpError, parseInput } from "../http/errors.ts";
import type { RouteSpec } from "../http/routes.ts";
import { authOf } from "../middleware/require-auth.ts";
import { FieldReject, failureOf, type Failure } from "./field-common.ts";
import { likeContains, toPage, translateDbError, uuidCursor } from "./territory-common.ts";

export type JointVisitDeps = { sessions: Sessions };

/* -------------------------------------------------------------------------- */
/* Answering a card (shared by POST /api/joint-visits/:id/respond and the      */
/* JOINT_VISIT_ANSWER sync item)                                              */
/* -------------------------------------------------------------------------- */

export type JointAnswerInput = {
  cardId: string;
  asmUserId: string;
  clientUuid: string;
  answeredAt: string;
  answer: "YES" | "NO";
  coachingNote: string | undefined;
  snapshot: { latitude: number; longitude: number; accuracy_meters: number; captured_at: string } | undefined;
};

export type JointAnswerResult =
  | { kind: "OK"; status: string; answered_at: Date | string }
  /** `commit: true` keeps a legitimate side effect (the lazy EXPIRED stamp) even though the answer is refused. */
  | { kind: "FAILED"; code: SyncErrorCode; retryable: boolean; commit: boolean };

const failed = (code: SyncErrorCode, retryable = false, commit = false): JointAnswerResult => ({
  kind: "FAILED",
  code,
  retryable,
  commit,
});

/**
 * One ASM answer on one PENDING card. The 0011 `joint_visit_cards_guard` trigger is the authority for the
 * window, the GPS accuracy (<= 20 m), the server-computed Haversine distance (<= 250 m) and the coaching note;
 * a trigger rejection throws (callers map it with `jointFailureOf`) and leaves the card PENDING for a retry.
 * `answer_client_uuid` makes a replay idempotent.
 */
export async function answerJointCard(client: DbClient, input: JointAnswerInput): Promise<JointAnswerResult> {
  const { rows } = await client.query<{
    status: string;
    answer_client_uuid: string | null;
    answered_at: Date | string | null;
    answered_late: boolean;
    past_window: boolean;
  }>(
    `SELECT c.status::text AS status, c.answer_client_uuid, c.answered_at,
            ($3::timestamptz > c.window_expires_at) AS answered_late,
            (now() > c.window_expires_at) AS past_window
     FROM public.joint_visit_cards AS c
     WHERE c.id = $1 AND c.asm_user_id = $2`,
    [input.cardId, input.asmUserId, input.answeredAt],
  );
  const card = rows[0];
  if (!card) return failed("NOT_FOUND");

  if (card.answer_client_uuid === input.clientUuid && card.answered_at !== null) {
    return { kind: "OK", status: card.status, answered_at: card.answered_at };
  }
  if (card.status === "EXPIRED") return failed("JOINT_WINDOW_EXPIRED");
  if (card.status !== "PENDING") return failed("JOINT_ALREADY_DECIDED");

  // The answer is judged by the device time, so an offline answer given in time still lands after the window.
  if (card.answered_late && card.past_window) {
    await client.query(
      "UPDATE public.joint_visit_cards SET status = 'EXPIRED', updated_at = now() WHERE id = $1 AND status = 'PENDING'",
      [input.cardId],
    );
    return failed("JOINT_WINDOW_EXPIRED", false, true);
  }

  const yes = input.answer === "YES";
  const { rows: updated } = await client.query<{ status: string; answered_at: Date | string }>(
    `UPDATE public.joint_visit_cards
     SET status = $3::public.joint_visit_status, answer_client_uuid = $4, answered_at = $5::timestamptz,
         asm_latitude = $6::double precision, asm_longitude = $7::double precision,
         asm_accuracy_meters = $8::real, asm_captured_at = $9::timestamptz, coaching_note = $10::text,
         updated_at = now()
     WHERE id = $1 AND asm_user_id = $2 AND status = 'PENDING'
     RETURNING status::text AS status, answered_at`,
    [
      input.cardId, input.asmUserId, yes ? "JOINT_VISIT" : "NO", input.clientUuid, input.answeredAt,
      yes ? (input.snapshot?.latitude ?? null) : null,
      yes ? (input.snapshot?.longitude ?? null) : null,
      yes ? (input.snapshot?.accuracy_meters ?? null) : null,
      yes ? (input.snapshot?.captured_at ?? null) : null,
      yes ? (input.coachingNote ?? null) : null,
    ],
  );
  const row = updated[0];
  if (!row) return failed("JOINT_ALREADY_DECIDED");
  return { kind: "OK", status: row.status, answered_at: row.answered_at };
}

/** HTTP status for a refused answer on the REST route (the sync batch reports the code only). */
const HTTP_STATUS: Partial<Record<SyncErrorCode, number>> = {
  NOT_FOUND: 404,
  JOINT_ALREADY_DECIDED: 409,
  JOINT_WINDOW_EXPIRED: 409,
  JOINT_ACCURACY_TOO_LOW: 422,
  JOINT_OUT_OF_RANGE: 422,
  JOINT_CAPTURE_OUT_OF_WINDOW: 422,
  JOINT_NOTE_REQUIRED: 400,
  JOINT_STAMP_INCOMPLETE: 400,
  VALIDATION_FAILED: 400,
  OCCURRED_AT_IN_FUTURE: 400,
  FORBIDDEN: 403,
};

const httpFailure = (failure: Failure): HttpError => {
  const code = failure.code === "NOT_FOUND" ? "JOINT_VISIT_NOT_FOUND" : failure.code;
  return new HttpError(HTTP_STATUS[failure.code] ?? 500, code, failure.retryable ? { retryable: true } : undefined);
};

/* -------------------------------------------------------------------------- */
/* Routes                                                                     */
/* -------------------------------------------------------------------------- */

type CardRow = {
  id: string;
  route_plan_id: string;
  route_plan_stop_id: string;
  mr_user_id: string;
  mr_name: string;
  asm_user_id: string;
  target_type: string;
  doctor_id: string | null;
  chemist_id: string | null;
  target_name: string;
  pin_latitude: number;
  pin_longitude: number;
  window_started_at: Date | string;
  window_expires_at: Date | string;
  status: string;
  asm_distance_meters: number | null;
  asm_accuracy_meters: number | null;
  asm_captured_at: Date | string | null;
  coaching_note: string | null;
  answered_at: Date | string | null;
  created_at: Date | string;
};

/** A PENDING card past its window reads as EXPIRED (nobody has to run a job for the bell to be correct). */
const DERIVED_STATUS = "(CASE WHEN c.status = 'PENDING' AND now() > c.window_expires_at THEN 'EXPIRED' ELSE c.status::text END)";

const ASM_ONLY: readonly Role[] = ["ASM"];
const BELL_ROLES: readonly Role[] = ["ASM", "RBM", "SENIOR_MANAGER"];

/**
 * Joint-visit cards are a strict silo: RLS shows the owning ASM and the subtree RBM / Senior Manager only. The
 * CEO and the MR are refused at the role allow-list (403) before any query runs.
 */
export function jointVisitRoutes(deps: JointVisitDeps): RouteSpec[] {
  const { sessions } = deps;

  const listCards: RequestHandler = async (req, res) => {
    const { userId, role } = authOf(req);
    const query = parseInput(ListJointVisitsQuerySchema, req.query);
    const cursor = uuidCursor(query.cursor);
    const search = query.search ? likeContains(query.search) : null;

    const page = await sessions.withSession(userId, role, async (client) => {
      const { rows } = await client.query<CardRow>(
        `SELECT c.id, c.route_plan_id, c.route_plan_stop_id, c.mr_user_id, mr.full_name AS mr_name, c.asm_user_id,
                c.target_type::text AS target_type, c.doctor_id, c.chemist_id,
                COALESCE(d.full_name, ch.name) AS target_name, c.pin_latitude, c.pin_longitude,
                c.window_started_at, c.window_expires_at, ${DERIVED_STATUS} AS status,
                c.asm_distance_meters, c.asm_accuracy_meters, c.asm_captured_at, c.coaching_note, c.answered_at,
                c.created_at
         FROM public.joint_visit_cards AS c
         JOIN public.users AS mr ON mr.id = c.mr_user_id
         LEFT JOIN public.doctors AS d ON d.id = c.doctor_id
         LEFT JOIN public.chemists AS ch ON ch.id = c.chemist_id
         WHERE ($1::text IS NULL OR ${DERIVED_STATUS} = $1::text)
           AND ($2::uuid IS NULL OR c.mr_user_id = $2::uuid)
           AND ($3::text IS NULL OR mr.full_name ILIKE $3::text OR COALESCE(d.full_name, ch.name) ILIKE $3::text)
           AND ($4::uuid IS NULL OR (c.created_at, c.id) < (SELECT x.created_at, x.id FROM public.joint_visit_cards AS x WHERE x.id = $4::uuid))
         ORDER BY c.created_at DESC, c.id DESC
         LIMIT $5`,
        [query.status ?? null, query.mrId ?? null, search, cursor, query.limit + 1],
      );
      return toPage(rows, query.limit);
    });
    res.status(200).json({ items: page.items, nextCursor: page.next_cursor });
  };

  const respond: RequestHandler = async (req, res) => {
    const actor = authOf(req);
    const { id } = parseInput(JointVisitParamsSchema, req.params);
    const body = parseInput(JointVisitRespondRequestSchema, req.body);

    let result: JointAnswerResult;
    try {
      result = await sessions.withSession(actor.userId, actor.role, async (client) => {
        const outcome = await answerJointCard(client, {
          cardId: id,
          asmUserId: actor.userId,
          clientUuid: body.client_uuid,
          answeredAt: body.answered_at,
          answer: body.answer,
          coachingNote: body.coaching_note,
          snapshot: body.snapshot,
        });
        // A refused answer rolls back, except the lazy EXPIRED stamp which must persist.
        if (outcome.kind === "FAILED" && !outcome.commit) throw new FieldReject(outcome.code, outcome.retryable);
        return outcome;
      });
    } catch (err) {
      if (err instanceof HttpError) throw err;
      const failure = failureOf(err);
      if (failure.code === "INTERNAL_ERROR") throw translateDbError(err);
      throw httpFailure(failure);
    }

    if (result.kind === "FAILED") throw httpFailure({ code: result.code, retryable: result.retryable });
    res.status(200).json({ id, status: result.status, answered_at: result.answered_at });
  };

  return [
    { method: "get", path: "/api/joint-visits", access: { kind: "protected", roles: BELL_ROLES }, handlers: [listCards] },
    { method: "post", path: "/api/joint-visits/:id/respond", access: { kind: "protected", roles: ASM_ONLY }, handlers: [respond] },
  ];
}
