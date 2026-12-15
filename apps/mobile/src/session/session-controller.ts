import type { ConsentRecordPayload, MeBootstrapResponse, SafeUser } from "@dravya/shared";
import type { ApiClient } from "../api/client";
import { AccountSuspendedError, ApiError, SessionExpiredError, type AccountTerminatedCode } from "../api/errors";
import { APP_META, getMeta, setMeta } from "../storage/app-meta";
import type { DatabaseManager } from "../storage/database";
import { enqueueOutboxItem, getOutboxCounts, recoverInFlightOutboxItems } from "../storage/outbox";
import type { SecureVault } from "../storage/secure-vault";
import type { OutboxFlusher } from "../sync/outbox-flusher";
import { DPDP_EMPLOYEE_NOTICE_VERSION, isDpdpNoticeAccepted } from "./dpdp-notice";
import { WEB_ONLY_ROLES, type LocationGrant } from "./onboarding-gate";
import { SIGNED_OUT_STATE, type LoginBanner, type SessionStore } from "./session-store";
import type { WipeDeviceSession } from "./wipe";

export type SessionControllerDeps = {
  api: Pick<ApiClient, "login" | "logout" | "getAuthMe" | "getBootstrap" | "changePassword">;
  vault: Pick<SecureVault, "getAccessToken" | "getRefreshToken" | "getRememberedEmail" | "setRememberedEmail" | "deleteSqlcipherKey">;
  database: Pick<DatabaseManager, "get" | "destroy">;
  store: SessionStore;
  flusher: Pick<OutboxFlusher, "flushNow">;
  wipeDeviceSession: WipeDeviceSession;
  checkLocation: () => Promise<LocationGrant>;
  newUuid: () => string;
  appVersion: string | null;
  now?: () => Date;
};

const LOGOUT_FLUSH_TIMEOUT_MS = 10_000;

const isOfflineFailure = (err: unknown) =>
  !(err instanceof AccountSuspendedError) &&
  !(err instanceof SessionExpiredError) &&
  !(err instanceof ApiError && err.status < 500);

