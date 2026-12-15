import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { addCalendarMonths, buildCalendar, showsTodayJump, stepCalendar, visibleDateRange, WEEKDAY_HEADERS } from "../src/features/planner/calendar";
import { CATEGORY_OPTIONS } from "../src/features/planner/categories";
import { searchLinkCandidates } from "../src/features/planner/link-candidates";
import { linkDirectoryOrNull, loadLocalLinkDirectory } from "../src/features/planner/local-directory";
import { formatClockLabel, formatReminderDatePill, QUICK_TIMES } from "../src/features/planner/reminder-format";
import { NO_REMINDERS_MESSAGE, plannerDayAccess } from "../src/features/planner/screen-model";
import { runMigrations } from "../src/storage/database";
import { insertPlannerEvent, listPlannerEventDates, listPlannerEventsByDate, normalizePlannerEventDraft, PAST_DATE_MESSAGE } from "../src/storage/planner-events";
import { createTempSqliteDriver } from "./support/fakes";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

const USER = "00000000-0000-4000-8000-000000000710";
const NOW = "2026-12-15T04:00:00.000Z";

describe("planner calendar and personal reminders", () => {
  it("builds a Monday week and a month grid around 15 Dec 2026", () => {
    const week = buildCalendar({
      mode: "week",
      selectedDate: "2026-12-15",
      today: "2026-12-15",
      reminderDates: ["2026-12-16"],
    });
    assert.equal(week.label, "December 2026");
    assert.deepEqual(week.weekdayHeaders, [...WEEKDAY_HEADERS]);
    assert.deepEqual(
      week.cells.map((cell) => cell.date),
      ["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18", "2026-12-19", "2026-12-20"],
    );
    assert.equal(week.cells[0]?.weekdayShort, "Mon");
    assert.equal(week.cells[0]?.isPast, true);
    assert.equal(week.cells[1]?.selected, true);
    assert.equal(week.cells[1]?.isToday, true);
    assert.equal(week.cells[1]?.isPast, false);
    assert.equal(week.cells[2]?.hasReminder, true);
    assert.equal(week.cells[1]?.hasReminder, false);
    assert.equal(showsTodayJump(week), false);
    assert.equal("hasRoute" in (week.cells[1] ?? {}), false);

    const away = buildCalendar({ mode: "week", selectedDate: "2026-12-22", today: "2026-12-15", reminderDates: [] });
    assert.equal(showsTodayJump(away), true);

    const month = buildCalendar({
      mode: "month",
      selectedDate: "2026-12-15",
      today: "2026-12-15",
      reminderDates: [],
    });
    assert.equal(month.cells[0]?.date, "2026-11-30");
    assert.equal(month.cells[0]?.inMonth, false);
    assert.equal(month.cells[0]?.isPast, true);
    assert.equal(month.cells.at(-1)?.date, "2027-01-03");
    assert.equal(month.cells.find((cell) => cell.date === "2026-12-15")?.selected, true);
    assert.ok(month.cells.length <= 42);
    assert.equal(showsTodayJump(month), false);
    assert.equal(visibleDateRange("month", "2026-12-15").from, "2026-11-30");

    const nextMonth = buildCalendar({ mode: "month", selectedDate: "2027-01-15", today: "2026-12-15", reminderDates: [] });
    assert.equal(showsTodayJump(nextMonth), true);

    assert.equal(stepCalendar("week", "2026-12-15", 1), "2026-12-22");
    assert.equal(stepCalendar("week", "2026-12-15", -1), "2026-12-08");
    assert.equal(stepCalendar("month", "2026-12-15", 1), "2027-01-15");
    assert.equal(addCalendarMonths("2026-01-31", 1), "2026-02-28");
    assert.equal(addCalendarMonths("2024-01-31", 1), "2024-02-29");
  });

  it("locks past dates and leaves today and future dates editable", () => {
    const past = plannerDayAccess("2026-12-14", "2026-12-15");
    assert.equal(past.canWrite, false);
    assert.equal(past.lockLabel, PAST_DATE_MESSAGE);
    assert.equal(past.lockLabel, "Past date · view only");
    const today = plannerDayAccess("2026-12-15", "2026-12-15");
    assert.equal(today.canWrite, true);
    assert.equal(today.lockLabel, null);
    assert.equal(plannerDayAccess("2026-12-16", "2026-12-15").canWrite, true);
    assert.equal(NO_REMINDERS_MESSAGE, "No reminders for this date");
  });

  it("formats quick times and the selected-date pill", () => {
    assert.equal(formatReminderDatePill("2026-12-15"), "Tue, 15 Dec 2026");
    assert.equal(formatClockLabel(null), "Anytime");
    for (const quick of QUICK_TIMES) {
      assert.equal(formatClockLabel(quick.value), quick.label);
      const parsed = normalizePlannerEventDraft({ eventDate: "2026-12-16", title: "Call", eventTime: quick.value, category: "ASM_MEETING" });
      assert.equal(parsed.ok, true);
      if (parsed.ok) {
        assert.equal(parsed.value.eventTime, quick.value);
        assert.equal(parsed.value.category, "ASM_MEETING");
      }
    }
    assert.deepEqual(
      CATEGORY_OPTIONS.map((option) => option.label),
      ["ASM Meeting", "Doctor Follow-up", "Chemist Visit", "Sample Drop", "General Task"],
    );
  });

  it("adds a personal event and marks that date with a reminder dot only", async () => {
    const temp = createTempSqliteDriver();
    cleanups.push(temp.cleanup);
    const db = await temp.driver.open("day.db");
    await runMigrations(db);
    await insertPlannerEvent(db, "evt-1", { eventDate: "2026-12-15", title: "Collect invoice", eventTime: "10:15", category: "GENERAL" }, new Date("2026-12-15T04:00:00.000Z"));
    const events = await listPlannerEventsByDate(db, "2026-12-15");
    assert.equal(events[0]?.title, "Collect invoice");
    assert.equal(events[0]?.category, "GENERAL");
    const calendar = buildCalendar({
      mode: "week",
      selectedDate: "2026-12-15",
      today: "2026-12-15",
      reminderDates: await listPlannerEventDates(db, "2026-12-14", "2026-12-20"),
    });
    const day = calendar.cells.find((cell) => cell.selected);
    assert.equal(day?.hasReminder, true);
    assert.equal(day?.isPast, false);
  });

  it("searches cached doctors and chemists and skips rejected or inactive rows", () => {
    const matches = searchLinkCandidates(
      {
        doctors: [
          { id: "d1", full_name: "Dr. Rao", clinic_name: "Lake Clinic", status: "ACTIVE" },
          { id: "d2", full_name: "Dr. Old", clinic_name: "Lake Clinic", status: "INACTIVE" },
        ],
        chemists: [
          { id: "c1", name: "Lake Medicals", owner_name: "Meera", status: "ACTIVE" },
          { id: "c2", name: "Closed Shop", owner_name: null, status: "REJECTED" },
        ],
      },
      "lake",
    );
    assert.deepEqual(
      matches.map((item) => item.id),
      ["d1", "c1"],
    );
    assert.equal(matches[1]?.name, "Meera");
    assert.equal(matches[1]?.detail, "Lake Medicals");
    assert.equal(matches[0]?.detail, "Lake Clinic");
  });

  it("reads doctors and chemists from the local directory, prefetch, planner, and tracker tables", async () => {
    const temp = createTempSqliteDriver();
    cleanups.push(temp.cleanup);
    const db = await temp.driver.open("links.db");
    await runMigrations(db);
    assert.equal(linkDirectoryOrNull(await loadLocalLinkDirectory(db, USER)), null);

    await db.runAsync(
      "INSERT INTO cached_directory_snapshots (user_id, entity_type, fetched_at, payload_json) VALUES (?, 'DOCTORS', ?, ?)",
      [
        USER,
        NOW,
        JSON.stringify([
          {
            id: "doc-dir",
            full_name: "Dr. Rao",
            clinic_name: "Lake Clinic",
            status: "ACTIVE",
            linked_chemists: [{ chemist: { id: "chem-link", name: "Gate Chemist" } }],
          },
          { id: "doc-plan", full_name: "Directory Wins", clinic_name: "Plan Clinic", status: "ACTIVE" },
        ]),
      ],
    );
    await db.runAsync(
      "INSERT INTO cached_directory_snapshots (user_id, entity_type, fetched_at, payload_json) VALUES (?, 'CHEMISTS', ?, ?)",
      [USER, NOW, JSON.stringify([{ id: "chem-closed", name: "Closed Shop", owner_name: null, status: "REJECTED" }])],
    );
    await db.runAsync(
      "INSERT INTO cached_morning_prefetch (user_id, ist_date, fetched_at, payload_json) VALUES (?, '2026-12-15', ?, ?)",
      [
        USER,
        NOW,
        JSON.stringify({
          route_plans: [
            {
              stops: [
                {
                  targets: [
                    { doctor_id: "doc-pre", chemist_id: null, name: "Dr. Prefetch", clinic_name: "Morning Clinic" },
                    { doctor_id: null, chemist_id: "chem-pre", name: "Meera", clinic_name: "Lake Medicals" },
                  ],
                },
              ],
            },
          ],
        }),
      ],
    );
    await db.runAsync("INSERT INTO cached_morning_prefetch (user_id, ist_date, fetched_at, payload_json) VALUES (?, '2026-12-14', ?, ?)", [
      USER,
      NOW,
      "{",
    ]);
    await db.runAsync(
      "INSERT INTO planner_cache (user_id, cache_key, fetched_at, payload_json) VALUES (?, 'week', ?, ?)",
      [
        USER,
        NOW,
        JSON.stringify({
          routes: [
            {
              doctors: [{ id: "doc-plan", name: "Dr. Plan", clinicName: "Other Clinic" }],
              chemists: [{ id: "chem-plan", name: "Ravi", shopName: "Ravi Medicals" }],
            },
          ],
        }),
      ],
    );
    await db.runAsync(
      "INSERT INTO tracker_state (user_id, route_plan_id, state_version, state_json, updated_at) VALUES (?, 'route-1', 1, ?, ?)",
      [
        USER,
        JSON.stringify({
          stops: [{ entities: [{ subjectId: "doc-track", targetType: "DOCTOR", name: "Dr. Track", facilityName: "Track Clinic" }] }],
        }),
        NOW,
      ],
    );

    const directory = await loadLocalLinkDirectory(db, USER);
    assert.ok(linkDirectoryOrNull(directory));
    assert.equal(await loadLocalLinkDirectory(db, "someone-else").then((rows) => rows.doctors.length + rows.chemists.length), 0);

    const rao = searchLinkCandidates(directory, "rao");
    assert.equal(rao[0]?.id, "doc-dir");
    assert.equal(rao[0]?.detail, "Lake Clinic");
    assert.equal(searchLinkCandidates(directory, "prefetch")[0]?.name, "Dr. Prefetch");
    assert.equal(searchLinkCandidates(directory, "prefetch")[0]?.detail, "Morning Clinic");
    const meera = searchLinkCandidates(directory, "meera");
    assert.equal(meera[0]?.id, "chem-pre");
    assert.equal(meera[0]?.name, "Meera");
    assert.equal(meera[0]?.detail, "Lake Medicals");
    assert.equal(searchLinkCandidates(directory, "gate")[0]?.name, "Gate Chemist");
    assert.equal(searchLinkCandidates(directory, "ravi")[0]?.detail, "Ravi Medicals");
    assert.equal(searchLinkCandidates(directory, "track")[0]?.name, "Dr. Track");
    assert.equal(searchLinkCandidates(directory, "directory")[0]?.name, "Directory Wins");
    assert.equal(searchLinkCandidates(directory, "dr. plan").length, 0);
    assert.equal(searchLinkCandidates(directory, "closed").length, 0);
    assert.equal(JSON.stringify(directory).includes("reliability_r"), false);
  });

  it("keeps assigned routes off the My Planner screen", () => {
    const src = fileURLToPath(new URL("../src/features/planner", import.meta.url));
    const screen = readFileSync(join(src, "planner-screen.tsx"), "utf8");
    const strip = readFileSync(join(src, "calendar-strip.tsx"), "utf8");
    const calendar = readFileSync(join(src, "calendar.ts"), "utf8");
    const sheet = readFileSync(join(src, "reminder-sheet.tsx"), "utf8");
    assert.doesNotMatch(screen, /RouteCard|View Doctors|No route assigned|Assigned Route/);
    assert.match(screen, /canWrite/);
    assert.match(screen, /lockLabel/);
    assert.match(screen, /PAST_DATE_MESSAGE/);
    assert.doesNotMatch(strip, /hasRoute|routeDot/);
    assert.match(strip, /Today/);
    assert.doesNotMatch(calendar, /hasRoute/);
    assert.match(sheet, /New Reminder/);
    assert.match(sheet, /Edit Reminder/);
    assert.match(sheet, /Save Reminder/);
    assert.match(sheet, /Update Reminder/);
    assert.match(sheet, /EMPTY_LINK_HINT/);
    assert.match(sheet, /QUICK_TIMES/);
    assert.match(sheet, /directory === null/);
    assert.match(sheet, /directoryReady/);
  });
});
