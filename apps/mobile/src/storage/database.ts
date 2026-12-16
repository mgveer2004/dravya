import type { ClosableSqlDatabase, SqlDatabase } from "./sql";
import { SQLCIPHER_KEY_PATTERN, type SecureVault } from "./secure-vault";

export const DATABASE_NAME = "dravya.db";

/** Platform hooks (src/platform/sqlite-driver.ts on device, node:sqlite in tests). */
export type SqliteDriver = {
  open(name: string): Promise<ClosableSqlDatabase>;
  /** Deletes the database file and its -wal / -shm / -journal sidecars. Must succeed when nothing exists. */
  deleteDatabaseFiles(name: string): Promise<void>;
  /** Marks the database (and its directory) as excluded from device backups. */
  excludeFromBackup(databasePath: string): Promise<void>;
};

/**
 * Ordered, append-only migrations; index i upgrades PRAGMA user_version from i to i + 1.
 *
 * local_outbox_queue is append-only (TRD 5.1): rows are never deleted (the whole file goes on a kill-switch wipe),
 * and the item itself is immutable. SYNCED is terminal. FAILED can return to PENDING when a ROUTE_NOT_STARTED
 * rejection is recoverable (the route start is replayed ahead of it). Network failures and retryable rejections
 * move an IN_FLIGHT row back to PENDING.
 */
