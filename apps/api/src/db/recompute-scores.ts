/**
 * Full trust-score rebuild against the configured database.
 *
 *   pnpm --filter @dravya/api score:recompute
 *
 * MRs first (doctor weights read R), then every doctor with a visit log. Prints how many of each were scored
 * and each MR's stored reliability_r.
 */
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { databaseUrls, loadEnv } from "../config/env.ts";
import { logger } from "../logger.ts";
import { recomputeAllScores } from "../services/scoring-engine.ts";
import { asDb, createRuntimePools } from "./pool.ts";
import { createSessions } from "./session.ts";

export type ScoredMr = { employeeCode: string | null; mrId: string; reliabilityR: string };

export type ScoreRecomputeSummary = {
  mrsRecomputed: number;
  doctorsRecomputed: number;
  mrs: readonly ScoredMr[];
};

export function formatScoreRecomputeSummary(summary: ScoreRecomputeSummary): string {
  const lines = [
    `MRs scored: ${summary.mrsRecomputed}`,
    `Doctors scored: ${summary.doctorsRecomputed}`,
    ...summary.mrs.map((mr) => `${mr.employeeCode ?? mr.mrId} reliability_r=${mr.reliabilityR}`),
  ];
  return `${lines.join("\n")}\n`;
}

async function main(): Promise<void> {
  const env = loadEnv();
  const database = databaseUrls(env);
  const pools = createRuntimePools({ request: database.request, admin: database.admin });
  const sessions = createSessions({ request: asDb(pools.request, "request"), admin: asDb(pools.admin, "admin") });
  try {
    const counts = await recomputeAllScores((fn) => sessions.withAdminSession(fn));
    const mrs = await sessions.withAdminSession(async (db) => {
      const { rows } = await db.query<{ mr_id: string; employee_code: string | null; reliability_r: string }>(
        `SELECT s.mr_id, u.employee_code, s.reliability_r::text AS reliability_r
         FROM public.mr_reliability_scores AS s
         JOIN public.users AS u ON u.id = s.mr_id
         ORDER BY u.employee_code NULLS LAST, s.mr_id`,
      );
      return rows.map((row) => ({
        employeeCode: row.employee_code,
        mrId: row.mr_id,
        reliabilityR: Number(row.reliability_r).toFixed(3),
      }));
    });
    process.stdout.write(
      formatScoreRecomputeSummary({
        mrsRecomputed: counts.mrsRecomputed,
        doctorsRecomputed: counts.doctorsRecomputed,
        mrs,
      }),
    );
  } catch (err) {
    logger.fatal({ err }, "score:recompute failed");
    process.exitCode = 1;
  } finally {
    await pools.end();
  }
}

const entry = process.argv[1];
if (entry !== undefined && resolve(entry) === resolve(fileURLToPath(import.meta.url))) {
  await main();
}
