/**
 * Secret storage for the session credentials and the SQLCipher key. The platform backend is expo-secure-store
 * (iOS Keychain with AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY, Android Keystore); see src/platform/secure-store.ts.
 * Values read from here must never be logged.
 */
export const VAULT_KEYS = {
  accessToken: "dravya.access_token",
  refreshToken: "dravya.refresh_token",
  sqlcipherKey: "dravya.sqlcipher_key",
  rememberedEmail: "dravya.remembered_email",
} as const;

export type SecureKeyValueStore = {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  deleteItem(key: string): Promise<void>;
};

export type SessionTokens = { accessToken: string; refreshToken: string };

export type SecureVault = {
  getAccessToken(): Promise<string | null>;
  getRefreshToken(): Promise<string | null>;
  /** Writes the refresh token first: if the app dies mid-write, the newest (single-use) refresh token survives. */
  setSessionTokens(tokens: SessionTokens): Promise<void>;
  clearSessionTokens(): Promise<void>;
  /** Returns the 256-bit SQLCipher key as 64 lowercase hex chars, generating it on first use. */
  getOrCreateSqlcipherKey(): Promise<string>;
  hasSqlcipherKey(): Promise<boolean>;
  /** Only after the database files are deleted; the next open generates a fresh key. */
  deleteSqlcipherKey(): Promise<void>;
  getRememberedEmail(): Promise<string | null>;
  setRememberedEmail(email: string | null): Promise<void>;
  clearSessionSecrets(options: { keepRememberedEmail: boolean }): Promise<void>;
};

export const SQLCIPHER_KEY_BYTES = 32;
export const SQLCIPHER_KEY_PATTERN = /^[0-9a-f]{64}$/;

const toHex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

export function createSecureVault(store: SecureKeyValueStore, randomBytes: (count: number) => Promise<Uint8Array>): SecureVault {
  let keyInFlight: Promise<string> | null = null;

  /** Deletes every key even if one deletion fails, then rethrows the first failure. */
  const deleteAll = async (keys: readonly string[]) => {
    const results = await Promise.allSettled(keys.map((key) => store.deleteItem(key)));
    const failed = results.find((r): r is PromiseRejectedResult => r.status === "rejected");
    if (failed) throw failed.reason;
  };

  const createKey = async (): Promise<string> => {
    const existing = await store.getItem(VAULT_KEYS.sqlcipherKey);
    if (existing && SQLCIPHER_KEY_PATTERN.test(existing)) return existing;

    const bytes = await randomBytes(SQLCIPHER_KEY_BYTES);
    if (bytes.length !== SQLCIPHER_KEY_BYTES) throw new Error("Secure random source returned the wrong number of bytes");
    const key = toHex(bytes);
    await store.setItem(VAULT_KEYS.sqlcipherKey, key);
    return key;
  };

  return {
    getAccessToken: () => store.getItem(VAULT_KEYS.accessToken),
    getRefreshToken: () => store.getItem(VAULT_KEYS.refreshToken),
    async setSessionTokens({ accessToken, refreshToken }) {
      await store.setItem(VAULT_KEYS.refreshToken, refreshToken);
      await store.setItem(VAULT_KEYS.accessToken, accessToken);
    },
    clearSessionTokens: () => deleteAll([VAULT_KEYS.accessToken, VAULT_KEYS.refreshToken]),
    getOrCreateSqlcipherKey() {
      // Concurrent first-launch callers must share one key, or the second write would orphan the database.
      keyInFlight ??= createKey().finally(() => {
        keyInFlight = null;
      });
      return keyInFlight;
    },
    async hasSqlcipherKey() {
      const key = await store.getItem(VAULT_KEYS.sqlcipherKey);
      return key !== null && SQLCIPHER_KEY_PATTERN.test(key);
    },
    deleteSqlcipherKey: () => store.deleteItem(VAULT_KEYS.sqlcipherKey),
    getRememberedEmail: () => store.getItem(VAULT_KEYS.rememberedEmail),
    async setRememberedEmail(email) {
      if (email === null || email.trim() === "") await store.deleteItem(VAULT_KEYS.rememberedEmail);
      else await store.setItem(VAULT_KEYS.rememberedEmail, email.trim());
    },
    clearSessionSecrets({ keepRememberedEmail }) {
      const keys: string[] = [VAULT_KEYS.accessToken, VAULT_KEYS.refreshToken, VAULT_KEYS.sqlcipherKey];
      if (!keepRememberedEmail) keys.push(VAULT_KEYS.rememberedEmail);
      return deleteAll(keys);
    },
  };
}
