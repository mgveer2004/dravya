import type { MrSummaryResponse } from "@dravya/shared";
import type { Endpoints } from "../../api/endpoints";
import { mapWithConcurrency } from "../../api/resilience";
import { isRouteStarted, type TeamMrRow } from "../../home/asm-home-state";

/** Per-MR reads stay well inside the per-user rate limit even on a large team. */
export const POB_MAX_MRS = 25;
const POB_CONCURRENCY = 3;

/** Today's doctor + chemist POB rupees from a single-day, single-MR summary; null when the day detail is missing. */
export function pobFromSummary(summary: MrSummaryResponse): number | null {
  const pob = summary.eod_detail?.bag_rollup.pob;
  return pob ? pob.doctor_total_inr + pob.chemist_total_inr : null;
}

/** MRs whose route started today: the only ones who can have POB, so the only ones worth a request. */
export function pobRequestIds(team: readonly TeamMrRow[]): string[] {
  return team
    .filter((row) => isRouteStarted(row.status))
    .map((row) => row.mrId)
    .sort()
    .slice(0, POB_MAX_MRS);
}

/**
 * Real POB per MR for one IST day from GET /api/reports/mr-summary?mrId=&from=&to= (the team summary carries no
 * rupees). Loaded only when the ASM switches My Team Today to POB; a failed read is null, never a fake ₹0.
 */
export async function loadTeamPob(
  api: Pick<Endpoints, "getMrSummary">,
  mrIds: readonly string[],
  date: string,
  signal?: AbortSignal,
): Promise<Record<string, number | null>> {
  const values = await mapWithConcurrency(mrIds, POB_CONCURRENCY, (mrId) =>
    api.getMrSummary({ mrId, from: date, to: date }, signal).then(pobFromSummary, () => null),
  );
  return Object.fromEntries(mrIds.map((mrId, index) => [mrId, values[index] ?? null]));
}

/** An MR who never started today's route has ₹0 POB; a started MR shows what the server returned (or unknown). */
export function teamPobByMr(team: readonly TeamMrRow[], fetched: Readonly<Record<string, number | null>> | undefined): Record<string, number | null> {
  return Object.fromEntries(team.map((row) => [row.mrId, isRouteStarted(row.status) ? (fetched?.[row.mrId] ?? null) : 0]));
}
