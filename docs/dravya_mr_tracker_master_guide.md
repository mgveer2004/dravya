# Dravya MR Tracker - Definitive Master Guide

## What This Feature Is

**MR taps Start Route → phone tracks every 20m → only the active stop's circle is armed → crossing it marks the stop arrived → MR opens the Modal Hub → each doctor or chemist stays locked until the MR stands within 50m of that pin for 60 seconds → Sniper Ping checks the doorstep at submit, and a watermark covers dead indoor GPS until the MR walks out of that facility's expiry distance → leaving without resolving the visit raises a Red Alert → End Route closes unfinished work as end-of-day, with no fraud alert → no location permission means the app stops.**

This is one company. There is no tenant and no company switcher. Every user has one manager. The tree is CEO → Senior Manager → RBM → ASM → MR. The Senior Manager is the state scope (managing RBMs who own regions).

On a Joint Visit Day, the direct ASM confirms finished calls from the bell. Each confirmation is one GPS check against that call's pin plus a coaching note.

All of these thresholds live in backend settings and can be tuned without an app update:

| Setting | Value |
| :--- | :--- |
| Arrival circle, Android | 120m |
| Arrival circle, iPhone | 200m |
| Doorstep radius | 50m |
| Doorstep dwell | 60 seconds |
| Gray-zone (yellow) time | 30 minutes |
| Leave radius and time | 250m for 60 seconds |
| GPS accuracy bar | ≤ 20m |
| Watermark expiry, Front Door | 100m |
| Watermark expiry, Chemist | 100m |
| Watermark expiry, Main Gate | 250m |
| Sniper Ping timeout | 10 seconds |
| Live-map heartbeat (Android / iPhone) | 5 minutes / 15 minutes |
| Stale after missed heartbeat (Android / iPhone) | 15 minutes / 20 minutes |
| Joint-visit radius | 250m |
| Joint-visit answer window | 30 minutes |
| ASM joint snapshot | 3 seconds |

---

## 1. The Active Tracking Window

| Time | What Happens | Who Cares |
| :--- | :--- | :--- |
| Morning | MR taps **Start Route → Start Navigation**. The first unresolved stop becomes the active stop and its circle arms. | MR |
| All day | Phone tracks, detects arrival at the active stop, enforces doorstep locks, validates submit distance, and watches for fraud. | App |
| Evening | MR taps **End Route**. The phone stops watching. | MR |

**End Route**

* Every doorstep, yellow, and red timer cancels.
* Every unfinished stop closes as `EOD_AUTO_DIVERT`. That includes a stop the MR reached and did not finish, and a planned stop the MR never reached.
* The ASM end-of-day report labels each one: **"Unfinished visit because the workday ended."**
* No Red Alert fires.
* The outbox flushes when the network is available.
* Tracking stops. Geofences deregister.
* The live map keeps a gray dot at the last point and tags it **Route Ended**.

---

## 2. How Tracking Works

The phone follows one battery rule:

> **"I'll only pay attention if you move 20 meters. If you're sitting still, I sleep."**

* **Driving:** the phone wakes about every 20m and saves the position.
* **Sitting in a waiting room:** no movement, the phone sleeps.
* **Inside a concrete building:** GPS dies, the phone sleeps.
* **Battery:** driving about 2–4% per hour. Sitting about 0%. A full day of 8–10 hours is about 15–25%.

The 20m distance filter is what wakes normal high-accuracy tracking.

### Five-minute heartbeat

While a route is open, the phone sends a heartbeat every 5 minutes.

* The heartbeat reads the last cached location, or a low-power network location. It does not start a high-accuracy GPS search.
* It sends that point, battery level, and network status through the outbox.
* Movement of 20m or more is detected by the normal distance filter, which wakes the tracking loop.
* A fresh heartbeat with movement under 20m means the MR is still at the same spot and the phone is alive.

On Android the 5-minute timer runs inside the foreground service. WorkManager remains a 15-minute safety net for the case where that service is killed.On iPhone, because iOS pauses continuous updates when stationary, a 15-minute `expo-background-task` heartbeat reads the last cached location.

---

## 3. Platform Survival

| Feature | Android | iPhone |
| :--- | :--- | :--- |
| **Keep-alive** | Foreground service with a persistent notification | Background Location Mode (blue bar) |
| **Sleep when still** | 20m distance filter | `pausesUpdatesAutomatically: true` |
| **Route heartbeat** | Every 5 minutes inside the foreground service | Every 15 minutes via `expo-background-task` |
| **OEM battery killers** | First-launch whitelist UI for Xiaomi, Vivo, Oppo, and Samsung | Apple handles this |
| **Safety net** | WorkManager every 15 minutes if the foreground service dies | Not used |
| **Survives force-quit** | Armed geofences survive. Continuous tracking stops. | Both survive |
| **Survives reboot** | No. The route registers again on the next app launch. | Yes |

---

## 4. Entities and Pins

Geographic location and business details are separate. Every doctor and every chemist has an independent GPS pin.

### Who creates an entity

* An MR or an ASM can create a doctor or a chemist.
* **Add Doctor** and **Add Chemist** are one form each, in five sections:

| Section | Add Doctor | Add Chemist |
| :--- | :--- | :--- |
| 1 · Basic info | Full name, gender, qualification, specialty (select-only list), clinic / hospital name, medical registration number | Shop name, chemist / owner name, `NEW` / `EXISTING` status, drug license number |
| 2 · Territory | State and City (read-only, from the Area), Area (locked when the MR has one), Micro-Area, **Dispensing Doctor** Yes / No, preferred OPD window | State and City (read-only), Area, Micro-Area |
| 3 · Contact | Mobile, WhatsApp, email | Store number, WhatsApp, email |
| 4 · Pin | Front Door / Main Gate, live GPS lock with read-only map preview, landmark / street address, nearby-duplicate warning | Live GPS lock with read-only map preview, landmark / street address, nearby-duplicate warning |
| 5 · Links | Nearby chemists (hidden for a Dispensing Doctor) | Nearby doctors |

