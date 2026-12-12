import type { CreateChemistRequest, CreateDoctorRequest, SyncItem } from "@dravya/shared";
import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";
import { ApiError, NetworkError } from "../src/api/errors";
import { buildConsentRecords } from "../src/features/directory/add-entity";
import { mergeWithPreviews, previewsFromRows } from "../src/features/directory/pending-previews";
import { submitEntity, type SubmitDeps, type SubmitTarget } from "../src/features/directory/submit-entity";
import { runMigrations } from "../src/storage/database";
import {
  countPendingEntitySubmissions,
  ENTITY_OUTBOX_PRIORITY,
  enqueueEntitySubmission,
  listEntityPreviewRows,
  peekDueEntitySubmissions,
  type QueuedEntity,
} from "../src/storage/entity-outbox";
import { enqueueOutboxItem, peekOutboxBatch } from "../src/storage/outbox";
import type { SqlDatabase } from "../src/storage/sql";
import { flushEntityOutbox, type EntityFlushDeps } from "../src/sync/entity-flusher";
import { OutboxFlusher } from "../src/sync/outbox-flusher";
import { newUuid, outboxFixture, wrapNodeSqlite } from "./support/fakes";
import { MICRO_AREA_A } from "./support/directory-fixtures";

const NOW = new Date("2026-12-11T05:00:00.000Z");
const preview = { micro_area_name: "HAL 2nd Stage", area_id: null, area_code: "BLR-01", area_name: "Indiranagar", latitude: 12.97, longitude: 77.59 };

async function freshDb(): Promise<SqlDatabase> {
  const db = wrapNodeSqlite(":memory:");
  await runMigrations(db);
  return db;
}

function doctorRequest(clientUuid = newUuid()): CreateDoctorRequest & { client_uuid: string } {
  return {
    client_uuid: clientUuid,
    micro_area_id: MICRO_AREA_A,
    full_name: "Dr. Anita Rao",
    facility_type: "FRONT_DOOR",
    clinic_name: "Rao Heart Clinic",
    specialty: "Cardiologist",
    is_dispensing: false,
    address: "MG Road",
    latitude: 12.97,
    longitude: 77.59,
    pin_accuracy_meters: 9,
    gps_anchor_lat: 12.97,
    gps_anchor_lng: 77.59,
    gps_accuracy_meters: 9,
  };
}

function chemistRequest(clientUuid = newUuid()): CreateChemistRequest & { client_uuid: string } {
  return {
    client_uuid: clientUuid,
    micro_area_id: MICRO_AREA_A,
    name: "Sri Sai Medicals",
    owner_name: "Ramesh",
    customer_status: "EXISTING",
    address: "4th Cross",
    latitude: 12.97,
    longitude: 77.59,
    pin_accuracy_meters: 7,
    gps_anchor_lat: 12.97,
    gps_anchor_lng: 77.59,
    gps_accuracy_meters: 7,
  };
}

/** Rows shaped like an older build's (it still asked WhatsApp consent), so legacy replays stay covered. */
const queuedDoctor = (request = doctorRequest()): QueuedEntity => ({ kind: "doctor", request, consent: { data_processing: true, whatsapp_medical_updates: true }, preview });
const queuedChemist = (request = chemistRequest()): QueuedEntity => ({ kind: "chemist", request, consent: { data_processing: true, whatsapp_medical_updates: false }, preview });

/** Same wiring as services/runtime.ts: consent rows become CONSENT_RECORD sync items inside the SYNCED transaction. */
function flushDeps(overrides: Partial<EntityFlushDeps> = {}): EntityFlushDeps & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    createDoctor: async (body) => {
      calls.push(`doctor:${body.client_uuid}`);
      return { id: "d0d0d0d0-d0d0-4d0d-8d0d-d0d0d0d0d0d0" };
    },
    createChemist: async (body) => {
      calls.push(`chemist:${body.client_uuid}`);
      return { id: "c0c0c0c0-c0c0-4c0c-8c0c-c0c0c0c0c0c0" };
    },
    queueConsent: async (tx, target, consent) => {
      for (const payload of buildConsentRecords(target, { dataProcessing: consent.data_processing, whatsappMedicalUpdates: consent.whatsapp_medical_updates })) {
        await enqueueOutboxItem(tx, { event_type: "CONSENT_RECORD", occurred_at: NOW.toISOString(), payload }, { newUuid });
      }
    },
    now: () => NOW,
    ...overrides,
  };
}

