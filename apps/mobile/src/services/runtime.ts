import { QueryClient } from "@tanstack/react-query";
import * as Application from "expo-application";
import * as Crypto from "expo-crypto";
import { createApiClient } from "../api/client";
import { createEndpoints } from "../api/endpoints";
import { resolveApiBaseUrl } from "../config/env";
import { checkAlwaysOnLocationStatus } from "../permissions/location-guard";
import { stopAllBackgroundTasks } from "../platform/background-tasks";
import { expoSecureStore, secureRandomBytes } from "../platform/secure-store";
import { expoSqliteDriver } from "../platform/sqlite-driver";
import { createSessionController } from "../session/session-controller";
import { createSessionStore, SIGNED_OUT_STATE } from "../session/session-store";
import { createSignOutPreservingData, createWipeDeviceSession } from "../session/wipe";
import { createDatabaseManager } from "../storage/database";
import { createSecureVault } from "../storage/secure-vault";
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
export const morningPrefetch = createMorningPrefetch({ getDb: () => database.get(), endpoints });
export const homeData = createHomeData({ getDb: () => database.get(), endpoints });

export const flusher = new OutboxFlusher({
  getDb: () => database.get(),
  postBatch: (items, signal) => api.postSyncBatch(items, signal),
  onPendingCountChanged: (pending) => {
    if (sessionStore.getState().phase === "authenticated") sessionStore.patch({ pendingOutboxCount: pending });
  },
});

const wipeDeps = {
  database,
  vault,
  stopBackgroundTasks: stopAllBackgroundTasks,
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
  appVersion: Application.nativeApplicationVersion,
});