export function createSessionController(deps: SessionControllerDeps) {
  const { api, vault, database, store } = deps;
  const now = deps.now ?? (() => new Date());

  const signedOut = (banner: LoginBanner | null, blockedWebRole = false) =>
    store.set({ ...SIGNED_OUT_STATE, banner, blockedWebRole });

  /** Gives a different user a fresh database (and key) before anything of the previous user is read. */
  const claimDatabase = async (userId: string) => {
    let db = await database.get();
    const owner = await getMeta(db, APP_META.ownerUserId);
    if (owner !== null && owner !== userId) {
      await database.destroy();
      await vault.deleteSqlcipherKey();
      db = await database.get();
    }
    if (owner !== userId) await setMeta(db, APP_META.ownerUserId, userId, now());
    return db;
  };

  const loadLocalFlags = async (userId: string) => {
    const db = await database.get();
    const [dpdp, battery, outbox] = await Promise.all([
      getMeta(db, APP_META.dpdpNoticeAcceptance),
      getMeta(db, APP_META.batteryGuideCompleted),
      getOutboxCounts(db),
    ]);
    return {
      dpdpAccepted: isDpdpNoticeAccepted(dpdp, userId),
      batteryGuideCompleted: battery === true,
      pendingOutboxCount: outbox.pending,
      failedOutboxCount: outbox.failed,
      failedOutboxCode: outbox.failedCode,
    };
  };

  const saveSnapshot = async (authUser: SafeUser, bootstrap: MeBootstrapResponse | null) => {
    const db = await database.get();
    await setMeta(db, APP_META.sessionSnapshot, { auth_user: authUser, bootstrap, fetched_at: now().toISOString() }, now());
  };

  const refreshLocation = async () => {
    try {
      store.patch({ location: await deps.checkLocation() });
    } catch {
      store.patch({ location: { foreground: false, background: false } });
    }
  };

  /** Revokes the session server-side (best effort) and wipes the device for a dashboard-only role. */
  const blockWebRole = async () => {
    await api.logout();
    await deps.wipeDeviceSession({ keepRememberedEmail: false, reason: "WEB_ONLY_ROLE" });
    signedOut(null, true);
  };

  /** Shared tail of login and online hydration: owner check, bootstrap, snapshot, flags, first flush. */
  const enterSession = async (authUser: SafeUser, cachedBootstrap: MeBootstrapResponse | null) => {
    if (WEB_ONLY_ROLES.has(authUser.role)) return blockWebRole();

    const db = await claimDatabase(authUser.id);
    await recoverInFlightOutboxItems(db);

    let bootstrap = cachedBootstrap;
    if (!authUser.must_change_password) {
      try {
        bootstrap = await api.getBootstrap();
      } catch (err) {
        if (!isOfflineFailure(err)) throw err;
      }
    }
    await saveSnapshot(authUser, bootstrap);

    const flags = await loadLocalFlags(authUser.id);
    store.set({
      ...SIGNED_OUT_STATE,
      phase: "authenticated",
      authUser,
      bootstrap,
      fromOfflineCache: false,
      ...flags,
    });
    await refreshLocation();
    void deps.flusher.flushNow().catch(() => undefined);
  };

  /** Called after the API client already wiped (kill-switch) or signed out (refresh rejected). */
  const handleAuthFailure = (err: unknown): boolean => {
    if (err instanceof AccountSuspendedError) {
      signedOut(err.code === "USER_EXITED" ? "ACCOUNT_EXITED" : "ACCOUNT_SUSPENDED");
      return true;
    }
    if (err instanceof SessionExpiredError) {
      signedOut("SESSION_EXPIRED");
      return true;
    }
    return false;
  };

  return {
    refreshLocation,

    /** Cold start: online profile when reachable, else the encrypted snapshot so offline work stays available. */
    async hydrate(): Promise<void> {
      store.set({ ...store.getState(), phase: "hydrating" });
      const [access, refresh] = await Promise.all([vault.getAccessToken(), vault.getRefreshToken()]);
      if (!access && !refresh) return signedOut(null);

      try {
        const { user } = await api.getAuthMe();
        const db = await database.get();
        const cached = await getMeta(db, APP_META.sessionSnapshot);
        await enterSession(user, cached?.auth_user.id === user.id ? cached.bootstrap : null);
      } catch (err) {
        if (handleAuthFailure(err)) return;
        if (!isOfflineFailure(err)) return signedOut(null);

        try {
          const db = await database.get();
          const snapshot = await getMeta(db, APP_META.sessionSnapshot);
          const owner = await getMeta(db, APP_META.ownerUserId);
          if (!snapshot || owner !== snapshot.auth_user.id || WEB_ONLY_ROLES.has(snapshot.auth_user.role)) {
            return signedOut("OFFLINE_NO_CACHE");
          }
          const flags = await loadLocalFlags(snapshot.auth_user.id);
          store.set({
            ...SIGNED_OUT_STATE,
            phase: "authenticated",
            authUser: snapshot.auth_user,
            bootstrap: snapshot.bootstrap,
            fromOfflineCache: true,
            ...flags,
          });
          await refreshLocation();
        } catch {
          signedOut("OFFLINE_NO_CACHE");
        }
      }
    },

    async login(identifier: string, password: string, rememberMe: boolean): Promise<void> {
      const session = await api.login({ identifier, password });
      await vault.setRememberedEmail(rememberMe ? identifier.trim() : null);
      await enterSession(session.user, null);
    },

    /** Explicit sign-out: last flush attempt, server revocation, then full wipe. */
    async logout(): Promise<void> {
      await Promise.race([
        deps.flusher.flushNow().catch(() => undefined),
        new Promise((resolve) => setTimeout(resolve, LOGOUT_FLUSH_TIMEOUT_MS)),
      ]);
      const keepRememberedEmail = (await vault.getRememberedEmail()) !== null;
      await api.logout();
      await deps.wipeDeviceSession({ keepRememberedEmail, reason: "USER_LOGOUT" });
      signedOut("SIGNED_OUT");
    },

    async onAccountTerminated(code: AccountTerminatedCode): Promise<void> {
      await deps.wipeDeviceSession({ keepRememberedEmail: false, reason: code });
      signedOut(code === "USER_EXITED" ? "ACCOUNT_EXITED" : "ACCOUNT_SUSPENDED");
    },

    /** Pull-to-refresh: re-reads GET /api/me (territory, unread count) and re-saves the encrypted snapshot. */
    async refreshBootstrap(): Promise<void> {
      const current = store.getState();
      if (current.phase !== "authenticated" || !current.authUser || current.authUser.must_change_password) return;
      try {
        const bootstrap = await api.getBootstrap();
        await saveSnapshot(current.authUser, bootstrap);
        if (store.getState().phase === "authenticated") store.patch({ bootstrap, fromOfflineCache: false });
      } catch (err) {
        if (isOfflineFailure(err) || handleAuthFailure(err)) return;
        throw err;
      }
    },

    async changePassword(currentPassword: string, newPassword: string): Promise<void> {
      const { user } = await api.changePassword({ current_password: currentPassword, new_password: newPassword });
      let bootstrap = store.getState().bootstrap;
      try {
        bootstrap = await api.getBootstrap();
      } catch (err) {
        if (!isOfflineFailure(err)) throw err;
      }
      await saveSnapshot(user, bootstrap);
      store.patch({ authUser: user, bootstrap });
    },

    async acceptDpdpNotice(): Promise<void> {
      const user = store.getState().authUser;
      if (!user) return;
      const db = await database.get();
      await setMeta(
        db,
        APP_META.dpdpNoticeAcceptance,
        { user_id: user.id, notice_version: DPDP_EMPLOYEE_NOTICE_VERSION, accepted_at: now().toISOString() },
        now(),
      );
      store.patch({ dpdpAccepted: true });
    },

    async completeBatteryGuide(): Promise<void> {
      const db = await database.get();
      await setMeta(db, APP_META.batteryGuideCompleted, true, now());
      store.patch({ batteryGuideCompleted: true });
    },

    async refreshPendingCount(): Promise<void> {
      if (store.getState().phase !== "authenticated") return;
      try {
        const outbox = await getOutboxCounts(await database.get());
        store.patch({ pendingOutboxCount: outbox.pending, failedOutboxCount: outbox.failed, failedOutboxCode: outbox.failedCode });
      } catch {
        // Database unavailable (wiped); the next hydrate resets the count.
      }
    },

    /** Queues a DLP_INCIDENT for the signed-in user and tries to send it right away. */
    async reportScreenshot(screenName: string): Promise<boolean> {
      if (store.getState().phase !== "authenticated") return false;
      const db = await database.get();
      await enqueueOutboxItem(
        db,
        {
          event_type: "DLP_INCIDENT",
          occurred_at: now().toISOString(),
          payload: {
            incident_type: "SCREENSHOT",
            screen_name: screenName.slice(0, 64) || "unknown",
            ...(deps.appVersion ? { app_version: deps.appVersion.slice(0, 32) } : {}),
          },
        },
        { newUuid: deps.newUuid, now },
      );
      const outbox = await getOutboxCounts(db);
      store.patch({ pendingOutboxCount: outbox.pending, failedOutboxCount: outbox.failed, failedOutboxCode: outbox.failedCode });
      void deps.flusher.flushNow().catch(() => undefined);
      return true;
    },

    /**
     * Queues DPDP consent rows captured from a doctor / chemist (priority 3, append-only on the server) and tries to
     * send them right away; offline they simply wait in the outbox. Resolves false when nothing could be queued.
     */
    async queueConsentRecords(records: readonly ConsentRecordPayload[]): Promise<boolean> {
      if (store.getState().phase !== "authenticated" || records.length === 0) return false;
      const db = await database.get();
      for (const payload of records) {
        await enqueueOutboxItem(db, { event_type: "CONSENT_RECORD", occurred_at: now().toISOString(), payload }, { newUuid: deps.newUuid, now });
      }
      const outbox = await getOutboxCounts(db);
      store.patch({ pendingOutboxCount: outbox.pending, failedOutboxCount: outbox.failed, failedOutboxCode: outbox.failedCode });
      void deps.flusher.flushNow().catch(() => undefined);
      return true;
    },
  };
}

export type SessionController = ReturnType<typeof createSessionController>;
