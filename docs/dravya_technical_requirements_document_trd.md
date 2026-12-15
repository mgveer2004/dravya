> **ARCHITECTURE & ENGINEERING SPECIFICATION**

# Dravya — Technical Requirements Document (TRD)

**Single-Company Field-Force CRM — Locked Tech Stack, Protocol Contracts, Database Security & Crash-Prevention Guardrails**

> **Document Scope:** This TRD is the authoritative technical specification for Dravya's technology stack, LTS/stable versions, monorepo structure, network protocols, database connection topology, client encryption, security hardening, and single-node stability guardrails. Functional workflows, UI screens, and domain logic are governed exclusively by the five finalized business specifications (`QUESTIONARE_FORM_3.pdf`, `TERRITORY_hierarchy_4.pdf`, `MRWORKFLOW&ROUTE_2.pdf`, `ROUTEPLANNER(1).pdf`, and `dravya_mr_tracker_master_guide.md`).

---

## 1. System Scale & Reference Architecture

Dravya is engineered for a single-company deployment serving approximately 55 active users across a strict five-tier RBAC hierarchy (`MR`, `ASM`, `RBM`, `SENIOR_MANAGER`, `CEO`). No multi-tenancy or company switcher exists.

- **Compute Model:** The entire backend runs as a single Node.js process on one PaaS container (Railway, Render, or equivalent).
- **Zero Distributed Infrastructure:** No Redis, no multi-instance cluster, no external message broker, no separate worker container, no external Socket.io server, and no external workflow engine (e.g., n8n). At ~55 users, an in-process state map and database-native scheduling (`pg_cron`) provide lower latency, simpler failure modes, and zero operational bloat.
- **Decoupled API Boundary:** Neither the mobile application nor the web dashboard ever connects directly to PostgreSQL; 100% of database access routes through the Express API server.

---

## 2. System Topology & Communication Protocols

Dravya enforces a strict hybrid transport strategy tailored to the physical constraints of field mobile devices versus desktop manager browsers.

| Client / Service | Allowed Protocol(s) | Forbidden Protocol(s) | Technical Role |
| :--- | :--- | :--- | :--- |
| **Mobile App** (`app/(mr)`, `app/(asm)`) | HTTPS REST + Expo Push Notifications | WebSockets (WSS), Direct DB / PostgREST | All reads, offline SQLite outbox batch writes (`POST /api/sync/batch`), foreground refreshes, and push-triggered alerts. |
| **Web Dashboard** (Next.js App Router) | HTTPS REST + Secure WebSocket (WSS) | Direct DB / PostgREST, Supabase Realtime | All page queries, mutations, PDF uploads, and streamed file downloads via HTTPS; real-time Live Map dots, alerts, bell cards, and cross-device UI sync via WSS. |
| **Express Backend** (Single Process) | HTTPS REST + WS Server + PostgreSQL TCP | Direct client-facing DB exposure | Auth proxying, RLS session context, Zod validation, unified sync ingestion, in-memory live store, WSS fan-out, Vertex AI orchestration, Expo Push dispatch. |

### Protocol Split Rationale

- **Why Mobile Never Uses WebSockets:** Cellular handoffs, hospital basements, and OS background suspension cause persistent sockets to drop repeatedly and drain battery. Mobile apps queue writes locally in encrypted SQLite and sync over stateless HTTPS REST, receiving server-initiated alerts via Expo Push.
- **Why Web Uses WebSockets (WSS):** Desktop browsers maintain stable power and network links, allowing lightweight WSS push streams for live map telemetry and instant UI synchronization whenever an ASM takes action from their phone.
- **Why Bulk Exports Always Use HTTPS (Never WSS):** CEO CSV/Excel exports stream directly from Express to disk via standard HTTP chunked responses with native TCP backpressure, preventing browser RAM bloat and keeping the live WSS channel unblocked.

---

## 3. Locked Technology Stack & Verified LTS / Stable Versions

> **Stability Policy:** Use only verified LTS or stable releases. Canary, alpha, beta, and release-candidate (`-rc`) packages are strictly prohibited. All core technologies below are locked without substitution.

### 3.1 Monorepo & Workspace Topology

All three applications and shared validation contracts live in a single `pnpm` workspaces monorepo so TypeScript types, enums, and Zod v4 schemas are defined once and never duplicated across clients.

```text
dravya/
├── pnpm-workspace.yaml
├── apps/
│   ├── mobile/        # Expo SDK 58 (app/(mr) & app/(asm))
│   ├── web/           # Next.js v16 LTS Manager Dashboard
│   └── api/           # Node.js v24 LTS + Express v5 + ws Server
└── packages/
    └── shared/        # Canonical TypeScript types, RBAC enums, and Zod v4 contracts
```

### 3.2 Mobile Application (`apps/mobile`)

