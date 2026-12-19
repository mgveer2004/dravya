import { QueryClient } from "@tanstack/react-query";
import * as Crypto from "expo-crypto";
import { Platform } from "react-native";
import { createApiClient } from "../api/client";
import { createDirectoryEndpoints } from "../api/directory-endpoints";
import { createEndpoints } from "../api/endpoints";
import { resolveApiBaseUrl } from "../config/env";
import { checkAlwaysOnLocationStatus } from "../permissions/location-guard";
import { appVersion } from "../platform/app-version";
import { stopAllBackgroundTasks } from "../platform/background-tasks";
import { expoSecureStore, secureRandomBytes } from "../platform/secure-store";
import { expoSqliteDriver } from "../platform/sqlite-driver";
import { createSessionController } from "../session/session-controller";
import { createSessionStore, outboxCountsPatch, SIGNED_OUT_STATE } from "../session/session-store";
import { createSignOutPreservingData, createWipeDeviceSession } from "../session/wipe";
import { buildConsentRecords } from "../features/directory/add-entity";
import { DIRECTORY_PREVIEWS_QUERY_KEY, DIRECTORY_QUERY_KEY } from "../features/directory/query-keys";
import { expoBackgroundTaskAdapter, expoDeviceClock, expoLocationAdapter, expoTelemetryAdapter } from "../features/tracker/expo-adapters";
import { TrackerRuntime } from "../features/tracker/runtime";
import { syncTrackerConfig } from "../features/tracker/settings-sync";
import { fetchSharedTerritory } from "../home/territory-query";
import { APP_META, getMeta } from "../storage/app-meta";
import { createDatabaseManager } from "../storage/database";
import { enqueueOutboxItem } from "../storage/outbox";
import { createSecureVault } from "../storage/secure-vault";
import { createDirectoryData } from "../sync/directory-data";
import { flushEntityOutbox } from "../sync/entity-flusher";
import { createHomeData } from "../sync/home-data";
import { createMorningPrefetch } from "../sync/morning-prefetch";
import { OutboxFlusher } from "../sync/outbox-flusher";

/** Composition root: the single app-wide instance of every stateful service. */

function readApiBaseUrl(): { baseUrl: string; configError: string | null } {
  try {
    return { baseUrl: resolveApiBaseUrl(process.env.EXPO_PUBLIC_API_BASE_URL, __DEV__), configError: null };
  } catch (err) {
    return { baseUrl: "https://invalid.invalid", configError: err instanceof Error ? err.message : "Invalid API URL" };
  }
}

export const apiConfig = readApiBaseUrl();

export const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 30_000, retry: 2 } },
});

export const sessionStore = createSessionStore();
export const vault = createSecureVault(expoSecureStore, secureRandomBytes);
export const database = createDatabaseManager({ driver: expoSqliteDriver, vault, requireSqlcipher: true });

const clearMemory = () => {
  queryClient.clear();
  sessionStore.set({ ...SIGNED_OUT_STATE });
};

export const api = createApiClient({
  baseUrl: apiConfig.baseUrl,
  vault,
  onAccountTerminated: (code) => session.onAccountTerminated(code),
  onSessionExpired: async () => {
    await signOutPreservingData();
    sessionStore.set({ ...SIGNED_OUT_STATE, banner: "SESSION_EXPIRED" });
  },
});

export const endpoints = createEndpoints(api);
export const directoryEndpoints = createDirectoryEndpoints(api);
export const homeData = createHomeData({ getDb: () => database.get(), endpoints });
export const morningPrefetch = createMorningPrefetch({
  getDb: () => database.get(),
  endpoints,
  loadTerritory: (userId) => fetchSharedTerritory(queryClient, userId, (id) => homeData.loadTerritory(id)),
});

export const directoryData = createDirectoryData({
  getDb: () => database.get(),
  listDoctors: (signal) => directoryEndpoints.listDoctors(signal),
  listChemists: (signal) => directoryEndpoints.listChemists(signal),
});

const refreshDirectory = () => {
  void queryClient.invalidateQueries({ queryKey: [DIRECTORY_QUERY_KEY] });
  void queryClient.invalidateQueries({ queryKey: [DIRECTORY_PREVIEWS_QUERY_KEY] });
};

export const flusher = new OutboxFlusher({
  getDb: () => database.get(),
  postBatch: (items, signal) => api.postSyncBatch(items, signal),
  newUuid: () => Crypto.randomUUID(),
  // Offline Add Doctor / Add Chemist rows go to their own endpoints, never into POST /api/sync/batch.
  flushEntities: (db, signal) =>
    flushEntityOutbox(
      db,
      {
        createDoctor: (body, abort) => directoryEndpoints.createDoctor(body, abort),
        createChemist: (body, abort) => directoryEndpoints.createChemist(body, abort),
        queueConsent: async (tx, target, consent) => {
          const records = buildConsentRecords(target, { dataProcessing: consent.data_processing, whatsappMedicalUpdates: consent.whatsapp_medical_updates });
          for (const payload of records) {
            await enqueueOutboxItem(tx, { event_type: "CONSENT_RECORD", occurred_at: new Date().toISOString(), payload }, { newUuid: () => Crypto.randomUUID() });
          }
        },
        onSynced: refreshDirectory,
      },
      signal,
    ),
  onOutboxCountsChanged: (counts) => {
    if (sessionStore.getState().phase !== "authenticated") return;
    sessionStore.patch(outboxCountsPatch(counts));
  },
  onSyncActivityChanged: (activity) => {
    if (sessionStore.getState().phase !== "authenticated") return;
    sessionStore.patch(activity.running ? { syncRunning: true } : { syncRunning: false, lastSyncStop: activity.stopReason });
  },
});

export const trackerRuntime = new TrackerRuntime({
  platform: Platform.OS === "ios" ? "IOS" : "ANDROID",
  getDb: () => database.get(),
  // A headless wake-up has no hydrated session: fall back to the database owner, but only while a session exists,
  // so a stray wake-up after sign-out never re-creates a wiped database.
  getUserId: async () => {
    const signedIn = sessionStore.getState().authUser?.id;
    if (signedIn) return signedIn;
    if (!(await vault.getRefreshToken())) return null;
    return getMeta(await database.get(), APP_META.ownerUserId);
  },
  location: expoLocationAdapter,
  telemetry: expoTelemetryAdapter,
  backgroundTask: expoBackgroundTaskAdapter,
  clock: expoDeviceClock,
  outboxClock: { newUuid: () => Crypto.randomUUID() },
  flushOutbox: () => flusher.flushNow(),
  syncConfig: (db) => syncTrackerConfig(endpoints, db),
});

const wipeDeps = {
  database,
  vault,
  stopBackgroundTasks: async () => {
    trackerRuntime.shutdown();
    await stopAllBackgroundTasks();
  },
  abortOutbox: () => flusher.abort(),
  clearMemory,
};

export const wipeDeviceSession = createWipeDeviceSession(wipeDeps);
const signOutPreservingData = createSignOutPreservingData(wipeDeps);

export const session = createSessionController({
  api,
  vault,
  database,
  store: sessionStore,
  flusher,
  wipeDeviceSession,
  checkLocation: async () => {
    const status = await checkAlwaysOnLocationStatus();
    return { foreground: status.foregroundGranted, background: status.backgroundGranted };
  },
  newUuid: () => Crypto.randomUUID(),
  appVersion,
});