* DPDP processing consent is mandatory before **Submit for Approval**. This is the single mandatory consent checkbox on Add Doctor and Add Chemist.
* A draft auto-saves (600ms after the last edit, on leaving, or with **Save Draft**). A draft never stores GPS coordinates or consent ticks.
* The final save requires a pin dropped while the person is standing at the place.

### Save Pin accuracy

When an MR or ASM taps **Save Pin**, including an ASM re-drop:

1. The app reads the live GPS accuracy.
2. Accuracy **≤ 20m** saves the pin.
3. Accuracy **worse than 20m** blocks the save. The popup says: *"GPS signal too weak (Accuracy: [X]m). To prevent future visit check-in errors, please step outside, move closer to a doorway, window, or open area with a clear view of the sky, and try again."*
4. A mock location is rejected.

### Direct live pin drop (no dragging)

Add Doctor and Add Chemist use **direct live ≤ 20m GPS pin capture only**. There is no manual pin dragging or map tapping.

1. The MR taps **Lock Live GPS Pin** while standing at the entrance.
2. The app checks for a mock location and for accuracy ≤ 20m (the weak-signal popup above applies).
3. Once locked, a **read-only map preview** shows the pin exactly at the live fix, with a green **GPS Verified · Xm** pill. The map cannot be dragged, zoomed or tapped.
4. If the pin looks wrong, the MR walks closer to the entrance and taps **Re-lock Live GPS**. That takes a fresh ≤ 20m fix and replaces the pin.

The server stores the live fix (`gps_anchor_lat` / `gps_anchor_lng` / `gps_accuracy_meters`) and requires the saved pin to sit on it: accuracy ≤ 20m, and the pin within 0.5m of the fix (rounding tolerance only). A pin shifted any real distance from the live fix is rejected.

Every geofence below (arrival circle, doorstep lock, watermark, joint visit) uses that saved pin with its thresholds unchanged.

### Select-only specialty

A doctor's specialty is chosen from the fixed Dravya list (General Physician, Cardiologist, Pediatrician, and so on). There is no free-text or "Other" entry, so filters and reports always group doctors cleanly. The server rejects any specialty that is not on the list.

### Nearby duplicate warning (≤ 100m)

While the MR fills the form, the app checks the cached directory of the same Micro-Area. A doctor or chemist within **100m**, or one with a similar name, raises an amber warning listing the existing name and its distance. The warning never blocks the save. The server records `nearest_duplicate_distance_m`, and the ASM sees it in **Pending Approvals**. Doctors who join the same hospital gate pin are not flagged as duplicates of each other.

### Offline submission

With no signal, **Submit for Approval** stores the validated entity in the encrypted on-phone outbox. It appears in the MR's directory immediately, marked **Pending Sync**. When the network returns, the phone sends it to `POST /api/doctors` or `POST /api/chemists` after a 1–5 second random delay. A `client_uuid` makes every retry safe: the server never creates the same entity twice. If the server refuses it, the row is marked **Sync failed** with the reason.

### Approval

| Who saved it | Status | Who can visit it |
| :--- | :--- | :--- |
| MR | `PENDING_APPROVAL` | Not eligible for any route, including today's, until approved. Other MRs do not see it. |
| ASM | `ACTIVE` immediately | Available on the master list. |

The direct ASM has a **Pending Approvals** queue and can:

* Correct name and specialty.
* Convert a Front Door into a Main Gate without deleting the entity.
* Re-drop the pin. The ASM must be physically at the new location, and the new fix must be ≤ 20m. Remote pin edits are blocked. Pin edits belong to the direct ASM only.
* Unlink a chemist and link the correct one. The system re-measures the distance.
* **Approve.** Status becomes `ACTIVE`. The links the MR picked on the form activate with it (re-checked against the 200m and one-Primary rules). The backend notifies the assigned RBM in-app and by push.
* **Reject.** A reason is required. Status becomes `REJECTED`, and the links picked on the form are rejected with it. The entity stays off the master list and cannot be added to a route.

### Facility types (doctors)

1. **Front Door (`FRONT_DOOR`).** A small single-doctor clinic. The pin is locked: no other doctor can be added to it later.
2. **Main Gate (`MAIN_GATE`).** A hospital. The pin stays open: more doctors can be added to the same gate pin later. Doctors on that pin share one doorstep timer and one watermark.

### Chemists

A chemist has no Front Door or Main Gate type. One shop is one pin.

Every chemist also carries a customer lifecycle status:

* **`customer_status`** (`NEW` | `EXISTING`). Required on creation. The ASM can edit it while approving the chemist.
* **`converted_to_existing_at`** (timestamp, set when a chemist becomes `EXISTING`). In Phase 1 the ASM sets it manually with **Mark as Existing**. In Phase 2 it flips automatically on the chemist's first approved Stockist PDF bill.

**Join Existing Hospital.** When **Main Gate** is chosen, Add Doctor offers **New Hospital Main Gate** or **Join Existing Hospital**. Joining lists only `ACTIVE` Main Gate hospitals in the selected Micro-Area and reuses that hospital's gate pin, so no new pin is captured. A Front Door pin can never be joined.

### Dispensing Doctors

A doctor marked **Dispensing Doctor = Yes** dispenses medicines from the clinic and has **zero linked chemists**. Add Doctor hides the chemist links when Dispensing Doctor = Yes during initial creation. After creation, an MR can still request a `+ Link` on an `ACTIVE` Dispensing Doctor's profile (and from Add Chemist / Chemist Profile); when the direct ASM approves that link, the server automatically sets `is_dispensing = false` in the same transaction. The doctor gets the optional Shelf Stock Check (Section B). A doctor with no linked chemist at all is treated the same way.

### Linking

Doctors and chemists are linked many-to-many. Each link has a tier:

| Tier | Meaning |
| :--- | :--- |
| **Primary** | The doctor's main dispensing chemist. At most **one** active Primary per doctor. |
| **Secondary** | Another regular chemist for this doctor. |
| **Territory** | A chemist in the doctor's catchment. |