const statusOf = async (db: SqlDatabase, clientUuid: string) =>
  db.getFirstAsync<{ sync_status: string; last_error: string | null; next_retry_at: string | null; attempt_count: number }>(
    "SELECT sync_status, last_error, next_retry_at, attempt_count FROM local_outbox_queue WHERE client_uuid = ?",
    [clientUuid],
  );

describe("encrypted entity outbox (CREATE_DOCTOR / CREATE_CHEMIST)", () => {
  it("stores a validated submission once per client_uuid and never feeds it to POST /api/sync/batch", async () => {
    const db = await freshDb();
    const entity = queuedDoctor();
    assert.equal(await enqueueEntitySubmission(db, entity, NOW), true);
    assert.equal(await enqueueEntitySubmission(db, entity, NOW), false, "a double tap / fallback replay keeps the first row");

    const row = await db.getFirstAsync<{ event_type: string; priority: number; sync_status: string }>(
      "SELECT event_type, priority, sync_status FROM local_outbox_queue WHERE client_uuid = ?",
      [entity.request.client_uuid],
    );
    assert.deepEqual({ ...row }, { event_type: "CREATE_DOCTOR", priority: ENTITY_OUTBOX_PRIORITY, sync_status: "PENDING" });
    assert.equal((await peekOutboxBatch(db, 100, NOW)).length, 0, "sync batch stays restricted to the TRD event types");
    assert.equal(await countPendingEntitySubmissions(db), 1);
    await assert.rejects(db.runAsync("DELETE FROM local_outbox_queue", []), /append-only/);
  });

  it("refuses a payload that breaks the shared contract (e.g. a pin shifted off its live GPS anchor)", async () => {
    const db = await freshDb();
    const bad = queuedDoctor({ ...doctorRequest(), latitude: 12.97025 });
    await assert.rejects(enqueueEntitySubmission(db, bad, NOW));
    assert.equal(await countPendingEntitySubmissions(db), 0);
  });

  it("shows queued rows instantly as Pending Sync previews, deduped once the server row arrives", async () => {
    const db = await freshDb();
    const doctorEntity = queuedDoctor();
    const chemistEntity = queuedChemist();
    await enqueueEntitySubmission(db, doctorEntity, NOW);
    await enqueueEntitySubmission(db, chemistEntity, new Date(NOW.getTime() + 1));
    const previews = previewsFromRows(await listEntityPreviewRows(db, NOW));
    assert.equal(previews.doctors.length, 1);
    assert.equal(previews.chemists.length, 1);
    const [pending] = previews.doctors;
    assert.equal(pending?.id, doctorEntity.request.client_uuid);
    assert.equal(pending?.status, "PENDING_APPROVAL");
    assert.deepEqual(pending?.localSync, { state: "PENDING_SYNC", reason: null });
    assert.equal(pending?.microAreaName, "HAL 2nd Stage");
    assert.equal(previews.chemists[0]?.customerStatus, "EXISTING");

    const serverRow = { id: "11111111-2222-4333-8444-555555555555" };
    assert.deepEqual(mergeWithPreviews([serverRow], new Set([doctorEntity.request.client_uuid]), previews.doctors as never[]), [serverRow]);
  });
});

