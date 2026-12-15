import type { DbClient } from "../db/types.ts";

/**
 * Daily decay rebuild. Asia/Kolkata has no daylight saving, so 02:00 IST is always 20:30 UTC the previous calendar day.
 * No external scheduler: one `setTimeout` armed for the next 02:00, then again after each run.
 */

const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;
const SCORE_HOUR_IST = 2;
const SCORE_MINUTE_IST = 0;

/**
 * Shared by every API process. The one-argument bigint lock space is distinct from `(int, int)` locks.
 * 1145386585 is the ASCII bytes of "DRVY".
 */
export const SCORING_ADVISORY_LOCK_KEY = "1145386585";

export type ScoreSchedulerLog = {
  info: (bindings: Record<string, unknown>, message: string) => void;
  error: (bindings: Record<string, unknown>, message: string) => void;
};

/** The rebuild runs in development and production. Tests never arm it. */
export function scoreSchedulerEnabled(nodeEnv: string | undefined): boolean {
  return nodeEnv !== "test";
}

/** The next 02:00 Asia/Kolkata strictly after `now`. */
export function nextScoreRecomputeAt(now: Date): Date {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  const year = ist.getUTCFullYear();
  const month = ist.getUTCMonth();
  const day = ist.getUTCDate();
  let runAt = Date.UTC(year, month, day, SCORE_HOUR_IST, SCORE_MINUTE_IST, 0, 0) - IST_OFFSET_MS;
  if (runAt <= now.getTime()) {
    runAt = Date.UTC(year, month, day + 1, SCORE_HOUR_IST, SCORE_MINUTE_IST, 0, 0) - IST_OFFSET_MS;
  }
  return new Date(runAt);
}

/**
 * One rebuild across instances. Supavisor transaction mode (port 6543) pins a backend only for an open
 * transaction, so the session advisory lock is taken and held on that backend until the rebuild finishes.
 * Scoring itself uses the pool; this transaction stays idle, so its idle-in-transaction timeout is turned off
 * or the role default (15s) would drop the lock mid-run.
 */
export async function runGuardedScoreRecompute(
  connectLock: () => Promise<DbClient>,
  recompute: () => Promise<unknown>,
): Promise<"ran" | "skipped"> {
  const client = await connectLock();
  let destroy = false;
  let locked = false;
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('idle_in_transaction_session_timeout', '0', true)");
    await client.query("SELECT set_config('statement_timeout', '0', true)");
    const { rows } = await client.query<{ locked: boolean }>(
      "SELECT pg_try_advisory_lock($1::bigint) AS locked",
      [SCORING_ADVISORY_LOCK_KEY],
    );
    locked = rows[0]?.locked === true;
    if (!locked) {
      await client.query("COMMIT");
      return "skipped";
    }
    await recompute();
    await client.query("SELECT pg_advisory_unlock($1::bigint)", [SCORING_ADVISORY_LOCK_KEY]);
    locked = false;
    await client.query("COMMIT");
    return "ran";
  } catch (err) {
    destroy = true;
    if (locked) {
      try {
        await client.query("SELECT pg_advisory_unlock($1::bigint)", [SCORING_ADVISORY_LOCK_KEY]);
      } catch {
        // Ending the session below releases the lock.
      }
    }
    try {
      await client.query("ROLLBACK");
    } catch {
      // The connection is already unusable.
    }
    throw err;
  } finally {
    client.release(destroy);
  }
}

export type ScoreScheduler = { stop: () => void };

export type ScoreSchedulerOptions = {
  /** Defaults to `process.env.NODE_ENV`. `"test"` never schedules. */
  nodeEnv?: string;
  connectLock: () => Promise<DbClient>;
  recompute: () => Promise<unknown>;
  now?: () => Date;
  logger: ScoreSchedulerLog;
  schedule?: (run: () => void, delayMs: number) => unknown;
  cancel?: (timer: unknown) => void;
};

export function startDailyScoreRecompute(options: ScoreSchedulerOptions): ScoreScheduler {
  if (!scoreSchedulerEnabled(options.nodeEnv ?? process.env.NODE_ENV)) return { stop() {} };

  const schedule =
    options.schedule ??
    ((run: () => void, delayMs: number) => {
      const timer = setTimeout(run, delayMs);
      if (typeof timer.unref === "function") timer.unref();
      return timer;
    });
  const cancel = options.cancel ?? ((timer: unknown) => clearTimeout(timer as ReturnType<typeof setTimeout>));

  let timer: unknown;
  let stopped = false;

  const arm = () => {
    if (stopped) return;
    const current = (options.now ?? (() => new Date()))();
    const runAt = nextScoreRecomputeAt(current);
    const delayMs = Math.max(0, runAt.getTime() - current.getTime());
    options.logger.info({ nextRunAt: runAt.toISOString(), delayMs }, "daily score recompute scheduled");
    timer = schedule(() => {
      void runOnce();
    }, delayMs);
  };

  const runOnce = async () => {
    if (stopped) return;
    try {
      const outcome = await runGuardedScoreRecompute(options.connectLock, options.recompute);
      if (!stopped) options.logger.info({ outcome }, "daily score recompute finished");
    } catch (err) {
      options.logger.error({ err }, "daily score recompute failed");
    } finally {
      arm();
    }
  };

  arm();
  return {
    stop() {
      stopped = true;
      if (timer !== undefined) cancel(timer);
      timer = undefined;
    },
  };
}
