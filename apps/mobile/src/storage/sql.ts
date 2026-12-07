export type SqlValue = string | number | null;

/**
 * The subset of expo-sqlite's SQLiteDatabase the storage layer depends on. Keeping it this narrow lets the same
 * SQL (migrations, triggers, outbox queries) run under node:sqlite in unit tests.
 */
export type SqlDatabase = {
  execAsync(source: string): Promise<void>;
  runAsync(source: string, params: SqlValue[]): Promise<{ changes: number }>;
  getAllAsync<T>(source: string, params: SqlValue[]): Promise<T[]>;
  getFirstAsync<T>(source: string, params: SqlValue[]): Promise<T | null>;
};

export type ClosableSqlDatabase = SqlDatabase & {
  readonly databasePath: string;
  closeAsync(): Promise<void>;
};
