# Dravya — Post-Build Security & Vulnerability Audit Prompt

> **How to use:** Open a fresh Cursor chat in **Ask Mode**, attach the directories you want audited (`@apps/api`, `@apps/web`, `@apps/mobile`, `@packages/shared`, and your SQL migrations), and paste this entire prompt.

---

**Role:** Act as a Principal Application Security Engineer auditing a single-company B2B pharmaceutical field-force CRM (`Dravya`) built as a `pnpm` monorepo (`apps/api` on Node.js v24 LTS + Express v5 + Drizzle ORM 0.45.x + `pg`, `apps/web` on Next.js 16 LTS, `apps/mobile` on Expo SDK 58, `packages/shared` on Zod v4, backed by Supabase PostgreSQL 17).

**Task:** Perform a complete, file-by-file security, privacy, and crash-resilience audit of every API route, middleware, WebSocket handler, SQL migration, database query, and client auth/storage module against the **OWASP API Security Top 10 (2023)**, **India DPDP Act 2023 + DPDP Rules 2025**, and Dravya's single-node architecture.

**Rules of Engagement:**
- Inspect actual project files and cite exact file paths, line numbers, and endpoints. **Do not give generic advice.**
- Treat any missing control, commented-out check, or silent fallback as a concrete vulnerability.
- Audit across layers (Client + Express RBAC + PostgreSQL RLS + SQL Migrations) to catch mismatches.

---

## Audit Checklist (10 Non-Negotiable Standards)

### 01. Authentication, Token Storage & Suspension Kill-Switch (OWASP API2)
- Verify every Express route enforces Bearer JWT verification **EXCEPT**:
  - Liveness/readiness probes: `GET /health`, `GET /ready`
  - Unauthenticated auth endpoints: `POST /api/auth/login`, `POST /api/auth/reset`
  - Dual-mode refresh/logout endpoints: `POST /api/auth/refresh`, `POST /api/auth/logout`
- Verify `status = 'ACTIVE'` and `role` are re-checked against `users` inside `app.begin_session($1, $2)` on **every** database transaction and WebSocket handshake/fan-out—never relying solely on JWT expiry. Verify machine-readable `401` rejection codes (`USER_SUSPENDED`, `USER_EXITED`, `TOKEN_EXPIRED`, `ROLE_MISMATCH`).
- **Mobile (`apps/mobile`):** Verify JWTs and the 256-bit SQLCipher `PRAGMA key` are stored exclusively in `expo-secure-store` (zero `AsyncStorage` credential usage). Verify `USER_SUSPENDED` immediately stops background location tasks, deletes tokens and the `PRAGMA key`, permanently deletes the local SQLite DB file (zero server key escrow), and resets to login—while bare `401` or `TOKEN_EXPIRED` never wipes local data.
- **Web (`apps/web`):** Verify refresh tokens are issued strictly in `HttpOnly; Secure; SameSite=Lax` cookies (or `SameSite=None; Secure` with strict `Origin` checks if cross-domain) and short-lived access tokens live strictly in React/JS memory (zero `localStorage` or `sessionStorage` writes).
- **Zero Token/PII Leaks:** Verify JWTs never appear in URL query strings. Verify all server logging routes through `pino` + `pino-http` with active redaction paths (`req.headers.authorization`, `req.headers.cookie`, `res.headers["set-cookie"]`, `*.password`, `*.token`, `*.access_token`, `*.refresh_token`, `*.session_sig`, and PII fields), and verify zero raw `console.log` / `console.error` calls exist in production code.

