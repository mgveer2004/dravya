import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import type { SyncItem } from "@dravya/shared";
import { runMigrations } from "../src/storage/database";
import { enqueueOutboxItem, markOutboxInFlight, markOutboxResult, type NewOutboxItem } from "../src/storage/outbox";
import { inspectOutbox, type OutboxInspection, type OutboxInspectRow } from "../src/storage/outbox-inspect";
import type { SqlDatabase } from "../src/storage/sql";
import { createSyncIssuesController, type SyncIssuesState } from "../src/features/sync/sync-issues-controller";
import {
  ALL_SYNCED_TITLE,
  backoffRowIds,
  buildSyncIssues,
  OFFLINE_HEADLINE,
  QUEUED_HEADLINE,
  REJECTED_HEADLINE,
} from "../src/features/sync/sync-issues-model";
import { OutboxFlusher } from "../src/sync/outbox-flusher";
import { newUuid, outboxFixture, wrapNodeSqlite } from "./support/fakes";

const src = fileURLToPath(new URL("../src", import.meta.url));
const PRIVATE = /profiling_summary|coaching_notes|conflict_codes|quarantine_reasons|quality_multiplier_q|CX_/;
const TODAY = "2026-12-07";
const PLAN = "11111111-2222-4333-8444-555555555555";
const TARGET_RAO = "0b7f2a9c-4d3e-4f5a-8b6c-7d8e9f0a1b2c";
const TARGET_SHETTY = "0b7f2a9c-4d3e-4f5a-8b6c-7d8e9f0a1b2d";
const NOW = new Date("2026-12-07T08:00:00.000Z");

async function freshDb(): Promise<SqlDatabase> {
  const db = wrapNodeSqlite(":memory:");
  await runMigrations(db);
  return db;
}

/** Each call is 1 ms later, so created_at order equals insertion order. */
function tickingClock(start = Date.parse("2026-12-07T05:00:00.000Z")) {
  let t = start;
  return () => new Date(t++);
}

/** Today's published route from the morning cache: lets the inspector name the doctor behind a visit. */
async function seedTodayRoute(db: SqlDatabase) {
  const payload = {
    ist_date: TODAY,
    route_plans: [
      {
        id: PLAN,
        plan_date: TODAY,
        status: "PUBLISHED",
        day_type: "WORKDAY",
        route_started_at: "2026-12-07T03:30:00.000Z",
        route_ended_at: null,
        stops: [
          {
            targets: [
              { id: TARGET_RAO, target_type: "DOCTOR", name: "Dr. Anita Rao", status: "PLANNED" },
              { id: TARGET_SHETTY, target_type: "DOCTOR", name: "Dr. Vikram Shetty", status: "PLANNED" },
            ],
          },
        ],
      },
    ],
  };
  await db.runAsync("INSERT INTO cached_morning_prefetch (user_id, ist_date, fetched_at, payload_json) VALUES (?, ?, ?, ?)", [
    "u1",
    TODAY,
    "2026-12-07T03:00:00.000Z",
    JSON.stringify(payload),
  ]);
}

const visitFor = (target: string): NewOutboxItem => {
  const base = outboxFixture(1);
  return { ...base, payload: { ...(base.payload as Record<string, unknown>), route_stop_target_id: target } } as NewOutboxItem;
};

const divertFor = (target: string): NewOutboxItem => ({
  event_type: "MR_DIVERTED",
  occurred_at: "2026-12-07T05:00:00.000Z",
  payload: { route_stop_target_id: target, divert_reason: "Clinic closed" },
});

async function reject(db: SqlDatabase, clientUuid: string, code: string, retryable = false, now = NOW) {
  await markOutboxInFlight(db, [clientUuid]);
  await markOutboxResult(db, [{ client_uuid: clientUuid, status: "REJECTED", error_code: code as never, retryable }], now);
}

/**
 * A realistic day on the phone: a visit the server rejected for good, a divert rejected by a server fault, a visit
 * held back by an automatic retry delay, a background DLP record, 12 queued GPS pings and 3 failed ones.
 */
async function seedDay(db: SqlDatabase) {
  await seedTodayRoute(db);
  const clock = { newUuid, now: tickingClock() };
  const closed = await enqueueOutboxItem(db, visitFor(TARGET_RAO), clock);
  const divert = await enqueueOutboxItem(db, divertFor(TARGET_SHETTY), clock);
  const delayed = await enqueueOutboxItem(db, visitFor(TARGET_SHETTY), clock);
  await enqueueOutboxItem(db, outboxFixture(3), clock);
  const pings: string[] = [];
  for (let i = 0; i < 15; i += 1) pings.push(await enqueueOutboxItem(db, outboxFixture(4), clock));

  await reject(db, closed, "TARGET_ALREADY_CLOSED");
  await reject(db, divert, "INTERNAL_ERROR");
  await reject(db, delayed, "INTERNAL_ERROR", true, NOW);
  for (const ping of pings.slice(0, 3)) await reject(db, ping, "VALIDATION_FAILED");
  return { closed, divert, delayed };
}