describe("entity flusher -> POST /api/doctors | /api/chemists (client_uuid idempotency)", () => {
  it("replays oldest first with the same client_uuid, queues consent and marks SYNCED", async () => {
    const db = await freshDb();
    const doctorEntity = queuedDoctor();
    const chemistEntity = queuedChemist();
    await enqueueEntitySubmission(db, doctorEntity, NOW);
    await enqueueEntitySubmission(db, chemistEntity, new Date(NOW.getTime() + 1));
    let refreshed = 0;
    const deps = flushDeps({ onSynced: () => (refreshed += 1) });

    const result = await flushEntityOutbox(db, deps, new AbortController().signal);
    assert.deepEqual(result, { sent: 2, synced: 2, failed: 0, stopReason: "DRAINED" });
    assert.deepEqual(deps.calls, [`doctor:${doctorEntity.request.client_uuid}`, `chemist:${chemistEntity.request.client_uuid}`]);
    assert.equal((await statusOf(db, doctorEntity.request.client_uuid))?.sync_status, "SYNCED");
    assert.equal(refreshed, 1);

    const consentItems = await peekOutboxBatch(db, 100, NOW);
    assert.equal(consentItems.length, 4, "a legacy row replays both of its consent decisions");
    assert.ok(consentItems.every((item) => item.event_type === "CONSENT_RECORD"));
    assert.equal(await countPendingEntitySubmissions(db), 0);
  });

  it("a row queued by this build (single DPDP checkbox) replays exactly one DATA_PROCESSING consent", async () => {
    const db = await freshDb();
    const entity: QueuedEntity = { kind: "doctor", request: doctorRequest(), consent: { data_processing: true }, preview };
    await enqueueEntitySubmission(db, entity, NOW);
    const result = await flushEntityOutbox(db, flushDeps(), new AbortController().signal);
    assert.equal(result.synced, 1);
    const consentItems = await peekOutboxBatch(db, 100, NOW);
    assert.equal(consentItems.length, 1);
    assert.equal(consentItems[0]!.event_type, "CONSENT_RECORD");
  });

  it("marks a 4xx verdict FAILED with the server code, and the preview explains it", async () => {
    const db = await freshDb();
    const entity = queuedDoctor();
    await enqueueEntitySubmission(db, entity, NOW);
    const deps = flushDeps({
      createDoctor: async () => {
        throw new ApiError(400, "LINK_OUT_OF_RANGE");
      },
    });
    const result = await flushEntityOutbox(db, deps, new AbortController().signal);
    assert.equal(result.failed, 1);
    const row = await statusOf(db, entity.request.client_uuid);
    assert.equal(row?.sync_status, "FAILED");
    assert.equal(row?.last_error, "LINK_OUT_OF_RANGE");
    const [preview] = previewsFromRows(await listEntityPreviewRows(db, NOW)).doctors;
    assert.equal(preview?.localSync?.state, "SYNC_FAILED");
    assert.ok((preview?.localSync?.reason ?? "").length > 0);
    assert.equal((await peekOutboxBatch(db, 100, NOW)).length, 0, "no consent for a refused entity");
  });

  it("puts the row back on a network drop and stops; 5xx backs off until the retry is due", async () => {
    const db = await freshDb();
    const entity = queuedDoctor();
    await enqueueEntitySubmission(db, entity, NOW);

    const offline = await flushEntityOutbox(
      db,
      flushDeps({
        createDoctor: async () => {
          throw new NetworkError(false);
        },
      }),
      new AbortController().signal,
    );
    assert.equal(offline.stopReason, "NETWORK");
    assert.equal((await statusOf(db, entity.request.client_uuid))?.sync_status, "PENDING");
    assert.equal((await peekDueEntitySubmissions(db, NOW)).length, 1, "due again immediately");

    const serverDown = await flushEntityOutbox(
      db,
      flushDeps({
        createDoctor: async () => {
          throw new ApiError(503, "UNAVAILABLE");
        },
      }),
      new AbortController().signal,
    );
    assert.equal(serverDown.stopReason, "SERVER");
    const row = await statusOf(db, entity.request.client_uuid);
    assert.equal(row?.sync_status, "PENDING");
    assert.equal(row?.attempt_count, 2);
    assert.ok((row?.next_retry_at ?? "") > NOW.toISOString());
    assert.equal((await peekDueEntitySubmissions(db, NOW)).length, 0, "not due until the backoff passes");
  });
});

describe("OutboxFlusher: jittered reconnect flush drains entities before the sync batch", () => {
  it("waits the 1–5 s jitter, creates the entity, then posts its consent rows in the same cycle", async () => {
    const db = await freshDb();
    const entity = queuedChemist();
    await enqueueEntitySubmission(db, entity, NOW);
    const deps = flushDeps();
    const posted: SyncItem[][] = [];
    const flusher = new OutboxFlusher({
      getDb: async () => db,
      postBatch: async (items) => {
        posted.push(items);
        return { results: items.map((item) => ({ client_uuid: item.client_uuid, status: "ACCEPTED" as const })) };
      },
      flushEntities: (tx, signal) => flushEntityOutbox(tx, deps, signal),
      random: () => 0.25,
      now: () => NOW,
    });

    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      const delay = flusher.scheduleReconnectFlush();
      assert.equal(delay, 2000);
      mock.timers.tick(1999);
      assert.deepEqual(deps.calls, [], "nothing is sent before the jitter elapses");
      mock.timers.tick(1);
    } finally {
      mock.timers.reset();
    }
    const result = await flusher.flushNow();
    assert.equal(result.entitiesSynced, 1);
    assert.deepEqual(deps.calls, [`chemist:${entity.request.client_uuid}`]);
    assert.equal(posted.length, 1);
    assert.ok(posted[0]!.every((item) => item.event_type === "CONSENT_RECORD"));
    assert.equal(posted[0]!.length, 2);
  });

  it("stops before the sync batch when the entity replay hits a network drop", async () => {
    const db = await freshDb();
    await enqueueEntitySubmission(db, queuedDoctor(), NOW);
    await enqueueOutboxItem(db, outboxFixture(2), { newUuid });
    let posts = 0;
    const flusher = new OutboxFlusher({
      getDb: async () => db,
      postBatch: async () => {
        posts += 1;
        return { results: [] };
      },
      flushEntities: (tx, signal) =>
        flushEntityOutbox(
          tx,
          flushDeps({
            createDoctor: async () => {
              throw new NetworkError(false);
            },
          }),
          signal,
        ),
    });
    const result = await flusher.flushNow();
    assert.equal(result.stopReason, "NETWORK");
    assert.equal(posts, 0);
  });
});