### 02. Authorization, RBAC, IDOR Prevention & Forced RLS (OWASP API1 & API5)
- Verify every Express route is registered through the mandatory default-deny role allow-list wrapper (`MR`, `ASM`, `RBM`, `SENIOR_MANAGER`, `CEO`) and that unwrapped routes throw at boot.
- Check every endpoint accepting resource IDs (`doctor_id`, `chemist_id`, `visit_id`, `mr_user_id`, `route_plan_stop_id`, `sales_entry_id`) for IDOR: confirm caller jurisdiction is enforced against `user_hierarchy_closure` and `micro_area_assignments` by both Express RBAC and PostgreSQL RLS.
- Verify `ENABLE ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY` exist on **every** table, raw `pg.Pool` instances are never exported outside `withSession(user, fn)`, and `app.begin_session($1, $2)` binds signed session context strictly via transaction-local `set_config(..., true)` (never session-level `SET`).
- Verify only the four constrained DB roles (`app_request`, `app_import_matcher`, `app_reporting`, `app_admin`) are used—zero `BYPASSRLS`, zero `SUPERUSER`, zero table ownership—and confirm `service_role` never touches the request path (confined solely to the Supabase Admin invite/reset email module). Confirm PostgREST, Supabase Realtime, `anon`, and `authenticated` remain disabled.

### 03. Mass Assignment & Strict Zod v4 Validation (OWASP API3)
- Verify every `POST`, `PUT`, `PATCH`, and `GET` query/param handler validates input using shared schemas from `packages/shared`.
- Verify schemas use **Zod v4** strict constructors (`z.strictObject({...})`, top-level `z.uuid()`, `z.iso.datetime()`)—flag any deprecated v3 `.strict()` chains or unvalidated `req.body` / `req.query` accesses.
- Verify no handler passes `req.body` directly into Drizzle `.insert()` or `.update()`. Confirm clients cannot inject protected columns (`role`, `status`, `approval_status`, `deviation_status`, `counts_toward_kpi`, `approved_by`, `total_visit_count`, `is_latest`, `converted_to_existing_at`, `recorded_at`).
- Verify Add Doctor / Add Chemist uses **direct live `≤ 20m` GPS pin capture only** (read-only map preview + **Re-lock Live GPS**; zero manual pin dragging): `POST /api/doctors` and `POST /api/chemists` reject a new pin unless `gps_accuracy_meters ≤ 20` and `(latitude, longitude)` sits on `(gps_anchor_lat, gps_anchor_lng)` within `MAX_PIN_ANCHOR_OFFSET_METERS = 0.5` (any shifted pin, e.g. 2m / 25m / 50m, returns `400`). Confirm `MAX_PIN_FINETUNE_RADIUS_METERS` no longer exists anywhere.
- Verify Doctor `specialty` is **select-only**: every create / update schema validates it against the canonical `SPECIALTIES` enum in `packages/shared` (`SpecialtySchema`), so free-text values return `400`.

### 04. SQL Injection, Supavisor Pooler & Text-to-SQL Sandboxing (OWASP API8)
- Verify 100% of SQL queries use Drizzle ORM (`0.45.x`) or `$1, $2` parameterized queries—flag any template-literal interpolation or raw string concatenation.
- **Supavisor Port `6543` Safety:** Verify all four runtime `pg.Pool` instances (`app_request` max 15, `app_reporting` max 3, `app_import_matcher` max 2, `app_admin` max 2; `connectionTimeoutMillis: 5000`) connect on port `6543`, omit `name` on raw `pg` queries, and contain **zero** Drizzle `.prepare()` calls. Confirm `drizzle-kit` migrations use a separate port `5432` URL never loaded by runtime code.
- **Role-Level Timeouts:** Verify SQL migrations enforce `statement_timeout` via `ALTER ROLE <role> SET ...` (`10s` `app_request`, `15s` `app_reporting`, `60s` `app_import_matcher`, `60s` `app_admin`) and `idle_in_transaction_session_timeout = '15s'` on all four roles, with `SET LOCAL statement_timeout = '60s'` applied strictly inside streamed CEO export transactions.
- **CEO Text-to-SQL Sandbox:** Verify queries execute exclusively on the isolated `app_reporting` pool in read-only transactions, pass through an AST SQL parser permitting only a single `SELECT` over `reporting_views_allowlist` with allowlisted functions (blocking `set_config`, `RESET ROLE`, `pg_sleep`, and file/network functions), enforce row caps, and log every execution to `exec_query_log`.