function row(over: Partial<OutboxInspectRow>): OutboxInspectRow {
  return {
    client_uuid: newUuid(),
    event_type: "VISIT_SUBMISSION",
    sync_status: "PENDING",
    attempt_count: 0,
    next_retry_at: null,
    created_at: "2026-12-07T05:00:00.000Z",
    occurred_at: "2026-12-07T05:00:00.000Z",
    last_error: null,
    subject: { type: "DOCTOR", name: "Dr. Anita Rao" },
    ...over,
  };
}

const inspection = (rows: OutboxInspectRow[], gps = { waiting: 0, failed: 0 }): OutboxInspection => ({ rows, gps });

function controllerOver(db: SqlDatabase) {
  const states: SyncIssuesState[] = [];
  const controller = createSyncIssuesController({ getDb: async () => db, now: () => NOW, onChange: (state) => states.push(state) });
  return { controller, states };
}

function acceptingFlusher(db: SqlDatabase, batches: SyncItem[][]) {
  return new OutboxFlusher({
    getDb: async () => db,
    newUuid,
    now: () => NOW,
    postBatch: async (items) => {
      batches.push(items);
      return { results: items.map((item) => ({ client_uuid: item.client_uuid, status: "ACCEPTED" as const })) };
    },
  });
}

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return walk(path);
    return entry.name.endsWith(".ts") || entry.name.endsWith(".tsx") ? [path] : [];
  });
}