export const MIGRATIONS: readonly string[] = [
  `
  CREATE TABLE app_meta (
    key TEXT PRIMARY KEY NOT NULL,
    value_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE local_outbox_queue (
    client_uuid TEXT PRIMARY KEY NOT NULL,
    priority INTEGER NOT NULL CHECK (priority BETWEEN 1 AND 4),
    event_type TEXT NOT NULL,
    occurred_at TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    sync_status TEXT NOT NULL DEFAULT 'PENDING' CHECK (sync_status IN ('PENDING', 'IN_FLIGHT', 'SYNCED', 'FAILED')),
    attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
    next_retry_at TEXT,
    created_at TEXT NOT NULL,
    last_error TEXT
  );

  CREATE INDEX local_outbox_queue_dispatch_idx
    ON local_outbox_queue (sync_status, priority ASC, created_at ASC);

  CREATE TRIGGER local_outbox_queue_no_delete
    BEFORE DELETE ON local_outbox_queue
  BEGIN
    SELECT RAISE(ABORT, 'local_outbox_queue is append-only');
  END;

  CREATE TRIGGER local_outbox_queue_immutable_item
    BEFORE UPDATE OF client_uuid, priority, event_type, occurred_at, payload_json, created_at ON local_outbox_queue
  BEGIN
    SELECT RAISE(ABORT, 'local_outbox_queue items are immutable');
  END;

  CREATE TRIGGER local_outbox_queue_terminal_status
    BEFORE UPDATE ON local_outbox_queue
    WHEN OLD.sync_status IN ('SYNCED', 'FAILED')
  BEGIN
    SELECT RAISE(ABORT, 'local_outbox_queue row is already terminal');
  END;

  CREATE TRIGGER local_outbox_queue_attempts_monotonic
    BEFORE UPDATE OF attempt_count ON local_outbox_queue
    WHEN NEW.attempt_count < OLD.attempt_count
  BEGIN
    SELECT RAISE(ABORT, 'local_outbox_queue attempt_count cannot decrease');
  END;
  `,
  // v2 (Step 4.2): encrypted read caches. Both are mutable, rebuildable server mirrors (never the source of truth),
  // so unlike the outbox they are overwritten in place and pruned freely. Every row dies with the database file.
  `
  CREATE TABLE IF NOT EXISTS cached_morning_prefetch (
    ist_date TEXT NOT NULL CHECK (length(ist_date) = 10),
    user_id TEXT NOT NULL,
    fetched_at TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    PRIMARY KEY (user_id, ist_date)
  );

  CREATE TABLE IF NOT EXISTS cached_home_snapshots (
    user_id TEXT NOT NULL,
    snapshot_type TEXT NOT NULL CHECK (snapshot_type IN ('MR_KPI', 'ASM_HOME', 'NOTIFICATIONS', 'TERRITORY')),
    fetched_at TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    PRIMARY KEY (user_id, snapshot_type)
  );
  `,
  // v3 (Directory Pass 1): the last RLS-scoped doctor / chemist lists, so Add Doctor / Add Chemist can warn about
  // nearby duplicates and offer link partners with zero signal. CREATE_DOCTOR / CREATE_CHEMIST rows share
  // local_outbox_queue (and its append-only triggers) but flush to POST /api/doctors|chemists, never the sync batch.
  `
  CREATE TABLE IF NOT EXISTS cached_directory_snapshots (
    user_id TEXT NOT NULL,
    entity_type TEXT NOT NULL CHECK (entity_type IN ('DOCTORS', 'CHEMISTS')),
    fetched_at TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    PRIMARY KEY (user_id, entity_type)
  );

  CREATE INDEX IF NOT EXISTS local_outbox_queue_event_type_idx
    ON local_outbox_queue (event_type, sync_status, created_at);
  `,
  // v4 (Step 4.4): the Live Route Tracker's active state (armed stop, doorstep clocks, watermarks), one row per user,
  // so an app kill or reboot resumes mid-stop. Mutable and overwritten on every tracker step.
  `
  CREATE TABLE IF NOT EXISTS tracker_state (
    user_id TEXT PRIMARY KEY NOT NULL,
    route_plan_id TEXT NOT NULL,
    state_version INTEGER NOT NULL,
    state_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  `,
  // v5 (Step 4.5): offline visit-form metadata and crash-safe drafts. The caches are rebuildable server mirrors.
  // visit_form_drafts keeps the original form_opened_at for the life of the draft so closing the sheet cannot
  // restart the speed-tap clock. doctor_execution_meta is separate from the directory JSON snapshot.
  `
  CREATE TABLE IF NOT EXISTS doctor_execution_meta (
    doctor_id TEXT PRIMARY KEY NOT NULL,
    completed_visit_stage INTEGER NOT NULL DEFAULT 0 CHECK (completed_visit_stage BETWEEN 0 AND 10),
    is_dispensing_doctor INTEGER NOT NULL DEFAULT 0 CHECK (is_dispensing_doctor IN (0, 1)),
    has_whatsapp_number INTEGER NOT NULL DEFAULT 0 CHECK (has_whatsapp_number IN (0, 1))
  );

  CREATE TABLE IF NOT EXISTS product_catalog (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    category TEXT NOT NULL,
    default_competitors_json TEXT NOT NULL,
    is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1))
  );

  CREATE TABLE IF NOT EXISTS launch_surveys (
    id TEXT PRIMARY KEY NOT NULL,
    title TEXT NOT NULL,
    product_name TEXT NOT NULL,
    category_name TEXT NOT NULL,
    area_ids_json TEXT NOT NULL,
    starts_at TEXT NOT NULL,
    ends_at TEXT NOT NULL,
    completed_chemist_ids_json TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS visit_form_drafts (
    route_plan_id TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    entity_type TEXT NOT NULL CHECK (entity_type IN ('DOCTOR', 'CHEMIST')),
    form_opened_at TEXT NOT NULL,
    draft_json TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (route_plan_id, entity_id)
  );
  `,
  // v6: a FAILED outbox row may return to PENDING so a ROUTE_NOT_STARTED day can be replayed behind ROUTE_START.
  // SYNCED stays terminal. The payload columns stay immutable.
  `
  DROP TRIGGER IF EXISTS local_outbox_queue_terminal_status;
  CREATE TRIGGER local_outbox_queue_terminal_status
    BEFORE UPDATE ON local_outbox_queue
    WHEN OLD.sync_status = 'SYNCED'
      OR (OLD.sync_status = 'FAILED' AND NEW.sync_status <> 'PENDING')
  BEGIN
    SELECT RAISE(ABORT, 'local_outbox_queue row is already terminal');
  END;
  `,
  // v7 (Step 4.6): personal planner reminders, plus the last successful planner and performance payloads.
  `
  CREATE TABLE IF NOT EXISTS planner_personal_events (
    id TEXT PRIMARY KEY NOT NULL,
    event_date TEXT NOT NULL CHECK (length(event_date) = 10),
    title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
    event_time TEXT NULL CHECK (event_time IS NULL OR length(event_time) = 5),
    linked_entity_type TEXT NULL CHECK (linked_entity_type IS NULL OR linked_entity_type IN ('DOCTOR', 'CHEMIST')),
    linked_entity_id TEXT NULL,
    linked_entity_name TEXT NULL,
    note TEXT NULL CHECK (note IS NULL OR length(note) <= 2000),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    CHECK ((linked_entity_type IS NULL) = (linked_entity_id IS NULL))
  );

  CREATE INDEX IF NOT EXISTS planner_personal_events_date_idx
    ON planner_personal_events (event_date, event_time);

  CREATE TABLE IF NOT EXISTS planner_cache (
    user_id TEXT NOT NULL,
    cache_key TEXT NOT NULL,
    fetched_at TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    PRIMARY KEY (user_id, cache_key)
  );

  CREATE TABLE IF NOT EXISTS performance_cache (
    user_id TEXT NOT NULL,
    cache_key TEXT NOT NULL,
    fetched_at TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    PRIMARY KEY (user_id, cache_key)
  );
  `,
  // v8 (Step 4.6 polish): personal reminder category. Applied once via user_version; existing rows receive GENERAL.
  // Triggers reject any other value. SQLite ADD COLUMN has no IF NOT EXISTS on the builds we ship, so this stays
  // in its own version instead of being re-run.
  `
  ALTER TABLE planner_personal_events ADD COLUMN category TEXT NOT NULL DEFAULT 'GENERAL';

  CREATE TRIGGER planner_personal_events_category_insert
  BEFORE INSERT ON planner_personal_events
  WHEN NEW.category NOT IN ('ASM_MEETING', 'DOCTOR_FOLLOWUP', 'CHEMIST_VISIT', 'SAMPLE_DROP', 'GENERAL')
  BEGIN
    SELECT RAISE(ABORT, 'planner event category is not allowed');
  END;

  CREATE TRIGGER planner_personal_events_category_update
  BEFORE UPDATE OF category ON planner_personal_events
  WHEN NEW.category NOT IN ('ASM_MEETING', 'DOCTOR_FOLLOWUP', 'CHEMIST_VISIT', 'SAMPLE_DROP', 'GENERAL')
  BEGIN
    SELECT RAISE(ABORT, 'planner event category is not allowed');
  END;
  `,
  // v9: clinical catalog columns on product_catalog. Applied once via user_version. Existing rows keep their
  // name and category; the new columns default to empty so an older visit can still resolve a product id.
  `
  ALTER TABLE product_catalog ADD COLUMN product_code TEXT;
  ALTER TABLE product_catalog ADD COLUMN dosage_form TEXT;
  ALTER TABLE product_catalog ADD COLUMN therapy_area TEXT;
  ALTER TABLE product_catalog ADD COLUMN secondary_therapy_areas TEXT NOT NULL DEFAULT '[]';
  ALTER TABLE product_catalog ADD COLUMN composition TEXT;
  ALTER TABLE product_catalog ADD COLUMN tagline TEXT;
  ALTER TABLE product_catalog ADD COLUMN highlights TEXT NOT NULL DEFAULT '[]';
  ALTER TABLE product_catalog ADD COLUMN indications TEXT NOT NULL DEFAULT '[]';
  ALTER TABLE product_catalog ADD COLUMN specialty_pitches TEXT NOT NULL DEFAULT '[]';
  ALTER TABLE product_catalog ADD COLUMN usage_directions TEXT;
  ALTER TABLE product_catalog ADD COLUMN image_url TEXT;
  ALTER TABLE product_catalog ADD COLUMN display_order INTEGER NOT NULL DEFAULT 100;
  `,
];