| Layer | Technology | Target Version | Technical Purpose & Constraints |
| :--- | :--- | :--- | :--- |
| **Framework** | React Native + Expo | Expo SDK 58 (`^58.0.0`, latest stable) | Cross-platform iOS/Android runtime for `app/(mr)` and `app/(asm)`. Requires EAS / Dev-Client builds (background location and SQLCipher do not run in Expo Go). |
| **Language** | TypeScript | `6.0.x` (or `5.9.x` stable) | Strict mode (`strict: true`) consuming `@dravya/shared` contracts. Pinned to the JS compiler (`6.0.x`/`5.9.x`); defer TS `7.x` (native Go compiler) until Expo, Drizzle, and ESLint complete native-API plugin ports. |
| **Navigation** | Expo Router | Bundled with SDK 58 | File-based routing with JWT-gated layout groups `app/(mr)` and `app/(asm)` calling the unified Express REST API surface. |
| **Server-State Cache** | TanStack Query | v5 (latest stable) | Volatile REST query caching, retries, and optimistic UI only. Never used for offline durability. |
| **Offline Persistence** | `expo-sqlite` (`useSQLCipher: true`) | Bundled with SDK 58 | Encrypted on-device SQLite database (via native SQLCipher plugin) hosting the append-only sync outbox and mutable local execution tables. |
| **Secure Key & Token Store** | `expo-secure-store` | Bundled with SDK 58 | Hardware-backed iOS Keychain / Android Keystore storage for access tokens, refresh tokens, and the local SQLCipher decryption key. |
| **List Rendering** | Shopify FlashList | Latest stable | High-frame-rate virtualization for directories, rosters, approval queues, and territory tables. |
| **Background Tracking** | `expo-location`, `expo-task-manager`, `expo-background-task` | Bundled with SDK 58 | Smart Pacing background GPS task, Android Foreground Service, and iOS stationary background heartbeat (replaces deprecated `expo-background-fetch`). |
| **Push & Screen DLP** | Expo Push Service, `expo-screen-capture` | Bundled with SDK 58 | Mobile alert delivery (`notification_log`), Android `FLAG_SECURE`, iOS screenshot/recording detection, and app-switcher blur. |

### 3.3 Manager Web Dashboard (`apps/web`)

| Layer | Technology | Target Version | Technical Purpose & Constraints |
| :--- | :--- | :--- | :--- |
| **Framework** | Next.js (App Router) | v16 Active LTS (`16.4.x`) | Strictly a UI frontend consuming Express REST + WSS (v14 is EOL; v15 Maintenance LTS ends Jan 2027). |
| **UI Runtime** | React | `v19.3.x` (latest stable) | Paired with Next.js 16 LTS. |
| **Language** | TypeScript | `6.0.x` (or `5.9.x` stable) | Consumes shared strict schemas and types from `packages/shared` (JS compiler; defer TS `7.x` until plugin ports complete). |
| **Styling & Components** | Tailwind CSS + Shadcn UI | Tailwind `v4.3.x` (latest stable) | Utility-first styling with accessible, composable dashboard components. |
| **State & Live Cache** | TanStack Query | v5 (latest stable) | REST caching; incoming WSS live map events write directly into cache via `queryClient.setQueryData`. |
| **Maps & Charts** | `@googlemaps/markerclusterer`, Recharts | Latest stable | Cluster rendering, accuracy circles, route polylines, and analytical dashboard charts. |

### 3.4 Backend API & Realtime Server (`apps/api`)

| Layer | Technology | Target Version | Technical Purpose & Constraints |
| :--- | :--- | :--- | :--- |
| **Runtime** | Node.js | v24 LTS (`24.x` Krypton; v26 LTS compatible) | Single-process runtime (v20 is EOL; v24 LTS provides maximum native-addon stability on PaaS). |
| **Web Framework** | Express.js | `v5.3.x` (stable LTS default) | REST API routing with native async promise error forwarding. |
| **Language** | TypeScript | `6.0.x` (or `5.9.x` stable) | End-to-end strict mode (`strict: true`) sharing `packages/shared` (JS compiler; defer TS `7.x` until plugin ports complete). |
| **WebSocket Server** | `ws` | Latest stable | Attached directly to the Express HTTP server inside the same Node.js process (no Socket.io). |
| **ORM & Migrations** | Drizzle ORM + `drizzle-kit` + `pg` | ORM `0.45.x` / Kit `0.31.x` | Latest stable release line (`1.0.0-rc.*` pre-releases excluded per Stability First policy). |
| **Validation & Security** | Zod, Helmet, `express-rate-limit`, `cookie-parser` | Zod `v4.6.x` (latest stable) | Strict request/param/query validation (unknown keys rejected), HTTP security headers, `HttpOnly` cookie parsing, and in-memory rate limiting. |
| **Structured Logging** | `pino` + `pino-http` | Latest stable | High-throughput JSON logging with mandatory PII/secret redaction paths. Raw `console.log` prohibited in production via ESLint. |

### 3.5 Database, Connection Pooling, Auth & Storage

| Layer | Technology | Target Version / Config | Technical Purpose & Constraints |
| :--- | :--- | :--- | :--- |
| **Database** | Supabase PostgreSQL | PostgreSQL 17 | Primary relational store with forced Row-Level Security (RLS) on every table. |
| **Connection Topology** | Supavisor Pooler | Port 6543 (Runtime) / Port 5432 (CLI) | Runtime `pg.Pool` instances connect via Transaction Pooler (6543, IPv4, unnamed queries). `drizzle-kit` migrations use Session Pooler (5432). |
| **Required Extensions** | `postgis`, `pgvector`, `pg_cron`, `pg_net` | Enabled in DB | Geospatial queries (`geography(Point, 4326)`), Phase 2 RAG embeddings, scheduled SQL jobs, and outbound HTTP triggers. |
| **Authentication** | Supabase Auth (JWT) | Proxied via `/api/auth/*` | Short-lived access tokens + rotating refresh tokens (revoked on suspension). JWT payload carries only `user_id` and `role`. |
| **Disabled Surfaces** | PostgREST, Supabase Realtime, `anon` / `authenticated` | Explicitly Closed | Zero exposed PostgREST schemas, zero Realtime channels, zero client-side Supabase DB queries. |
| **Object Storage & Secrets** | Supabase Private Storage, Supabase Vault | Private bucket + Host secret store | Stockist PDF storage (short-lived signed URLs issued exclusively by Express). Secrets never stored in Git or client bundles. |

