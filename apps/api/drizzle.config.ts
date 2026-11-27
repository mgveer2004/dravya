import { config as loadDotenv } from "dotenv";
import { defineConfig } from "drizzle-kit";
import { pgConnectionParams } from "./src/db/connection.ts";

loadDotenv({ quiet: true });

const migrationUrl = process.env.MIGRATION_DATABASE_URL ?? "";

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/schema.ts",
  out: "./drizzle",
  // Session Pooler only: DDL over the transaction pooler (6543) is unsafe.
  dbCredentials: migrationUrl === "" ? { url: "" } : pgConnectionParams(migrationUrl, "5432"),
  schemaFilter: ["public"],
  extensionsFilters: ["postgis"],
  entities: {
    roles: {
      provider: "supabase",
      exclude: [
        "postgres",
        "anon",
        "authenticated",
        "service_role",
        "authenticator",
        "dashboard_user",
        "pgbouncer",
        "supabase_admin",
        "supabase_auth_admin",
        "supabase_storage_admin",
        "supabase_read_only_user",
      ],
    },
  },
  migrations: {
    table: "__drizzle_migrations",
    schema: "drizzle",
  },
  strict: true,
  verbose: true,
});
