# MR App Workflow, Route Control Rules & ASM Mobile/Web Parity

> **Document Scope:** This document specifies how the Medical Representative (MR) views and executes routes in the mobile app, core operational rules for route control, ad-hoc visits, and calendars, and how the ASM Route Planner achieves full mobile and web parity.

## Part 1: How the MR Sees Their Route on the Phone

When the MR opens the Dravya mobile app, their view is strictly governed by the ASM's published weekly plan and the daily visit lifecycle:

### 1. Before Starting the Route (Home Screen & State 1)

* When the MR opens the app in the morning, the Home screen greets them with a large button reading **"Start Today's Route"**.

* **If the ASM planned visits:** The button is active and ready.

* **If no visits are planned:** The button is disabled and reads: *"No visits planned today. Please contact your ASM."*

* **If marked Leave / Off-Duty:** It reads: *"You are marked off-duty today."* (On a Leave day, the MR cannot start a route, meaning no adding doctors and no visits.)

* **Benched MRs:** If an MR has no territory assigned yet, Home shows: *"You have no territory assigned yet. Your ASM will assign one."* The start button is disabled, the Directory is empty, and metrics read zero until the ASM assigns an area.

* **Checking the Rest of the Week:** Directly under the main start button is a smaller calendar button labeled **"View Upcoming Planned Doctors"**. Tapping this opens a read-only weekly list (Monday to Sunday) showing what the ASM planned for future days.

### 2. Viewing Today's Planned Doctors (State 2)

* Once the MR taps **"Start Today's Route"**, the app displays today's exact sequence of doctor stops (`route_plan_stops`) planned by the ASM.

* **The Add-Only Edit Rule:** On today's active route only, the MR sees an **Edit** button. However, the MR cannot delete, remove, replace, or reorder any doctor the ASM assigned. The only thing the Edit button allows is appending an **`ACTIVE`** doctor or chemist from the MR's currently assigned Areas. `PENDING_APPROVAL` doctors/chemists cannot be added to a route.

* Any doctor added by the MR is instantly marked as `UNAPPROVED_DEVIATION` with an **Unapproved** chip and will not count toward the MR's KPI until the ASM approves it on the manager dashboard.

### 3. Navigation & Geofence Activation (State 3 & 4)

* The MR taps **"Start Navigation"**. This turns on background tracking and pre-caches offline data (questionnaires and pitches).

* **The Active Stop Rule:** The app arms only the first doctor's geofence circle (**120m on Android / 200m on iPhone**). All other stops on the day's list remain grayed-out map markers that the phone ignores.

* **Free-Switching (Before Arrival):** While the MR is physically outside the clinic (`PLANNED`), they can tap any pending stop on the list and press **Go** to switch their target.

* Once the MR crosses into the **120m (Android) / 200m (iPhone) arrival circle**, the visit changes to `ARRIVED`, and switching to other stops is strictly locked until that visit is finished (the **50m / 60-second doorstep dwell** then unlocks the form inside the Modal Hub).

### 4. Completing the Visit & The Modal Hub (State 6 & 6A)

* After entering the geofence and waiting out the **60-second doorstep dwell**, the MR submits the progressive questionnaire form.

* **Multi-Doctor Facilities / Hospitals:** If the stop is a hospital where multiple doctors share a building, a **Complete Visit** modal opens listing every doctor and chemist at that stop. The MR resolves them one by one (either marking them **Met** to fill their exit form, or **Did Not Meet**). Once everyone at that facility is resolved, the stop closes as `COMPLETED`, the lock opens, and the app automatically arms the next stop on the route.

### Summary of What the MR Sees vs. Does

* **Future Days:** Read-only view of what the ASM scheduled.

* **Today's Route:** Executable list with an **"Add-Only"** safety rule.

* **During a Visit:** Locked single-stop navigation with doorstep dwell counters, offline-ready questionnaires, and outbox sync safety.

