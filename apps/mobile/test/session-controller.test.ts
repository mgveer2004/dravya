import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { AccountSuspendedError, NetworkError } from "../src/api/errors";
import { buildConsentRecords } from "../src/features/directory/add-entity";
import { createSessionController, type SessionControllerDeps } from "../src/session/session-controller";
import { createSessionStore } from "../src/session/session-store";
import { createWipeDeviceSession } from "../src/session/wipe";
import { APP_META, getMeta } from "../src/storage/app-meta";
import { createDatabaseManager } from "../src/storage/database";
import { enqueueOutboxItem, getPendingOutboxCount } from "../src/storage/outbox";
import { createSecureVault, VAULT_KEYS } from "../src/storage/secure-vault";
import {
  bootstrap,
  createMemorySecureStore,
  createTempSqliteDriver,
  newUuid,
  nodeRandomBytes,
  outboxFixture,
  REFRESH_TOKEN_1,
  safeUser,
} from "./support/fakes";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

type Api = SessionControllerDeps["api"];

function setup(api: Partial<Api>, signedIn = true) {
  const temp = createTempSqliteDriver();
  cleanups.push(temp.cleanup);
  const { store, map } = createMemorySecureStore(
    signedIn ? { [VAULT_KEYS.accessToken]: "access", [VAULT_KEYS.refreshToken]: REFRESH_TOKEN_1 } : {},
  );
  const vault = createSecureVault(store, nodeRandomBytes);
  const database = createDatabaseManager({ driver: temp.driver, vault, requireSqlcipher: false });
  const sessionStore = createSessionStore();
  const wipeDeviceSession = createWipeDeviceSession({
    database,
    vault,
    stopBackgroundTasks: async () => undefined,
    abortOutbox: () => undefined,
    clearMemory: () => undefined,
  });
  const calls: string[] = [];
  const fullApi: Api = {
    login: async () => assert.fail("login not stubbed"),
    logout: async () => {
      calls.push("logout");
    },
    getAuthMe: async () => ({ user: safeUser() as never }),
    getBootstrap: async () => bootstrap() as never,
    changePassword: async () => assert.fail("changePassword not stubbed"),
    ...api,
  };
  const controller = createSessionController({
    api: fullApi,
    vault,
    database,
    store: sessionStore,
    flusher: { flushNow: async () => ({ sent: 0, accepted: 0, rejected: 0, stopReason: "DRAINED" }) },
    wipeDeviceSession,
    checkLocation: async () => ({ foreground: true, background: true }),
    newUuid,
    appVersion: "1.0.0",
  });
  return { controller, sessionStore, database, map, temp, calls };
}

