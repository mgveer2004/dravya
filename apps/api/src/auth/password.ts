import { randomBytes, randomInt, scrypt, timingSafeEqual, type ScryptOptions } from "node:crypto";

/** OWASP-recommended scrypt cost: N=2^15, r=8, p=1 (~32 MiB, tens of ms per hash). */
const COST = { N: 2 ** 15, r: 8, p: 1 } as const;
const KEY_BYTES = 64;
const SALT_BYTES = 16;
const MAX_MEMORY = 128 * 1024 * 1024;

/** Bounds on parameters read back from storage, so a tampered row cannot pin the CPU or RAM. */
const STORED_LIMITS = { minN: 2 ** 14, maxN: 2 ** 17, maxR: 16, maxP: 4, minKey: 32, maxKey: 128 } as const;

/** Excludes look-alikes 0 O o 1 l I i so temporary passwords survive being read aloud or retyped. */
const TEMPORARY_PASSWORD_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789";
export const TEMPORARY_PASSWORD_LENGTH = 14;

function derive(password: string, salt: Buffer, keyBytes: number, options: ScryptOptions): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password.normalize("NFKC"), salt, keyBytes, { ...options, maxmem: MAX_MEMORY }, (err, key) =>
      err ? reject(err) : resolve(key),
    );
  });
}

/** Returns `scrypt$N$r$p$<salt b64>$<key b64>` (format enforced by users_password_hash_format). */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  const key = await derive(password, salt, KEY_BYTES, COST);
  return ["scrypt", COST.N, COST.r, COST.p, salt.toString("base64"), key.toString("base64")].join("$");
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const [N, r, p] = parts.slice(1, 4).map(Number) as [number, number, number];
  const salt = Buffer.from(parts[4] ?? "", "base64");
  const expected = Buffer.from(parts[5] ?? "", "base64");

  const sane =
    Number.isInteger(N) && N >= STORED_LIMITS.minN && N <= STORED_LIMITS.maxN && (N & (N - 1)) === 0 &&
    Number.isInteger(r) && r >= 1 && r <= STORED_LIMITS.maxR &&
    Number.isInteger(p) && p >= 1 && p <= STORED_LIMITS.maxP &&
    salt.length >= SALT_BYTES &&
    expected.length >= STORED_LIMITS.minKey && expected.length <= STORED_LIMITS.maxKey;
  if (!sane) return false;

  const actual = await derive(password, salt, expected.length, { N, r, p });
  return timingSafeEqual(actual, expected);
}

let dummyHash: Promise<string> | undefined;

/**
 * Spends the same scrypt work as a real verification when the account does not exist, so login
 * latency does not reveal which identifiers are registered. Always resolves to false.
 */
export async function verifyAgainstDummy(password: string): Promise<false> {
  dummyHash ??= hashPassword(randomBytes(16).toString("base64"));
  await verifyPassword(password, await dummyHash);
  return false;
}

/** 14 characters (~80 bits) with at least one upper, lower, and digit; meets NewPasswordSchema. */
export function generateTemporaryPassword(length: number = TEMPORARY_PASSWORD_LENGTH): string {
  for (;;) {
    let out = "";
    for (let i = 0; i < length; i += 1) {
      out += TEMPORARY_PASSWORD_ALPHABET[randomInt(TEMPORARY_PASSWORD_ALPHABET.length)];
    }
    if (/[A-Z]/.test(out) && /[a-z]/.test(out) && /[0-9]/.test(out)) return out;
  }
}