* Every tier requires the two pins to be **within 200m**. A candidate farther away is shown as `> 200m (Out of range)` and cannot be picked.
* A chemist can be linked to several doctors.
* Links chosen on Add Doctor / Add Chemist wait for the entity's approval. Links added later with **+ Link** on a profile are requests the direct ASM approves.
* **Add Chemist**, when linking to a doctor, lists non-dispensing **Front Door and Main Gate** doctors.
* Linked chemists are always listed Primary first, then Secondary, then Territory.

A doctor and a linked chemist on the same route form one stop.

---

## 5. The Active Stop

The MR sees the full day's route. Every stop that is not the active stop is a gray map marker. The phone ignores those pins.

* **Start Route** arms the first unresolved stop.
* A stop with one pin arms one circle: **120m on Android, 200m on iPhone.**
* A linked doctor + chemist stop arms **both** pins, each at the platform radius. Entering either circle marks the whole stop `ARRIVED`.
* Neighbors stay disarmed, including a clinic 40m away.
* The next stop's circle stays disarmed until every entity on the current stop is finished.

**Ad-hoc additions.** On today's live route the MR may only append **`ACTIVE`** doctors or chemists inside their currently assigned Areas. `PENDING_APPROVAL` entities cannot be added.

**Nightly cutoffs (`pg_cron`).** Unapproved ad-hoc visits auto-invalidate at **9:30 PM IST (`16:00 UTC`)**. Routes the MR never closed auto-close at **11:30 PM IST (`18:00 UTC`)**. The API repeats that close once when the process starts, so a route left open across a reboot still ends: any started route from an earlier IST date, and today's route once 11:30 PM IST has passed. Offline, the phone treats a cached route from an earlier IST date as ended and does not offer Resume Active Route.

A stop entity is finished only by one of these:

* Submitted (`ON_SITE` or `SUBMITTED_VIA_WATERMARK`)
* `DID_NOT_MEET`
* `MR_DIVERTED`
* `LEFT_WITHOUT_SUBMIT`

The MR cannot open or arm the next stop while any entity on the current stop is still unfinished. After the last entity is finished, the app disarms the current circles and arms the next stop.

---

## 6. Arrival and the Modal Hub

Crossing the active stop's circle marks the stop `ARRIVED` once. **Visit Complete** enables on the route screen. The MR taps it to open the Modal Hub. The hub lists everyone at the stop, whichever pin was crossed first:

* Dr. A — Walk to door to unlock
* Dr. B — Walk to door to unlock
* Chemist — Walk to counter to unlock

Each row stays locked until that entity's own doorstep dwell completes.

**Main Gate.** Doctors who share the gate pin share one 60-second dwell. Completing it unlocks every doctor on that pin. It does not unlock a linked chemist.

* Submitting one gate doctor never re-locks the others. Each doctor keeps its own form and sends its own visit submission.
* **Same gate, separate stops.** If the gate's doctors are planned as separate stops, or the MR adds an ad-hoc doctor of that hospital while standing at the gate, finishing the current stop hands the gate to the next stop on the same pin. That stop is armed next (ahead of the route order), marked `ARRIVED` at once, and needs no second dwell. A dwell still counting down carries its elapsed time. The watermark and the mock-GPS flag carry with it.
* A gate never carries after the MR walked away from it (Red Alert / `LEFT_WITHOUT_SUBMIT`), or once the gate's doctors were finished before the MR moved to another pin of the stop.
* The server records one visit and one `questionnaire_instances` row per doctor. It never asks for a per-doctor dwell and never flags doctors for sharing the gate's arrival, dwell or watermark.

**Chemist.** The chemist form stays locked until the MR walks to the chemist pin and completes that pin's own 50m / 60-second dwell.

---

## 7. The Doorstep Lock

A form unlocks only after a GPS fix within **50m of that entity's pin** and a **60-second** dwell.

The doorstep clock never resets once it has started.

* A later GPS jump to 70m keeps the clock running.
* GPS dying inside the building keeps the clock running.

The MR can complete the chemist dwell first. The doctor on a different pin stays locked until that doctor's own dwell completes.

The yellow 30-minute clock and the red 60-second clock are separate. Those two reset when the MR walks back within 50m of the pin.

---

## 8. Did Not Meet

Did Not Meet is a completed visit. It raises no alert.

The MR can choose it only after that entity's doorstep dwell has unlocked the form. The form asks whether the doctor was met. **No** requires a reason, such as surgery or leave, and then Submit.

Submit uses the same Sniper Ping, watermark, timestamp, and time-on-site as a met visit. The ASM sees that proof.

Standing at a doctor's gate does not allow Did Not Meet for the chemist.

**Section B (Shelf Stock Check)** is also available, as an optional section, on `DID_NOT_MEET` for Chemists and Dispensing Doctors (any doctor with zero linked chemists). The questionnaire (Section A) stays hidden on a Did Not Meet.

---

## 9. The Watermark

While the MR is within 50m of a pin, the app keeps the best GPS fix whose accuracy is **≤ 20m**. That saved point is the watermark. A weaker fix never replaces it and never deletes it.

Each pin has its own watermark. Doctors who share a Main Gate pin share that pin's watermark.

The watermark expires when a fix with accuracy **≤ 20m** is farther than the expiry distance for that pin. The saved point is wiped. A low-accuracy bounce cannot expire it.

| Pin | Expiry distance |
| :--- | :--- |
| `FRONT_DOOR` | 100m |
| Chemist | 100m |
| `MAIN_GATE` | 250m |

A Main Gate watermark stays valid anywhere inside the 250m campus. A Front Door or chemist watermark dies at 100m, while the Red Alert boundary stays at 250m.

Returning to the door can save a new watermark. A submit with an accurate on-site Sniper Ping succeeds even if the old watermark has already expired.

---

## 10. Submit (Sniper Ping)

Each form submit fires a **10-second** high-accuracy Sniper Ping.

| Sniper result | Result |
| :--- | :--- |
| Accuracy ≤ 20m and distance ≤ 50m | **Clean submit.** Status `ON_SITE`. |
| Accuracy ≤ 20m and distance > 50m | **Hard block.** *"You must be at the clinic/chemist to submit. Please return to the doorstep."* |
| Accuracy worse than 20m, watermark still valid | **Submit.** Status `SUBMITTED_VIA_WATERMARK`. |
| No fix within 10 seconds, watermark still valid | **Submit.** Status `SUBMITTED_VIA_WATERMARK`. |
| Weak or missing fix, and the watermark is missing or expired | **Hard block.** *"Watermark expired because you left the area. Please return to the clinic doorstep to submit."* |