describe("Sync Issues mapper over the real outbox", () => {
  it("lists rejected field records first, waiting ones second, and folds GPS pings into summary lines", async () => {
    const db = await freshDb();
    const ids = await seedDay(db);
    const view = buildSyncIssues(await inspectOutbox(db), { isOnline: true, now: NOW });

    assert.deepEqual(view.counts, { needsAttention: 2, waiting: 1, gps: 15 });
    assert.equal(view.allSynced, false);
    assert.deepEqual(view.attention.map((item) => item.id).sort(), [ids.closed, ids.divert].sort());

    const closed = view.attention.find((item) => item.id === ids.closed);
    assert.equal(closed?.title, "Doctor Visit");
    assert.equal(closed?.subtitle, "Dr. Anita Rao");
    assert.deepEqual(closed?.status, { label: "Rejected", tone: "error" });
    assert.equal(closed?.headline, REJECTED_HEADLINE);
    assert.match(closed?.detail ?? "", /already closed/);
    assert.match(closed?.detail ?? "", /Contact your ASM/);
    assert.equal(closed?.reference, "TARGET_ALREADY_CLOSED");
    assert.equal(closed?.canRetry, false);

    const divert = view.attention.find((item) => item.id === ids.divert);
    assert.equal(divert?.title, "Divert Stop");
    assert.equal(divert?.subtitle, "Dr. Vikram Shetty");
    assert.deepEqual(divert?.status, { label: "Needs retry", tone: "warning" });
    assert.equal(divert?.canRetry, true);

    const delayed = view.waiting[0];
    assert.equal(delayed?.id, ids.delayed);
    assert.equal(delayed?.status.label, "Retrying");
    assert.match(delayed?.nextRetryText ?? "", /^Next automatic try at \d{1,2}:\d{2} (AM|PM)$/);

    assert.deepEqual(
      view.background.map((line) => line.text),
      [
        "3 background location pings failed — your visits are not affected",
        "12 background location pings queued",
        "1 background app record queued",
      ],
    );
    assert.ok(!view.waiting.some((item) => item.title === "Offline Record"), "background rows are never itemized");
  });

  it("never exposes payloads, coordinates or raw error text", async () => {
    const db = await freshDb();
    await seedDay(db);
    const live = JSON.stringify(buildSyncIssues(await inspectOutbox(db), { isOnline: true, now: NOW }));
    for (const leak of ["watermark_fix", "latitude", "19.07", "Doctor on leave", "Clinic closed", "payload", "SCREENSHOT"]) {
      assert.ok(!live.includes(leak), leak);
    }

    const raw = buildSyncIssues(
      inspection([
        row({ sync_status: "FAILED", last_error: "error: relation \"visits\" violates constraint visits_pkey at /app/src/db.ts:42" }),
        row({ sync_status: "PENDING", last_error: "TypeError: Cannot read properties of undefined (Bearer eyJhbGci)" }),
      ]),
      { isOnline: true, now: NOW },
    );
    const text = JSON.stringify(raw);
    for (const leak of ["relation", "visits_pkey", "/app/src", "TypeError", "Bearer", "eyJ"]) assert.ok(!text.includes(leak), leak);
    assert.equal(raw.attention[0]?.reference, null);
    assert.match(raw.attention[0]?.detail ?? "", /^The server could not accept this record\./);
  });

  it("humanizes event types and transport errors in plain English", () => {
    const view = buildSyncIssues(
      inspection([
        row({ event_type: "ROUTE_START", subject: null }),
        row({ event_type: "ROUTE_ENDED", subject: null, last_error: "NetworkError", attempt_count: 2 }),
        row({ event_type: "AD_HOC_STOP_ADDED", subject: { type: "CHEMIST", name: null }, last_error: "SessionExpiredError" }),
        row({ event_type: "VISIT_SUBMISSION", subject: { type: "CHEMIST", name: "Sri Ganesh Medicals" }, sync_status: "IN_FLIGHT" }),
        row({ event_type: "CREATE_DOCTOR", subject: { type: "DOCTOR", name: "Dr. New Joiner" }, sync_status: "FAILED", last_error: "CLIENT_UUID_CONFLICT" }),
        row({ event_type: "CREATE_CHEMIST", subject: { type: "CHEMIST", name: "Fresh Pharma" }, last_error: "NO_RESULT" }),
        row({ event_type: "CONSENT_RECORD", subject: { type: "DOCTOR", name: null } }),
      ]),
      { isOnline: true, now: NOW },
    );
    const byTitle = new Map([...view.attention, ...view.waiting].map((item) => [item.title, item]));
    assert.equal(byTitle.get("Start Route")?.headline, QUEUED_HEADLINE);
    assert.equal(byTitle.get("Start Route")?.attemptsText, "Not sent yet");
    assert.equal(byTitle.get("End Route")?.headline, OFFLINE_HEADLINE);
    assert.equal(byTitle.get("End Route")?.attemptsText, "Tried 2 times");
    assert.equal(byTitle.get("Ad-hoc Stop Request")?.headline, "Waiting for you to sign in again");
    assert.equal(byTitle.get("Chemist Audit")?.status.label, "Sending");
    assert.equal(byTitle.get("New Doctor")?.reference, "CLIENT_UUID_CONFLICT");
    assert.match(byTitle.get("New Doctor")?.detail ?? "", /Add it again from the Directory/);
    assert.match(byTitle.get("New Chemist")?.headline ?? "", /will resend automatically/);
    assert.ok(byTitle.has("Doctor Consent"));

    const offline = buildSyncIssues(inspection([row({})]), { isOnline: false, now: NOW });
    assert.equal(offline.waiting[0]?.headline, OFFLINE_HEADLINE);
  });

  it("is All Synced only when nothing at all is waiting", () => {
    const empty = buildSyncIssues(inspection([]), { isOnline: true, now: NOW });
    assert.equal(empty.allSynced, true);
    assert.equal(ALL_SYNCED_TITLE, "All Synced");
    assert.equal(buildSyncIssues(inspection([], { waiting: 1, failed: 0 }), { isOnline: true, now: NOW }).allSynced, false);
    assert.deepEqual(backoffRowIds(inspection([row({ next_retry_at: "2026-12-07T09:00:00.000Z" }), row({ next_retry_at: "2026-12-07T07:00:00.000Z" })]), NOW).length, 1);
  });
});

