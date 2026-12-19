import type { ChemistDto, DoctorDto } from "../api/directory-models";
import { AccountSuspendedError, SessionExpiredError } from "../api/errors";
import { loadDirectorySnapshot, saveDirectorySnapshot } from "../storage/directory-cache";
import { listEntityPreviewRows, type EntityOutboxRow } from "../storage/entity-outbox";
import type { SqlDatabase } from "../storage/sql";

export type LoadedDirectory = { doctors: DoctorDto[]; chemists: ChemistDto[]; fetchedAt: string; fromCache: boolean };

export type DirectoryDataDeps = {
  getDb: () => Promise<SqlDatabase>;
  listDoctors: (signal?: AbortSignal) => Promise<DoctorDto[]>;
  listChemists: (signal?: AbortSignal) => Promise<ChemistDto[]>;
  now?: () => Date;
};

/**
 * Directory reads: live lists when reachable (saved to the encrypted snapshot), the last snapshot when offline, plus
 * the outbox rows that become local `Pending Sync` previews.
 */
export function createDirectoryData(deps: DirectoryDataDeps) {
  const now = deps.now ?? (() => new Date());
  return {
    async load(userId: string, signal?: AbortSignal): Promise<LoadedDirectory> {
      try {
        const [doctors, chemists] = await Promise.all([deps.listDoctors(signal), deps.listChemists(signal)]);
        const fetchedAt = now();
        await deps
          .getDb()
          .then((db) => saveDirectorySnapshot(db, userId, { doctors, chemists }, fetchedAt))
          .catch(() => undefined);
        return { doctors, chemists, fetchedAt: fetchedAt.toISOString(), fromCache: false };
      } catch (err) {
        if (err instanceof AccountSuspendedError || err instanceof SessionExpiredError) throw err;
        const cached = await deps
          .getDb()
          .then((db) => loadDirectorySnapshot(db, userId))
          .catch(() => null);
        if (cached) return { ...cached, fromCache: true };
        throw err;
      }
    },

    /** The last saved snapshot only, without touching the network. Null when nothing is cached for this user. */
    async loadCached(userId: string): Promise<LoadedDirectory | null> {
      const cached = await deps
        .getDb()
        .then((db) => loadDirectorySnapshot(db, userId))
        .catch(() => null);
      return cached ? { ...cached, fromCache: true } : null;
    },

    async previewRows(): Promise<EntityOutboxRow[]> {
      return listEntityPreviewRows(await deps.getDb(), now());
    },
  };
}

export type DirectoryData = ReturnType<typeof createDirectoryData>;