### 3.6 Third-Party APIs & Data Residency Locks

| Service | Configuration & Pinning | Strict Usage Boundary |
| :--- | :--- | :--- |
| **Google Maps API** | Maps SDK (Mobile/Web) + Directions display | Visual map rendering, polylines, and driving directions **ONLY**. Never called for geofencing, proximity, or distance verification ($0 on-device Haversine handles all distance math). |
| **Gemini (Vertex AI)** | Model: `gemini-3.5-flash` (GA); Primary: `asia-south1` (Mumbai) with Express-managed fallback to `global` endpoint | Stockist PDF data extraction (deterministic Express code handles all DB matchmaking), Phase 2 RAG pitches, dynamic AI questionnaire generation, and CEO Text-to-SQL. Because Google Cloud does not redirect regional URLs automatically, Express executes the `asia-south1` -> `global` fallback retry on regional `429`/`503` errors, bounded within the existing 15s/30s `AbortSignal.timeout()` (DPDP compliant). |
| **Expo Push Service** | Server-side async dispatch via Express | Asynchronous fire-and-forget delivery for mobile alerts; all attempts and receipts logged in `notification_log`. |

---

## 4. Backend Architecture & Data Access Engineering

### 4.1 ORM Boundaries, Partitioning & Raw-SQL Exceptions

Drizzle ORM (`0.45.x`) handles standard CRUD and transactional queries. Parameterized raw SQL migrations are explicitly permitted and documented for four PostgreSQL capabilities:

1. **PostGIS Spatial Columns:** `geography(Point, 4326)` columns and `ST_DWithin` GIST queries (used exclusively for non-decision tasks such as duplicate-facility checks and directory proximity — never arrival/exit decisions).
2. **Vector Embeddings:** `pgvector` columns and similarity indexes (Phase 2).
3. **Partial Unique & Filtered Indexes:** Enforced natively on unpartitioned tables (specifically `UNIQUE (mr_user_id) WHERE is_latest = true` on `location_pings`).
4. **Monthly-Partitioned Audit Table:** Range partitioning is applied strictly to `pii_access_audit` with a composite primary key `(id, created_at)` and automated monthly partition maintenance.

> **Why `location_pings` Is Unpartitioned in Phase 1:** In PostgreSQL, every `PRIMARY KEY` or `UNIQUE` constraint on a partitioned table must include the partition key (`occurred_at`), which conflicts with global `UNIQUE (client_uuid)` deduplication and the partial unique index `UNIQUE (mr_user_id) WHERE is_latest = true`. Because ~55 active users generate only ~2–3 million ping rows per year, keeping `location_pings` as a standard unpartitioned PostgreSQL 17 table guarantees native database-level idempotency and sub-millisecond indexed lookups with zero partitioning friction.

### 4.2 Unified Write Ingestion Contract (`POST /api/sync/batch`)

All mobile writes — including visit submissions, diverts, joint visit answers, DLP incidents, consent logs, and GPS pings/heartbeats — ingest through one single idempotent endpoint: `POST /api/sync/batch`. No separate `/api/location/ping` or `/api/location/heartbeat` routes exist.

- **Event Types (10 total):** `VISIT_SUBMISSION`, `MR_DIVERTED`, `LEFT_WITHOUT_SUBMIT`, `EOD_AUTO_DIVERT`, `JOINT_VISIT_ANSWER`, `DLP_INCIDENT`, `CONSENT_RECORD`, `LOCATION_PING`, `LOCATION_HEARTBEAT`, and `YELLOW_ALERT`.
- **Ad-Hoc Route Targets:** An MR may only append **`ACTIVE`** doctors or chemists inside their currently assigned Areas to today's live route; `PENDING_APPROVAL` entities are rejected.
- **Idempotency:** Every item carries a client-generated `client_uuid`. Express deduplicates against DB unique constraints before writing and returns a per-item array: `{ client_uuid, status: "ACCEPTED" | "REJECTED", reason? }`.
- **Dual-Clock Architecture:** `occurred_at` records the device's GNSS fix timestamp (never device wall-clock); `recorded_at` records server receipt time; `sync_lag_seconds` computes the delta.
- **Direct Batched `location_pings` Persistence:** Location pings write directly inside `POST /api/sync/batch` (no volatile 60-second RAM write buffer, preventing trail loss on deploys). Incoming batches are deduplicated by `client_uuid`, sorted by `occurred_at ASC`, and committed atomically so only the single newest timestamp updates `is_latest = true` (protecting against out-of-order delayed syncs moving live map markers backward).
- **Mandatory `location_pings` Constraints & Indexes:** Global unique constraint on `(client_uuid)`, partial unique index on `(mr_user_id) WHERE is_latest = true`, and composite trail index on `(mr_user_id, occurred_at ASC)` for instant single-day polyline retrieval (`GET /api/live-map/mr/:mrId/trail?date=YYYY-MM-DD`).
- **Entity Creation Is Not a Sync Event:** Offline Add Doctor / Add Chemist submissions never enter `POST /api/sync/batch` (the 10 event types above stay locked). They replay directly to `POST /api/doctors` and `POST /api/chemists` with the same `client_uuid` (see §4.5 and §5.2). Their DPDP consent rows are queued as ordinary `CONSENT_RECORD` sync items only after the server returns the new entity id.

