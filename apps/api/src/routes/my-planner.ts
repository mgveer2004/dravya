import {
  CreatePlannerEventRequestSchema,
  ListCalendarEventsQuerySchema,
  ListPlannerEventsQuerySchema,
  PlannerEventParamsSchema,
  UpdatePlannerEventRequestSchema,
  type Role,
} from "@dravya/shared";
import type { RequestHandler } from "express";
import type { Sessions } from "../db/session.ts";
import { HttpError, parseInput } from "../http/errors.ts";
import { ALL_ROLES, type RouteSpec } from "../http/routes.ts";
import { authOf } from "../middleware/require-auth.ts";
import { buildUpdate } from "./entity-common.ts";
import { likeContains, toPage, translateDbError, uuidCursor } from "./territory-common.ts";

/**
 * Private "My Planner" diary (user_calendar_events). Strictly self-only: every statement filters on
 * user_id = caller AND the calendar_self_only RLS policy repeats that check in the database, so there is
 * no manager, CEO, export or AI path to these rows. Reads are never audit-logged (routine list scrolls).
 */

export type MyPlannerDeps = { sessions: Sessions };

const UPDATABLE_FIELDS = ["title", "notes", "starts_at", "ends_at", "is_all_day"] as const;

const DB_ERRORS = {
  user_calendar_events_range: new HttpError(400, "INVALID_TIME_RANGE"),
};

type EventRow = {
  id: string;
  title: string;
  notes: string | null;
  starts_at: Date | string;
  ends_at: Date | string;
  is_all_day: boolean;
  created_at: Date | string;
  updated_at: Date | string;
};

/** Explicit projection: user_id never leaves the database. */
const EVENT_COLUMNS = "id, title, notes, starts_at, ends_at, is_all_day, created_at, updated_at";

const toEventDto = (row: EventRow) => ({
  id: row.id,
  title: row.title,
  notes: row.notes,
  starts_at: row.starts_at,
  ends_at: row.ends_at,
  is_all_day: row.is_all_day,
  created_at: row.created_at,
  updated_at: row.updated_at,
});

