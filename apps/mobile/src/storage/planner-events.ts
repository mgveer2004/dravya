import { getCurrentIstDateString } from "../utils/ist-date";
import type { SqlDatabase } from "./sql";

export type PlannerLinkType = "DOCTOR" | "CHEMIST";

export const PLANNER_EVENT_CATEGORIES = ["ASM_MEETING", "DOCTOR_FOLLOWUP", "CHEMIST_VISIT", "SAMPLE_DROP", "GENERAL"] as const;
export type PlannerEventCategory = (typeof PLANNER_EVENT_CATEGORIES)[number];

/** Shown on a past day, and thrown when a write targets one. */
export const PAST_DATE_MESSAGE = "Past date · view only";

export type PlannerPersonalEvent = {
  id: string;
  eventDate: string;
  title: string;
  eventTime: string | null;
  category: PlannerEventCategory;
  linkedEntityType: PlannerLinkType | null;
  linkedEntityId: string | null;
  linkedEntityName: string | null;
  note: string | null;
  createdAt: string;
  updatedAt: string;
};

export type PlannerEventDraft = {
  eventDate: string;
  title: string;
  eventTime?: string | null;
  category?: PlannerEventCategory;
  linkedEntityType?: PlannerLinkType | null;
  linkedEntityId?: string | null;
  linkedEntityName?: string | null;
  note?: string | null;
};

export type NormalizedPlannerEvent = {
  eventDate: string;
  title: string;
  eventTime: string | null;
  category: PlannerEventCategory;
  linkedEntityType: PlannerLinkType | null;
  linkedEntityId: string | null;
  linkedEntityName: string | null;
  note: string | null;
};

export type NormalizePlannerEventResult = { ok: true; value: NormalizedPlannerEvent } | { ok: false; message: string };

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

type EventRow = {
  id: string;
  event_date: string;
  title: string;
  event_time: string | null;
  category: string;
  linked_entity_type: PlannerLinkType | null;
  linked_entity_id: string | null;
  linked_entity_name: string | null;
  note: string | null;
  created_at: string;
  updated_at: string;
};

const EVENT_COLUMNS = `id, event_date, title, event_time, category, linked_entity_type, linked_entity_id, linked_entity_name, note, created_at, updated_at`;

export function isPlannerEventCategory(value: string): value is PlannerEventCategory {
  return (PLANNER_EVENT_CATEGORIES as readonly string[]).includes(value);
}

/** True when both dates are YYYY-MM-DD and the event day is before today's IST date. Today stays editable. */
export function isPastIstDate(eventDate: string, todayIst: string): boolean {
  return DATE_PATTERN.test(eventDate) && DATE_PATTERN.test(todayIst) && eventDate < todayIst;
}

function categoryOf(value: string): PlannerEventCategory {
  return isPlannerEventCategory(value) ? value : "GENERAL";
}