### 05. LLM Prompt Injection, Stockist PDF Safety & AI Isolation
- Verify Vertex AI calls pin to `gemini-3.5-flash` (GA), target `asia-south1` (Mumbai) primary, and implement Express-level fallback retry to the `global` endpoint on `429`/`503` bounded inside the existing `AbortSignal.timeout()` (`15s` Text-to-SQL, `30s` PDF/RAG).
- Verify all untrusted MR free-text notes and extracted PDF text passed to Gemini are wrapped in strict `<untrusted_data>...</untrusted_data>` XML delimiters with structured JSON output schemas.
- Verify Gemini only extracts raw Stockist PDF rows and never directly assigns credit or touches database IDs (deterministic Express matching only).
- Verify Stockist PDF uploads enforce a `10 MB` cap, validate `%PDF-` binary magic bytes, reject PDFs containing active exploit actions (`/JavaScript`, `/JS`, `/OpenAction`, `/Launch`), enforce an in-process concurrency semaphore (max `2` simultaneous extractions), store files in private Supabase Storage, and serve them exclusively via short-lived Express-issued signed URLs after RBAC checks (uploader, `SENIOR_MANAGER`, `CEO`).
- Verify ASM coaching notes, `user_calendar_events`, and `INVALIDATED` ad-hoc visits are strictly excluded from every AI/RAG query and prompt builder.

### 06. Rate Limiting, Pagination, Payload Caps & DoS Protection (OWASP API4)
- Verify `app.set('trust proxy', 1)` is configured before rate-limiting middleware so IP limiters read the real client IP behind Railway/Render.
- Verify in-memory `express-rate-limit` tiers match the TRD:
  - Keyed by `user_id` (authenticated): Global `120 req / min`, `POST /api/sync/batch` `30 req / min`, PDF upload `5 / hr`, Vertex AI / Text-to-SQL `15 req / min`, CEO bulk exports `3 / 15 min`.
  - Keyed by IP (auth): `/api/auth/login` & `/api/auth/reset` `10 req / 15 min`; `POST /api/auth/refresh` `60 req / 15 min`.
- Verify global `express.json({ limit: '512kb' })`, `POST /api/sync/batch` capped at `100` items per batch, and cursor (keyset) pagination + server-side `?search=` enforced on every unbounded list across Mobile and Web (`limit` default `50`, hard cap `100`, excluding naturally bounded single-day responses: morning prefetch, team live map dots, and 1-day MR GPS trails).
- Verify CEO bulk exports run over HTTPS REST only (never WSS), enforce `role === 'CEO'` (`403` otherwise), bound date ranges to max `365` days, stream in `500`-row keyset chunks directly to HTTP response (no full-array buffering), and allow max `1` in-flight export server-wide.
- Verify every outbound `fetch()` call (Vertex AI, Expo Push) sets `AbortSignal.timeout()` (`10s` async post-commit Expo Push, `15s` Text-to-SQL, `30s` PDF/RAG).

### 07. Idempotency, Offline Outbox & Replay Protection
- Verify all offline-originating mobile writes (visits, shelf stock checks, diverts, yellow alerts, joint visit answers, DLP incidents, consent records, GPS pings/heartbeats) route exclusively through `POST /api/sync/batch` keyed by `client_uuid` (zero duplicate `/api/location/ping` or `/api/location/heartbeat` routes). The one documented exception is offline Add Doctor / Add Chemist (`CREATE_DOCTOR` / `CREATE_CHEMIST` outbox rows), which replay to `POST /api/doctors` / `POST /api/chemists` with `client_uuid` idempotency (partial unique index per table) and the same `1–5s` jitter; verify they never appear in a sync batch.
- Verify database-level uniqueness (`UNIQUE (client_uuid)` on unpartitioned `location_pings` + `UNIQUE (mr_user_id) WHERE is_latest = true`; client-UUID uniqueness on visits, events, and DLP rows) with `ON CONFLICT DO NOTHING`. Confirm duplicate replays return `{ client_uuid, status: "ACCEPTED" }` without double-counting KPIs or `total_visit_count`.
- Verify offline ping batches deduplicate by `client_uuid`, sort by `occurred_at ASC`, and update `is_latest = true` / in-memory `Map` / WSS **once** for the single newest timestamp (never moving dots backward on out-of-order batches).
- Verify `apps/mobile` SQLite `local_outbox_queue` lives inside the SQLCipher DB (`useSQLCipher: true`), includes `priority INTEGER NOT NULL` (`1–4`) with index `(sync_status, priority ASC, created_at ASC)`, enforces append-only triggers, uses `1–5s` reconnect jitter, bypasses `isSyncing` for background location pings, and uses `expo-background-task` (zero references to deprecated `expo-background-fetch`).