export async function getUserVersion(db: SqlDatabase): Promise<number> {
  const row = await db.getFirstAsync<{ user_version: number }>("PRAGMA user_version", []);
  return row?.user_version ?? 0;
}

/** Applies pending migrations, each in its own transaction together with its user_version bump. */
export async function runMigrations(db: SqlDatabase): Promise<number> {
  let version = await getUserVersion(db);
  if (version > MIGRATIONS.length) {
    throw new Error(`Local database schema v${version} is newer than this app (v${MIGRATIONS.length})`);
  }
  while (version < MIGRATIONS.length) {
    const next = version + 1;
    await db.execAsync("BEGIN IMMEDIATE");
    try {
      await db.execAsync(MIGRATIONS[version] ?? "");
      await db.execAsync(`PRAGMA user_version = ${next}`);
      await db.execAsync("COMMIT");
    } catch (err) {
      await db.execAsync("ROLLBACK").catch(() => undefined);
      throw err;
    }
    version = next;
  }
  return version;
}

export class SqlcipherUnavailableError extends Error {
  constructor() {
    super("SQLCipher is not active in this build; refusing to store data unencrypted");
    this.name = "SqlcipherUnavailableError";
  }
}

export type DatabaseManager = {
  /** Opens (once) and returns the unlocked, migrated database. */
  get(): Promise<SqlDatabase>;
  isOpen(): boolean;
  close(): Promise<void>;
  /** Closes the handle and deletes the database files. Safe to call when nothing was ever opened. */
  destroy(): Promise<void>;
};