A passed submit cancels the active yellow and red timers for that entity.

**Backend GPS validation.** The same rules apply to a met visit and to a Did Not Meet submit, including when optional Section B (Shelf Stock Check) is filled in on either:

* `ON_SITE` requires a Sniper Ping with accuracy `<= 20m` and distance `<= 50m`.
* `SUBMITTED_VIA_WATERMARK`, or a watermarked `DID_NOT_MEET`, requires a watermark with accuracy `<= 20m`. It allows a missing Sniper Ping or one with accuracy worse than `20m`.
* A sharp Sniper Ping (accuracy `<= 20m`) that is more than `50m` from the pin always hard-blocks, even when a valid watermark exists.

---

## 11. Alerts and Divert Reasons

Three divert reasons stay separate.

| Code | When | Alert |
| :--- | :--- | :--- |
| `LEFT_WITHOUT_SUBMIT` | The entity is unresolved, the MR is more than **250m** from **that entity's pin**, and stays there for **60 seconds**. | Red Alert |
| `EOD_AUTO_DIVERT` | The MR taps **End Route** and the stop is unfinished. | None. End-of-day report: "Unfinished visit because the workday ended." |
| `MR_DIVERTED` | The MR formally skips the current stop and must enter a reason. Already submitted and Did Not Meet entities stay as they are. Every still-unresolved entity on the stop closes with this code. | None. The ASM sees the reason. |

`MR_DIVERTED` is available before arrival and after arrival. It is how a cancelled clinic is cleared so the next stop can arm.

### Red Alert

The watch is per pin. On a linked stop, submitting the doctor and driving away diverts the chemist only, once the MR has been more than 250m from the chemist pin for 60 seconds. The ASM sees the doctor as visited and the chemist as left without submit. When every entity on the stop is finished, the next stop arms.

### Yellow Alert

The yellow clock starts at `ARRIVED`, not when the modal opens.

If the MR stays between 50m and 250m from the pin for **30 minutes** without finishing the entity, a Yellow Alert fires. The visit stays open. The MR is not diverted.

The Yellow Alert (`YELLOW_ALERT`) syncs to the server through the unified `POST /api/sync/batch` endpoint like every other offline event.

### What cancels the yellow and red clocks

| Situation | Result |
| :--- | :--- |
| MR returns within 50m before the clock ends | That alert clock resets. |
| Entity is submitted or marked Did Not Meet | That entity's alert clocks cancel. |
| MR moves from the gray zone into the zone beyond 250m | The yellow clock cancels. The 60-second red clock starts. |
| MR taps End Route | All clocks cancel. Unfinished stops become `EOD_AUTO_DIVERT`. |
| MR formally diverts the stop | Unresolved entities become `MR_DIVERTED`. Alert clocks for those entities cancel. |

Red and yellow alerts roll up the manager tree as read-only. RBM, Senior Manager, and CEO can see them. Pin edits stay with the direct ASM.

---

## 12. Offline

* Every visit, alert, pin, location ping, and joint-visit answer saves to on-device SQLite immediately.
* The outbox syncs in the background when the network returns, including hours later.
* A joint-visit snapshot is accepted when its own timestamp falls inside that card's 30-minute window.
* If the phone shuts down, the data remains on disk and syncs on the next launch.

---

## 13. Location Permission

There is no manual "mark arrived" action and no location bypass.

If location permission is denied, the app shows: *"Location access is strictly required for field duty. Please enable it in Settings to continue."*

The MR cannot start a route until location access is on. This is a B2B field-attendance utility.

---

## 14. Live Map and the Manager Tree

Each user has one `manager_id`. A manager sees the MRs in their own subtree. The CEO sees every MR.

| Role | Sidebar | Map |
| :--- | :--- | :--- |
| ASM | That ASM's MRs, with a status tag and last-seen time | Those MRs |
| RBM | ASMs under that RBM. Each ASM row shows Completed, Did Not Meet, Diverted, and Remaining. Expanding an ASM lists that ASM's MRs. | Starts empty (or with zone outlines). Clicking an ASM loads that ASM's MRs onto the map. |
| Senior Manager | RBMs in that senior manager's subtree, then the same drill-down | Starts empty (or with zone outlines); loads MRs once an ASM is selected in the tree. |
| CEO | Senior Managers, then RBMs, then ASMs, then MRs | Starts empty (or with zone outlines); loads MRs once an ASM is selected in the tree. |

### Status tags

Every dot shows **last seen X min ago**. The tag is chosen in this order:

| Order | Tag | Rule |
| :--- | :--- | :--- |
| 1 | **Route Ended** | End Route was tapped. The dot is gray and stays on the map at the last point. |
| 2 | **At Stop** | The MR has a stop in `ARRIVED`. |
| 3 | **Moving** | A fresh update shows movement of at least 20m. |
| 4 | **Idle** | The heartbeat is fresh, movement is under 20m, and no stop is `ARRIVED`. |
| 5 | **Stale** | The route is still open and no ping or heartbeat has arrived for 15 minutes (Android) or 20 minutes (iPhone). |

---

## 15. What the MR Sees

| Moment | MR app |
| :--- | :--- |
| Morning | "Tap **Start Route** to begin your day." |
| Joint Visit Day | Banner: "Joint Visit Day — ASM Ramesh is scheduled with you today." |
| Driving | Tracking active. Android shows the notification. iPhone shows the blue bar. |
| Arriving | "Arrived at Stop 4." **Visit Complete** enables. |
| At the stop | The hub lists each person as locked until that pin's dwell finishes. |
| At the door | "Standing at doorstep… 58… 57… 56…" |
| Dwell complete | "Form Unlocked." |
| Submit on site | "Visit Submitted." |
| Submit away from the pin with a good GPS fix | "You must be at the clinic/chemist to submit. Please return to the doorstep." |
| Submit after the watermark expired and GPS is weak | "Watermark expired because you left the area. Please return to the clinic doorstep to submit." |
| Did Not Meet | Reason required. Submit stores the same GPS proof. |
| Formal skip | A reason is required. The stop closes as `MR_DIVERTED` and the next stop arms. |
| Leave without resolving | "Visit auto-diverted due to leaving location." The next stop arms once every entity on this stop is finished. |
| Evening | "Tap **End Route** to stop tracking." |

