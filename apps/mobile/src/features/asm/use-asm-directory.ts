import { useQuery } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import { useIsOnline, useTerritory, useUserId } from "../../home/use-home-data";
import { useGuardedNavigate } from "../../hooks/use-guarded-navigate";
import { useUserRefresh } from "../../hooks/use-user-refresh";
import { directoryEndpoints } from "../../services/runtime";
import { toDirectoryChemist, toDirectoryDoctor } from "../directory/models";
import type { ProfileTarget } from "../directory/profile-route";
import { useDirectoryData } from "../directory/use-directory-data";
import { buildAsmAreaOptions, buildAsmTerritoryTree } from "./asm-directory";

const PROFILE_KEY = "asm-directory-profile";

/**
 * The shared Directory lists (live, the encrypted snapshot offline, plus this phone's queued submissions) next to the
 * ASM's Areas from the shared territory query. Pull-to-refresh re-reads both.
 */
export function useAsmDirectory() {
  const userId = useUserId();
  const directory = useDirectoryData();
  const territory = useTerritory();
  const territoryData = territory.loaded?.data ?? null;
  const areas = useMemo(() => buildAsmAreaOptions(territoryData), [territoryData]);
  const pull = useUserRefresh(() => Promise.allSettled([directory.refetch(), territory.refetch()]));
  return {
    userId,
    doctors: directory.doctors,
    chemists: directory.chemists,
    areas,
    isLoading: directory.isLoading,
    error: directory.error,
    isRefreshing: pull.refreshing,
    refresh: pull.refresh,
  };
}

/**
 * Add Doctor / Add Chemist territory tree from the ASM's zones. States + Cities come from the geography lists when
 * reachable; offline (or when they fail) the tree is built from the cached territory alone so submits still queue.
 */
export function useAsmTerritoryTree() {
  const userId = useUserId();
  const isOnline = useIsOnline();
  const territory = useTerritory();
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

  const loaded = territory.loaded;
  const geographyFailed = geography.isError || (isOnline === false && !geography.data);
  const noAreas = loaded !== null && buildAsmAreaOptions(loaded.data).length === 0;
  const tree = useMemo(() => {
    if (!loaded) return null;
    if (geography.data) return buildAsmTerritoryTree(loaded.data, geography.data);
    return geographyFailed ? buildAsmTerritoryTree(loaded.data) : null;
  }, [loaded, geography.data, geographyFailed]);

  return {
    tree,
    noAreas,
    isLoading: tree === null && !noAreas && (loaded === null ? territory.error === null : !geographyFailed),
    refetch: () => {
      void territory.refetch();
      void geography.refetch();
    },
  };
}

/** Opens an ASM read-only profile through the shared navigation gate (a double tap opens one screen). */
export function useAsmOpenProfile(): (target: ProfileTarget) => void {
  const open = useGuardedNavigate();
  return useCallback(
    (target: ProfileTarget) => open({ pathname: target.type === "doctor" ? "/(asm)/doctor/[id]" : "/(asm)/chemist/[id]", params: { id: target.id } }),
    [open],
  );
}

/** One doctor for the read-only profile: the cached Directory row, else GET by id (rows the list no longer carries). */
export function useAsmDoctorProfile(id: string) {
  const directory = useDirectoryData();
  const listed = directory.doctors.find((doctor) => doctor.id === id) ?? null;
  const remote = useQuery({
    queryKey: [PROFILE_KEY, "doctor", id],
    enabled: listed === null && !directory.isLoading && id !== "",
    retry: 1,
    queryFn: async ({ signal }) => toDirectoryDoctor(await directoryEndpoints.getDoctor(id, signal)),
  });
  return { doctor: listed ?? remote.data ?? null, doctors: directory.doctors, chemists: directory.chemists, isLoading: directory.isLoading || remote.isLoading };
}

/** One chemist for the read-only profile (same lookup order). */
export function useAsmChemistProfile(id: string) {
  const directory = useDirectoryData();
  const listed = directory.chemists.find((chemist) => chemist.id === id) ?? null;
  const remote = useQuery({
    queryKey: [PROFILE_KEY, "chemist", id],
    enabled: listed === null && !directory.isLoading && id !== "",
    retry: 1,
    queryFn: async ({ signal }) => toDirectoryChemist(await directoryEndpoints.getChemist(id, signal)),
  });
  return { chemist: listed ?? remote.data ?? null, doctors: directory.doctors, chemists: directory.chemists, isLoading: directory.isLoading || remote.isLoading };
}