describe("Submit for Approval: online first, encrypted outbox fallback", () => {
  const target = (request = doctorRequest()): SubmitTarget => ({
    kind: "doctor",
    request,
    consent: { dataProcessing: true },
    preview,
  });

  function deps(db: SqlDatabase, overrides: Partial<SubmitDeps> = {}): SubmitDeps & { consentQueued: string[] } {
    const consentQueued: string[] = [];
    return {
      consentQueued,
      getDb: async () => db,
      isOnline: async () => true,
      createDoctor: async () => ({ id: "d0d0d0d0-d0d0-4d0d-8d0d-d0d0d0d0d0d0" }),
      createChemist: async () => ({ id: "c0c0c0c0-c0c0-4c0c-8c0c-c0c0c0c0c0c0" }),
      queueConsent: async (entity) => {
        consentQueued.push(entity.id);
        return true;
      },
      now: () => NOW,
      ...overrides,
    };
  }

  it("online: creates straight away and queues consent; nothing lands in the outbox", async () => {
    const db = await freshDb();
    const d = deps(db);
    const outcome = await submitEntity(target(), d);
    assert.deepEqual(outcome, { status: "CREATED", id: "d0d0d0d0-d0d0-4d0d-8d0d-d0d0d0d0d0d0", consentQueued: true });
    assert.deepEqual(d.consentQueued, ["d0d0d0d0-d0d0-4d0d-8d0d-d0d0d0d0d0d0"]);
    assert.equal(await countPendingEntitySubmissions(db), 0);
  });

  it("zero signal: saves to the outbox without calling the API", async () => {
    const db = await freshDb();
    let calls = 0;
    const request = doctorRequest();
    const outcome = await submitEntity(
      target(request),
      deps(db, {
        isOnline: async () => false,
        createDoctor: async () => {
          calls += 1;
          return { id: "x" };
        },
      }),
    );
    assert.deepEqual(outcome, { status: "QUEUED", clientUuid: request.client_uuid });
    assert.equal(calls, 0);
    assert.equal(await countPendingEntitySubmissions(db), 1);
  });

  it("a request that dies in transit (network, timeout, 5xx) falls back to the outbox with the same client_uuid", async () => {
    for (const failure of [new NetworkError(true), new ApiError(408, "TIMEOUT"), new ApiError(502, "BAD_GATEWAY"), new ApiError(429, "RATE_LIMITED")]) {
      const db = await freshDb();
      const request = doctorRequest();
      const outcome = await submitEntity(
        target(request),
        deps(db, {
          createDoctor: async () => {
            throw failure;
          },
        }),
      );
      assert.equal(outcome.status, "QUEUED", `${failure.constructor.name} queues`);
      const [row] = await peekDueEntitySubmissions(db, NOW);
      assert.equal(row?.client_uuid, request.client_uuid);
    }
  });

  it("a 4xx verdict reaches the form and nothing is queued", async () => {
    const db = await freshDb();
    await assert.rejects(
      submitEntity(
        target(),
        deps(db, {
          createDoctor: async () => {
            throw new ApiError(400, "VALIDATION_ERROR");
          },
        }),
      ),
      (err: unknown) => err instanceof ApiError && err.code === "VALIDATION_ERROR",
    );
    assert.equal(await countPendingEntitySubmissions(db), 0);
  });
});
