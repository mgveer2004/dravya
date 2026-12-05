import { pino } from "pino";
import { logLevel } from "./config/env.ts";

export const REDACT_PATHS = [
  "req.headers.authorization",
  "req.headers.cookie",
  'res.headers["set-cookie"]',
  "req.body",
  "*.password",
  "*.password_hash",
  "*.current_password",
  "*.new_password",
  "*.temporary_password",
  "*.temporaryPassword",
  "*.token",
  "*.access_token",
  "*.refresh_token",
  "*.session_sig",
  "*.phone",
  "*.phone_number",
  "*.mobile_number",
  "*.email",
  "*.identifier",
  "*.notes",
  "*.personal_notes",
  // node-postgres errors echo the offending row (`detail`), the statement context (`where`) and bound values.
  "err.detail",
  "err.where",
  "err.parameters",
  "*.detail",
];

export const logger = pino({
  level: logLevel,
  redact: { paths: REDACT_PATHS, censor: "[REDACTED]" },
  base: { service: "dravya-api" },
});
