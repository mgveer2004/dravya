import { readFileSync } from "node:fs";
import type { ConnectionOptions } from "node:tls";

/**
 * Supabase Root 2021 CA (public; SHA-256 80:70:25:AD:…:CA:FA, expires 2031-04-26). Supavisor
 * accepts plaintext connections, so every client must pin TLS with this CA explicitly.
 */
const SUPABASE_ROOT_CA = readFileSync(
  new URL("../../certs/supabase-prod-ca-2021.crt", import.meta.url),
  "utf8",
);

/** 6543 = Supavisor transaction pooler (runtime pools); 5432 = session pooler (migrations, seed). */
export type SupavisorPort = "5432" | "6543";

export interface PgConnectionParams {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
  ssl: ConnectionOptions;
}

/**
 * Explicit fields instead of `connectionString`, so URL parameters such as `sslmode` can never
 * downgrade the verified-TLS settings.
 */
export function pgConnectionParams(url: string, expectedPort: SupavisorPort): PgConnectionParams {
  const parsed = new URL(url);
  if (parsed.protocol !== "postgresql:" && parsed.protocol !== "postgres:") {
    throw new Error("Database URL must use the postgresql:// scheme.");
  }
  if (parsed.port !== expectedPort) {
    throw new Error(`Database URL must target Supavisor port ${expectedPort}.`);
  }
  return {
    host: parsed.hostname,
    port: Number(parsed.port),
    user: decodeURIComponent(parsed.username),
    password: decodeURIComponent(parsed.password),
    database: decodeURIComponent(parsed.pathname.replace(/^\//, "")) || "postgres",
    ssl: { ca: SUPABASE_ROOT_CA, rejectUnauthorized: true, minVersion: "TLSv1.3" },
  };
}
