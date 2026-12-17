# Territory Hierarchy & Live Map Architecture Specification

## Part 1: Territory Hierarchy Overview

### 1. The Top-Down Hierarchy (Corporate Flow)

* **CEO & Senior Managers:** Look at the highest macro levels (Company-wide, Regions, and Zones).
  * **Senior Manager:** Only sees their assigned states (e.g., Karnataka, Tamil Nadu, etc.) and the Regions (Cities), Zones, and territories underneath those states.
  * **CEO:** Has the highest macro-level visibility — company-wide across all Indian states, regions, and zones.
* **RBM (Regional Business Manager):** Owns one or more Regions (cities, e.g. Bengaluru + Mysore + Tumkur). A Region belongs to at most one RBM.
  * **Special RBM Power:** Only an RBM can add brand-new Areas to their Region if the company expands into a new neighborhood, and they can add new Micro-Areas (blocks). Doing so automatically notifies the Senior Manager and CEO.
* **ASM (Area Sales Manager):** Owns one or more Zones, each a group of Areas inside one Region. One ASM may hold Zones in several of their RBM's Regions (e.g. Bengaluru ZONE 1 + Mysore ZONE 1). The ASM's job is to assign those Areas down to the MRs reporting to them.
  * **Territory Swapping:** An ASM can assign multiple Areas to an MR, or swap Areas between MRs. An RBM can also move Areas between Zones (and therefore between ASMs).
* **MR (Medical Representative):** Assigned to one or more Areas. Inside their Area, they see all its Micro-Areas (e.g., 2nd Block, 4th Stage, XYZ Layout), facilities, doctors, and chemists.

**The hierarchy:** `State → Region (city) → Zone → Area → Micro-Area → Doctor / Chemist`

### 2. Area Code Generation & Future Splitting

* **Automatic Code Formatting:** When a new Area is created, the system auto-generates a clean code like `BLR-JAY-01` (`REGION = BLR`, `Area = JAY`, `Number = 01`).
* **Future Splitting (Territory Re-Zoning):**
  * If an Area (like Basavanagudi or Koramangala) gets too big, the ASM/Manager can click on that Area to open its list of Micro-Areas (e.g., 1st Block, 2nd Block, ST Bed Layout).
  * They click **Edit**, check the boxes for the Micro-Areas they want to split off, and click **Split Territory**.
  * The system automatically renames the old one to `BLR-KRM-01A` and creates the new one as `BLR-KRM-01B`.
  * **Data Integrity:** A split request goes to the RBM for approval. Once the RBM approves it, the split goes live at 00:00 IST the next calendar day (Part 2 §4), and all existing doctors and facilities in those Micro-Areas automatically move to the new Area without losing any data or history.

### 3. The UI & Workflow (Matching Your Notebook Drawing)

* **The Territory Screen:** Displays the Region's Zones with their Areas, codes, and assigned MRs (e.g., `BLR-JAY-01 | Jayanagar | Rahul`), plus an **ungrouped tray** of Areas not yet placed in any Zone.
* **The Micro-Area Modal:** Clicking on any Area row pops up a modal showing all its Micro-Areas (blocks/layouts), with an **Edit** button to check boxes and trigger a **Split Territory** request to the RBM.

---

## Part 2: Dravya Geographic & Territory Management Architecture

### 1. Pre-Seeded Foundation (The Macro Baseline)

To bootstrap the system, the platform comes pre-loaded with top-level geographic data:

* **Country:** India
* **States:** Karnataka, Tamil Nadu, Kerala, Maharashtra, etc.
* **Regions (Cities):** Automatically linked to their respective states (e.g., Karnataka includes Bengaluru, Mysore, Hubli, etc.).
* **Everything below a Region is created by people, never seeded:** RBMs create Zones, Areas, and Micro-Areas as the field team maps its territory.

### 2. Top-Down Corporate Hierarchy & Assignment Flow

The system operates on a strict downward-flowing management chain where higher managers delegate geographic scope to their direct reports:

* **Level 1 (CEO → Senior Manager):**
  * The CEO creates a Senior Manager and assigns them broad state-level jurisdiction (e.g., Karnataka).
* **Level 2 (Senior Manager → RBM):**
  * The Senior Manager views the Regions (cities) available in their state (e.g., Bengaluru, Mysore, etc.) and assigns each to a Regional Business Manager (RBM). A Region has at most one RBM (`region_rbm_assignments`, unique per Region); one RBM can hold several Regions.
* **Level 3 (RBM → ASM):**
  * The RBM breaks each Region into Zones. A new Zone (e.g. `ZONE 1`) starts empty and without an ASM.
  * New Areas start in the Region's **ungrouped tray**. The RBM drags them into a Zone, between Zones (`ZONE 1 → ZONE 2`), or back to the tray. An Area can only join a Zone of its own Region (a Mysore Area can never sit in a Bengaluru Zone; the database rejects it).
  * When onboarding or configuring an Area Sales Manager (ASM), the RBM assigns them one or more Zones, possibly across that RBM's Regions.
  * **RBM Expansion Powers:** Only the RBM has the authority to add brand-new Areas or new Micro-Areas (blocks/layouts) to their Region if the company expands into unmapped areas. (Doing so sends an automatic notification upward to the Senior Manager and CEO.)
* **Level 4 (ASM → MR):**
  * The ASM views the Areas inside their assigned Zones (e.g., a total of 6 Areas).
  * Clicking on any Area reveals its underlying Micro-Areas (neighborhoods, blocks, or layouts).
  * The ASM then assigns these Areas directly to the Medical Representatives (MRs) reporting to them.

### 3. Dynamic Territory Flexibilities & Swapping

To handle real-world operational changes without breaking data:

* **ASM Area Allocation & Swapping:** An ASM can assign multiple Areas to an MR, or swap Areas between different MRs on their team depending on workload.
* **RBM Re-Zoning & Swapping:** An RBM can move Areas between Zones within a Region (and therefore between ASMs), ungroup them back to the tray, or reassign a Zone to a different ASM.
* **Zero-Rewrite Guarantee:** Doctors and chemists belong only to a Micro-Area. Moving an Area between Zones, ungrouping it, or moving a Micro-Area to another Area never rewrites a doctor or chemist row; visibility follows the hierarchy instantly.

### 4. Territory Splitting & Data Preservation (`A` / `B` Suffixes)

When an Area (e.g., `BLR-BSG-01` for Basavanagudi) grows too large for a single MR:

1. **The Split Action:** The manager opens the Area's Micro-Area modal, clicks **Edit**, and checks the boxes for the specific Micro-Areas they want to carve out.
2. **Auto-Naming:** Clicking **Split Territory** automatically keeps the old Area as `BLR-BSG-01A` and names the newly carved-out Area `BLR-BSG-01B`.
3. **Approval Gate:** The split request is sent to the RBM for approval.
4. **Data Integrity:** Once the RBM approves the split, the new Area goes live and the selected Micro-Areas are re-pointed to it; all existing doctors, chemists, and historical records inside them move with them without losing any data or history.
5. **Mid-Day Safety Rule (Step 5):** An approved split takes effect at **00:00 IST the next calendar day**. It never changes a route that is already in progress: today's stops, Area assignments, ad-hoc eligibility and the MR's map stay exactly as they were at Start Route.
6. **Morning Snapshot (Step 5):** Start Route copies the MR's eligible `micro_area_id` set onto today's route plan. Every check on that route for the rest of the day (afternoon ad-hoc stops, offline `AD_HOC_STOP_ADDED` replays, ghost-target checks) reads the snapshot, so it stays deterministic even if Area assignments change mid-day. The next morning's Start Route picks up the new `01A` / `01B` layout.

> **Live today (before Step 5):** RBM approval re-points the Micro-Areas immediately, and ad-hoc checks read the MR's live Area assignments. Deferring the split and storing the snapshot both need new columns, so Step 5 ships them with its own migration (never by editing `0001`–`0023`).

---

## Part 3: Future-Proofing the Database (Schema-Ready) & Core Architectural Decisions