### 4.5 Entity Profiles & Tiered Doctor–Chemist Links (Migration `0014`)

- **Profile Columns:** `doctors` gains `gender`, `qualification`, `medical_reg_number`, `is_dispensing` (`NOT NULL DEFAULT false`), `opd_window`, `whatsapp_number`, `email`; `chemists` gains `drug_license_number`, `whatsapp_number`, `email` (shop name and owner name reuse `name` / `owner_name`; `customer_status` is required on creation). Enumerated columns carry `CHECK` constraints mirroring the shared Zod v4 enums (`DOCTOR_GENDERS`, `DOCTOR_QUALIFICATIONS`, `OPD_WINDOWS`, `CHEMIST_LINK_TIERS`).
- **GPS Pin Integrity (server-verified, direct live pin only):** Add Doctor / Add Chemist capture the pin as a direct live `≤ 20m` GPS fix only (read-only map preview + **Re-lock Live GPS**; zero manual pin dragging). Both tables keep the live fix in `gps_anchor_lat`, `gps_anchor_lng`, `gps_accuracy_meters`, which now equals the saved pin. A new pin is accepted only when `gps_accuracy_meters ≤ 20` (`MAX_PIN_SAVE_ACCURACY_METERS`) and the server-side Haversine distance from anchor to pin is `≤ 0.5m` (`MAX_PIN_ANCHOR_OFFSET_METERS`, floating-point tolerance only); any shifted pin is rejected with `400`. When a client omits the anchor, the server stores the pin itself as the anchor. No migration was needed: the `0014` columns are unchanged.
- **Select-Only Specialty:** Doctor `specialty` is validated against the canonical `SPECIALTIES` list (`SpecialtySchema` in `packages/shared`) on create and both update schemas; free-text values return `400`. The mobile form offers a searchable select-only picker with no custom text entry. `nearest_duplicate_distance_m` (same Micro-Area, warning radius `NEARBY_DUPLICATE_WARNING_METERS = 100`) is computed server-side and returned in the ASM approval queue.
- **Main Gate Join:** `POST /api/doctors` with `facility_type = 'MAIN_GATE'` and `existing_facility_id` attaches the doctor to an `ACTIVE` `MAIN_GATE` facility in the same Micro-Area (no new pin). A `FRONT_DOOR` facility can never take a second doctor. Joinable hospitals for a Micro-Area are listed by `GET /api/doctors/main-gates?microAreaId=…&search=…`.
- **Idempotent Creation:** `client_uuid UUID` with partial unique indexes `UNIQUE (client_uuid) WHERE client_uuid IS NOT NULL` on `doctors` and `chemists`. A replay by the same user returns the entity the first request created instead of inserting again.
- **`doctor_chemist_links` (many-to-many):** `link_tier` (`PRIMARY | SECONDARY | TERRITORY`), `distance_meters` (`CHECK 0–200`), `status` (`PENDING_APPROVAL | ACTIVE | REJECTED`), `requested_by`, `approved_by`, `approved_at`. Partial unique indexes allow one non-rejected link per `(doctor_id, chemist_id)` and **one `ACTIVE` `PRIMARY` per doctor**; lookups are indexed on `(doctor_id, status, link_tier)` and `(chemist_id, status, link_tier)`. Existing `chemists.linked_doctor_id` relationships were backfilled as `ACTIVE` `PRIMARY` links; the column is kept as a trigger-maintained read-only mirror for legacy readers.
- **Link Rules (enforced in Express and by the constraints):** every tier requires `distance_meters ≤ 200` (`MAX_CHEMIST_LINK_DISTANCE_METERS`), both entities `ACTIVE` and in the caller's Area, and, per Migration `0016`, `+ Link` is allowed on `ACTIVE` dispensing doctors (a non-empty `linked_chemists` on a dispensing doctor at initial creation is still rejected with `400`, so `is_dispensing = true` ⇒ zero linked chemists at creation). `entity_link_requests` (`0013`) gains `link_tier` and `distance_meters`; approval writes the `doctor_chemist_links` row, re-checks both rules, and atomically sets `is_dispensing = false` on the doctor in the same transaction.
- **Approval Lifecycle:** Links submitted with a new MR-created entity are stored `PENDING_APPROVAL`. ASM **Approve** flips the entity to `ACTIVE`, assigns its permanent code, activates its pending links (re-verifying `≤ 200m` and max-1-Primary), and notifies the assigned RBM (in-app notification row plus non-blocking post-commit Expo Push with `AbortSignal.timeout(10_000)`). ASM **Reject** requires a non-empty `reason` and marks the pending links `REJECTED`. ASM-created entities and links are `ACTIVE` immediately.
- **Read Projections:** Doctor and chemist list/detail DTOs return explicit columns (never `SELECT *`) with `linked_chemists` / `linked_doctors` sorted `PRIMARY → SECONDARY → TERRITORY`, each with `link_tier` and `distance_meters`. Route planning and the morning prefetch read linked chemists from `doctor_chemist_links WHERE status = 'ACTIVE'`, Primary first; `PENDING_APPROVAL` entities are excluded from planning, ad-hoc appends and other MRs' directories.
- **RLS:** `doctor_chemist_links` has `ENABLE` + `FORCE ROW LEVEL SECURITY` with policies following the same territory scoping as `doctors` / `chemists`, and explicit least-privilege grants per runtime role, verified by `db:audit`.
- **Unchanged Geofence Thresholds:** The live-pin rule only changes how a pin is captured. Arrival circles (`120m` Android / `200m` iOS), doorstep lock (`50m` for `60s`), watermark expiry (`100m` Front Door and chemist / `250m` Main Gate) and the ASM joint-visit radius (`250m`, checked on the ASM phone) are unchanged.

