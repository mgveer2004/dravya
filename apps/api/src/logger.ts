import { pino } from "pino";
import { env } from "./env.ts";

export const REDACT_PATHS = [
  "req.headers.authorization",
  "req.headers.cookie",
  'res.headers["set-cookie"]',
  "req.body",
  "*.password",
  "*.token",
  "*.access_token",
  "*.refresh_token",
  "*.session_sig",
  "*.phone",
  "*.phone_number",
  "*.mobile_number",
  "*.email",
  "*.notes",
  "*.personal_notes",
];

export const logger = pino({
  level: env.LOG_LEVEL,
  redact: { paths: REDACT_PATHS, censor: "[REDACTED]" },
  base: { service: "dravya-api" },
});