## Part 2: Core Operational Rules — Route Control, Ad-Hoc Visits, and Calendars

### 1. Route Editing & Mid-Day Lock Rules (Who Can Change What and When)

To maintain a strict audit trail and prevent field fraud, route modifications follow a hard timeline and permission boundary:

* **ASM Pre-Planning Window:** The ASM can freely add, remove, or reorder stops on an MR's route before the route day begins (e.g., planning Wednesday's route on Tuesday night).

* **The Morning Lock (Day of Route):** Once Wednesday morning arrives and the MR taps **Start Today's Route**, the ASM cannot delete or remove any planned stop for that day.

* **Mid-Day ASM Additions (Urgent Calls):** If an urgent situation arises mid-day (e.g., a stockist or doctor calls the ASM requesting an emergency visit), the ASM is allowed to add a new doctor to that MR's route for today while it is live:

  * The new stop is injected dynamically via push notification and syncs down to the MR's device.

  * It always appears at the bottom of the MR's pending list as a `PLANNED` stop.

  * **Strict Safety Rule:** The ASM cannot delete any stop that the MR has already marked as `ARRIVED` or `SUBMITTED`.

* **MR Route Restrictions:** The MR can never delete, remove, replace, or reorder any stop that the ASM assigned.

### 2. MR Ad-Hoc / Surprise Doctor Visits ("Unapproved Deviations")

If an MR is out in the field and bumps into a doctor unexpectedly (or inside a hospital building) who is not on today's ASM-assigned route plan:

* The MR can use the **Add-On** feature in their route list to append an **`ACTIVE`** doctor or chemist from their currently assigned Areas. `PENDING_APPROVAL` doctors/chemists cannot be added.

* The MR can proceed to visit, complete the geofence check, and fill out the questionnaire without any interruption.

* **The Manager Approval Gate:** Because the ASM did not originally schedule it, the system automatically flags this visit as an `UNAPPROVED_DEVIATION` (**Unapproved** chip). It does not count toward the MR's monthly performance KPI until the ASM explicitly reviews and approves it on their manager dashboard. Once approved, it counts as a legitimate visit.

* **The 9:30 PM IST Auto-Invalidation Deadline:** The ASM must approve or reject the ad-hoc visit before **9:30 PM IST (`16:00 UTC`)** on the same day:

  * **If approved before 9:30 PM IST:** The visit counts toward the MR's monthly KPI, and the doctor's/chemist's `total_visit_count` increments by `1`.

  * **If NOT approved by 9:30 PM IST:** The nightly `pg_cron` job automatically marks the visit and its `questionnaire_instances` record as `INVALIDATED`. It is excluded from KPIs, `total_visit_count` does not increment, and it is excluded from Phase 2 AI history.

* **Ad-Hoc on a Joint Visit Day (Step 5):** While an ad-hoc visit is still `UNAPPROVED_DEVIATION`, it does **not** fire its own 30-minute Joint Visit bell. When the ASM approves it before the 9:30 PM IST `dravya-invalidate-unapproved-adhoc` cutoff, the ASM confirms joint presence (Yes with the GPS check and coaching note, or No) in that same approval action. A visit left undecided at 9:30 PM IST is `INVALIDATED` and is never joint.

* **Territory Changes Mid-Day (Step 5):** Ad-hoc eligibility is checked against the Morning Snapshot of the MR's `micro_area_id` set taken at Start Route. An `01A` / `01B` split approved today takes effect at 00:00 IST tomorrow and never changes today's live route (see the Territory Hierarchy doc, Part 2 §4).

* **The 11:30 PM IST EOD Route Auto-Close:** Separately, the nightly `pg_cron` job auto-closes any route the MR never ended at **11:30 PM IST (`18:00 UTC`)**, two hours after the ad-hoc invalidation cutoff. The API runs the same close once on startup, so a missed night still ends routes from earlier IST dates. Today's route stays open until 11:30 PM IST.