### 4.3 WebSocket (`ws`) Architecture & State Hydration

- **Authentication & Registry:** Attached directly to the Express HTTP server. Web clients transmit their short-lived in-memory JWT in the first WebSocket frame (never in the URL query string). Express validates the JWT and `Origin` header, then registers the connection in `Map<userId, Set<WebSocket>>`. Sockets not authenticated within 5 seconds are forcefully closed.
- **In-Memory Live Store & Cold-Start Hydration:** Express maintains `Map<userId, PositionState>` in RAM (~55 entries max). On server boot (after deploys or restarts), Express runs a one-time startup query against `location_pings WHERE is_latest = true` for active/ended routes of the current day to hydrate the Map before marking `GET /ready` healthy.
- **Dynamic Scoped Fan-Out:** Scope is computed server-side from `user_hierarchy_closure` on every fan-out (never trusted from client claims). On reconnect, the server sends one state snapshot of visible MRs and resumes streaming (`mr_position`, `alert_red`, `alert_yellow`, `bell_card_created`, and live approval updates).
- **Socket Hygiene & Backpressure:** Enforce `maxPayload: 4096` (4 KB frame limit); send server-side ping/pong heartbeat every 30 seconds (terminate sockets missing 2 consecutive pongs); inspect `ws.bufferedAmount` prior to broadcast (drop frame or close socket if `> 64 KB`); auto-close sockets immediately on JWT expiry or when a fan-out detects the user is no longer `ACTIVE` or changed role.

### 4.4 Client vs. Server Location & Background Runtime Boundary

- **On-Device Computation:** All distance verification uses plain TypeScript Haversine math inside a pure client-side state machine shared between the UI and background task via a module-level store. Express persists device-submitted evidence and never re-evaluates arrival or exit.
- **Background Task Configuration:** `expo-location` (`TaskManager.defineTask`) configured with `Accuracy.High` (never `Highest`), `distanceInterval: 20` meters, and `timeInterval: 0` (sleeps when stationary).
- **Android:** `foregroundService: true` (persistent notification), 5-minute in-service `setInterval` heartbeat calling `getLastKnownPositionAsync()`, 15-minute WorkManager service-recovery check, and first-launch OEM battery whitelist onboarding (Xiaomi, Vivo, Oppo, Samsung).
- **iOS:** `pausesUpdatesAutomatically: true`, `showsBackgroundLocationIndicator: true`, and 15-minute `expo-background-task` heartbeat (via `TaskManager.defineTask` + `BackgroundTask.registerTaskAsync`) calling `getLastKnownPositionAsync()`.
- **Dynamic Tuning (`system_settings`):** All geofence radii, dwell durations, watermark expiry distances, and platform-aware Live Map stale thresholds (15 min Android / 20 min iOS to absorb Apple fetch jitter) live in PostgreSQL `system_settings` and are fetched at runtime so thresholds tune without an app store release.

---

## 5. Client Persistence, Token Storage & Encryption Architecture

### 5.1 Mobile Encrypted Storage & Key Management

- **Server-State Cache:** TanStack Query v5 handles online REST caching and UI loading states only.
- **Token & Key Vault (`expo-secure-store`):** All sensitive mobile credentials — short-lived JWT access token, rotating refresh token, and the 256-bit local SQLite encryption key — are stored exclusively in `expo-secure-store` (backed by iOS Keychain and Android Keystore). Plain `AsyncStorage` is never used for credentials or keys.
- **Encrypted Local Database (`expo-sqlite` + SQLCipher):** Compiled with `useSQLCipher: true` via Expo config plugin and EAS/dev-client build. On launch, the client retrieves the key from `expo-secure-store` and unlocks the database via `PRAGMA key`. Local tables split into two strict classes:
  1. **Append-Only Outbox (`local_outbox_queue`):** Columns `client_uuid` (PK), `payload_type`, `priority INTEGER NOT NULL` (values 1–4), `payload_json`, `sync_status` (`PENDING | SYNCED | FAILED`), `retry_count`, `created_at`, indexed on `(sync_status, priority ASC, created_at ASC)` so the 30-second sync loop never scans synced history. SQLite triggers prohibit updates, deletions, or backward status transitions.
     The same table also holds offline `CREATE_DOCTOR` / `CREATE_CHEMIST` rows (priority `2`, indexed on `(event_type, sync_status, created_at)`). They share the append-only triggers but are excluded from every sync-batch read; the payload is the Zod-validated create request plus consent flags and a display preview, and its `client_uuid` equals the request's `client_uuid`.
  2. **Mutable Local Cache Tables:** `local_route_days`, `local_route_stops`, `local_stop_parties`, `local_party_drafts`, `local_pob_lines`, `local_questionnaire_instances`, `local_fallback_templates`, `local_products` (offline Shelf Stock catalog), and `cached_directory_snapshots` (last RLS-scoped doctor and chemist lists per user, used offline for the `≤ 100m` duplicate warning and the `≤ 200m` link pickers). Every local state transition commits both the mutable update and its outbox row in one atomic SQLite transaction.

### 5.2 Mobile Sync Manager & Suspension Kill-Switch Mechanics