Our database tables are designed so that all of them should be built right now, even if the UI for some roles is not built until Phase 2.

* Tables like `region_rbm_assignments`, `zones`, `areas`, `micro_areas`, `area_assignments`, etc., should all be created on Day 1.
* When the RBM and CEO dashboards are built in Month 2, there is no need to rewrite the database—the new UI controls simply connect to the tables that already exist.

The development plan locks in the following three architectural decisions prioritizing **strict data isolation**, **scalable UI filtering**, and **keeping workflows unbroken from Day 1**:

### 1. Territory Split Schema (No Parent ID)

We will **not** add a `parent_area_id` column. We stick to the suffix logic: when an Area is split, the system renames the original code to `01A` and creates `01B`. The `A` and `B` suffix provides a clear, human-readable audit trail. Keep the database schema exactly as originally designed.

### 2. Phase 1 Bridge: The Lightweight RBM Inbox

Instead of handling Phase 1 territory splits via manual database hacks, we keep the workflow intact by building a simple **RBM Approval Inbox UI** for Phase 1:

* It does not need the full RBM analytical dashboard yet.
* It just needs to be a screen where the RBM (or admin) can see a list of requests (e.g., *"ASM Rahul requested to split BLR-JAY-01"*) with **Approve** and **Reject** buttons.
* This ensures the Phase 1 code contains the complete, unbroken workflow, allowing us to expand the rest of the RBM dashboard seamlessly in Month 2.

### 3. Live Map Architecture: Layered Filtering & Data Isolation

To prevent browser crashes and ensure strict data security, the Live Map and GPS ping database queries must be built with **"Layered Filtering"** from Day 1. We build the database and backend queries now so they do not need to be rewritten when senior dashboards are built later.

* **Strict Scoping (Security):** GPS pings are strictly scoped by the reporting chain. An ASM's dashboard API only queries and returns pings where `asm_id = logged_in_asm`. ASM Rahul physically cannot see ASM Pavan's MRs.
* **Layered UI Loading (Performance):** We will never load all MRs simultaneously for upper management.
  * **ASM View:** The map opens showing GPS pings of their assigned MRs. On the right, the ASM sees a list of their assigned MRs; clicking on an MR in the dropdown displays the pending visits and completed pins for that specific MR.
  * **RBM View:** The map opens empty or with zone outlines. On the left, the RBM sees a list of their assigned ASMs. Clicking an ASM drops down that specific ASM's MR list, and the map loads only the GPS pings, pending visits, and completed pins for that specific ASM's team.
  * **Senior Manager / CEO View:** Follows the same drill-down layer (`Region → Zone → ASM → MR`).
* **Backend Execution:** Every MR's GPS ping is simply tied to the `mr_id`. The backend infers the hierarchy (`MR → ASM → RBM → CEO`) to filter Live Map data based on the requester's role. Backend queries must support this scoped drill-down from the start.

#### Implementation Breakdown (Examples)

* **A. The Security Rule (Strict Scoping):** Security must happen in the backend, not the frontend. If an ASM logs in, the database physically refuses to send data for any MRs outside their team. Even if someone intercepted the app, they could not see the CEO's full map.
* **B. The Single API Endpoint:** Instead of writing 4 different APIs (one for ASM, one for RBM, etc.), we write one single, highly efficient SQL query:
  * The frontend passes only the selected ASM filter (`asm_id = rahul_id`), while the backend derives the caller's role and subtree strictly from the verified JWT and `user_hierarchy_closure` (never trusting client-supplied role/scope parameters).
  * The backend dynamically adjusts the `WHERE` clause to fetch exactly those ~10 MRs.
* **C. The `is_latest` Performance Trick:**
  * If an MR's phone pings its GPS every 5 minutes, after a month the database will hold thousands of location dots for just one MR. Finding the "most recent" dot out of millions of rows usually slows down maps or crashes databases.
  * **The Solution:** Add a simple boolean (`true`/`false`) column called `is_latest`.
  * Whenever a new ping arrives, the backend sets the previous ping to `false` and the new one to `true`.
  * When the live map loads, the database simply queries: *"Give me all pings where `is_latest = true`."* This runs in milliseconds instead of seconds—a massive performance boost.
