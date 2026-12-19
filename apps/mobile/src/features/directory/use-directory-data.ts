import NetInfo from "@react-native-community/netinfo";
import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import type { ChemistLinkTier } from "@dravya/shared";
import { useIsOnline, useTerritory, useUserId } from "../../home/use-home-data";
import { useUserRefresh } from "../../hooks/use-user-refresh";
import { database, directoryData, directoryEndpoints, session } from "../../services/runtime";
import type { LoadedDirectory } from "../../sync/directory-data";
import { buildConsentRecords, hospitalsFromDirectory, toJoinedHospital, type JoinedHospital } from "./add-entity";
import { buildLinkRequest } from "./link-requests";
import { createDraftStore } from "./draft-storage";
import { buildDirectoryEntries } from "./entries";
import { toDirectoryChemist, toDirectoryDoctor, type DirectoryChemist, type DirectoryDoctor } from "./models";
import { mergeWithPreviews, previewsFromRows } from "./pending-previews";
import { applyProfileUpdate, type ProfilePatch } from "./profile-edit";
import { DIRECTORY_LOCAL_QUERY_KEY, DIRECTORY_PREVIEWS_QUERY_KEY, DIRECTORY_QUERY_KEY } from "./query-keys";
import { submitEntity, type SubmitOutcome, type SubmitTarget } from "./submit-entity";
import { useSession } from "../../session/session-context";
import { canReadStockHistory, toStockRows } from "./profile";
import { areasFromTerritories, buildOfflineTerritoryTree, buildTerritoryTree, type TerritoryTree } from "./territory-picker";

/** Encrypted on-device store for auto-saved "+ Add" drafts. */
export const draftStore = createDraftStore(() => database.get());

const STOCK_KEY = "directory-stock";

type DirectorySnapshot = { doctors: DirectoryDoctor[]; chemists: DirectoryChemist[]; clientUuids: Set<string>; fromCache: boolean };

/** Directory lists change through approvals, not by the minute; mutations and outbox flushes invalidate them directly. */
export const DIRECTORY_STALE_MS = 5 * 60_000;

const NO_DOCTORS: DirectoryDoctor[] = [];
const NO_CHEMISTS: DirectoryChemist[] = [];

function toSnapshot(loaded: LoadedDirectory): DirectorySnapshot {
  return {
    doctors: loaded.doctors.map(toDirectoryDoctor),
    chemists: loaded.chemists.map(toDirectoryChemist),
    clientUuids: new Set([...loaded.doctors, ...loaded.chemists].map((dto) => dto.client_uuid).filter((uuid): uuid is string => uuid !== null)),
    fromCache: loaded.fromCache,
  };
}

/** Live lists when reachable (saved to the encrypted snapshot), the snapshot when offline. */
function directoryQuery(userId: string | null) {
  return queryOptions({
    queryKey: [DIRECTORY_QUERY_KEY, userId],
    enabled: userId !== null,
    retry: 1,
    staleTime: DIRECTORY_STALE_MS,
    queryFn: async ({ signal }): Promise<DirectorySnapshot> => toSnapshot(await directoryData.load(userId as string, signal)),
  });
}

/** The SQLCipher mirror, read once while the live list is not in memory yet. Never touches the network. */
function useLocalDirectory(userId: string | null, hasLive: boolean) {
  return useQuery({
    queryKey: [DIRECTORY_LOCAL_QUERY_KEY, userId],
    enabled: userId !== null && !hasLive,
    retry: 0,
    staleTime: Infinity,
    queryFn: async (): Promise<DirectorySnapshot | null> => {
      const cached = await directoryData.loadCached(userId as string);
      return cached ? toSnapshot(cached) : null;
    },
  });
}

/**
 * The MR's RLS-scoped doctors + chemists (live, or the encrypted snapshot when offline) merged with this phone's
 * not-yet-synced Add Doctor / Add Chemist submissions, paired into the three card shapes. The saved snapshot paints
 * first while the live lists revalidate in the background.
 */
