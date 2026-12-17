> **Document Note:** This document covers the complete ASM Manual Route Planner, Joint Visit workflow, and Linked vs. Independent Chemist planning and execution rules.

# ASM Manual Route Planner & Joint Visit Workflow (Monday to Sunday)

## Part 1: How the ASM Manually Assigns Routes for the Week

In Phase 1, route planning is driven by direct managerial control through the ASM planner dashboard rather than automated optimization algorithms. The ASM maps out the weekly schedule day by day for each Medical Representative (MR).

1. **Selecting the Team Member:**
   * The ASM opens the **Route Planner** on the web dashboard or manager application.
   * A clean list of their team members appears. Clicking on a specific MR opens that representative's full **Weekly Beat Schedule** view.

2. **The Weekly Grid (Monday to Sunday):**
   * A 7-day calendar strip displays the full week (Monday through Sunday).
   * **Sunday Default Logic:** Sunday automatically defaults to a red **"Leave / Off-Duty"** badge, because most Sundays are rest days unless an exception (such as a medical camp or CME) is specifically planned by the ASM.

3. **Assigning Visits via Checkboxes:**
   * For any active workday (Monday through Saturday, or an overridden Sunday), the ASM clicks **"+ Assign"**.
   * A modal pops up displaying all approved doctors and chemists in that MR's assigned Areas (across all their Micro-Areas).
   * The ASM checks the boxes next to the desired doctors for that day (e.g., assigning 3, 4, or 5 doctors) and clicks **"Assign Visits"**.
   * Instantly, those doctors lock into that specific day's schedule card.

4. **Copying Previous Weeks:**
   * To save time, the ASM can click **"Copy Prev Week Plan"** to duplicate the previous week's beat structure forward, allowing them to make quick adjustments rather than building a schedule from scratch.

5. **Final Submission:**
   * Once all days from Monday through Saturday (and any necessary Sunday overrides) are mapped out, the ASM clicks **"Submit Weekly Plan"** to publish the schedule.

---

## Part 2: The Conditional Joint Visit Toggle Logic

To handle field coaching, the Joint Visit option is dynamically tied to the route planning workflow:

* **The Rule:** The Joint Visit toggle/button only appears after the ASM has successfully assigned at least one doctor (e.g., 3, 4, or 5 doctors) to that specific day's schedule card. You cannot toggle a joint visit on an empty or unassigned day.
* **Activating the Joint Visit:**
  * Once doctors are assigned to a day (for example, Wednesday), a clean checkbox or toggle labeled **"Mark as Joint Visit Day"** unlocks right under that day's list.
  * If the ASM plans to accompany the MR on Wednesday to coach them, they check this box.
* **Saving & Publishing:**
  * When the ASM clicks **"Submit Weekly Plan"**, this joint visit status is securely saved for Wednesday alongside those specific doctor calls.

---

## Part 3: What Happens Next (Execution & Verification)

1. **The MR Sees the Day Banner:**
   * When Wednesday arrives, the MR opens their mobile app and taps **Start Navigation**.
   * Because the ASM checked that box during weekly planning, a clean, permanent banner appears at the top of the MR's screen for the entire day:
     > *"Joint Visit Day — ASM [Name] is scheduled with you today."*

2. **Completing the Visit:**
   * The MR performs the visits normally (arriving at the clinic, completing the 60-second doorstep dwell, executing the Sniper Ping, and submitting the form).
   * As soon as the MR's visit submission syncs to the server, the backend checks whether today was marked as a Joint Visit Day. If yes, it creates a temporary **Joint Visit Card** and pushes a notification to the ASM's dashboard bell.

3. **The ASM's 30-Minute Verification Bell:**
   * The ASM sees an alert in their manager dashboard bell: *"Rahul finished Dr. Sharma. Joint visit?"* accompanied by a ticking **30-minute countdown clock**.
   * The ASM (physically standing with the MR) taps **Yes**, opens the coaching-note box, and triggers a quick **3-second high-accuracy GPS check**.
   * **The Server Check:** The backend validates that the ASM is within **250 meters** of that doctor's pin and that accuracy is $\le 20$ meters. Once verified, the system permanently locks the joint visit stamp and coaching note into the database.