describe("Sync & Retry Now", () => {
  it("clears retry delays, re-queues server-fault rejections, runs the real flusher and re-reads the queue", async () => {
    const db = await freshDb();
    const ids = await seedDay(db);
    const batches: SyncItem[][] = [];
    const flusher = acceptingFlusher(db, batches);
    const { controller, states } = controllerOver(db);

    await controller.refresh();
    assert.equal(states.at(-1)?.status, "ready");
    let syncs = 0;
    await controller.syncNow(() => {
      syncs += 1;
      return flusher.flushNow();
    });

    assert.equal(syncs, 1);
    const sent = new Set(batches.flat().map((item) => item.client_uuid));
    assert.ok(sent.has(ids.divert), "INTERNAL_ERROR rejection was re-queued and sent");
    assert.ok(sent.has(ids.delayed), "the retry delay was cleared");
    assert.ok(!sent.has(ids.closed), "a final rejection is never re-sent");

    const state = controller.getState();
    assert.equal(state.syncing, false);
    assert.ok(states.some((s) => s.syncing), "the button showed progress");
    const view = buildSyncIssues(state.inspection ?? inspection([]), { isOnline: true, now: NOW });
    assert.deepEqual(view.attention.map((item) => item.id), [ids.closed], "the rejected visit stays on the phone");
    assert.deepEqual(view.waiting, []);
    assert.deepEqual(view.background.map((line) => line.key), ["gps-failed"]);
  });

  it("reaches All Synced once everything is accepted", async () => {
    const db = await freshDb();
    const clock = { newUuid, now: tickingClock() };
    await enqueueOutboxItem(db, visitFor(TARGET_RAO), clock);
    for (let i = 0; i < 4; i += 1) await enqueueOutboxItem(db, outboxFixture(4), clock);
    const flusher = acceptingFlusher(db, []);
    const { controller } = controllerOver(db);
    await controller.refresh();
    assert.equal(buildSyncIssues(controller.getState().inspection ?? inspection([]), { isOnline: true, now: NOW }).allSynced, false);
    await controller.syncNow(() => flusher.flushNow());
    assert.equal(buildSyncIssues(controller.getState().inspection ?? inspection([]), { isOnline: true, now: NOW }).allSynced, true);
  });

  it("Retry re-sends only a retryable rejection, and one sync at a time", async () => {
    const db = await freshDb();
    const ids = await seedDay(db);
    const { controller } = controllerOver(db);
    await controller.refresh();

    let syncs = 0;
    const sync = async () => {
      syncs += 1;
    };
    await controller.retry(ids.closed, sync);
    assert.equal(syncs, 0, "a final rejection has no Retry");

    await controller.retry(ids.divert, sync);
    assert.equal(syncs, 1);
    const divert = controller.getState().inspection?.rows.find((r) => r.client_uuid === ids.divert);
    assert.equal(divert?.sync_status, "PENDING");
    assert.equal(controller.getState().retryingId, null);

    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const slow = async () => {
      syncs += 1;
      await gate;
    };
    const first = controller.syncNow(slow);
    const second = controller.syncNow(slow);
    await second;
    release();
    await first;
    assert.equal(syncs, 2, "the second tap joined nothing and sent nothing");
  });

  it("a sync that throws still re-reads the queue; an unreadable queue shows the error state", async () => {
    const db = await freshDb();
    await seedDay(db);
    const { controller } = controllerOver(db);
    await controller.syncNow(async () => {
      throw new Error("boom");
    });
    assert.equal(controller.getState().status, "ready");
    assert.equal(controller.getState().syncing, false);

    const broken = createSyncIssuesController({
      getDb: async () => {
        throw new Error("database is locked");
      },
      onChange: () => undefined,
    });
    await broken.refresh();
    assert.equal(broken.getState().status, "error");
  });
});

describe("Sync Issues wiring and privacy", () => {
  const read = (path: string) => readFileSync(path, "utf8");

  it("the Home sync pill and the Profile Sync Status row open the sheet that renders SyncIssuesModal", () => {
    const topBar = read(join(src, "features", "home", "home-top-bar.tsx"));
    assert.match(topBar, /onPress=\{\(\) => setSyncOpen\(true\)\}/);
    assert.match(topBar, /<SyncStatusSheet visible=\{syncOpen\}/);
    const profile = read(join(src, "app", "(mr)", "(tabs)", "profile.tsx"));
    assert.match(profile, /onPress=\{\(\) => setSyncOpen\(true\)\}/);
    assert.match(profile, /<SyncStatusSheet/);
    const sheet = read(join(src, "features", "home", "sync-status-sheet.tsx"));
    assert.match(sheet, /<SyncIssuesModal/);
    assert.match(sheet, /useSyncIssues\(visible, onRefreshNow\)/);
  });

  it("the Activity Logs route no longer renders ComingSoon", () => {
    assert.doesNotMatch(read(join(src, "app", "(mr)", "activity-logs.tsx")), /ComingSoon/);
  });

  it("never deletes outbox rows and never references private fields", () => {
    const files = [...walk(join(src, "features", "sync")), join(src, "storage", "outbox-inspect.ts"), join(src, "features", "home", "sync-status-sheet.tsx")];
    assert.ok(files.length >= 7);
    for (const file of files) {
      const source = read(file);
      assert.doesNotMatch(source, PRIVATE, file);
      assert.doesNotMatch(source, /DELETE\s+FROM|DROP\s+TABLE/i, file);
    }
  });
});