---

## 16. What the ASM Sees

| Field | Example |
| :--- | :--- |
| Live map | Rahul, tagged **At Stop**, last seen 2 min ago. |
| Route trail | Rahul drove Andheri → Juhu. |
| Arrival proof | Rahul arrived at Dr. Sharma at 10:23 AM (GPS 12m). |
| Submit proof | Rahul submitted at 11:15 AM (`ON_SITE` or `SUBMITTED_VIA_WATERMARK`). |
| Did Not Meet | Rahul did not meet Dr. Mehta. Reason: surgery. GPS proof attached. |
| Red Alert | Rahul left Ramesh Pharmacy without submitting (`LEFT_WITHOUT_SUBMIT`). |
| Yellow Alert | Rahul was 100m from Dr. Sharma for 30 minutes. Visit still open. |
| Formal divert | Rahul skipped Dr. Iyer. Reason recorded (`MR_DIVERTED`). |
| End of day | Unfinished visits labeled "Unfinished visit because the workday ended" (`EOD_AUTO_DIVERT`). |
| Daily summary | 12 planned, 9 submitted, 1 Did Not Meet, 1 formal divert, 1 left without submit. |
| Coaching notes | In one MR's EOD report: "Dr. Sharma, Visit 4: MR spent under one minute with the doctor today, though the doctor usually gives five minutes or more." No penalty; the MR and the CEO never see it (Section 19). |
| EOD detail | One MR's single day: route header, bag (samples by product, POB rupees), each visit in plain English ("Rahul spent 1–3 min with Dr. Sharma (engaged, committed to a trial)…"), the MR's private note, and a profiling recap of the visit's V1–V9 answers (Section 19). |
| Visit recaps | On a doctor or chemist profile: the last 8 visits by any MR, so a new MR inherits the history after an Area handover (Section 19). |
| Pending Approvals | New doctors and chemists waiting for Approve or Reject. |
| Unanswered badge | A visit where the MR picked "Did not get answer" on 3 or 4 of the 5 questions shows a **3/5 Unanswered** or **4/5 Unanswered** warning badge. |
| Shelf Stock Checked Today | A marker on any chemist or Dispensing Doctor where the MR completed the optional Shelf Stock Check (Section B) that day, on a met or Did Not Meet visit. |
| Stock History | A **Stock History** tab on each Chemist and Dispensing Doctor profile, listing past shelf stock checks in chronological order. |
| Joint Visit Day | Wednesday is marked for Rahul. His app shows the banner. No visit is stamped yet. |
| Bell | "Rahul finished Dr. Sharma and Dr. Iyer. Joint visit?" 18 minutes left. |
| Joint stamp | Yes. GPS 12m, 40m from the Main Gate pin. The coaching note is locked. |

RBM, Senior Manager, and CEO see the same visit facts and the same alerts for the MRs in their subtree. They do not edit pins. Joint-visit stamps, the ASM's GPS proof, and coaching notes are visible to the ASM, the RBM, and the Senior Manager. The CEO sees the MR's visit result and the EOD detail (including the profiling recap), never coaching notes.

---

## 17. A Complete Visit

1. The MR starts the route. Stop 4 is the active stop. Its doctor pin and chemist pin arm. Every other clinic stays a gray marker.
2. The MR crosses either circle. The stop is `ARRIVED`. **Visit Complete** enables.
3. The MR opens the hub, walks within 50m of the doctor pin, and waits 60 seconds. The doctor watermark saves. The doctor form unlocks. A Main Gate unlocks every doctor on that shared pin, and the chemist stays locked.
4. The MR submits. The Sniper Ping returns `ON_SITE`, or the watermark covers a dead indoor fix.
5. The MR walks to the chemist pin, completes that pin's own 60-second dwell, and submits the chemist.
6. Both entities are finished. Stop 4 disarms. Stop 5 arms.

---

## 18. Joint Visit

A Joint Visit Day is the plan. The proof is a separate stamp on each finished call.

### The day flag

The direct ASM opens the route planner, selects one MR and one date, and marks **Joint Visit Day**.

That MR sees this banner for the whole day: *"Joint Visit Day — ASM [Name] is scheduled with you today."*

Checking the box stamps nothing. The ASM is not tracked in the background and does not appear on the live map. The ASM app asks for location only when the ASM taps **Yes** on a bell card.

### When a bell card is created

Cards are created only on a Joint Visit Day, and only for the direct ASM. A divert or an end-of-day close does not create a card on its own.

| Stop | Card |
| :--- | :--- |
| Front Door, or a Main Gate with one doctor on today's route | One card when that doctor is submitted (`ON_SITE`, `SUBMITTED_VIA_WATERMARK`, or `DID_NOT_MEET`). The 30 minutes start at that submit time. |
| Main Gate with more than one doctor on the shared pin | One card when every doctor on that pin for this stop is finished, and at least one was submitted or marked Did Not Meet. |
| Linked chemist | A separate card. Its clock starts at the chemist's own submit time. Its check uses the chemist pin. |

A partial outbox sync does not create the hospital card. The server waits until every doctor on that shared pin for the stop has a finished record. If every one of those doctors was diverted, no card is created.

The hospital clock starts at the latest finish time among those doctors. When the last doctor is diverted, that divert time is the start. Diverted doctors are not stamped.

The server keeps those finish timestamps. It does not start a fresh 30 minutes when the upload arrives. If time remains, the bell shows the remainder. If the 30 minutes have already passed when the completing sync arrives, the result is `EXPIRED` and no card is shown.

An offline hospital visit and an offline chemist visit sync as two cards. Each card has its own clock and its own pin.