export function useDirectoryData() {
  const userId = useUserId();
  const queryClient = useQueryClient();
  const options = directoryQuery(userId);
  const local = useLocalDirectory(userId, queryClient.getQueryData(options.queryKey) !== undefined);
  const query = useQuery({ ...options, placeholderData: local.data ?? undefined });
  const pull = useUserRefresh(query.refetch);
  const previewQuery = useQuery({
    queryKey: [DIRECTORY_PREVIEWS_QUERY_KEY, userId],
    enabled: userId !== null,
    retry: 0,
    staleTime: 0,
    queryFn: async () => previewsFromRows(await directoryData.previewRows()),
  });

  const merged = useMemo(() => {
    const clientUuids = query.data?.clientUuids ?? new Set<string>();
    return {
      doctors: mergeWithPreviews(query.data?.doctors ?? [], clientUuids, previewQuery.data?.doctors ?? []),
      chemists: mergeWithPreviews(query.data?.chemists ?? [], clientUuids, previewQuery.data?.chemists ?? []),
    };
  }, [query.data, previewQuery.data]);
  const entries = useMemo(() => buildDirectoryEntries(merged.doctors, merged.chemists), [merged]);

  return {
    doctors: merged.doctors,
    chemists: merged.chemists,
    entries,
    /** True only when the live request failed and the saved snapshot is shown (never for the instant first paint). */
    fromCache: !query.isPlaceholderData && (query.data?.fromCache ?? false),
    isLoading: query.isLoading,
    /** User pull-to-refresh only. */
    isRefreshing: pull.refreshing,
    error: query.error,
    refetch: query.refetch,
    refresh: pull.refresh,
  };
}

/**
 * Directory rows already on the phone: the in-memory list when a Directory screen loaded it, else the SQLCipher
 * mirror. Never starts the doctors + chemists download, so a detail screen opens without draining the network.
 */
export function useCachedDirectory(): { doctors: DirectoryDoctor[]; chemists: DirectoryChemist[] } {
  const userId = useUserId();
  const live = useQuery({ ...directoryQuery(userId), enabled: false });
  const local = useLocalDirectory(userId, live.data !== undefined);
  const data = live.data ?? local.data ?? null;
  return { doctors: data?.doctors ?? NO_DOCTORS, chemists: data?.chemists ?? NO_CHEMISTS };
}

/**
 * "Join Existing Hospital": ACTIVE Main Gate hospitals of the chosen Micro-Area from GET /api/doctors/main-gates, or
 * from the cached directory when offline.
 */
export function useMainGateHospitals(microAreaId: string | null, doctors: readonly DirectoryDoctor[]): { hospitals: JoinedHospital[]; isLoading: boolean } {
  const query = useQuery({
    queryKey: ["directory-main-gates", microAreaId],
    enabled: microAreaId !== null,
    retry: 0,
    staleTime: 5 * 60_000,
    queryFn: async ({ signal }) => (await directoryEndpoints.listMainGates(microAreaId as string, signal)).map(toJoinedHospital),
  });
  const fallback = useMemo(() => hospitalsFromDirectory(doctors, microAreaId), [doctors, microAreaId]);
  return { hospitals: query.data ?? (query.isError ? fallback : []), isLoading: query.isLoading && microAreaId !== null };
}

/**
 * Cascade data: states + cities from the geography endpoints, areas + micro-areas from the MR's assignments (live or the
 * encrypted TERRITORY snapshot). When geography is unreachable (offline) the tree is rebuilt from the snapshot alone.
 */