export function myPlannerRoutes(deps: MyPlannerDeps): RouteSpec[] {
  const { sessions } = deps;

  const listEvents = (schema: typeof ListPlannerEventsQuerySchema | typeof ListCalendarEventsQuerySchema): RequestHandler => async (req, res) => {
    const { userId, role } = authOf(req);
    const query = parseInput(schema, req.query);
    const cursor = uuidCursor(query.cursor);

    const rows = await sessions.withSession(userId, role, async (client) => {
      // Events overlapping [from, to]; keyset by (starts_at, id).
      const result = await client.query<EventRow>(
        `SELECT ${EVENT_COLUMNS}
         FROM public.user_calendar_events
         WHERE user_id = $1
           AND ($2::timestamptz IS NULL OR ends_at >= $2::timestamptz)
           AND ($3::timestamptz IS NULL OR starts_at <= $3::timestamptz)
           AND ($4::text IS NULL OR title ILIKE $4::text OR notes ILIKE $4::text)
           AND ($5::uuid IS NULL OR (starts_at, id) > (
                 SELECT x.starts_at, x.id FROM public.user_calendar_events AS x WHERE x.id = $5::uuid AND x.user_id = $1))
         ORDER BY starts_at ASC, id ASC
         LIMIT $6`,
        [
          userId, query.from ?? null, query.to ?? null, query.search ? likeContains(query.search) : null,
          cursor, query.limit + 1,
        ],
      );
      return result.rows;
    });
    const page = toPage(rows, query.limit);
    res.status(200).json({ items: page.items.map(toEventDto), next_cursor: page.next_cursor });
  };

  const createEvent: RequestHandler = async (req, res) => {
    const { userId, role } = authOf(req);
    const body = parseInput(CreatePlannerEventRequestSchema, req.body);

    try {
      const row = await sessions.withSession(userId, role, async (client) => {
        const { rows } = await client.query<EventRow>(
          `INSERT INTO public.user_calendar_events (user_id, title, notes, starts_at, ends_at, is_all_day)
           VALUES ($1, $2, $3, $4::timestamptz, $5::timestamptz, $6)
           RETURNING ${EVENT_COLUMNS}`,
          [userId, body.title, body.notes ?? null, body.starts_at, body.ends_at, body.is_all_day],
        );
        return rows[0]!;
      });
      res.status(201).json({ event: toEventDto(row) });
    } catch (err) {
      throw translateDbError(err, DB_ERRORS);
    }
  };

  const getEvent: RequestHandler = async (req, res) => {
    const { userId, role } = authOf(req);
    const { id } = parseInput(PlannerEventParamsSchema, req.params);
    const row = await sessions.withSession(userId, role, async (client) => {
      const { rows } = await client.query<EventRow>(
        `SELECT ${EVENT_COLUMNS} FROM public.user_calendar_events WHERE id = $1 AND user_id = $2`,
        [id, userId],
      );
      return rows[0] ?? null;
    });
    if (!row) throw new HttpError(404, "EVENT_NOT_FOUND");
    res.status(200).json({ event: toEventDto(row) });
  };

  const updateEvent: RequestHandler = async (req, res) => {
    const { userId, role } = authOf(req);
    const { id } = parseInput(PlannerEventParamsSchema, req.params);
    const body = parseInput(UpdatePlannerEventRequestSchema, req.body);

    try {
      const row = await sessions.withSession(userId, role, async (client) => {
        const { sets, params } = buildUpdate(body, UPDATABLE_FIELDS, 3);
        const { rows } = await client.query<EventRow>(
          `UPDATE public.user_calendar_events
           SET ${sets.join(", ")}, updated_at = now()
           WHERE id = $1 AND user_id = $2
           RETURNING ${EVENT_COLUMNS}`,
          [id, userId, ...params],
        );
        return rows[0] ?? null;
      });
      if (!row) throw new HttpError(404, "EVENT_NOT_FOUND");
      res.status(200).json({ event: toEventDto(row) });
    } catch (err) {
      throw translateDbError(err, DB_ERRORS);
    }
  };

  const deleteEvent: RequestHandler = async (req, res) => {
    const { userId, role } = authOf(req);
    const { id } = parseInput(PlannerEventParamsSchema, req.params);
    const deleted = await sessions.withSession(userId, role, async (client) => {
      const { rowCount } = await client.query("DELETE FROM public.user_calendar_events WHERE id = $1 AND user_id = $2", [id, userId]);
      return (rowCount ?? 0) > 0;
    });
    if (!deleted) throw new HttpError(404, "EVENT_NOT_FOUND");
    res.status(204).end();
  };

  const protectedFor = (roles: readonly Role[]) => ({ kind: "protected", roles }) as const;

  const access = protectedFor(ALL_ROLES);
  return [
    // Canonical Step 3E surface: the list is always bounded by a mandatory ?from=&to= window.
    { method: "get", path: "/api/calendar-events", access, handlers: [listEvents(ListCalendarEventsQuerySchema)] },
    { method: "post", path: "/api/calendar-events", access, handlers: [createEvent] },
    { method: "get", path: "/api/calendar-events/:id", access, handlers: [getEvent] },
    { method: "patch", path: "/api/calendar-events/:id", access, handlers: [updateEvent] },
    { method: "delete", path: "/api/calendar-events/:id", access, handlers: [deleteEvent] },
    // Backward-compatible alias (Step 3C clients and tests); `from` / `to` stay optional here.
    { method: "get", path: "/api/my-planner", access, handlers: [listEvents(ListPlannerEventsQuerySchema)] },
    { method: "post", path: "/api/my-planner", access, handlers: [createEvent] },
    { method: "get", path: "/api/my-planner/:id", access, handlers: [getEvent] },
    { method: "patch", path: "/api/my-planner/:id", access, handlers: [updateEvent] },
    { method: "delete", path: "/api/my-planner/:id", access, handlers: [deleteEvent] },
  ];
}
