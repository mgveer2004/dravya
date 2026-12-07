import { Directory, File } from "expo-file-system";
import * as SQLite from "expo-sqlite";
import type { SqliteDriver } from "../storage/database";
import type { ClosableSqlDatabase } from "../storage/sql";
import { excludeDatabaseFromBackup } from "./backup-exclusion";

const SIDECARS = ["", "-wal", "-shm", "-journal"] as const;

const toFileUri = (path: string) => (path.startsWith("file://") ? path : `file://${path}`);

function wrap(db: SQLite.SQLiteDatabase): ClosableSqlDatabase {
  return {
    databasePath: db.databasePath,
    execAsync: (source) => db.execAsync(source),
    runAsync: async (source, params) => ({ changes: (await db.runAsync(source, params)).changes }),
    getAllAsync: (source, params) => db.getAllAsync(source, params),
    getFirstAsync: (source, params) => db.getFirstAsync(source, params),
    closeAsync: () => db.closeAsync(),
  };
}

export const expoSqliteDriver: SqliteDriver = {
  async open(name) {
    return wrap(await SQLite.openDatabaseAsync(name, { useNewConnection: true }));
  },

  async deleteDatabaseFiles(name) {
    try {
      await SQLite.deleteDatabaseAsync(name);
    } catch {
      // Missing file or a handle that is already closed; the file sweep below is the authority.
    }
    const directory = new Directory(toFileUri(SQLite.defaultDatabaseDirectory as string));
    for (const suffix of SIDECARS) {
      const file = new File(directory, `${name}${suffix}`);
      if (file.exists) file.delete();
    }
  },

  excludeFromBackup: excludeDatabaseFromBackup,
};
