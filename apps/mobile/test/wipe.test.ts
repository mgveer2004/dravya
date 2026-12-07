import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createApiClient } from "../src/api/client";
import { AccountSuspendedError } from "../src/api/errors";
import { createSignOutPreservingData, createWipeDeviceSession, type WipeDeps } from "../src/session/wipe";
import { createDatabaseManager, DATABASE_NAME } from "../src/storage/database";
import { enqueueOutboxItem, getPendingOutboxCount } from "../src/storage/outbox";
import { createSecureVault, VAULT_KEYS } from "../src/storage/secure-vault";
import {
  createMemorySecureStore,
  createTempSqliteDriver,
  jsonResponse,
  newUuid,
  nodeRandomBytes,
  outboxFixture,
  REFRESH_TOKEN_1,
} from "./support/fakes";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

async function setup() {
  const temp = createTempSqliteDriver();
  cleanups.push(temp.cleanup);
  const { store, map } = createMemorySecureStore({
    [VAULT_KEYS.accessToken]: "access",
    [VAULT_KEYS.refreshToken]: REFRESH_TOKEN_1,
    [VAULT_KEYS.rememberedEmail]: "asha@example.com",
  });
  const vault = createSecureVault(store, nodeRandomBytes);
  const database = createDatabaseManager({ driver: temp.driver, vault, requireSqlcipher: false });
  const events: string[] = [];
  const deps: WipeDeps = {
    database,
    vault,
    stopBackgroundTasks: async () => {
      events.push("stopBackgroundTasks");
    },
    abortOutbox: () => {
      events.push("abortOutbox");
    },
    clearMemory: () => {
      events.push("clearMemory");
    },
  };
  return { temp, map, vault, database, deps, events, wipe: createWipeDeviceSession(deps) };
}

/** Opens the database and leaves -wal / -shm on disk (WAL mode with an open handle and a pending row). */
async function seedDatabase(ctx: Awaited<ReturnType<typeof setup>>) {
  const db = await ctx.database.get();
  await enqueueOutboxItem(db, outboxFixture(1), { newUuid });
  assert.equal(await getPendingOutboxCount(db), 1);
  assert.ok(ctx.temp.fileExists(DATABASE_NAME));
  assert.ok(ctx.temp.fileExists(`${DATABASE_NAME}-wal`), "WAL sidecar exists before the wipe");
  assert.match(ctx.map.get(VAULT_KEYS.sqlcipherKey) ?? "", /^[0-9a-f]{64}$/);
}

function assertSessionGone(ctx: Awaited<ReturnType<typeof setup>>) {
  assert.equal(ctx.map.get(VAULT_KEYS.accessToken), undefined);
  assert.equal(ctx.map.get(VAULT_KEYS.refreshToken), undefined);
  assert.equal(ctx.map.get(VAULT_KEYS.sqlcipherKey), undefined);
  for (const suffix of ["", "-wal", "-shm", "-journal"]) {
    assert.equal(ctx.temp.fileExists(`${DATABASE_NAME}${suffix}`), false, `${DATABASE_NAME}${suffix} deleted`);
  }
  assert.equal(ctx.database.isOpen(), false);
}

describe("kill-switch wipe", () => {
  for (const code of ["USER_SUSPENDED", "USER_EXITED"] as const) {
    it(`${code} from the API clears tokens, the SQLCipher key, remembered email, and deletes the database`, async () => {
      const ctx = await setup();
      await seedDatabase(ctx);

      const api = createApiClient({
        baseUrl: "https://api.test",
        vault: ctx.vault,
        fetch: (async () => jsonResponse(401, { error: { code } })) as typeof fetch,
        onAccountTerminated: async (terminated) => {
          await ctx.wipe({ keepRememberedEmail: false, reason: terminated });
        },
        onSessionExpired: async () => assert.fail("must not be treated as a plain expiry"),
      });

      await assert.rejects(api.getBootstrap(), AccountSuspendedError);
      assertSessionGone(ctx);
      assert.equal(ctx.map.get(VAULT_KEYS.rememberedEmail), undefined);
      assert.deepEqual(ctx.events, ["abortOutbox", "stopBackgroundTasks", "clearMemory"]);
    });
  }

  it("explicit logout with keepRememberedEmail: true preserves only the remembered email", async () => {
    const ctx = await setup();
    await seedDatabase(ctx);
    const outcome = await ctx.wipe({ keepRememberedEmail: true, reason: "USER_LOGOUT" });
    assert.deepEqual(outcome.failures, []);
    assertSessionGone(ctx);
    assert.equal(ctx.map.get(VAULT_KEYS.rememberedEmail), "asha@example.com");
  });

  it("explicit logout with keepRememberedEmail: false removes the remembered email too", async () => {
    const ctx = await setup();
    await seedDatabase(ctx);
    await ctx.wipe({ keepRememberedEmail: false, reason: "USER_LOGOUT" });
    assertSessionGone(ctx);
    assert.equal(ctx.map.get(VAULT_KEYS.rememberedEmail), undefined);
  });

  it("is safe before the database was ever opened, and concurrent calls share one wipe", async () => {
    const ctx = await setup();
    const [a, b] = await Promise.all([
      ctx.wipe({ keepRememberedEmail: false, reason: "USER_SUSPENDED" }),
      ctx.wipe({ keepRememberedEmail: false, reason: "USER_SUSPENDED" }),
    ]);
    assert.equal(a, b);
    assert.deepEqual(a.failures, []);
    assert.equal(ctx.events.filter((e) => e === "clearMemory").length, 1);
    assertSessionGone(ctx);

    // And again, idempotently.
    const again = await ctx.wipe({ keepRememberedEmail: false, reason: "USER_SUSPENDED" });
    assert.deepEqual(again.failures, []);
  });

  it("a failing step never prevents the remaining steps", async () => {
    const ctx = await setup();
    await seedDatabase(ctx);
    const wipe = createWipeDeviceSession({
      ...ctx.deps,
      stopBackgroundTasks: async () => {
        throw new Error("TaskManager unavailable");
      },
    });
    const outcome = await wipe({ keepRememberedEmail: false, reason: "USER_SUSPENDED" });
    assert.deepEqual(outcome.failures, ["stopBackgroundTasks"]);
    assertSessionGone(ctx);
  });

  it("a fresh database opened after the wipe uses a new key and starts empty", async () => {
    const ctx = await setup();
    await seedDatabase(ctx);
    const oldKey = ctx.map.get(VAULT_KEYS.sqlcipherKey);
    await ctx.wipe({ keepRememberedEmail: false, reason: "USER_SUSPENDED" });

    const db = await ctx.database.get();
    assert.equal(await getPendingOutboxCount(db), 0);
    assert.notEqual(ctx.map.get(VAULT_KEYS.sqlcipherKey), oldKey);
  });
});

describe("session expiry (bare 401) never wipes local data", () => {
  it("signOutPreservingData removes tokens only; the database, its key and the outbox survive", async () => {
    const ctx = await setup();
    await seedDatabase(ctx);
    const key = ctx.map.get(VAULT_KEYS.sqlcipherKey);

    await createSignOutPreservingData(ctx.deps)();

    assert.equal(ctx.map.get(VAULT_KEYS.accessToken), undefined);
    assert.equal(ctx.map.get(VAULT_KEYS.refreshToken), undefined);
    assert.equal(ctx.map.get(VAULT_KEYS.sqlcipherKey), key);
    assert.ok(ctx.temp.fileExists(DATABASE_NAME));
    assert.equal(await getPendingOutboxCount(await ctx.database.get()), 1);
  });
});