export type DatabaseManagerDeps = {
  driver: SqliteDriver;
  vault: Pick<SecureVault, "getOrCreateSqlcipherKey">;
  name?: string;
  /** True on device builds: verifies `PRAGMA cipher_version` so a misconfigured build never writes plaintext. */
  requireSqlcipher: boolean;
};

export function createDatabaseManager(deps: DatabaseManagerDeps): DatabaseManager {
  const name = deps.name ?? DATABASE_NAME;
  let handle: ClosableSqlDatabase | null = null;
  let opening: Promise<ClosableSqlDatabase> | null = null;
  /** Bumped by destroy(); an open() that started before a destroy() must not publish its handle. */
  let generation = 0;

  const unlock = async (db: ClosableSqlDatabase, keyHex: string) => {
    // PRAGMA cannot take bound parameters; the key is validated as exactly 64 hex chars before interpolation.
    if (!SQLCIPHER_KEY_PATTERN.test(keyHex)) throw new Error("Invalid SQLCipher key format");
    await db.execAsync(`PRAGMA key = "x'${keyHex}'"`);
    if (deps.requireSqlcipher) {
      const cipher = await db.getFirstAsync<{ cipher_version: string }>("PRAGMA cipher_version", []);
      if (!cipher?.cipher_version) throw new SqlcipherUnavailableError();
    }
    // Forces SQLCipher to decrypt page 1; throws "file is not a database" on a wrong key or corrupt file.
    await db.getFirstAsync("SELECT count(*) AS n FROM sqlite_master", []);
  };

  const openFresh = async (keyHex: string): Promise<ClosableSqlDatabase> => {
    let db = await deps.driver.open(name);
    try {
      await unlock(db, keyHex);
    } catch (err) {
      await db.closeAsync().catch(() => undefined);
      if (err instanceof SqlcipherUnavailableError) throw err;
      // Undecryptable (key lost with the old install, or corrupt): there is no escrow, so start a fresh database.
      await deps.driver.deleteDatabaseFiles(name);
      db = await deps.driver.open(name);
      await unlock(db, keyHex);
    }
    try {
      await db.execAsync("PRAGMA foreign_keys = ON");
      await db.execAsync("PRAGMA journal_mode = WAL");
      await runMigrations(db);
      await deps.driver.excludeFromBackup(db.databasePath);
      return db;
    } catch (err) {
      await db.closeAsync().catch(() => undefined);
      throw err;
    }
  };

  const open = async (): Promise<ClosableSqlDatabase> => {
    const startedAt = generation;
    const keyHex = await deps.vault.getOrCreateSqlcipherKey();
    const db = await openFresh(keyHex);
    if (startedAt !== generation) {
      await db.closeAsync().catch(() => undefined);
      throw new Error("Local database was wiped while opening");
    }
    handle = db;
    return db;
  };

  return {
    async get() {
      if (handle) return handle;
      opening ??= open().finally(() => {
        opening = null;
      });
      return opening;
    },
    isOpen: () => handle !== null,
    async close() {
      const current = handle;
      handle = null;
      if (current) await current.closeAsync();
    },
    async destroy() {
      generation += 1;
      const pending = opening;
      if (pending) await pending.catch(() => undefined);
      const current = handle;
      handle = null;
      if (current) await current.closeAsync().catch(() => undefined);
      await deps.driver.deleteDatabaseFiles(name);
    },
  };
}