function mapRow(row: EventRow): PlannerPersonalEvent {
  return {
    id: row.id,
    eventDate: row.event_date,
    title: row.title,
    eventTime: row.event_time,
    category: categoryOf(row.category),
    linkedEntityType: row.linked_entity_type,
    linkedEntityId: row.linked_entity_id,
    linkedEntityName: row.linked_entity_name,
    note: row.note,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** Validates a reminder before it is written. Time is optional; a link needs both a type and an id. */
export function normalizePlannerEventDraft(input: PlannerEventDraft): NormalizePlannerEventResult {
  if (!DATE_PATTERN.test(input.eventDate)) return { ok: false, message: "Choose a valid date." };
  const title = input.title.trim();
  if (title.length < 1 || title.length > 120) return { ok: false, message: "Enter a title (up to 120 characters)." };
  const rawTime = input.eventTime?.trim() ?? "";
  if (rawTime.length > 0 && !TIME_PATTERN.test(rawTime)) return { ok: false, message: "Use a time like 09:30." };
  const note = input.note?.trim() ?? "";
  if (note.length > 2000) return { ok: false, message: "Keep the note under 2000 characters." };
  const category = input.category ?? "GENERAL";
  if (!isPlannerEventCategory(category)) return { ok: false, message: "Choose a reminder type." };
  const linkedEntityType = input.linkedEntityType ?? null;
  const linkedEntityId = input.linkedEntityId?.trim() || null;
  const linkedEntityName = input.linkedEntityName?.trim() || null;
  if (linkedEntityType !== null && linkedEntityType !== "DOCTOR" && linkedEntityType !== "CHEMIST") {
    return { ok: false, message: "Choose a doctor or chemist." };
  }
  if ((linkedEntityType === null) !== (linkedEntityId === null) || (linkedEntityType !== null && linkedEntityName === null)) {
    return { ok: false, message: "Choose a doctor or chemist, or leave the link empty." };
  }
  return {
    ok: true,
    value: {
      eventDate: input.eventDate,
      title,
      eventTime: rawTime.length > 0 ? rawTime : null,
      category,
      linkedEntityType,
      linkedEntityId,
      linkedEntityName: linkedEntityType ? linkedEntityName : null,
      note: note.length > 0 ? note : null,
    },
  };
}

function requireDraft(input: PlannerEventDraft): NormalizedPlannerEvent {
  const normalized = normalizePlannerEventDraft(input);
  if (!normalized.ok) throw new Error(normalized.message);
  return normalized.value;
}

function assertEditableDate(eventDate: string, now: Date): void {
  if (isPastIstDate(eventDate, getCurrentIstDateString(now))) throw new Error(PAST_DATE_MESSAGE);
}

async function readEvent(db: SqlDatabase, id: string): Promise<PlannerPersonalEvent | null> {
  const row = await db.getFirstAsync<EventRow>(`SELECT ${EVENT_COLUMNS} FROM planner_personal_events WHERE id = ?`, [id]);
  return row ? mapRow(row) : null;
}

export async function insertPlannerEvent(
  db: SqlDatabase,
  id: string,
  input: PlannerEventDraft,
  now: Date = new Date(),
): Promise<PlannerPersonalEvent> {
  if (id.trim().length === 0) throw new Error("A reminder needs an id.");
  const draft = requireDraft(input);
  assertEditableDate(draft.eventDate, now);
  const stamp = now.toISOString();
  await db.runAsync(
    `INSERT INTO planner_personal_events (${EVENT_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id.trim(),
      draft.eventDate,
      draft.title,
      draft.eventTime,
      draft.category,
      draft.linkedEntityType,
      draft.linkedEntityId,
      draft.linkedEntityName,
      draft.note,
      stamp,
      stamp,
    ],
  );
  const saved = await readEvent(db, id.trim());
  if (!saved) throw new Error("The reminder was not saved.");
  return saved;
}

/**
 * Updates the reminder's copy. The date stays on the day it was created for.
 * A past IST date cannot be created or edited.
 */
export async function updatePlannerEvent(
  db: SqlDatabase,
  id: string,
  input: PlannerEventDraft,
  now: Date = new Date(),
): Promise<PlannerPersonalEvent | null> {
  const existing = await readEvent(db, id);
  if (!existing) return null;
  assertEditableDate(input.eventDate, now);
  assertEditableDate(existing.eventDate, now);
  const draft = requireDraft({ ...input, eventDate: existing.eventDate });
  const result = await db.runAsync(
    `UPDATE planner_personal_events
     SET title = ?, event_time = ?, category = ?, linked_entity_type = ?, linked_entity_id = ?, linked_entity_name = ?, note = ?, updated_at = ?
     WHERE id = ?`,
    [draft.title, draft.eventTime, draft.category, draft.linkedEntityType, draft.linkedEntityId, draft.linkedEntityName, draft.note, now.toISOString(), id],
  );
  if (result.changes === 0) return null;
  return readEvent(db, id);
}

export async function deletePlannerEvent(db: SqlDatabase, id: string): Promise<boolean> {
  const result = await db.runAsync("DELETE FROM planner_personal_events WHERE id = ?", [id]);
  return result.changes > 0;
}

/** Timed reminders first, then untimed, then title. */
export async function listPlannerEventsByDate(db: SqlDatabase, eventDate: string): Promise<PlannerPersonalEvent[]> {
  const rows = await db.getAllAsync<EventRow>(
    `SELECT ${EVENT_COLUMNS} FROM planner_personal_events
     WHERE event_date = ?
     ORDER BY event_time IS NULL, event_time ASC, title ASC, id ASC`,
    [eventDate],
  );
  return rows.map(mapRow);
}

export async function listPlannerEventDates(db: SqlDatabase, from: string, to: string): Promise<string[]> {
  const rows = await db.getAllAsync<{ event_date: string }>(
    `SELECT DISTINCT event_date FROM planner_personal_events
     WHERE event_date BETWEEN ? AND ?
     ORDER BY event_date ASC`,
    [from, to],
  );
  return rows.map((row) => row.event_date);
}