- **Priority FIFO & Chunking:** Flushes `PENDING` rows on connectivity recovery or a 30-second timer in strict priority order (Visit Submissions → Diverts → Joint Visit / DLP / Consent → Location Pings & Heartbeats), sliced into max 100 items per batch.
- **Reconnect Jitter:** Applies 1–5 seconds of randomized jitter before flushing upon network recovery or post-deploy reconnect to prevent thundering-herd spikes against the PostgreSQL pool.
- **Entity Submission Flush (Add Doctor / Add Chemist):** Online submits go straight to `POST /api/doctors` / `POST /api/chemists`; a network failure or timeout (never a `4xx`) falls back to the encrypted outbox, and the entity shows immediately in the local Directory as **Pending Sync**. A separate entity flusher replays queued rows one by one to the same endpoints after the same 1–5 s jitter, marks them `SYNCED` (and refreshes the Directory cache) on success, or `FAILED` with the server's reason on a `4xx`; network failures stay `PENDING` with backoff. The form draft is cleared after either a successful online submit or a successful outbox enqueue.
- **UI Lock & Timeout:** Manual user-action batches set a global `isSyncing` flag wrapped in a 10-second `Promise.race` timeout (unlocking UI immediately on timeout with silent retry). Background `LOCATION_PING` and `LOCATION_HEARTBEAT` batches bypass `isSyncing` completely. Network failures leave rows `PENDING`; only explicit server rejections mark a row `FAILED`.
- **Suspension Kill-Switch (`USER_SUSPENDED` — Permanent Local Wipe):** On receiving `401` with `code: USER_SUSPENDED`, the client immediately terminates background location tasks, deletes the access token, refresh token, and SQLCipher `PRAGMA key` from `expo-secure-store`, closes and permanently deletes the local SQLite database file (including any unsent outbox rows and drafts), and resets to the login screen. Zero server-side key escrow exists; if the user is later restored via `app.restore_user`, they log in cleanly and initialize a fresh local database from server state. Bare `401` or `TOKEN_EXPIRED` responses never wipe keys or local data.

### 5.3 Web Dashboard Session & Token Architecture (Next.js)

- **`HttpOnly` Refresh Cookie:** Express `/api/auth/login` and `/api/auth/refresh` issue rotating refresh tokens strictly inside an `HttpOnly; Secure; SameSite=Lax` Cookie (invisible to client-side JavaScript, preventing XSS token exfiltration).
- **In-Memory Access Token:** The short-lived JWT access token is held strictly in React/JavaScript memory (never written to `localStorage`, `sessionStorage`, or readable cookies).
- **Page-Load Bootstrap & WSS Auth:** On browser load or reload, Next.js calls `POST /api/auth/refresh` (automatically sending the `HttpOnly` cookie) to hydrate a fresh in-memory access token, which is attached to REST `Authorization: Bearer` headers and transmitted safely inside the first `ws` authentication frame.
- **Same-Site Deployment Requirement:** Host the Web Dashboard and Express API on subdomains of the same root domain (e.g., `app.dravya.in` and `api.dravya.in`) so browsers treat `SameSite=Lax` refresh cookies as same-site. If deployed on separate root domains (e.g., `*.vercel.app` and `*.up.railway.app`), proxy `/api/*` through Next.js rewrites or configure `SameSite=None; Secure` with strict `Origin` verification.
- **Server-Side CSRF Origin Verification:** Express must enforce an explicit middleware check verifying that the incoming `Origin` header matches the allowed Web Dashboard URL on all cookie-authenticated endpoints (`/api/auth/refresh` and `/api/auth/logout`), blocking CSRF attacks regardless of deployment domain configuration.

---

## 6. Performance, Event-Loop & Crash-Prevention Guardrails

Because Express serves all users from a single Node.js event loop, these guardrails are mandatory to prevent `JSON.stringify()` stalls, database pool exhaustion, and PaaS OOM-kills.

### 6.1 Global Pagination & Streamed Exports

- **Mandatory Cursor Pagination (Mobile & Web):** Every unbounded collection endpoint (Doctors, Chemists, Visits, Stockist Sales Lines, Alerts, Audit Logs, Approval Queues) must enforce cursor-based (keyset) pagination (`WHERE <sort_col> < :last_seen ORDER BY <sort_col> DESC LIMIT :limit`) and server-side `?search=` filtering — never full-table dumps.
- **Strict Zod Caps:** Shared query validation in `packages/shared` enforces `limit` default = `50`, hard cap = `100` (`limit > 100` rejected with `400 Bad Request`).
- **Bounded Exceptions:** Plain `LIMIT` / `OFFSET` is permitted strictly on structurally small lists (e.g., an ASM's MR roster or an Area's Micro-Areas). Single-day naturally bounded responses (morning prefetch, team live dots, 1-day MR GPS trail) are exempt. Single-day MR trails (`GET /api/live-map/mr/:mrId/trail?date=YYYY-MM-DD`) and team live dots stay unpaginated: they accept no `limit` or `cursor` parameters.
- **Streamed CEO Bulk Exports (HTTPS):** Require a bounded date range (max 365 days), stream rows in 500-row keyset chunks directly into the HTTP response stream (never buffered into one array or `JSON.stringify()`), and allow max 1 concurrent export server-wide.

### 6.2 Concrete Rate Limits (`express-rate-limit`, In-Memory)

Express must configure `app.set('trust proxy', 1)` (matching the PaaS reverse-proxy hop count on Railway/Render) so `express-rate-limit` reads the real client IP from `X-Forwarded-For` instead of throwing a `ValidationError` or locking out all 55 users under a single proxy IP. All authenticated limiters key strictly by `user_id` (never IP address, avoiding false blocks when field teams share office Wi-Fi). Unauthenticated auth endpoints key by IP. Exceeding any threshold returns `429 Too Many Requests`.