### 3. Separating Personal Calendars vs. the Route Planner

Every role in Dravya (`MR`, `ASM`, `RBM`, `Senior Manager`, `CEO`) has two completely separate calendar systems to avoid mixing up personal scheduling with business beat planning:

* **My Planner (Personal Diary):**

  * Available to every single user in their slide-out menu or sidebar.

  * Used exclusively for personal notes, reminders, internal meetings, and personal tasks.

  * **Strictly Private:** Completely self-scoped. An MR can only see their own calendar; an ASM can only see theirs. No manager, RBM, or CEO can read another user's personal calendar. It has zero effect on field routes.

* **ASM Route Planner (The Beat Schedule):**

  * A dedicated manager dashboard view used strictly by ASMs to plan and structure doctor/chemist visits across their team's weekly grid (Monday to Sunday) and toggle Joint Visits.

## Part 3: ASM Mobile & Web Parity (Same Logic, Different Layouts)

According to our core architecture, ASMs do not live on desktop dashboards—they are field managers operating primarily from their mobile phones.

Therefore, we are **not** siloing features into "App-only" or "Dashboard-only." Both the mobile ASM layout (`app/(asm)`) and the web dashboard talk to the exact same Express backend endpoints and obey the identical business logic. The only difference is the UI layout and design (mobile uses vertical card stacks, bottom sheets, and touch-friendly modals, while the web uses desktop tables).

In real-world pharma, Area Sales Managers (ASMs) are field managers. They spend most of their day traveling, standing in clinics, or walking alongside MRs. They do not carry laptops around on the street—they run everything from their mobile phones or tablets. If an ASM could not manage routes on their phone, the system would be useless in the field.

Below is how the **ASM Mobile Route Planner (`app/(asm)`)** uses the exact same business logic as the web dashboard while being completely optimized for a mobile screen.

### How the ASM Route Planner Works on Mobile (`app/(asm)` Layout)

1. **The Team Roster View:**

   * When the ASM opens the mobile app, they log in and are routed directly to the `app/(asm)` management layout.

   * They tap **"Team Route Planning"** from their home screen. They see a clean, scrollable card list of their assigned MRs (e.g., *Meera V.*, *Pavan Kumar K.*).

2. **Opening the MR's Weekly Grid:**

   * Tapping on an MR's card slides open a mobile-optimized **Monday–Sunday weekly card stack** (instead of a wide desktop table).

   * **Sunday** automatically displays the red **"Leave / Off-Duty"** status card, while **Monday through Saturday** show their assigned tasks or an empty state.

3. **Assigning Doctors via Mobile Modal:**

   * Tapping **"+ Assign"** on a day opens a full-screen mobile modal.

   * The ASM searches or scrolls through approved doctors and independent chemists, checking boxes.

   * When they select a doctor with linked chemists, a clean mobile dropdown expands showing the **default-checked linked chemists**, allowing them to uncheck any they want to skip for that day.

4. **The Conditional Joint Visit Toggle:**

   * Just like on the web version, after doctors are assigned to that day's card, a clean checkbox labeled **"Mark as Joint Visit Day"** unlocks at the bottom of the day's view.

   * The ASM taps it to confirm the joint visit.

5. **Publishing the Week:**

   * The ASM taps **"Submit Weekly Plan"** right from their phone. The app calls the exact same Express backend endpoint, immediately publishing the route and syncing it down to the MR's device.

### The Golden Rule: Same Logic, Different Layout

* **The Backend / Business Logic:** 100% identical. Both the mobile app (`app/(asm)`) and the web dashboard talk to the exact same database rules, assignment checks, chemist-linking rules, and Joint Visit verification triggers.

* **The Frontend / UI Layout:** Optimized for touch screens and smaller viewports (vertical card stacks, bottom sheets, and multi-select modals instead of desktop tables).