export function useTerritoryTree(): { tree: TerritoryTree | null; isLoading: boolean; error: unknown; refetch: () => void } {
  const userId = useUserId();
  const isOnline = useIsOnline();
  const { loaded } = useTerritory();
  const geography = useQuery({
    queryKey: ["directory-geography", userId],
    enabled: userId !== null,
    retry: 1,
    staleTime: 10 * 60_000,
    queryFn: async ({ signal }) => {
      const [states, cities] = await Promise.all([directoryEndpoints.listStates(signal), directoryEndpoints.listCities(signal)]);
      return { states, cities };
    },
  });

  const geographyFailed = geography.isError || (isOnline === false && !geography.data);
  const tree = useMemo(() => {
    if (!loaded) return null;
    if (geography.data) return buildTerritoryTree(geography.data.states, geography.data.cities, areasFromTerritories(loaded.data));
    return geographyFailed ? buildOfflineTerritoryTree(loaded.data) : null;
  }, [geography.data, geographyFailed, loaded]);

  const noCache = loaded === null && geographyFailed;
  return {
    tree,
    isLoading: tree === null && !geographyFailed && (geography.isLoading || loaded === null),
    error: noCache ? (geography.error ?? new Error("OFFLINE")) : null,
    refetch: () => void geography.refetch(),
  };
}

/** Shelf-stock history for one profile (newest first). Never requested for roles the API refuses (MR -> 403). */
export function useStockHistory(kind: "doctor" | "chemist", id: string | null) {
  const allowed = canReadStockHistory(useSession().state.authUser?.role);
  const query = useQuery({
    queryKey: [STOCK_KEY, kind, id],
    enabled: allowed && id !== null,
    retry: 1,
    queryFn: async ({ signal }) => toStockRows((await directoryEndpoints.getStockHistory(kind, id as string, signal)).items),
  });
  return { allowed, rows: query.data ?? [], isLoading: allowed && query.isLoading, error: query.error };
}

const isOnline = async (): Promise<boolean> => {
  const state = await NetInfo.fetch();
  return state.isConnected === true && state.isInternetReachable !== false;
};

/**
 * "Submit for Approval": online straight to POST /api/doctors|chemists, otherwise (or when the request dies in transit)
 * into the encrypted outbox with the same client_uuid. Consent follows through the outbox once the id exists.
 */
export function useSubmitEntity() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (target: SubmitTarget): Promise<SubmitOutcome> =>
      submitEntity(target, {
        getDb: () => database.get(),
        isOnline,
        createDoctor: (body) => directoryEndpoints.createDoctor(body),
        createChemist: (body) => directoryEndpoints.createChemist(body),
        queueConsent: (entity, consent) => session.queueConsentRecords(buildConsentRecords(entity, consent)),
      }),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: [DIRECTORY_QUERY_KEY] });
      void queryClient.invalidateQueries({ queryKey: [DIRECTORY_PREVIEWS_QUERY_KEY] });
      void session.refreshPendingCount();
    },
  });
}

/**
 * Profile `+ Add` / `Edit`: PATCH one MR-editable field (online only; the server enforces the 3 tiers) and swap the
 * saved row into the directory cache straight away, then re-fetch so the encrypted snapshot follows.
 */
export function useUpdateProfileField() {
  const queryClient = useQueryClient();
  const userId = useUserId();
  return useMutation({
    mutationFn: async ({ id, patch }: { id: string; patch: ProfilePatch }): Promise<DirectoryDoctor | DirectoryChemist> =>
      patch.kind === "doctor"
        ? toDirectoryDoctor(await directoryEndpoints.updateDoctor(id, patch.body))
        : toDirectoryChemist(await directoryEndpoints.updateChemist(id, patch.body)),
    onSuccess: (updated) => {
      queryClient.setQueryData([DIRECTORY_QUERY_KEY, userId], (current: DirectorySnapshot | undefined) =>
        current ? applyProfileUpdate(current, updated) : current,
      );
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: [DIRECTORY_QUERY_KEY] }),
  });
}

/**
 * `+ Link`: files a tiered Doctor <-> Chemist link as PENDING_APPROVAL for the ASM (never links directly). The directory
 * is re-fetched on settle so the profile shows the `Link Pending ASM Approval` pill straight away.
 */
export function useCreateLinkRequest() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { doctorId: string; chemistId: string; tier: ChemistLinkTier }) =>
      directoryEndpoints.createLinkRequest(buildLinkRequest(input.doctorId, input.chemistId, input.tier)),
    onSettled: () => queryClient.invalidateQueries({ queryKey: [DIRECTORY_QUERY_KEY] }),
  });
}