describe("session controller", () => {
  it("cold start online: persists the /api/auth/me + /api/me snapshot in the encrypted app_meta table", async () => {
    const ctx = setup({});
    await ctx.controller.hydrate();
    const state = ctx.sessionStore.getState();
    assert.equal(state.phase, "authenticated");
    assert.equal(state.fromOfflineCache, false);
    assert.equal(state.bootstrap?.territory.is_benched, true);
    const snapshot = await getMeta(await ctx.database.get(), APP_META.sessionSnapshot);
    assert.equal(snapshot?.auth_user.id, safeUser().id);
  });

  it("cold start offline: hydrates from the encrypted snapshot and keeps unsynced outbox rows", async () => {
    const online = setup({});
    await online.controller.hydrate();
    await enqueueOutboxItem(await online.database.get(), outboxFixture(1), { newUuid });
    await online.database.close();

    // Same device (same files + secure store), now with zero signal.
    const offlineDb = createDatabaseManager({
      driver: online.temp.driver,
      vault: createSecureVault(createMemorySecureStore(Object.fromEntries(online.map)).store, nodeRandomBytes),
      requireSqlcipher: false,
    });
    const store = createSessionStore();
    const controller = createSessionController({
      api: {
        login: async () => assert.fail(),
        logout: async () => undefined,
        getAuthMe: async () => {
          throw new NetworkError(false);
        },
        getBootstrap: async () => {
          throw new NetworkError(false);
        },
        changePassword: async () => assert.fail(),
      },
      vault: createSecureVault(createMemorySecureStore(Object.fromEntries(online.map)).store, nodeRandomBytes),
      database: offlineDb,
      store,
      flusher: { flushNow: async () => ({ sent: 0, accepted: 0, rejected: 0, stopReason: "NETWORK" }) },
      wipeDeviceSession: async () => assert.fail("offline must never wipe"),
      checkLocation: async () => ({ foreground: true, background: true }),
      newUuid,
      appVersion: null,
    });

    await controller.hydrate();
    const state = store.getState();
    assert.equal(state.phase, "authenticated");
    assert.equal(state.fromOfflineCache, true);
    assert.equal(state.authUser?.id, safeUser().id);
    assert.equal(state.pendingOutboxCount, 1);
    await offlineDb.close();
  });

  it("cold start for a suspended account lands on login with the suspension banner", async () => {
    const ctx = setup({
      getAuthMe: async () => {
        throw new AccountSuspendedError("USER_SUSPENDED");
      },
    });
    await ctx.controller.hydrate();
    assert.equal(ctx.sessionStore.getState().phase, "unauthenticated");
    assert.equal(ctx.sessionStore.getState().banner, "ACCOUNT_SUSPENDED");
  });

  for (const role of ["RBM", "SENIOR_MANAGER", "CEO"] as const) {
    it(`a ${role} login is revoked server-side, wiped, and shown the web-only notice`, async () => {
      const ctx = setup(
        {
          login: async () => ({
            token: "a",
            expires_at: "2026-12-07T06:00:00.000Z",
            refresh_token: REFRESH_TOKEN_1,
            user: safeUser({ role }) as never,
          }),
        },
        false,
      );
      await ctx.controller.login("boss@example.com", "Secret123", true);
      const state = ctx.sessionStore.getState();
      assert.equal(state.phase, "unauthenticated");
      assert.equal(state.blockedWebRole, true);
      assert.deepEqual(ctx.calls, ["logout"]);
      assert.equal(ctx.map.get(VAULT_KEYS.rememberedEmail), undefined);
      assert.equal(ctx.map.get(VAULT_KEYS.sqlcipherKey), undefined);
    });
  }

  it("a different user signing in on the same handset gets a fresh database and key", async () => {
    const first = setup({});
    await first.controller.hydrate();
    await enqueueOutboxItem(await first.database.get(), outboxFixture(2), { newUuid });
    const firstKey = first.map.get(VAULT_KEYS.sqlcipherKey);

    const otherId = "9c8b7a6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";
    const second = createSessionController({
      api: {
        login: async () => ({
          token: "b",
          expires_at: "2026-12-07T06:00:00.000Z",
          refresh_token: REFRESH_TOKEN_1,
          user: safeUser({ id: otherId, email: "ravi@example.com" }) as never,
        }),
        logout: async () => undefined,
        getAuthMe: async () => assert.fail(),
        getBootstrap: async () => bootstrap(otherId) as never,
        changePassword: async () => assert.fail(),
      },
      vault: createSecureVault(
        {
          getItem: async (k) => first.map.get(k) ?? null,
          setItem: async (k, v) => void first.map.set(k, v),
          deleteItem: async (k) => void first.map.delete(k),
        },
        nodeRandomBytes,
      ),
      database: first.database,
      store: createSessionStore(),
      flusher: { flushNow: async () => ({ sent: 0, accepted: 0, rejected: 0, stopReason: "DRAINED" }) },
      wipeDeviceSession: async () => assert.fail(),
      checkLocation: async () => ({ foreground: true, background: true }),
      newUuid,
      appVersion: null,
    });

    await second.login("ravi@example.com", "Secret123", false);
    const db = await first.database.get();
    assert.equal(await getPendingOutboxCount(db), 0);
    assert.equal(await getMeta(db, APP_META.ownerUserId), otherId);
    assert.notEqual(first.map.get(VAULT_KEYS.sqlcipherKey), firstKey);
    await first.database.close();
  });

  it("DPDP acceptance and the battery guide flag are stored per user in app_meta", async () => {
    const ctx = setup({});
    await ctx.controller.hydrate();
    assert.equal(ctx.sessionStore.getState().dpdpAccepted, false);
    await ctx.controller.acceptDpdpNotice();
    await ctx.controller.completeBatteryGuide();
    const db = await ctx.database.get();
    assert.equal((await getMeta(db, APP_META.dpdpNoticeAcceptance))?.user_id, safeUser().id);
    assert.equal(await getMeta(db, APP_META.batteryGuideCompleted), true);
    assert.equal(ctx.sessionStore.getState().dpdpAccepted, true);
    await ctx.database.close();
  });

  it("queues entity DPDP consent rows into the outbox only while authenticated", async () => {
    const records = buildConsentRecords({ kind: "chemist", id: newUuid() }, { dataProcessing: true, whatsappMedicalUpdates: false });
    const signedOut = setup({}, false);
    await signedOut.controller.hydrate();
    assert.equal(await signedOut.controller.queueConsentRecords(records), false);

    const ctx = setup({});
    await ctx.controller.hydrate();
    assert.equal(await ctx.controller.queueConsentRecords([]), false);
    assert.equal(await ctx.controller.queueConsentRecords(records), true);
    const db = await ctx.database.get();
    assert.equal(await getPendingOutboxCount(db), 2);
    assert.equal(ctx.sessionStore.getState().pendingOutboxCount, 2);
    await ctx.database.close();
  });
});
