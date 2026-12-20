import { useEffect, useMemo, useState } from "react";
import { buildAsmHome } from "../../home/asm-home-state";
import { useAsmHome, useTerritory } from "../../home/use-home-data";
import { asmZoneSummary, mrAreasFromTerritory } from "./asm-areas";

const BELL_TICK_MS = 15_000;

/**
 * The ASM Home view from the shared `asm-home` and `territory` queries (Home, EOD Reports, Planner and the tab badge all
 * read the same cache entries, so none of them adds a request). While a joint-visit card is live the clock ticks every
 * 15 s so its countdown stays honest and it disappears the moment it expires.
 */
export function useAsmHomeView() {
  const asm = useAsmHome();
  const territory = useTerritory();
  const [now, setNow] = useState(() => new Date());

  const source = asm.loaded?.data ?? null;
  const territoryData = territory.loaded?.data ?? null;
  const mrAreas = useMemo(() => mrAreasFromTerritory(territoryData), [territoryData]);
  const zone = useMemo(() => asmZoneSummary(territoryData), [territoryData]);
  const view = useMemo(() => (source ? buildAsmHome(source, now, mrAreas) : null), [source, now, mrAreas]);
  const hasLiveBell = (source?.bell_cards.length ?? 0) > 0;

  useEffect(() => {
    if (!hasLiveBell) return;
    const timer = setInterval(() => setNow(new Date()), BELL_TICK_MS);
    return () => clearInterval(timer);
  }, [hasLiveBell]);

  /**
   * Pull-to-refresh: the ASM Home batch plus one territory read, so an RBM's zone / area edit shows on demand. Mount
   * never adds a territory request: the shared query keeps its 5-minute cache.
   */
  const refetch = async () => {
    await Promise.allSettled([asm.refetch(), territory.refetch()]);
    setNow(new Date());
  };

  return { view, zone, territory: territoryData, loaded: asm.loaded, error: asm.error, refetch };
}

/** Approvals tab badge: profiles + links + today's ad-hoc stops, from the cached ASM Home entry (no extra request). */
export function useAsmPendingApprovals(): number {
  const { loaded } = useAsmHome();
  const source = loaded?.data ?? null;
  return useMemo(() => (source ? buildAsmHome(source).approvals.total : 0), [source]);
}