**Ad-hoc stops on a Joint Visit Day (Step 5 rule).** An ad-hoc stop is `UNAPPROVED_DEVIATION` until the ASM decides it, and it often syncs late from an offline phone.

* While a visit is still `UNAPPROVED_DEVIATION`, it does **not** fire its own 30-minute bell card.
* When the ASM approves it before the **9:30 PM IST (`16:00 UTC`)** `dravya-invalidate-unapproved-adhoc` cutoff, the same approval action asks whether the ASM was present. Yes takes the same 3-second GPS check (≤ 20m accuracy, ≤ 250m from the pin) and the coaching note; No keeps it a solo call. There is no separate 30-minute window for it.
* Not decided by 9:30 PM IST: the visit is `INVALIDATED` and never joint.
* Live today (before Step 5): the bell card is still raised for an ad-hoc pin like any other, and the approval endpoint takes only `APPROVED` / `REJECTED`.

### The bell

The card stays in the ASM's bell and shows the time left.

| ASM action | Result for that card |
| :--- | :--- |
| **No** | Locks immediately as `NO`. Every submitted and Did Not Meet visit on the card stays a solo call. |
| No accepted answer within 30 minutes | `EXPIRED`. The report shows this separately from `NO`. |
| **Yes**, with the GPS check and the note accepted | `JOINT_VISIT` on every submitted and Did Not Meet visit on the card. Diverted visits stay diverted. |

The MR's result stays `ON_SITE`, `SUBMITTED_VIA_WATERMARK`, or `DID_NOT_MEET`. The joint result is stored beside it.

### Yes

Tapping **Yes** opens the coaching-note box and takes one 3-second high-accuracy fix. A note can be a single comma. The typed text stays on the open card and is not saved yet.

The server saves the stamp only when all of these are true:

* The snapshot time falls inside that card's 30 minutes.
* Accuracy is ≤ 20m, and the distance to that card's pin is ≤ 250m.
* The coaching note was submitted with the snapshot.

The hospital card is checked against the Main Gate pin once. The chemist card is checked against the chemist pin.

| Snapshot | What the ASM sees |
| :--- | :--- |
| Accuracy ≤ 20m, distance ≤ 250m, and the note is submitted | The stamp and the note lock. |
| Accuracy worse than 20m, or no fix | *"Please step outside and retry."* The card stays open. |
| Accuracy ≤ 20m and distance > 250m | *"Cannot log joint visit. Your GPS shows you are not on-site with the MR."* The card stays open. |

A failed check can be retried until that card's 30 minutes end. **No** cannot be retried. A saved note cannot be edited.

### Who can see the joint result

The ASM can read the joint visits and notes they submitted.

The RBM and the Senior Manager see the report read-only, and only inside their own subtree: the joint result, including `NO` and `EXPIRED`, the MR's visit proof, the ASM's GPS proof, and the coaching note.

The CEO sees the MR's normal visit result. The CEO does not see the joint result, the ASM's GPS proof, or the coaching note. The MR does not see them. External systems do not receive them.

### Questionnaire data

MR-submitted questionnaires, clinical feedback, and doctor discussions are the only source for follow-up questions and pitching recommendations. ASM coaching notes are excluded from that data.

---

## 19. Answer Quality & Reliability Rules (AQ-1, AQ-3, CX, CV-2, R)

These gates run on the server when a met doctor form or chemist audit syncs. A gate never rejects or deletes a visit, never changes the visit status, the KPI counts, or `total_visit_count`, and is never shown to the MR. It only lowers the quality multiplier **Q** of the form and its answers and records a reason. Unlike the settings table at the top, these thresholds are code constants (`apps/api/src/routes/execution-gates.ts`); changing them needs a deploy.

### AQ-3 Speed Entry (`AQ_3_SPEED_ENTRY`)

The form clock starts when the MR first opens the visit sheet and stops when the MR taps Submit, before the Sniper Ping. Closing and reopening the sheet keeps the original start time.

| Form | Timed part | Speed tap when |
| :--- | :--- | :--- |
| Doctor, Visits 1–9 | Core Visit Log + the 5 stage questions + private note | under **20 seconds** |
| Doctor, Visit 10+ | (no profiling questions) | never checked |
| Chemist audit | the whole Core Audit (+ Launch Survey when shown) | under **10 seconds** |

* About 19 taps are required on a doctor form and about 7 on an independent chemist audit, so the floors leave roughly one second per tap with no time to read. A fast honest MR filling the form from memory stays above them.
* Consequence: Q = **0.3** on the form and every answer. Not quarantined, the stage still advances, and the answers still count at 30% weight. Counts once toward the R speed-tap penalty.
* A doctor form submitted before it was opened (clock moved backwards) is stored as 0 seconds and flagged `CLOCK_NEGATIVE_DURATION` instead of AQ-3. A form stamped more than 5 minutes in the future is flagged `CLOCK_SKEW_FUTURE`. Both cap Q at 0.3. A long offline delay or a multi-hour draft is never flagged.

### AQ-1 Cloned Answers (`AQ_1_CLONED_ANSWERS`)

Compared: the same MR's met doctor forms at the same visit stage (1–9) whose form submit time falls on the same IST calendar day.

* **Two forms are clones** when every question of the stage (5 today) has a real answer on both forms and the same option. A "Not observed" answer is never a match. If both forms carry free text (the "Other" or optional note beside an answer) and that text differs, they are not clones. The text is compared ignoring case, padding and repeated spaces.
* **A clone group** is three or more forms that are all clones of each other. Only a group triggers AQ-1. Two doctors who honestly got the same five answers stay clean.
* A form already quarantined for another reason (mock GPS, ASM dispute) never counts toward a group, and a mock-GPS visit is not checked at all.
* Consequence for every form in the group, including the earlier ones: `is_quarantined = true`, Q = **0** on the form and every answer, reason `AQ_1_CLONED_ANSWERS`. Quarantined answers are ignored by the doctor profile, tier, Dravya relationship stage, and the contradiction history. The visit, its KPI credit and `total_visit_count` are not touched. Each form in the group counts toward the R clone penalty.
* Visit stage: the 9-visit stage (`completed_visit_stage`) is advanced only by the migration `0018` trigger when a form is inserted, and only for a non-quarantined form. The earlier forms of a group were clean when they arrived, so their doctors keep the stage they reached. The form that completes the group arrives quarantined, so its doctor is asked the same stage again on the next visit.

