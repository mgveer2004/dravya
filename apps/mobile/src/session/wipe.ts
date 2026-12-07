import type { DatabaseManager } from "../storage/database";
import type { SecureVault } from "../storage/secure-vault";

export type WipeReason = "USER_SUSPENDED" | "USER_EXITED" | "WEB_ONLY_ROLE" | "USER_LOGOUT";

export type WipeOptions = { keepRememberedEmail: boolean; reason: WipeReason };

export type WipeDeps = {
  database: Pick<DatabaseManager, "destroy">;
  vault: Pick<SecureVault, "clearSessionSecrets" | "clearSessionTokens">;
  /** Stops background location / heartbeat tasks so nothing writes to a database that is about to disappear. */
  stopBackgroundTasks: () => Promise<void>;
  /** Aborts any in-flight or scheduled outbox flush. */
  abortOutbox: () => void;
  /** Drops in-memory auth state and cached profile (React Query cache, session store). */
  clearMemory: () => void;
};

export type WipeOutcome = { reason: WipeReason; failures: string[] };

/**
 * Builds the kill-switch: wipes the device session permanently (no server key escrow).
 *
 * Every step runs even if an earlier one fails, and the function is idempotent: it can run before the database was
 * ever opened, and concurrent calls share a single wipe. Order matters: writers are stopped before the database
 * file is deleted, and the SQLCipher key is deleted together with the tokens so a leftover file stays unreadable.
 */
export function createWipeDeviceSession(deps: WipeDeps) {
  let inFlight: Promise<WipeOutcome> | null = null;

  const run = async ({ keepRememberedEmail, reason }: WipeOptions): Promise<WipeOutcome> => {
    const failures: string[] = [];
    const step = async (name: string, fn: () => unknown) => {
      try {
        await fn();
      } catch {
        failures.push(name);
      }
    };

    await step("abortOutbox", deps.abortOutbox);
    await step("stopBackgroundTasks", deps.stopBackgroundTasks);
    await step("destroyDatabase", () => deps.database.destroy());
    await step("clearSecrets", () => deps.vault.clearSessionSecrets({ keepRememberedEmail }));
    // Tokens are the session itself: retry them on their own if the combined delete failed.
    if (failures.includes("clearSecrets")) await step("clearTokens", () => deps.vault.clearSessionTokens());
    await step("clearMemory", deps.clearMemory);
    return { reason, failures };
  };

  return function wipeDeviceSession(options: WipeOptions): Promise<WipeOutcome> {
    inFlight ??= run(options).finally(() => {
      inFlight = null;
    });
    return inFlight;
  };
}

export type WipeDeviceSession = ReturnType<typeof createWipeDeviceSession>;

/**
 * Signs out after the refresh token is rejected (expired / revoked). Per the security standard, a bare 401 never
 * wipes local data: the encrypted database and its key stay so the same user's unsynced outbox survives re-login.
 * If a different user signs in next, the session controller deletes the database and key before reading anything.
 */
export function createSignOutPreservingData(deps: Pick<WipeDeps, "vault" | "abortOutbox" | "stopBackgroundTasks" | "clearMemory">) {
  return async (): Promise<void> => {
    try {
      deps.abortOutbox();
    } catch {
      // continue
    }
    await deps.stopBackgroundTasks().catch(() => undefined);
    await deps.vault.clearSessionTokens().catch(() => undefined);
    try {
      deps.clearMemory();
    } catch {
      // continue
    }
  };
}
