import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { NewOutboxItem } from "../../src/storage/outbox";
import type { SqliteDriver } from "../../src/storage/database";
import type { SecureKeyValueStore } from "../../src/storage/secure-vault";
import type { ClosableSqlDatabase } from "../../src/storage/sql";

/** node:sqlite behind the same narrow interface expo-sqlite is adapted to on device. */
export function wrapNodeSqlite(path: string): ClosableSqlDatabase {
  const db = new DatabaseSync(path);
  return {
    databasePath: path,
    execAsync: async (source) => {
      db.exec(source);
    },
    runAsync: async (source, params) => ({ changes: Number(db.prepare(source).run(...(params as SQLInputValue[])).changes) }),
    getAllAsync: async <T>(source: string, params: (string | number | null)[]) =>
      db.prepare(source).all(...(params as SQLInputValue[])) as T[],
    getFirstAsync: async <T>(source: string, params: (string | number | null)[]) =>
      (db.prepare(source).get(...(params as SQLInputValue[])) ?? null) as T | null,
    closeAsync: async () => {
      if (db.isOpen) db.close();
    },
  };
}

export const SIDECARS = ["", "-wal", "-shm", "-journal"] as const;

/** File-backed driver in a temp directory, so tests can assert the .db / -wal / -shm files really disappear. */
export function createTempSqliteDriver() {
  const dir = mkdtempSync(join(tmpdir(), "dravya-mobile-"));
  const excluded: string[] = [];
  const opened: ClosableSqlDatabase[] = [];
  const driver: SqliteDriver = {
    open: async (name) => {
      const db = wrapNodeSqlite(join(dir, name));
      opened.push(db);
      return db;
    },
    deleteDatabaseFiles: async (name) => {
      for (const suffix of SIDECARS) rmSync(join(dir, `${name}${suffix}`), { force: true });
    },
    excludeFromBackup: async (path) => {
      excluded.push(path);
    },
  };
  return {
    dir,
    driver,
    excluded,
    fileExists: (name: string) => existsSync(join(dir, name)),
    /** Windows cannot delete files that still have an open SQLite handle. */
    cleanup: async () => {
      for (const db of opened) await db.closeAsync();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

export function createMemorySecureStore(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  const store: SecureKeyValueStore = {
    getItem: async (key) => map.get(key) ?? null,
    setItem: async (key, value) => {
      map.set(key, value);
    },
    deleteItem: async (key) => {
      map.delete(key);
    },
  };
  return { store, map };
}

export const nodeRandomBytes = async (count: number) => new Uint8Array(randomBytes(count));
export const newUuid = () => randomUUID();

export const REFRESH_TOKEN_1 = "r1-".padEnd(43, "a");
export const REFRESH_TOKEN_2 = "r2-".padEnd(43, "b");

export function safeUser(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: "6f1c0a4e-2b1d-4c1e-9f3a-1b2c3d4e5f60",
    employee_code: "DHC26MRA001",
    full_name: "Asha Patil",
    email: "asha@example.com",
    phone: "+919876543210",
    role: "MR",
    status: "ACTIVE",
    manager_id: "7a2d1b5f-3c2e-4d2f-8a4b-2c3d4e5f6071",
    must_change_password: false,
    created_at: "2026-11-01T09:00:00.000Z",
    ...overrides,
  };
}

export function bootstrap(userId = safeUser().id as string) {
  return {
    user: { id: userId, employee_code: "DHC26MRA001", full_name: "Asha Patil", role: "MR", status: "ACTIVE" },
    territory: {
      scope: "AREAS",
      state_count: 1,
      region_count: 1,
      zone_count: 1,
      assigned_area_count: 0,
      is_benched: true,
      areas: [],
    },
    consent: { latest: null, by_type: { DATA_PROCESSING: null, WHATSAPP_MEDICAL_UPDATES: null } },
    unread_notification_count: 0,
  };
}

const TARGET = "0b7f2a9c-4d3e-4f5a-8b6c-7d8e9f0a1b2c";

/** One valid outbox item per priority tier in SYNC_EVENT_PRIORITY (1 = visit … 4 = ping). */
export function outboxFixture(priority: 1 | 2 | 3 | 4, occurredAt = "2026-12-07T05:00:00.000Z"): NewOutboxItem {
  switch (priority) {
    case 1:
      return {
        event_type: "VISIT_SUBMISSION",
        occurred_at: occurredAt,
        payload: {
          route_stop_target_id: TARGET,
          status: "DID_NOT_MEET",
          met: false,
          did_not_meet_reason: "Doctor on leave",
          watermark_fix: { latitude: 19.07, longitude: 72.87, accuracy_meters: 10, captured_at: occurredAt },
          answers: [],
        },
      };
    case 2:
      return { event_type: "MR_DIVERTED", occurred_at: occurredAt, payload: { route_stop_target_id: TARGET, divert_reason: "Clinic closed" } };
    case 3:
      return { event_type: "DLP_INCIDENT", occurred_at: occurredAt, payload: { incident_type: "SCREENSHOT", screen_name: "home" } };
    case 4:
      return {
        event_type: "LOCATION_PING",
        occurred_at: occurredAt,
        payload: { latitude: 19.07, longitude: 72.87, accuracy_meters: 12, platform: "ANDROID" },
      };
  }
}

export function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