### CX Answer Contradictions

One shared rule set (`packages/shared/src/contradictions.ts`) runs **on the server only**, when a met doctor form syncs. The MR phone never evaluates it and never shows a contradiction reminder: there is no yellow warning on the visit form. A rule fires only when the form being filled in answers one of its questions, so an old conflict is never repeated on later visits. Every code has a severity:

* **`SOFT_NUDGE`**: an unusual but possible combination. Zero penalty. The server records the code silently on the matching current answers' `conflict_codes`, and nothing else changes: Q stays **1.0**, `is_quarantined` stays `false`, there is no `quarantine_reasons` entry, nothing counts toward R, and the KPIs are untouched. The MR still gets a plain `ACCEPTED`. The code is shown only to managers, as an EOD coaching note (see below).
* **`CROSS_VISIT_CONFLICT`**: two answers that cannot both be true. The server lowers Q, as described below.

| Code | Questions | Fires when | Severity |
| :--- | :--- | :--- | :--- |
| `CX_1` | `V2_Q1`, `V4_Q3` | more than 100 patients a day, yet five minutes or more for the MR | `SOFT_NUDGE` |
| `CX_2` | `V1_Q5`, `V5_Q5` | completely dismissive at Visit 1, very interested at Visit 5, no POB or samples on record | `SOFT_NUDGE` |
| `CX_3` | `V3_Q5`, `V6_Q1` | writes Dravya regularly, yet no samples given and no POB on record | `SOFT_NUDGE` |
| `CX_4` | `V2_Q5`, `V3_Q3` | very loyal to current companies, yet switches brands easily | `CROSS_VISIT_CONFLICT` |
| `CX_5` | `V5_Q1`, `V3_Q2` | patients not price-sensitive, yet mostly generics or salt names | `SOFT_NUDGE` |
| `CX_6` | `V8_Q4`, `V8_Q5` | clearly warming up, yet the conversation is tense | `SOFT_NUDGE` |
| `CX_7` | `V7_Q4`, `V9_Q3` | already prescribing at Visit 7, marked "prospect, not prescribing" at Visit 9 | `CROSS_VISIT_CONFLICT` |
| `CX_8` | `V8_Q1` | WhatsApp chosen, but no WhatsApp number on file or captured | `SOFT_NUDGE` |
| `CX_CORE_TIME` | `V4_Q3` + Core Block | **on the Visit 4 form itself**: `V4_Q3 = FIVE_PLUS_MIN` and time spent `UNDER_1_MIN`. A Visit 5, 6 or 10+ Core Block is never compared with an old Visit 4 answer. | `SOFT_NUDGE` |

**Earlier answers.** For each question, the server takes the doctor's latest earlier answer that is not quarantined and not "Not observed", from a visit that happened **strictly before** the current visit's `occurred_at`. Answers are ordered by real visit time: the visit's `occurred_at`, else the form submit time, never the server insert time. Row-level security hides another MR's visit logs, so their answers fall back to the server insert time. That answer is compared with the current form only when both are true:

* it was given by the **same MR**. A different MR's answer (territory split, handover, reliever) is a different reading, not a contradiction. If another MR answered last, the MR's own older answer is not used instead.
* it is from the last **90 days** before the current visit.

An offline visit done earlier that syncs after a later visit is never compared with that later visit. The same rule applies to both severities, so a handover or a reliever never creates a coaching note either.

**`CX_4` / `CX_7` consequence.** Q × **0.5** on the current form's answers to the rule's questions, and the code is added to their `conflict_codes`. The form itself keeps its Q, is not quarantined, gets no `quarantine_reasons` entry, and its stage still advances. Each form carrying `CX_4` or `CX_7` counts once toward the R contradiction penalty (weight **0.25**). R counts only these two codes, so a `SOFT_NUDGE` code on `conflict_codes` never costs R.

**`SOFT_NUDGE` coaching notes (manager EOD report).** `GET /api/reports/mr-summary?mrId=<MR>&from=<day>&to=<day>` returns `coaching_notes` when the caller is an ASM, RBM or Senior Manager whose subtree holds that MR, for one route day (`from` = `to`). The CEO never receives them. Messages are neutral 3rd-person manager wording ("MR chose WhatsApp, but there is no WhatsApp number on file for this doctor."), with POB abbreviated. It lists one note per visit and soft code, oldest first:

| Field | Meaning |
| :--- | :--- |
| `visit_id`, `visit_log_id` | The visit (`visits.id`) and its doctor form (`doctor_visit_logs.id`). |
| `doctor_id`, `doctor_name` | The doctor. The name is null only if the doctor is no longer visible to the caller. |
| `mr_id`, `visit_stage` | The MR and the visit stage (1–9). |
| `code`, `message` | One of the 7 `SOFT_NUDGE` codes and its plain-English rule message from `contradictions.ts`. |
| `occurred_at` | The visit's real time. |