4. **Ad-Hoc Stops on a Joint Visit Day (Step 5):**
   * An MR ad-hoc visit is `UNAPPROVED_DEVIATION` until the ASM decides it, and it often syncs late from an offline phone. While it is unapproved, it does **not** start its own 30-minute bell.
   * The ASM confirms joint presence inside the ad-hoc **Approve** action itself, before the **9:30 PM IST (`16:00 UTC`)** `dravya-invalidate-unapproved-adhoc` cutoff: **Yes** runs the same 3-second GPS check (≤ 20 m accuracy, ≤ 250 m from the pin) with the coaching note; **No** keeps it a solo call.
   * Undecided at 9:30 PM IST: the visit is `INVALIDATED` and never joint.

---

# Handling Linked vs. Independent Chemists: ASM Planning & MR Execution

> **Context:** In our system, there are two types of chemists, and this section covers how both are handled in the Route Planner and during field execution.

In the Dravya field-force system, pharmacies (chemists) are handled in two distinct ways depending on whether they operate independently or are permanently attached to a specific doctor's clinic.

## 1. The Two Types of Chemists

* **Linked Chemists:** These are pharmacies tied to a doctor or hospital (e.g., *Balaji Medicals* linked to *Dr. Sharma*). Because they are part of the same medical ecosystem, they do not need to be scheduled separately as standalone stops.
  * Links are many-to-many rows in `doctor_chemist_links`, each with a tier: **Primary** (at most one active per doctor), **Secondary**, or **Territory**. Every tier requires the doctor pin and the chemist pin to be **within 200m** (checked by the server on creation, on `+ Link` requests and again on ASM approval). A chemist may be linked to several doctors.
  * Only `ACTIVE` links count. Links picked on Add Doctor / Add Chemist stay `PENDING_APPROVAL` until the ASM approves the new entity; `PENDING_APPROVAL` doctors and chemists never appear in route planning or ad-hoc additions.
  * A **Dispensing Doctor** has zero linked chemists, so it is always planned alone and carries the optional Shelf Stock Check (Section B).
* **Independent Chemists:** These are standalone retail pharmacies (e.g., *Apollo Pharmacy on Main Street*) that operate entirely on their own, with no permanent link to any single doctor. They must be planned and visited as dedicated route stops.

## 2. ASM Route Planning Logic (The Default-Checked Dropdown Rule)

When the Area Sales Manager (ASM) opens the **"+ Assign"** modal on their dashboard to map out an MR's weekly beat:

* **Standalone Visibility:** The modal displays all independent chemists and standalone doctors (Front Doors/Main Gates).
* **Hiding Clutter:** Chemists that are already permanently linked to a doctor are automatically hidden from the main standalone assignment checklist, saving the ASM from redundant searching.
* **The Automatic Bundle & Default Dropdown:**
  * When the ASM selects and assigns a doctor who has one or more linked chemists (e.g., Dr. Sharma, who has two linked pharmacies), a clean, lightweight sub-list or dropdown expands underneath the doctor's card showing the linked chemist names **already checked by default**, ordered Primary → Secondary → Territory.
  * **The Flexibility Rule:** If the ASM wants a standard, full-scope visit, they leave them checked. If they know the MR only needs to visit one specific pharmacy today (and skip the other), they can simply uncheck the unwanted chemist(s) right there in the planning modal.
  * When submitted, only the doctor and the actively checked chemists lock into the MR's route for that day.

## 3. MR Field Execution (The Field Workflow)

When the MR goes out into the field, their app treats these two scenarios according to strict geofence and form rules:

* **Scenario A: A Linked Chemist Visit (Inside a Hospital/Clinic Stop)**
  * When the MR arrives at Dr. Sharma's clinic, entering the geofence marks the whole stop **`ARRIVED`**.
  * Tapping **Visit Complete** opens the **Modal Hub**, which lists both Dr. Sharma and the Linked Chemist(s) approved by the ASM for today. The morning prefetch carries each linked chemist's `link_tier` (from its `ACTIVE` `doctor_chemist_links` row), so the Primary chemist is listed first, fully offline. Progressive questionnaire selection (Visit 1–9 from `question_bank`) is unchanged.
  * **The Dwell Enforcement:** The doctor form and the chemist form are separate. The MR cannot submit the chemist from the doctor's desk; the app enforces a separate **50m / 60-second doorstep dwell** right at the chemist's pin to unlock their form.

* **Scenario B: An Independent Chemist Visit (A Standalone Stop)**
  * Because an independent chemist was explicitly selected and assigned as its own entity by the ASM during weekly planning, it appears as a dedicated, standalone stop on the MR's daily route list.
  * The MR navigates to it, enters its **120m (Android) / 200m (iPhone) arrival circle** (marking the stop `ARRIVED`), completes the **50m / 60-second doorstep dwell** at the chemist's pin, and fills out the independent chemist form.