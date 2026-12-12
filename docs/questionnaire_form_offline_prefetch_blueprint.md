# Questionnaire Form & Progressive Profiling Specification

## Overview: Progressive Profiling Strategy

When a Medical Representative (MR) visits a doctor for the first time, the AI cannot immediately hand over a questionnaire form. If the AI tries to generate guessed questions without knowing the doctor, it can produce **inaccurate questions** due to having no information about the doctor.

Instead of guessing or overwhelming the doctor, we use **Progressive Profiling**. Every single visit has a clear, strategic purpose. Across **9 visits**, our predefined questions are asked in the questionnaire form—the MR gets just 5 or 6 targeted questions or records quick observations, blending them naturally into the conversation. Over time, these small puzzle pieces build a complete, highly accurate profile of the doctor. Once those 9 visits are complete, the AI can take over because it will have enough information about the doctor to generate both the pitch and future questionnaire forms.

---

## Phase 1: The Manual Journey (Visits 1 to 9)

Before any AI is involved, the system guides the MR step by step using simple, click-based options (dropdowns and radio buttons) so they never have to type long notes while in a rush.

Here is what each stage of the journey achieves (example progression):

* **Visits 1 & 2: Finding Out Who They Are & How They Run**
  * **Purpose:** Map out basic logistics, patient volume, and trade connections.
  * **What we learn:** What days and times the doctor is free to meet, how many patients they see daily (to classify them as A, B, or C category), what age groups they treat most, and which chemist shop their patients visit.

* **Visits 3 to 6: Mapping Competition, Psychology, & Blockers**
  * **Purpose:** Understand the doctor's mindset and what currently sits on their prescription pad.
  * **What we learn:** Which competitor brand they trust most right now, what drives their decisions (is it clinical evidence, low patient price, or company relationship?), whether their patients are price-sensitive, and if they face stock shortages locally.

* **Visits 7 to 9: Locking the Switch Triggers & Consent**
  * **Purpose:** Uncover the exact keys needed to win their prescriptions.
  * **What we learn:** What specific trigger will make them switch to your brand, whether they give consent for WhatsApp medical updates, and a final psychological lock on their prescribing motivation before the profile is finalized.

---

## Why This Strategy Is a Smart Business Move

1. **Zero Doctor Fatigue:** Because the questions are spread out and take less than 30 seconds to answer after a visit, the doctor never feels pressured or studied.
2. **Clean, Structured Data:** By using dropdowns and options instead of blank text boxes, your database collects clean tags (e.g., `competitor: Cipla`, `driver: Price`). Clean data means accurate reports for management today.
3. **Zero AI Dependence in Phase 1:** You do not need an AI backend to launch this. Your app simply counts the visit number (`Visit 1`, `Visit 2`, etc.) and automatically shows the correct questions for that day.

---

## How It Hands Over to AI in the Future

Once a doctor completes their 9th visit, our system will have accumulated a rich, structured profile of clean tags stored safely in the database.

When we plug in the AI and RAG pipeline in Month 2:

* The AI will not have to guess who the doctor is or what they like.
* Before the MR walks into the clinic for **Visit 10**, the AI will read those accumulated tags.
* It will instantly generate a tailored, smart pitch for the MR on their screen (e.g., *"Dr. Sharma prescribes Cipla and cares about patient affordability. Pitch our economy pack today"*).

---

## How to Handle It Correctly in the Backend

To keep manager reports accurate while protecting questionnaire data, you must separate **Physical Visit Attempts** from **Successful Profiling Visits**:

1. **For Manager Reports (Operational Tracking):**
   Every time the MR shows up at a clinic—whether they meet the doctor, divert because of a long queue, or the day closes automatically—the system logs a physical visit attempt. The manager dashboard can use this to show: *"Rahul tried to visit Dr. Sharma 4 times this month."*

2. **For the Questionnaire / Profile Builder (`total_visit_count`):**
   The database counter that controls the 9-visit questionnaire must **only** increment when a visit ends in a successful interaction (i.e., a `VISIT_SUBMISSION` with `MET = YES` where the MR actually sat down and completed the form).

### Summary of Rules for the Backend