`coaching_notes` holds only the 7 `SOFT_NUDGE` codes. `CX_4`, `CX_7`, AQ-1, AQ-3 and CV-2 never appear in it. The key is omitted entirely when an MR or the CEO calls the endpoint (even with the MR's own `mrId`), when a manager asks for the whole subtree (no `mrId`), and when the range spans more than one day.

**Single-day EOD detail (`eod_detail`).** The same endpoint adds `eod_detail` when the report is one MR's one route day: an MR's own day (`from` = `to`, with or without their own `mrId`), or any manager's `?mrId=` for one day. It is omitted on multi-day and whole-subtree reports; every existing field is unchanged.

| Field | Meaning |
| :--- | :--- |
| `day_header` | `date`, `area_names`, `route_plan_id` (null without a published route), `route_status` (`NOT_STARTED`, `IN_PROGRESS`, `COMPLETED`, `AUTO_CLOSED` when the 11:30 PM IST job ended it, `NO_ROUTE`), `started_at`, `ended_at`, `eod_note`. |
| `day_kpis` | `doctors_met`, `doctors_did_not_meet`, `chemists_audited`, `chemists_did_not_meet`. |
| `bag_rollup` | `samples`: `{ product_id, product_name, total_units }` summed over the day's met doctor forms, by product name. `pob`: `{ doctor_total_inr, chemist_total_inr }`. The form records POB as a rupee amount (Dispensing Doctors / chemists), never per-product units. |
| `doctor_visits` | Oldest first: `visit_id`, `visit_log_id`, `doctor_id`, `doctor_name`, `micro_area_name`, `outcome` (`MET` / `DID_NOT_MEET`), `visit_status`, `occurred_at`, `core_summary`, `private_note`, and for managers only `profiling_summary`. |
| `chemist_audits` | Oldest first: `visit_id`, `audit_id`, `chemist_id`, `chemist_name`, `micro_area_name`, `outcome`, `visit_status`, `occurred_at`, `audit_summary`. |

`core_summary` and `audit_summary` come from `packages/shared/src/visit-summaries.ts`: 2nd person for the MR ("Dr. Sharma spent 1–3 min with you, engaged well…"), 3rd person for a manager ("Rahul spent 1–3 min with Dr. Sharma (engaged, committed to a trial)…"). `profiling_summary` is the visit's answered V1–V9 questions as question / answer text; it is empty for Did Not Meet and Visit 10+. **An MR never receives `profiling_summary`**: their request never reads `doctor_visit_answers`. ASM, RBM, Senior Manager and CEO receive it.

**Territory handover recaps (migration `0024`).** `GET /api/doctors/:id/visit-recaps` and `GET /api/chemists/:id/visit-recaps` (`?limit=1..8`, default 8, every role) return the latest visits to that doctor or chemist by **any** MR, newest first:

* Doctor: `{ doctor_id, doctor_name, micro_area_name, total_returned, recaps: [{ visit_id, occurred_at, outcome, core_summary, private_note }] }`. The MR's private note stays with the doctor, so the next MR inherits it.
* Chemist: `{ chemist_id, chemist_name, micro_area_name, total_returned, recaps: [{ visit_id, occurred_at, outcome, audit_summary }] }`.

Your own visits read in 2nd person; another MR's read as "Another MR …" for an MR and under the visiting MR's name for a manager. The read scope is exactly `GET /api/doctors/:id` / `GET /api/chemists/:id`: anything outside it is a `404`, so a benched MR or an MR in another Area sees nothing. The raw RLS on `visits`, `doctor_visit_logs`, `doctor_visit_answers` and `chemist_visit_audits` is unchanged; the history is read only through two read-only `SECURITY DEFINER` functions, `app.get_doctor_visit_recaps(doctor_id, limit)` and `app.get_chemist_visit_recaps(chemist_id, limit)`. They re-check the caller's territory themselves, clamp the limit to 1..8, return only Core Block / Did Not Meet / shelf stock / prescription-check / POB columns (never V1–V9 answers, conflict codes, quarantine reasons, Q, GPS or deviation internals), and skip rejected or invalidated ad-hoc visits, mock-GPS forms and quarantined met forms. Since migration `0026` the chemist `audit_summary` includes the audit's POB, like the EOD report.

### CV-2 Chemist Contradiction (`CV_2_CHEMIST_CONTRADICTION`)

A chemist audit can cancel a doctor's "writes Dravya regularly" claim. The check runs only when all of these hold:

* the audit is **trusted**: met, no mock GPS, and audit Q ≥ **1** (the same bar as the corroboration bonus). A speed-tapped (Q = 0.3) or clock-tampered (Q = 0.3) audit never triggers CV-2.
* every Dravya shelf row recorded is `NEVER_STOCKED` or `OUT_OF_STOCK`.
* the prescription check (RCPA) says `NOT_SEEN` for the linked doctor.

It then targets that doctor's `V3_Q5 = YES_REGULARLY` answers that:

* were submitted by the **same MR** who did the audit. One chemist check by MR B never touches MR A's claim.
* are not already quarantined, so no answer is stamped or counted twice.
* came from a visit whose real time (`occurred_at`, else form submit time) falls between `audit occurred_at − 30 days` and `audit occurred_at`. A claim made after the audit is never caught.

Consequence for each matching answer: `is_quarantined = true`, Q = **0**, and `CV_2_CHEMIST_CONTRADICTION` is added to `conflict_codes`. The doctor's visit log and stage are not touched. Each answer counts toward the R CV-2 penalty (weight **0.45**).

### MR Reliability R

R is recomputed after every sync from the MR's last **60 days**: `R = clamp(0.70 − penalties + bonuses, 0.20, 1.00)`. Each answer then counts with weight `w = S × R × Q × D` (source tag, MR reliability, quality multiplier, recency decay).

| Signal | Rule |
| :--- | :--- |
| Rate penalties | `weight × count ÷ (visits + 5)`, where visits = met doctor forms + met chemist audits (mock-GPS visits excluded). Weights: AQ-1 clone 0.50, AQ-3 speed tap 0.40, CX contradiction (`CX_4` / `CX_7` only) 0.25, CV-2 chemist contradiction 0.45, clock tamper 0.40. |
| Per-event penalties | ASM-disputed joint visit 0.10 each (cap 0.30); mock GPS 0.20 each (cap 0.60). |
| Bonuses | Chemist-corroborated claim 0.03 each (cap 0.15); verified POB 0.02 each (cap 0.06); ASM-verified joint visit 0.05 each (cap 0.15). |

Example: one AQ-1 group of 3 forms out of 20 visits costs `0.50 × 3 ÷ 25 = 0.06`, so R drops from 0.70 to 0.64.

### One-way flags

Migration `0018` makes the quality flags one-way for the request path: Q can only fall, a quarantine is never lifted and reasons can only be added (`QUALITY_FLAGS_ONE_WAY`). The lock covers every gate in this section: AQ-1, AQ-3, the CX contradictions and CV-2. No user role can undo any of them today. A manager override (optional, Step 5) would need a new migration and an audited admin path. `completed_visit_stage` likewise moves only through the `0018` insert trigger, plus the `0020` recompute when an ASM disputes a joint visit.