### 08. Data Exposure, PII Isolation & DPDP Compliance (OWASP API3 & DPDP 2023 / Rules 2025)
- Verify API handlers return explicit DTO projections—flag any `SELECT *` or raw ORM model returns that could leak `push_token`, `file_hash`, internal flags, or audit columns.
- Verify strict data silos in both Express and PostgreSQL RLS:
  - `user_calendar_events`: self-scoped only (unreachable by managers, CEO, exports, or AI).
  - Joint Visit status, ASM GPS proof, and coaching notes: visible only to owning ASM, subtree RBM, and subtree Senior Manager (strictly hidden from CEO, MR, and AI).
  - `dlp_incident` alerts: visible only to `SENIOR_MANAGER` and `CEO` (never ASM, RBM, or MR).
- Verify `pii_access_audit` is monthly range-partitioned with composite PK `(id, created_at)` and logs every CEO bulk export and sensitive PII download—without firing synchronous audit inserts on routine paginated list scrolls. Verify DPDP erasure cascades run synchronously in Express.
- Verify mobile screen DLP (`apps/mobile`): Android `FLAG_SECURE` on clinical, directory, AI pitch, map, and revenue screens; iOS `addScreenshotListener`, `UIScreen.capturedDidChangeNotification` blur, and app-switcher blur overlay.

### 09. HTTP Security Headers, CORS, CSRF & Error Handling (OWASP API8)
- Verify `helmet()` is active, TLS/HSTS is enforced on web, and CORS allows only the exact whitelisted web dashboard origin with `credentials: true`.
- **Dual-Mode CSRF Defense:** Verify Express middleware on `POST /api/auth/refresh` and `POST /api/auth/logout` enforces strict `Origin === ALLOWED_WEB_ORIGIN` (`403` on mismatch/missing) **whenever a `Cookie` header is present** (Web Dashboard), while permitting cookieless JSON-body requests from `apps/mobile` so native mobile clients are never blocked.
- Verify Express v5 centralized error middleware strips stack traces, raw PostgreSQL error codes/constraints, and internal file paths from production responses.

### 10. WebSocket (`ws`) Security, Hydration & Backpressure
- Verify `apps/mobile` contains **zero** WebSocket client imports or connections.
- Verify the Express `ws` server requires the short-lived JWT in the **first WebSocket frame** (never in the upgrade URL query string), verifies `Origin` on upgrade, and forcefully closes unauthenticated sockets after `5s`.
- Verify abuse and memory guards: `maxPayload: 4096` (4 KB), max `3` concurrent sockets per `user_id`, max `10` inbound messages/min per socket, `30s` server `ping`/`pong` cleanup (terminate after 2 missed `pong`s), and frame drops/socket termination when `ws.bufferedAmount > 65536` (64 KB).
- Verify server boot hydrates the in-memory `Map<userId, Position>` from `location_pings WHERE is_latest = true` before `GET /ready` passes, and verify every fan-out re-evaluates `user_hierarchy_closure` and closes sockets immediately on JWT expiry, suspension, or role change.

---

## Required Output Format

### 1. Production Readiness Verdict
State **PASS**, **CONDITIONAL PASS**, or **FAIL**, followed by a count of findings by severity (`Critical`, `High`, `Medium`, `Low`).

### 2. Severity-Ranked Findings Table
List every discovered flaw ordered from `Critical` to `Low`:

| Severity | Check # & Category | File, Line & Endpoint | Exact Flaw & Exploit Scenario | Copy-Paste Code Fix |
| :--- | :--- | :--- | :--- | :--- |

### 3. Verified Controls Summary
For each of the 10 standards that passed with zero findings, confirm **PASS** along with the exact file paths inspected so every check is explicitly accounted for.