import { TLSSocket } from "node:tls";
import pg from "pg";
import { logger } from "../logger.ts";
import { pgConnectionParams } from "./connection.ts";
import type { Db } from "./types.ts";

/** Pool sizes from the security standard; app_reporting (3) and app_import_matcher (2) arrive with their features. */
export const POOL_SIZES = { request: 15, admin: 2 } as const;

export type RuntimePools = {
  request: pg.Pool;
  admin: pg.Pool;
  end: () => Promise<void>;
};

/**
 * Both pools connect over the Supavisor transaction pooler (6543) with verified TLS 1.3 and drop to
 * app_request / app_admin per transaction (src/db/session.ts). Production passes one zero-privilege login per pool
 * (`dravya_api_request` / `dravya_api_admin`, migration 0012); a single URL (legacy `postgres` login, scripts,
 * local development) serves both. Queries are never named, so nothing is server-side prepared across pooled backends.
 */
export function createRuntimePools(urls: string | { request: string; admin: string }): RuntimePools {
  const { request: requestUrl, admin: adminUrl } = typeof urls === "string" ? { request: urls, admin: urls } : urls;
  const make = (name: keyof typeof POOL_SIZES, databaseUrl: string) => {
    const pool = new pg.Pool({
      ...pgConnectionParams(databaseUrl, "6543"),
      max: POOL_SIZES[name],
      connectionTimeoutMillis: 5_000,
      idleTimeoutMillis: 30_000,
      application_name: `dravya-api-${name}`,
    });
    // Idle clients can error (pooler restart); without a listener that would crash the process.
    pool.on("error", (err) => logger.error({ err, pool: name }, "idle database client error"));
    return pool;
  };

  const request = make("request", requestUrl);
  const admin = make("admin", adminUrl);
  return { request, admin, end: async () => void (await Promise.all([request.end(), admin.end()])) };
}

export function asDb(pool: pg.Pool): Db {
  return {
    async connect() {
      const client = await pool.connect();
      return {
        async query(text, params) {
          const result = await client.query(text, params as unknown[] | undefined);
          return { rows: result.rows, rowCount: result.rowCount };
        },
        release: (destroy) => client.release(destroy),
      };
    },
  };
}

export type TlsInfo = { encrypted: boolean; authorized: boolean; protocol: string | null };

/** Inspects the client side of a live pooled connection: TLS version and CA verification. */
export async function probeTls(pool: pg.Pool): Promise<TlsInfo> {
  const client = await pool.connect();
  try {
    const stream = (client as unknown as { connection?: { stream?: unknown } }).connection?.stream;
    if (!(stream instanceof TLSSocket)) {
      return { encrypted: false, authorized: false, protocol: null };
    }
    return { encrypted: true, authorized: stream.authorized, protocol: stream.getProtocol() };
  } finally {
    client.release();
  }
}