| Endpoint / Surface | Hard Limit | Key Scope |
| :--- | :--- | :--- |
| **Global API Baseline** | 120 req/min | Per `user_id` |
| **Login & Password Reset** (`/api/auth/login`, `/api/auth/reset`) | 10 req / 15 min | Per IP |
| **Token Refresh** (`POST /api/auth/refresh`) | 60 req / 15 min | Per IP (prevents shared office Wi-Fi lockouts) |
| **Unified Sync Batch** (`POST /api/sync/batch`) | 30 req/min (max 100 items / batch) | Per `user_id` |
| **Stockist PDF Upload** | 5 uploads / hour | Per `user_id` |
| **Vertex AI & Text-to-SQL Routes** | 15 req/min | Per `user_id` |
| **CEO Bulk Exports** | 3 exports / 15 min (max 1 in-flight) | Per `user_id` |
| **WebSocket Connections** | Max 3 concurrent sockets | Per `user_id` |
| **WebSocket Inbound Messages** | 10 msg/min | Per socket |

### 6.3 Supabase Connection Mode, Pools & Query Timeouts

- **Supavisor Transaction Pooler (Port 6543 — Runtime):** All four Express `pg.Pool` instances connect exclusively via Supabase's IPv4-compatible Supavisor Transaction Pooler (port 6543). Prohibit named prepared statements to prevent transaction-pooler collisions (omit the `name` property on raw `pg` queries and prohibit Drizzle `.prepare()` calls; `node-postgres` uses unnamed queries by default).
- **Supavisor Session Pooler (Port 5432 — Migrations Only):** Schema migrations (`drizzle-kit`) and manual DDL scripts connect via Supavisor Session Pooler (port 5432) via a dedicated `MIGRATION_DATABASE_URL` secret never exposed to the runtime process.
- **Strict Per-Role `pg.Pool` Caps:** `app_request = 15`, `app_reporting = 3`, `app_import_matcher = 2`, `app_admin = 2` (22 total max connections).
- **Fast Pool Failover:** Configure `connectionTimeoutMillis: 5000` so saturated pools fail cleanly with `503 Service Unavailable` instead of queuing hanging HTTP requests in RAM.
- **Database-Enforced Timeouts (`ALTER ROLE` for Port 6543):** Because Supavisor Transaction Pooler (port 6543) pools backend sessions across requests, driver-level startup timeout options are unreliable. Enforce all defaults directly in PostgreSQL via `ALTER ROLE <role> SET`:
  - **`statement_timeout`:** `ALTER ROLE app_request SET statement_timeout = '10s';` and `ALTER ROLE app_reporting SET statement_timeout = '15s';`; apply `SET LOCAL statement_timeout = '60s'` exclusively inside streamed export and stockist matching transactions.
  - **`idle_in_transaction_session_timeout`:** `ALTER ROLE <role> SET idle_in_transaction_session_timeout = '15s';` across all four roles to automatically terminate leaked transactions.

### 6.4 Payload Caps, Concurrency Semaphores & External Timeouts

- **Request Body Limits:** Global `express.json({ limit: '512kb' })`; Stockist PDF upload route capped at 10 MB with server-side `%PDF-` magic-byte verification (never trust file extensions).
- **PDF Extraction Semaphore:** In-process concurrency cap of max 2 simultaneous PDF extractions (additional concurrent uploads queue briefly or return `429 Retry-After`) to prevent buffer RAM spikes.
- **Phase 2 Stockist PDF 3-Layer Duplicate Shield:** Prevents double-counted sales when the same or overlapping bills are uploaded again: (1) a SHA-256 file fingerprint rejects a byte-identical PDF; (2) per-distributor invoice uniqueness on `(stockist_id, invoice_no, product_id, bill_date)` skips already-saved lines on overlapping uploads; and (3) a per-distributor date-range coverage log records which bill dates each distributor's uploads already cover.
- **Outbound `AbortSignal.timeout()` Caps:** 10s for Expo Push (always dispatched asynchronously after DB commit, never blocking HTTP responses), 15s for Gemini Text-to-SQL, and 30s for Gemini PDF extraction and RAG generation.

### 6.5 Container Memory Ceiling, Structured Logging & Process Lifecycle

- **Dynamic V8 Heap Cap (`NODE_OPTIONS`):** Explicitly cap V8's heap to ~75% of container RAM so native OS memory, Postgres drivers, and PDF buffers never trigger an abrupt PaaS OOM-kill:

| Deployed PaaS Container RAM | Required `NODE_OPTIONS` Setting | Native / Buffer Headroom |
| :--- | :--- | :--- |
| **512 MB** | `--max-old-space-size=384` | ~128 MB |
| **1 GB** | `--max-old-space-size=768` | ~256 MB |
| **2 GB** | `--max-old-space-size=1536` | ~512 MB |