* **If status is `VISIT_SUBMISSION` (`Met = Yes`):** Increment `total_visit_count` by `1` so the next visit moves forward to the next set of questions.
* **If status is `MR_DIVERTED`, `EOD_AUTO_DIVERT`, `LEFT_WITHOUT_SUBMIT`, or `VISIT_SUBMISSION` (`Met = NO`):** Do **NOT** increment `total_visit_count`. The next time the MR visits this doctor, the app will serve the exact same questionnaire phase until they successfully complete it.
* **If status is `VISIT_SUBMISSION` (`Met = Yes`) on an Ad-Hoc Visit (`UNAPPROVED_DEVIATION`):** Do **NOT** increment `total_visit_count` immediately upon submission. Hold the counter until the ASM explicitly approves the visit before the **9:30 PM IST (`16:00 UTC`)** deadline:
  * **If ASM approves before 9:30 PM IST:** Increment `total_visit_count` by `1`.
  * **If not approved by 9:30 PM IST:** The nightly `pg_cron` job marks `questionnaire_instances.status = 'INVALIDATED'`, and `total_visit_count` remains unchanged so the MR receives the exact same questionnaire phase on the next valid visit.

### Chemist Visits (Same 9-Visit Structure)

Chemists follow the exact same **9-visit Progressive Profiling model** and backend counter rules (`total_visit_count` increments only on `Met = Yes`) as Doctors. In `question_bank`, Chemist questions are stored separately using `target_type = 'CHEMIST'` across visits 1 to 9 (specific chemist questions and options will be finalized before Phase 1 seed data is loaded). After 9 completed visits, Chemist profiling hands off to the Phase 2 AI in the same way as Doctors.

**One unified Chemist questionnaire:** There is a single Visit 1–9 Chemist questionnaire for both `NEW` and `EXISTING` chemists (`customer_status` does not change the questions). There are no separate `NEW` / `EXISTING` question sets.

---

## Visit Screen Flow: `Met = YES` vs. `Met = NO`

After the doorstep lock opens, the MR answers **Met** (Yes / No). The screen then shows different sections:

| | `Met = YES` | `Met = NO` (`DID_NOT_MEET`) |
| :--- | :--- | :--- |
| **Section A** (the 5 questions of the current visit) | Shown, mandatory. | Hidden. |
| **Section B** (Shelf Stock Check) | Optional. Shown for all Chemists (independent and linked) and for Dispensing Doctors (any doctor with zero linked chemists). Hidden for doctors who have a linked chemist. | Shown and optional (same eligibility: Chemists and Dispensing Doctors). |
| **Reason** | Not asked. | Mandatory, and saved permanently. |
| **`total_visit_count`** | Increments by `1` (subject to the ad-hoc approval rule above). | Stays frozen. The next visit serves the same questionnaire phase. |

### "Did not get answer" (Section A)

Every Section A question carries **"Did not get answer"** as its final option (stored as `DID_NOT_GET_ANSWER`). The count of such answers out of 5 decides what happens on Submit:

| Unanswered count | Result |
| :--- | :--- |
| `0–2` | Normal submit. |
| `3–4` | Allowed. The ASM report shows an `X/5 Unanswered` warning badge (`3/5` or `4/5`). |
| `5/5` | Hard-blocked. The MR must mark `Met = NO` instead. |

### Shelf Stock Check (Section B) and the Restock Illusion

Section B is KISS: the MR picks products from the `products` master catalog and enters a `quantity` per product. It is stored separately from the optional `pob_lines` (POB is an order; shelf stock is what is on the shelf).

**Restock Illusion:** a stock count alone cannot tell whether a low shelf means fast sales or a late restock. In Phase 1 the app therefore shows **chronological shelf history only** (the Stock History tab) with no automated Fast/Slow labels. Fast/Slow labeling begins in Phase 2, once Stockist PDF bills are uploaded, using a **Smart Cutoff** from the date Stockist PDFs begin for that distributor.

---

# Questionnaire & Offline Prefetch Database Blueprint

To support both Doctors and Chemists, Phase 1 static forms (Visits 1–9), Phase 2 AI-generated forms & pitches (Visit 10+), and 100% offline execution, the database is split into two layers: **6 PostgreSQL tables** on the backend server (including the Shelf Stock tables) and **4 SQLite tables** on the mobile device.

## Part 1: PostgreSQL Backend Tables (Server Source of Truth)

### 1. `question_bank` (Master Static Templates — Phase 1)

Holds the predefined Layer-1 questions for Visits 1 through 9 for both Doctors and Chemists.

