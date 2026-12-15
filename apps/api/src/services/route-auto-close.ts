import { nextRouteAutoCloseAt } from "@dravya/shared";
import type { DbClient } from "../db/types.ts";

/**
 * Closes started routes the MR never ended. `pg_cron` calls the same helper at 23:30 IST (18:00 UTC).
 * This wrapper passes `now` so a startup sweep can close yesterday without closing a route that is
 * still inside today's window. The helper is idempotent: a second call changes nothing.
 */
export async function closeStaleOpenRoutes(client: DbClient, now: Date = new Date()): Promise<number> {
  const { rows } = await client.query<{ closed: number | string }>(
    "SELECT app_private.auto_close_eod_routes($1::timestamptz)::int AS closed",
    [now.toISOString()],
  );
  return Number(rows[0]?.closed ?? 0);
}

export type RouteAutoCloseLog = {
  info: (bindings: Record<string, unknown>, message: string) => void;
  error: (bindings: Record<string, unknown>, message: string) => void;
};

/** The sweep runs in development and production. Tests never arm it. */
export function routeAutoCloseSchedulerEnabled(nodeEnv: string | undefined): boolean {
  return nodeEnv !== "test";
}

export type RouteAutoCloseHandle = {
  stop: () => void;
  /** Resolves after the startup sweep has finished (and the next 23:30 IST timer is armed). */
  ready: Promise<void>;
};

export type RouteAutoCloseOptions = {
  /** Defaults to `process.env.NODE_ENV`. `"test"` never sweeps or schedules. */
  nodeEnv?: string;
  closeStale: (now: Date) => Promise<number>;
  now?: () => Date;
  logger: RouteAutoCloseLog;
  schedule?: (run: () => void, delayMs: number) => unknown;
  cancel?: (timer: unknown) => void;
};

/**
 * One catch-up as soon as the process starts, then again at each 23:30 IST.
 * `"test"` returns a stopped handle and does not arm a timer, so unit tests stay quiet
 * unless they call `closeStaleOpenRoutes` themselves.
 */
export function startRouteAutoCloseScheduler(options: RouteAutoCloseOptions): RouteAutoCloseHandle {
  if (!routeAutoCloseSchedulerEnabled(options.nodeEnv ?? process.env.NODE_ENV)) {
    return { stop() {}, ready: Promise.resolve() };
  }

  const schedule =
    options.schedule ??
    ((run: () => void, delayMs: number) => {
      const timer = setTimeout(run, delayMs);
      if (typeof timer.unref === "function") timer.unref();
      return timer;
    });
  const cancel = options.cancel ?? ((timer: unknown) => clearTimeout(timer as ReturnType<typeof setTimeout>));
  const currentNow = options.now ?? (() => new Date());

  let timer: unknown;
  let stopped = false;

  const arm = (current: Date) => {
    if (stopped) return;
    const runAt = nextRouteAutoCloseAt(current);
    const delayMs = Math.max(0, runAt.getTime() - current.getTime());
    options.logger.info({ nextRunAt: runAt.toISOString(), delayMs }, "route auto-close scheduled");
    timer = schedule(() => {
      void runOnce();
    }, delayMs);
  };

  const runOnce = async () => {
    if (stopped) return;
    const current = currentNow();
    try {
      const closed = await options.closeStale(current);
      if (!stopped) options.logger.info({ closed }, "route auto-close sweep finished");
    } catch (err) {
      options.logger.error({ err }, "route auto-close sweep failed");
    } finally {
      if (!stopped) arm(current);
    }
  };

  const ready = runOnce();
  return {
    ready,
    stop() {
      stopped = true;
      if (timer !== undefined) cancel(timer);
      timer = undefined;
    },
  };
}