* **D. The Frontend Drill-Down Pattern:**
  * The map starts empty for upper management.
  * A left-side panel shows the hierarchy tree (`Sr. Manager → RBM → ASM`).
  * Only when a manager clicks an ASM's name does the API fetch that specific ASM's MRs (clearing the old dots and loading the new ones). This ensures the phone or browser never has to render more than ~10 to 40 map pins at a single time, preventing crashes and battery drain.

---

## Part 4: Protocol Boundaries & Cross-Device Synchronization

* **The Mobile App Rule:** Mobile apps (both MR and ASM mobile apps) use standard **HTTPS REST APIs**, never WebSockets (WSS). WebSockets are heavy, drain phone batteries, and drop connections constantly when moving around on cellular data.
* **The Web Dashboard Rule:** Web dashboards (opened on a laptop/desktop browser) **do** use **WebSockets (WSS)** because browsers can hold a live, open connection easily to power real-time features like the Live Map.
* **Notification Delivery Solution:**
  * If the ASM is looking at the web dashboard, they receive updates instantly via **WebSocket (WSS)**.
  * If the ASM is looking at their mobile app, they receive alerts via **Expo Push Notification** (just like every other alert in the app) and refresh when the app wakes up in the foreground.

### Cross-Device Action Synchronization

**Question:** *What happens if the ASM takes action on one device? Does the other device update?*

**Answer:** Yes, absolutely. Because both the mobile app and the web dashboard communicate with the exact same central database, everything stays synchronized:

* **The Scenario:** The ASM receives a notification on their phone while traveling, opens it, and taps **"Approve"**.
* **Behind the Scenes:**
  * The mobile app sends a standard REST API request (`POST /api/.../approve`) to the server.
  * The server updates the database row from `PENDING` to `APPROVED`.
* **What Happens on the Web Dashboard:**
  * If the ASM opens their laptop later, the web dashboard queries the database for the list of requests, sees it is already marked `APPROVED`, and displays it as resolved.
  * **Real-Time Bonus:** If the web dashboard was already open on their laptop while they tapped **"Approve"** on their phone, the server sends a small WebSocket message notifying the dashboard that the item was just approved, so the laptop screen updates in real time.

---

## Part 5: Live Map Architecture — Full-Day Route Trail & Offline Batch Sync Rules

This specification defines how the Live Map displays both real-time team positions and individual MR full-day travel history, and how the backend processes offline GPS ping batches without causing map glitches.

### 1. Live Map Frontend & API Behavior (Team View vs. Full-Day MR History)

The Live Map operates in two distinct states to keep performance fast while giving managers complete visibility into where every MR traveled since morning.

#### State A: Default Team Overview (Current Live Dots Only)

* **Trigger:** The ASM opens the Live Map (or an RBM / Senior Manager / CEO drills down and selects an ASM from the left hierarchy tree).
* **Backend Query:** The server queries `location_pings` strictly scoped to the selected ASM's team using `WHERE is_latest = true` (or reads directly from the Express in-memory live position store).
* **Map Display:** The map renders only one current live dot per MR on that team. No historical lines are drawn in this view so the screen stays clean and loads in milliseconds.
* **Side Panel:** Displays the list of assigned MRs for that ASM.

#### State B: Single MR Drill-Down (Full-Day Route Trail & Visit Pins)

* **Trigger:** The manager clicks on a specific MR's name (e.g., Rahul) in the right-side MR list.
* **Backend Query:** The frontend calls the trail endpoint (e.g., `GET /api/live-map/mr/:mrId/trail?date=YYYY-MM-DD`). The server enforces strict reporting-chain scoping and returns:
  * All GPS pings for that MR for the selected day (both `is_latest = true` and `is_latest = false`), sorted chronologically by `occurred_at ASC` (from **Start Navigation** in the morning up to the latest ping).
  * All route stops for that day with their current statuses (`COMPLETED`, `ARRIVED`, `PLANNED`, `MR_DIVERTED`, `UNAPPROVED_DEVIATION`).
