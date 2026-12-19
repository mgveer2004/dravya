import type { Role } from "@dravya/shared";
import { HttpError } from "../http/errors.ts";
import { enforcePasswordGate, unpassedPasswordGate } from "./password-gate.ts";
import { isPgError, type Db, type DbClient } from "./types.ts";

/** begin_session raises these with SQLSTATE DV401 (drizzle/0001, app_private.bind_session_context). */
const SESSION_REJECTIONS = new Set(["USER_SUSPENDED", "USER_EXITED", "ROLE_MISMATCH"]);

/** Interactive admin work (login lookup, password change, user lifecycle) never needs 60s. */
const ADMIN_STATEMENT_TIMEOUT = "10s";

export type Actor = { userId: string; role: Role };

export type Sessions = {
  /** Request-path transaction as app_request with signed, RLS-enforced context for the user. */
  withSession<T>(userId: string, role: Role, fn: (client: DbClient) => Promise<T>): Promise<T>;
  /** Userless app_admin transaction: login credential lookup and CEO bootstrap only. */
  withAdminSession<T>(fn: (client: DbClient) => Promise<T>): Promise<T>;
  /**
   * app_admin transaction on behalf of a signed-in user. Re-verifies the actor's live status and
   * role inside the same transaction, so the kill-switch also covers privileged writes.
   */
  withActorAdminSession<T>(actor: Actor, fn: (client: DbClient) => Promise<T>): Promise<T>;
  /** Connectivity probe for health / readiness. */
  ping(): Promise<boolean>;
};

export type SessionPools = { request: Db; admin: Db };

export function createSessions(pools: SessionPools): Sessions {
  async function transaction<T>(
    db: Db,
    setup: (client: DbClient) => Promise<void>,
    fn: (client: DbClient) => Promise<T>,
  ): Promise<T> {
    const client = await db.connect();
    try {
      await client.query("BEGIN");
    } catch (err) {
      client.release(true);
      throw err;
    }

    // A connection whose ROLLBACK failed is in an unknown state and must never be reused.
    let destroy = false;
    try {
      await setup(client);
      const result = await fn(client);
      await client.query("COMMIT");
      return result;
    } catch (err) {
      try {
        await client.query("ROLLBACK");
      } catch {
        destroy = true;
      }
      throw toSessionError(err);
    } finally {
      client.release(destroy);
    }
  }

  const enterAdmin = async (client: DbClient) => {
    await client.query("SELECT app.begin_service_session('app_admin')");
    await client.query("SELECT set_config('statement_timeout', $1, true)", [ADMIN_STATEMENT_TIMEOUT]);
  };

  return {
    withSession(userId, role, fn) {
      return transaction(
        pools.request,
        async (client) => {
          await client.query("SELECT app.begin_session($1, $2)", [userId, role]);
          await enforcePasswordGate(client);
        },
        fn,
      );
    },

    withAdminSession(fn) {
      return transaction(
        pools.admin,
        async (client) => {
          await enterAdmin(client);
          // A gated request whose first transaction is userless still gets the kill-switch and password verdicts.
          const gate = unpassedPasswordGate();
          if (gate) {
            await assertActiveActor(client, gate);
            await enforcePasswordGate(client);
          }
        },
        fn,
      );
    },

    withActorAdminSession(actor, fn) {
      return transaction(
        pools.admin,
        async (client) => {
          await enterAdmin(client);
          await assertActiveActor(client, actor);
          await enforcePasswordGate(client);
        },
        fn,
      );
    },

    async ping() {
      try {
        const client = await pools.request.connect();
        try {
          await client.query("SELECT 1");
          return true;
        } finally {
          client.release();
        }
      } catch {
        return false;
      }
    },
  };
}

/** Same verdicts as app_private.bind_session_context, for transactions that run as app_admin. */
async function assertActiveActor(client: DbClient, actor: Actor): Promise<void> {
  const { rows } = await client.query<{ status: string; role: string }>(
    "SELECT status, role FROM public.users WHERE id = $1",
    [actor.userId],
  );
  const row = rows[0];
  if (!row || row.status === "EXITED") throw new HttpError(401, "USER_EXITED");
  if (row.status !== "ACTIVE") throw new HttpError(401, "USER_SUSPENDED");
  if (row.role !== actor.role) throw new HttpError(401, "ROLE_MISMATCH");
}

function toSessionError(err: unknown): unknown {
  if (isPgError(err, "DV401") && SESSION_REJECTIONS.has(err.message)) {
    return new HttpError(401, err.message);
  }
  return err;
}
