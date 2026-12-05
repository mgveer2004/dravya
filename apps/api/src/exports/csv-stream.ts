import { EXPORT_PAGE_SIZE, type Role } from "@dravya/shared";
import type { Request, Response } from "express";
import type { Sessions } from "../db/session.ts";
import type { DbClient } from "../db/types.ts";
import { HttpError } from "../http/errors.ts";

/** Statement budget of one streamed export page (a CEO export transaction is the only place this exceeds 10s). */
const EXPORT_STATEMENT_TIMEOUT = "60s";

/** Server-wide export slot: at most one bulk export runs per API process at any time. */
export type ExportGate = {
  /** Returns the release function, or `null` when another export already holds the slot. */
  tryAcquire(): (() => void) | null;
  readonly active: boolean;
};

export function createExportGate(): ExportGate {
  let active = false;
  return {
    tryAcquire() {
      if (active) return null;
      active = true;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        active = false;
      };
    },
    get active() {
      return active;
    },
  };
}

/* -------------------------------------------------------------------------- */
/* CSV encoding                                                               */
/* -------------------------------------------------------------------------- */

const FORMULA_LEAD = /^[=+\-@\t\r]/;
const NEEDS_QUOTES = /[",\r\n]|^\s|\s$/;

/**
 * One RFC 4180 cell. Text that a spreadsheet would execute (`=`, `+`, `-`, `@`, tab, CR first) is neutralised
 * with a leading apostrophe (CSV / formula injection); numbers and booleans are never text, so a genuine
 * negative number stays a number.
 */
export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number" || typeof value === "bigint") return String(value);
  if (typeof value === "boolean") return value ? "true" : "false";
  let text = value instanceof Date ? value.toISOString() : typeof value === "string" ? value : JSON.stringify(value);
  if (FORMULA_LEAD.test(text)) text = `'${text}`;
  return NEEDS_QUOTES.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export const csvLine = (cells: readonly unknown[]): string => `${cells.map(csvCell).join(",")}\r\n`;

/* -------------------------------------------------------------------------- */
/* Streaming engine                                                           */
/* -------------------------------------------------------------------------- */

export type ExportSpec<Row, Cursor> = {
  /** Audit `resource_type`, e.g. `export:entities`. */
  resource: string;
  filename: string;
  columns: readonly string[];
  /** Non-sensitive request parameters recorded in `pii_access_audit.request_filters`. */
  filters: Record<string, unknown>;
  /** Rows strictly after `after` (null = from the start), in the keyset order, at most `limit`. */
  fetchPage(client: DbClient, after: Cursor | null, limit: number): Promise<Row[]>;
  cursorOf(row: Row): Cursor;
  cells(row: Row): readonly unknown[];
};

type Outcome = "COMPLETED" | "CLIENT_ABORTED" | "CLIENT_STALLED" | "FAILED";

/** A client that accepts no bytes for this long is dead weight: the export slot is server-wide, so it cannot be held hostage. */
export const EXPORT_DRAIN_DEADLINE_MS = 30_000;

/**
 * Backpressure: resolves `true` when the socket buffer drains or the client goes away (nothing left to wait for), and
 * `false` when neither happens within the deadline (a stalled client that never reads).
 */
export function drained(res: Pick<Response, "once" | "off">, deadlineMs: number = EXPORT_DRAIN_DEADLINE_MS): Promise<boolean> {
  return new Promise((resolve) => {
    const finish = (ok: boolean) => {
      clearTimeout(timer);
      res.off("drain", onDrain);
      res.off("close", onDrain);
      resolve(ok);
    };
    const onDrain = () => finish(true);
    const timer = setTimeout(() => finish(false), deadlineMs);
    res.once("drain", onDrain);
    res.once("close", onDrain);
  });
}

const AUDIT_INSERT = `
  INSERT INTO public.pii_access_audit (actor_user_id, actor_role, action, resource_type, row_count, request_filters, request_id)
  VALUES ($1, $2::public.user_role, 'BULK_EXPORT'::public.pii_access_action, $3, $4, $5::jsonb, $6)`;

/**
 * Streams a CSV straight to the HTTP response in keyset pages of 500 rows, so memory stays flat however large the
 * dataset is.
 *
 * - One export per process (`gate`); a second request gets 503 EXPORT_BUSY + Retry-After.
 * - Every page is its own short `app_request` transaction with a transaction-local `statement_timeout` of 60s. Holding one
 *   transaction across a slow client would trip the role's 15s `idle_in_transaction_session_timeout`, and a fresh
 *   `app.begin_session` per page also re-verifies ACTIVE status, so a suspended CEO's export stops mid-stream.
 * - The audit trail fails closed: a STARTED row in `pii_access_audit` is written before any data leaves, and a
 *   FINISHED row (row count + outcome) follows however the stream ends.
 * - The first page is read before headers are sent, so a failure there is a normal JSON error. After that a failure
 *   destroys the socket: a clean `end()` would let the client mistake a truncated file for a complete one.
 */
export async function streamCsvExport<Row, Cursor>(options: {
  req: Request;
  res: Response;
  sessions: Sessions;
  actor: { userId: string; role: Role };
  gate: ExportGate;
  spec: ExportSpec<Row, Cursor>;
}): Promise<void> {
  const { req, res, sessions, actor, gate, spec } = options;

  const release = gate.tryAcquire();
  if (!release) {
    res.setHeader("Retry-After", "30");
    throw new HttpError(503, "EXPORT_BUSY");
  }

  const requestId = String(req.id ?? "");
  const audit = (phase: "STARTED" | "FINISHED", rowCount: number | null, outcome?: Outcome) =>
    sessions.withSession(actor.userId, actor.role, async (client) => {
      await client.query(AUDIT_INSERT, [
        actor.userId,
        actor.role,
        spec.resource,
        rowCount,
        JSON.stringify({ ...spec.filters, phase, ...(outcome ? { outcome } : {}) }),
        requestId || null,
      ]);
    });
  const page = (after: Cursor | null) =>
    sessions.withSession(actor.userId, actor.role, async (client) => {
      await client.query("SELECT set_config('statement_timeout', $1, true)", [EXPORT_STATEMENT_TIMEOUT]);
      return spec.fetchPage(client, after, EXPORT_PAGE_SIZE);
    });

  let clientGone = false;
  const onClose = () => {
    if (!res.writableFinished) clientGone = true;
  };
  res.once("close", onClose);

  let written = 0;
  let outcome: Outcome = "COMPLETED";
  let started = false;
  let headersSent = false;
  try {
    await audit("STARTED", null);
    started = true;

    let rows = await page(null);
    res.status(200);
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${spec.filename}"`);
    res.setHeader("Cache-Control", "no-store");
    headersSent = true;

    let chunk = `\uFEFF${csvLine(spec.columns)}`;
    for (;;) {
      for (const row of rows) chunk += csvLine(spec.cells(row));
      written += rows.length;
      let stalled = false;
      if (!res.write(chunk) && !clientGone) stalled = !(await drained(res));
      chunk = "";
      if (stalled) {
        // Nothing is being read: drop the socket so the buffered CSV is freed and the export slot is released.
        outcome = "CLIENT_STALLED";
        req.log.warn({ resource: spec.resource, rows: written }, "export client stalled; stream destroyed");
        res.destroy();
        break;
      }
      if (clientGone) {
        outcome = "CLIENT_ABORTED";
        break;
      }
      const last = rows.at(-1);
      if (rows.length < EXPORT_PAGE_SIZE || last === undefined) break;
      rows = await page(spec.cursorOf(last));
      if (rows.length === 0) break;
    }
    if (outcome === "COMPLETED") res.end();
  } catch (err) {
    outcome = "FAILED";
    if (!headersSent) {
      if (started) await audit("FINISHED", 0, outcome).catch(() => undefined);
      release();
      res.off("close", onClose);
      throw err;
    }
    req.log.error({ err, resource: spec.resource }, "export stream failed after headers were sent");
    res.destroy();
  }

  try {
    await audit("FINISHED", written, outcome);
  } catch (err) {
    req.log.error({ err, resource: spec.resource }, "export finish audit failed");
  } finally {
    release();
    res.off("close", onClose);
  }
}
