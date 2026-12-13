import { useMemo } from "react";
import { useTerritory } from "../../home/use-home-data";
import { areasFromTerritories } from "../directory/territory-picker";
import { useDirectoryData } from "../directory/use-directory-data";

/** `+ Add Stop` source: the Directory tab's doctors + chemists (encrypted cache when offline) and the MR's assigned Area ids. */
export function useAdHocDirectory() {
  const { doctors, chemists, isLoading } = useDirectoryData();
  const { loaded, isRefreshing } = useTerritory();
  const areaIds = useMemo(() => areasFromTerritories(loaded?.data ?? null).map((area) => area.id), [loaded]);
  return { doctors, chemists, areaIds, isLoading: isLoading || (loaded === null && isRefreshing) };
}