* **Map Display:**
  * **Full-Day Route Line (Polyline):** Connects the chronological GPS coordinates into a continuous colored route line showing the exact path the MR traveled since morning.
  * **Stop Pins:** Completed doctor/chemist visits, pending stops, and any ad-hoc stops are plotted along the trail with color-coded status markers.
  * **Live Position Marker:** The single `is_latest = true` ping highlights where the MR is standing right now.
* **Real-Time Updates (Web Dashboard):** While viewing an MR's trail on the web dashboard, any new incoming WebSocket (WSS) ping appends to the end of the polyline and moves the live dot smoothly without reloading the page.

### 2. The `is_latest` Flag & Offline Batch Reconnect Rule

Because MRs frequently enter hospital basements or dead zones with zero network, GPS pings and heartbeats are queued in the mobile app's local SQLite outbox (`local_outbox_queue`) and synced in batches when connectivity returns.

#### Scenario 1: Normal Online Ping (Single Ping)

1. The MR's phone sends a single GPS ping with a unique `client_uuid` and device timestamp (`occurred_at`).
2. Express checks `client_uuid` for idempotency (ignoring duplicates).
3. Inside a database transaction, Express sets the MR's previous `is_latest = true` row to `false`, inserts the new ping with `is_latest = true`, updates the Express in-memory live position Map, and broadcasts one WSS update to any open web dashboards scoped to that MR.

#### Scenario 2: Offline Reconnect (Batch of Multiple Pings)

Suppose an MR loses internet for 4 hours (9:00 AM – 1:00 PM) and their phone uploads a batch of 50 queued pings at once upon reconnecting.

**Strict Backend Processing Rules (Prevents Map Jumping):**

1. **Deduplicate First:** Filter out any pings whose `client_uuid` already exists in `location_pings`.
2. **Sort by Device Timestamp:** Sort the incoming batch chronologically by `occurred_at ASC`.
3. **Identify the Single Newest Ping:** Compare the newest `occurred_at` in the batch against the MR's currently stored `is_latest = true` ping in the database:
   * **If the batch contains a newer timestamp:**
     * Insert all older pings from the batch directly into `location_pings` with `is_latest = false` (preserving the full morning travel trail).
     * Set the MR's previous database `is_latest = true` row to `false`.
     * Insert the single newest ping from the batch with `is_latest = true`.
     * Update the Express in-memory live position Map once (with that single newest coordinate) and broadcast one WSS update to open web dashboards.
   * **If the entire batch is older than the MR's already-known live position (out-of-order delayed sync):**
     * Insert all pings from the batch with `is_latest = false` so the historical trail fills in cleanly.
     * Do **not** overwrite the current `is_latest = true` row or move the live map dot backward.

### 3. Required `location_pings` Schema & Indexes

To make both the live team view and the full-day MR trail instant at scale, `location_pings` must include:

* `id` (`UUID`, Primary Key)
* `client_uuid` (`UUID`, Unique) — Idempotency key generated by the mobile app to prevent duplicate inserts during outbox retries.
* `mr_user_id` (`UUID`, links to `users.id`) — The MR who generated the ping.
* `latitude` / `longitude` (`Numeric/Double`) — GPS coordinates.
* `accuracy_meters` (`Numeric`) — GPS accuracy reported by the device.
* `occurred_at` (`Timestamptz`) — Exact timestamp recorded on the MR's device when the ping was captured (used for sorting trails and determining `is_latest`, never server arrival time).
* `is_latest` (`Boolean`, default `false`) — `true` for at most one row per MR at any time.
* `created_at` (`Timestamptz`) — Server receipt timestamp.

#### Mandatory Indexes

* **Live Map Index (Partial Index):** Indexed on `(mr_user_id) WHERE is_latest = true` — makes loading all active MRs' current positions instant regardless of total table size.
* **Daily Trail Index:** Indexed on `(mr_user_id, occurred_at ASC)` — makes fetching a single MR's full-day travel history fast even with millions of historical rows.