* `id` (`UUID`, Primary Key) — Unique ID for each question.
* `target_type` (`Text`: `'DOCTOR'` or `'CHEMIST'`) — Separates Doctor questions from Chemist questions.
* `layer` (`Number`: `1`, `2`, or `3`; default `1`) — Questionnaire tier. Phase 1 uses Layer 1.
* `visit_number` (`Number`: `1` to `9`) — Which visit in the 9-visit sequence this question belongs to.
* `question_text` (`Text`) — The exact question shown to the MR.
* `question_type` (`Text`: `'DROPDOWN'`, `'RADIO'`, `'MULTI_SELECT'`, or `'TEXT'`) — Controls how the mobile app renders the input.
* `options` (`JSONB` Array) — List of clickable choices (e.g., `["Yes", "No", "Other"]`).
* `allow_other` (`Boolean`, default `true`) — Enables a free-text `"Other"` input box alongside the options.
* `is_required` (`Boolean`, default `true`) — If `true`, the MR must answer before Submit unlocks.
* `sort_order` (`Number`) — Controls the display order (`1, 2, 3...`) on the screen.
* `is_active` (`Boolean`, default `true`) — Allows hiding old questions without deleting historical data.
* `created_at` / `updated_at` (`Timestamps`) — Audit timestamps.
* **Lookup Index:** Indexed on `(target_type, layer, visit_number, is_active, sort_order)` for instant morning prefetch queries.

### 2. `ai_pitches` (Pre-Cached AI Strategy — Phase 2 Ready)

Stores AI-generated strategic pitches and last-visit summaries for both Doctors and Chemists. Remains empty in Phase 1; populated before or during **Start Navigation** in Phase 2.

* `id` (`UUID`, Primary Key) — Unique ID for the pitch.
* `target_type` (`Text`: `'DOCTOR'` or `'CHEMIST'`) — Identifies whether this pitch is for a Doctor or a Chemist.
* `doctor_id` (`UUID`, links to `doctors.id`, nullable) — Set only when `target_type = 'DOCTOR'` (cascades on delete for DPDP erasure).
* `chemist_id` (`UUID`, links to `chemists.id`, nullable) — Set only when `target_type = 'CHEMIST'` (cascades on delete for DPDP erasure).
* `mr_user_id` (`UUID`, links to `users.id`) — The MR receiving the pitch.
* `route_plan_stop_id` (`UUID`, links to `route_plan_stops.id`) — Ties the pitch to today's specific stop.
* `last_visit_summary` (`Text`) — Short recap of what happened on the previous visit.
* `pitch_content` (`JSONB`) — Structured talking points, clinical angles (for doctors), or trade/stock angles (for chemists).
* `unlocked_at` (`Timestamp`) — Recorded when the MR crosses the 50m geofence and unlocks the pitch.
* `created_at` (`Timestamp`) — When the pitch was generated.
* **Strict Target Rule:** The database enforces that exactly one target is set per row (`doctor_id` for doctors with `chemist_id` null, or `chemist_id` for chemists with `doctor_id` null).

### 3. `questionnaire_instances` (Frozen Form Snapshot Per Visit)

Created at **Start Navigation** (or on-the-fly for ad-hoc stops). Freezes the exact questions for that specific visit so future edits to `question_bank` never break in-progress or historical forms, and seamlessly handles both static (Visits 1–9) and AI-generated (Visit 10+) forms.

* `id` (`UUID`, Primary Key) — Unique ID for this visit's form instance.
* `target_type` (`Text`: `'DOCTOR'` or `'CHEMIST'`) — Identifies whether this form is for a Doctor or a Chemist.
* `doctor_id` (`UUID`, links to `doctors.id`, nullable) — Set only when `target_type = 'DOCTOR'`.
* `chemist_id` (`UUID`, links to `chemists.id`, nullable) — Set only when `target_type = 'CHEMIST'`.
* `mr_user_id` (`UUID`, links to `users.id`) — The MR conducting the visit.
* `route_plan_stop_id` (`UUID`, links to `route_plan_stops.id`) — Links the form to the stop on today's route.
* `visit_id` (`UUID`, links to `visits.id`, nullable) — Attached when the visit is completed.
* `visit_number` (`Number`) — `1` to `9` in Phase 1, or `10+` in Phase 2 AI mode.
* `source_type` (`Text`: `'STATIC_BANK'`, `'AI_GENERATED'`, or `'OFFLINE_FALLBACK'`) — Tracks where the questions came from.
* `questions_snapshot` (`JSONB`) — Frozen copy of the full question list and options for this visit.
* `ai_pitch_id` (`UUID`, links to `ai_pitches.id`, nullable) — Links to the AI pitch in Phase 2 (`NULL` in Phase 1).
* `general_note` (`Text`, optional) — Free-text observation box at the bottom of the form.
* `status` (`Text`: `'PENDING'`, `'SUBMITTED'`, or `'INVALIDATED'`; default `'PENDING'`) — Tracks form lifecycle.
* `created_at` / `submitted_at` (`Timestamps`) — When the form was generated and when it was submitted.
* **Strict Target Rule:** The database enforces that exactly one target is set per row (`doctor_id` for doctors with `chemist_id` null, or `chemist_id` for chemists with `doctor_id` null).
* **9:30 PM IST Ad-Hoc Invalidation Rule:** If an MR submits an `UNAPPROVED_DEVIATION` visit and the ASM does not approve it before 9:30 PM IST (`16:00 UTC`), the nightly `pg_cron` job sets `status = 'INVALIDATED'`. Invalidated rows are excluded from KPIs, `total_visit_count`, and Phase 2 AI history. (EOD route auto-close remains separate, at 10:00 PM IST / `16:30 UTC`.) Ad-hoc stops are limited to `ACTIVE` doctors/chemists inside the MR's currently assigned Areas; `PENDING_APPROVAL` entities cannot be added.