- **Structured Logging & Redaction (`pino` + `pino-http`):** All server logs emit structured JSON through a centralized `pino` logger with mandatory redaction paths: `req.headers.authorization`, `req.headers.cookie`, `res.headers["set-cookie"]`, `*.password`, `*.token`, `*.access_token`, `*.refresh_token`, `*.session_sig`, and PII payload keys (phone numbers, personal notes, request bodies). Raw `console.log` / `console.error` calls are blocked in CI via ESLint (`no-console: "error"`).
- **Health & Readiness Probes:** Expose `GET /health` (process liveness) and `GET /ready` (verifies Postgres `SELECT 1` + completed cold-start `location_pings` Map hydration).
- **Graceful Shutdown (`SIGTERM` / `SIGINT`):** Stop accepting new HTTP requests → close WebSockets with code `1001 Going Away` → wait up to 10s for active DB transactions → drain all `pg.Pool` instances → flush `pino` → exit cleanly.
- **Error Containment:** Express v5 centralized error middleware returns sanitized JSON payloads (zero stack traces, SQL fragments, or internal IDs). `unhandledRejection` logs redacted diagnostics; `uncaughtException` triggers immediate graceful shutdown for clean PaaS restart.

---

## 7. Security, RLS, DLP & Compliance Architecture

### 7.1 Least-Privilege PostgreSQL Roles & Transaction-Local Session Context

Four constrained database roles exist — none hold `BYPASSRLS`, none hold `SUPERUSER`, and none own any table:

| DB Role | Consumer | Privilege Boundary |
| :--- | :--- | :--- |
| **`app_request`** | Express HTTP/WSS request path | Minimum per-table grants; zero `UPDATE` / `DELETE` / `TRUNCATE` on append-only tables; `EXECUTE` on permitted `app.*` functions. |
| **`app_import_matcher`** | Stockist matching job | Company-wide `SELECT` on matching tables; `INSERT` / `UPDATE` restricted strictly to unapproved sales columns. |
| **`app_reporting`** | CEO Text-to-SQL pool | Read-only transactions strictly against `reporting_views_allowlist`. |
| **`app_admin`** | Partitions, DPDP erasure, PDF purge | Restricted to administrative maintenance statements; policies written `TO app_admin` so forced RLS still applies. |

- **Mandatory Session Wrapper (`withSession(user, fn)`):** Sole database access mechanism across Express (raw pools are never exported). Opens a Drizzle transaction, executes `SELECT app.begin_session($1, $2)` with bound `(user_id, role)`, re-verifies `status = 'ACTIVE'` and `role` against `users`, and binds signed session variables strictly via `set_config(..., true)` (transaction-local) so values automatically clear on commit/rollback and remain 100% safe over Supavisor Port 6543 transaction pooling.
- **Rejection Codes:** Session verification failures return `401` with machine-readable codes: `USER_SUSPENDED`, `USER_EXITED`, `TOKEN_EXPIRED`, or `ROLE_MISMATCH`. (`service_role` is strictly isolated to the confined Supabase Admin account-email module.)

### 7.2 Defense-in-Depth API & Text-to-SQL Hardening

- **Default-Deny Express Routing:** Every route registers via a mandatory role allow-list wrapper; registering an unwrapped route throws at startup. Express RBAC and Postgres RLS must both independently authorize every request.
- **Input & Transport Hardening:** 100% parameterized queries (zero string-interpolated SQL), strict Zod v4 validation from `packages/shared` on all bodies/params/queries, TLS-only transport, HSTS on dashboard, Helmet headers, and strict single-origin CORS with `credentials: true` for `HttpOnly` refresh cookies.
- **Text-to-SQL Sandboxing:** Runs on its isolated `app_reporting` pool in read-only transactions with statement timeout and row caps. SQL is parsed pre-execution to permit only a single `SELECT` over allowlisted views using allowlisted functions (rejecting `set_config`, `RESET ROLE`, `pg_sleep`, and file/network functions) and audited in `exec_query_log`.
- **Mobile DLP & Export Auditing:** Android applies `FLAG_SECURE` to all sensitive clinical, territory, and financial screens; iOS binds `addScreenshotListener`, `UIScreen.capturedDidChangeNotification` blur, and app-switcher obfuscation, logging incidents via `DLP_INCIDENT` to trigger DB-level red-flag alerts. Bulk exports enforce `role === 'CEO'` (`403` otherwise) and record every export in `pii_access_audit`.

---

## 8. Automation, CI/CD & Startup Verification Gates

- **Database-Native Scheduling:** Recurring background jobs (daily 9:30 PM IST / `16:00 UTC` ad-hoc invalidation, daily 11:30 PM IST / `18:00 UTC` EOD route auto-close (also once on API startup), daily EOD aggregation, stale sales-line escalation, 28-day PDF purge, distributor escalation, 7-day identity ghost check, monthly missed-cycle computation, and monthly child-partition pre-creation for `pii_access_audit`) run inside PostgreSQL via `pg_cron` and `pg_net`. DPDP erasure cascades run synchronously in Express (never cron-batched).
- **Mandatory Boot & CI Fail-Closed Checks:** Express refuses to boot (and CI fails the build) if any of the following automated checks fail:
  1. **Forced RLS Coverage:** Every table has `ENABLE ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY` plus an explicit policy or documented no-client-access entry.
  2. **Role Safety:** Connected database roles hold zero `BYPASSRLS`, zero `SUPERUSER`, and own zero tables.
  3. **Privilege Matrix Tests:** Automated CI tests verify positive and negative CRUD rules across all 5 RBAC roles and confirm append-only tables reject `UPDATE` / `DELETE`.
  4. **View & Function Hygiene:** All views verify `security_invoker = true`; all functions verify pinned `search_path`, transaction-local `set_config(..., true)` inside `app.begin_session`, and reviewed `EXECUTE` grants.
  5. **Route Snapshot & Lint Gates:** CI enumerates the live Express route allow-list table against a checked-in snapshot (requiring explicit code review to add or widen any endpoint) and enforces ESLint `no-console` and shared-workspace schema imports.