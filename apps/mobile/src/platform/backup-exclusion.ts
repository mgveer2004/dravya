import { requireOptionalNativeModule } from "expo";
import { Platform } from "react-native";

type BackupExclusionModule = {
  excludeFromBackup(path: string): Promise<boolean>;
  isExcludedFromBackup(path: string): Promise<boolean>;
};

/** Local Expo module in modules/dravya-backup-exclusion (iOS only; Android relies on allowBackup=false). */
const native = Platform.OS === "ios" ? requireOptionalNativeModule<BackupExclusionModule>("DravyaBackupExclusion") : null;

export class BackupExclusionUnavailableError extends Error {
  constructor() {
    super("DravyaBackupExclusion native module is missing from this iOS build; rebuild the dev client");
    this.name = "BackupExclusionUnavailableError";
  }
}

const parentDirectory = (path: string) => path.replace(/\/+$/, "").replace(/\/[^/]*$/, "");

/**
 * Sets NSURLIsExcludedFromBackupKey on the database's directory (covering the -wal / -shm sidecars and any file
 * created later) and on the database file itself. Throws on iOS if the flag could not be applied.
 */
export async function excludeDatabaseFromBackup(databasePath: string): Promise<void> {
  if (Platform.OS !== "ios") return;
  if (!native) throw new BackupExclusionUnavailableError();

  const directory = parentDirectory(databasePath);
  if (directory !== "") await native.excludeFromBackup(directory);
  await native.excludeFromBackup(databasePath);
  if (!(await native.isExcludedFromBackup(databasePath))) {
    throw new Error("Failed to exclude the local database from iCloud / device backups");
  }
}