### 4. `questionnaire_response_items` (Individual MR Answers)

Stores each individual answer submitted for a `questionnaire_instances` record. This is the structured dataset the Phase 2 AI reads to generate Visit 10+ questions and pitches.

* `id` (`UUID`, Primary Key) — Unique ID for the answer row.
* `instance_id` (`UUID`, links to `questionnaire_instances.id`) — Connects the answer to its parent visit form (cascades on delete).
* `question_bank_id` (`UUID`, links to `question_bank.id`, nullable) — Links to the master question in Phase 1 (`NULL` for AI-generated questions in Phase 2).
* `snapshot_question_key` (`Text`) — Matches the specific question key inside `questions_snapshot`.
* `selected_value` (`JSONB`) — Stores the chosen option(s) (e.g., `["Yes"]` or `["Option A", "Option B"]`).
* `value_text` (`Text`, nullable) — Stores custom text when the MR selects `"Other"` or answers a free-text question.
* `answered_at` (`Timestamp`) — When the answer was recorded.

### 5. `products` (Shelf Stock Master Catalog — KISS)

A simple master catalog of company products, managed by the CEO / Admin. MRs only read it (prefetched into `local_products`).

* `id` (`UUID`, Primary Key) — Unique ID for the product.
* `name` (`Text`) — Product name shown in Section B.
* `is_active` (`Boolean`, default `true`) — Hides retired products without deleting history.
* `created_at` / `updated_at` (`Timestamps`) — Audit timestamps.

### 6. `visit_stock_checks` (Section B Shelf Stock Rows)

One row per product counted during a visit's optional Shelf Stock Check. Kept separate from the optional `pob_lines`.

* `id` (`UUID`, Primary Key) — Unique ID for the row.
* `visit_id` (`UUID`, links to `visits.id`) — The visit during which the shelf was checked (a met visit or a `DID_NOT_MEET`).
* `doctor_id` (`UUID`, links to `doctors.id`, nullable) — Set only for a Dispensing Doctor.
* `chemist_id` (`UUID`, links to `chemists.id`, nullable) — Set only for a Chemist.
* `product_id` (`UUID`, links to `products.id`) — The product counted.
* `quantity` (`Number`) — Units on the shelf.
* `occurred_at` (`Timestamp`) — When the check happened (device GNSS-based clock, same dual-clock rule as other sync events).
* **Strict Target Rule:** Exactly one of `doctor_id` / `chemist_id` is set per row.

---

## Part 2: Mobile Local SQLite Tables (Expo Offline-First)

When the MR taps **Start Navigation**, Express sends one single prefetch bundle containing today's stops, frozen forms, AI pitches, and fallback templates. The mobile app saves them locally into its encrypted SQLCipher SQLite database (9 tables total—see `TRD.md §5.1` for the full table list and `local_outbox_queue` priority schema) so forms open in 0 seconds with zero internet.

### 1. `local_questionnaire_instances` (Today's Pre-Cached Forms)

