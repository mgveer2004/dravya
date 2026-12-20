import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { buildAsmHome, type TeamMrRow } from "../../home/asm-home-state";
import { useAsmHome, useTerritory, useUserId } from "../../home/use-home-data";
import { endpoints } from "../../services/runtime";
import { useSession } from "../../session/session-context";
import { getCurrentIstDateString } from "../../utils/ist-date";
import { asmAreas, mrAreasFromTerritory } from "./asm-areas";
import { loadTeamPob, pobRequestIds, teamPobByMr } from "./team-pob";

const BELL_TICK_MS = 15_000;
const POB_STALE_MS = 60_000;

/**
 * The ASM Home view from the shared `asm-home` and `territory` queries (Home, EOD Reports, Planner and the tab badge all
 * read the same cache entries, so none of them adds a request). While a joint-visit card is live the clock ticks every
 * 15 s so its countdown stays honest and it disappears the moment it expires.
 */
export function useAsmHomeView() {
  const { state } = useSession();
  const asm = useAsmHome();
  const territory = useTerritory();
  const [now, setNow] = useState(() => new Date());

  const source = asm.loaded?.data ?? null;
  const territoryData = territory.loaded?.data ?? null;
  const mrAreas = useMemo(() => mrAreasFromTerritory(territoryData), [territoryData]);
  const areas = useMemo(() => asmAreas(territoryData, state.bootstrap?.territory.areas ?? []), [territoryData, state.bootstrap]);
  const view = useMemo(() => (source ? buildAsmHome(source, now, mrAreas) : null), [source, now, mrAreas]);
  const hasLiveBell = (source?.bell_cards.length ?? 0) > 0;

  useEffect(() => {
    if (!hasLiveBell) return;
    const timer = setInterval(() => setNow(new Date()), BELL_TICK_MS);
    return () => clearInterval(timer);
  }, [hasLiveBell]);

  /** Pull-to-refresh: the ASM Home batch only (territory keeps its own 5-minute cache, so no duplicate read). */
  const refetch = async () => {
    await asm.refetch();
    setNow(new Date());
  };

  return { view, areas, loaded: asm.loaded, error: asm.error, refetch };
}

/** Approvals tab badge: profiles + links + today's ad-hoc stops, from the cached ASM Home entry (no extra request). */
export function useAsmPendingApprovals(): number {
  const { loaded } = useAsmHome();
  const source = loaded?.data ?? null;
  return useMemo(() => (source ? buildAsmHome(source).approvals.total : 0), [source]);
}

/** Today's per-MR POB, fetched only while the POB ranking is showing. */
export function useTeamPob(team: readonly TeamMrRow[], enabled: boolean) {
  const userId = useUserId();
  const today = getCurrentIstDateString();
  const ids = useMemo(() => pobRequestIds(team), [team]);
  const query = useQuery({
    queryKey: ["asm-team-pob", userId, today, ids.join(",")],
    queryFn: ({ signal }) => loadTeamPob(endpoints, ids, today, signal),
    enabled: enabled && userId !== null,
    staleTime: POB_STALE_MS,
    retry: false,
  });
  const pobByMr = useMemo(() => teamPobByMr(team, query.data), [team, query.data]);
  return { pobByMr, loading: enabled && query.isFetching && !query.data };
}