* `id` (`Text`, Primary Key) — Server UUID (or client-generated UUID if created offline for an ad-hoc visit).
* `route_plan_stop_id` (`Text`) — Links to today's local stop.
* `target_type` (`Text`) — `'DOCTOR'` or `'CHEMIST'`.
* `target_id` (`Text`) — The `doctor_id` or `chemist_id`.
* `visit_number` (`Integer`) — Current visit sequence number.
* `source_type` (`Text`) — `'STATIC_BANK'`, `'AI_GENERATED'`, or `'OFFLINE_FALLBACK'`.
* `questions_json` (`Text`) — Frozen questions array stored as a JSON string.
* `ai_pitch_json` (`Text`, nullable) — Cached AI pitch and last-visit summary (`NULL` in Phase 1).
* `is_submitted` (`Integer`: `0` or `1`, default `0`) — Marks whether the MR has completed this form.
* `fetched_at` (`Text`) — Timestamp of when the morning prefetch ran.

### 2. `local_fallback_templates` (Offline Ad-Hoc Safety Net)

Downloaded once during **Start Navigation**. If the MR adds a surprise ad-hoc doctor while completely offline in a dead zone, the app instantly builds a form from this table so they are never blocked.

* `target_type` (`Text`, Primary Key) — `'DOCTOR'` or `'CHEMIST'`.
* `questions_json` (`Text`) — Default Layer-1 fallback question set stored as a JSON string.
* `updated_at` (`Text`) — Last refresh timestamp.

### 3. `local_outbox_queue` (Atomic Offline Sync Queue)

When the MR taps **Submit**, the app marks `local_questionnaire_instances.is_submitted = 1` and writes the entire submission (answers + `general_note` + GPS watermark + POB scratchpad) into this queue in one atomic SQLite transaction.

* `client_uuid` (`Text`, Primary Key) — Idempotency key preventing duplicate server inserts on retry.
* `priority` (`Integer`, `NOT NULL`, `1–4`) — Flush priority order (1 = Visit Submissions, 2 = Diverts, 3 = Joint Visit/DLP/Consent, 4 = Location Pings/Heartbeats; indexed on `(sync_status, priority ASC, created_at ASC)`).
* `payload_type` (`Text`) — Unified `POST /api/sync/batch` event type (`VISIT_SUBMISSION`, `MR_DIVERTED`, `LEFT_WITHOUT_SUBMIT`, `EOD_AUTO_DIVERT`, `JOINT_VISIT_ANSWER`, `DLP_INCIDENT`, `CONSENT_RECORD`, `LOCATION_PING`, `LOCATION_HEARTBEAT`, `YELLOW_ALERT`).
* `payload_json` (`Text`) — Complete JSON body ready for `POST /api/sync/batch`.
* `sync_status` (`Text`: `'PENDING'`, `'SYNCED'`, or `'FAILED'`; default `'PENDING'`) — Tracks upload state.
* `retry_count` (`Integer`, default `0`) — Counts failed upload retries.
* `created_at` (`Text`) — Timestamp used to upload `PENDING` items in strict FIFO (oldest-first) order.

The same queue also stores offline **Add Doctor / Add Chemist** submissions as `CREATE_DOCTOR` / `CREATE_CHEMIST` rows. They are never part of `POST /api/sync/batch`: a separate flusher replays each one to `POST /api/doctors` or `POST /api/chemists` with its `client_uuid` after a 1–5 s jitter (see `TRD.md §5.2`). The 10 sync-batch event types above are unchanged.

### 4. `local_products` (Offline Shelf Stock Catalog)

Downloaded in the prefetch bundle so Section B (Shelf Stock Check) works with zero internet. Mutable cache table (not part of the append-only outbox).

* `id` (`Text`, Primary Key) — Server `products.id`.
* `name` (`Text`) — Product name.
* `is_active` (`Integer`: `0` or `1`, default `1`) — Mirrors the server flag.
* `updated_at` (`Text`) — Last refresh timestamp.

---

## Part 3: How Phase 1 Scales to Phase 2 AI (Zero Rewrites)

* **Visits 1–9 (Phase 1):** On `POST /api/routes/start-navigation`, Express reads `total_visit_count`, pulls the matching `visit_number` from `question_bank`, creates a `questionnaire_instances` row with `source_type = 'STATIC_BANK'`, and sends it to the phone's SQLite cache.
* **Visit 10+ (Phase 2 AI):** Express reads the doctor's or chemist's past `SUBMITTED` rows from `questionnaire_instances` and `questionnaire_response_items`, generates custom AI questions and a pitch into `ai_pitches`, and saves a `questionnaire_instances` row with `source_type = 'AI_GENERATED'`. The mobile app, SQLite tables, and outbox sync require zero structural changes.