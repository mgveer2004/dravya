import "./support/quiet.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { routeWeekStart } from "@dravya/shared";
import express from "express";
import type { Sessions } from "../src/db/session.ts";
import type { DbClient } from "../src/db/types.ts";
import { createExportGate, csvCell, drained, streamCsvExport, type ExportSpec } from "../src/exports/csv-stream.ts";
import { HttpError } from "../src/http/errors.ts";
import { exportSpecs } from "../src/routes/exports.ts";
import {
  answersFor,
  closingItem,
  createFieldHarness,
  iso,
  PIN,
  sleep,
  sniperFix,
  visitItem,
  watermarkFix,
  type Harness,
  type Json,
} from "./support/field-harness.ts";

const DAY_MS = 86_400_000;
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

const COACHING_NOTE = "SECRET-COACHING-NOTE-7731";
const CALENDAR_SECRET = "PERSONAL-DENTIST-APPOINTMENT";
const CEO_CALENDAR_SECRET = "CEO-PRIVATE-GOLF-OUTING";

/* -------------------------------------------------------------------------- */
/* CSV helpers                                                                */
/* -------------------------------------------------------------------------- */

/** RFC 4180 parser (quoted cells, doubled quotes, CRLF); strips the UTF-8 BOM. */
function parseCsv(text: string): string[][] {
  const src = text.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else quoted = false;
      } else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else if (ch !== "\r") cell += ch;
  }
  if (cell !== "" || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

/* Cells are asserted by column name; typing every export column would only add noise. */
/* eslint-disable @typescript-eslint/no-explicit-any */
type Csv = { header: string[]; rows: Array<Record<string, any>>; text: string };
/* eslint-enable @typescript-eslint/no-explicit-any */
const tableOf = (text: string): Csv => {
  const [header = [], ...body] = parseCsv(text);
  return { header, text, rows: body.map((cells) => Object.fromEntries(header.map((name, index) => [name, cells[index] ?? ""]))) };
};

describe("Step 3E: bootstrap, notifications, calendar, KPI reports and CEO CSV exports (HTTP + PGlite)", () => {
  let h: Harness;
  const call: Harness["call"] = (...args) => h.call(...args);
  const ok = (...args: Parameters<Harness["ok"]>) => h.ok(...args);
  const fails = (...args: Parameters<Harness["fails"]>) => h.fails(...args);
  const owner = <T = Json>(text: string, params: unknown[] = []) => h.owner<T>(text, params);
  const num = async (text: string, params: unknown[] = []) => Number((await owner<{ n: string | number }>(text, params))[0]!.n);

  /** GET as `who`, returning the raw body (CSV) rather than parsed JSON. */
  const raw = async (h2: Harness, who: string | null, path: string) => {
    const res = await fetch(`http://127.0.0.1:${h2.port}${path}`, { headers: who ? { authorization: `Bearer ${h2.tokenOf(who)}` } : {} });
    const text = Buffer.from(await res.arrayBuffer()).toString("utf8"); // keeps the BOM that fetch().text() would strip
    return { status: res.status, headers: res.headers, text };
  };
  const accepted = (r: Json) => assert.equal(r.status, "ACCEPTED", JSON.stringify(r));
  let routeDate = "";
  let plannedMr1 = 0;
  let plannedAll = 0;
  const range = () => `from=${addDays(h.today, -1)}&to=${addDays(h.today, 1)}`;

  before(async () => {
    h = await createFieldHarness();
  });
  after(async () => {
    await h.close();
  });

  /* ------------------------------------------------------------------------ */
  /* 0. Field activity that every report / export below reads                  */
  /* ------------------------------------------------------------------------ */

  describe("field activity seed (through the real REST + sync endpoints)", () => {
    it("MR1 / MR3 work their routes, the ASM decides ad-hoc visits, and a Joint Visit coaching note is written", async () => {
      ok(await call("MR1", "POST", `/api/routes/${h.route.MR1_TODAY}/start`, {}));
      ok(await call("MR3", "POST", `/api/routes/${h.route.MR3_TODAY}/start`, {}));

      const adHoc = async (target: Json) =>
        (ok(await call("MR1", "POST", `/api/routes/${h.route.MR1_TODAY}/ad-hoc-stops`, { client_uuid: randomUUID(), targets: [target] }), 201).targets[0] as Json)
          .route_stop_target_id as string;
      const adok = await adHoc({ target_type: "DOCTOR", doctor_id: h.ent.Adok });
      const adrej = await adHoc({ target_type: "CHEMIST", chemist_id: h.ent.Adrej });
      const adlate = await adHoc({ target_type: "DOCTOR", doctor_id: h.ent.Adlate });

      // The 21:30 IST ad-hoc review window belongs to the route date: late in the evening, move the route to tomorrow.
      const [clock] = await owner<{ m: number }>("SELECT (extract(hour FROM now() AT TIME ZONE 'Asia/Kolkata') * 60 + extract(minute FROM now() AT TIME ZONE 'Asia/Kolkata'))::int AS m");
      if (clock!.m >= 21 * 60 + 15) {
        const tomorrow = addDays(h.today, 1);
        await owner("UPDATE public.route_plans SET plan_date = $2::date, week_start_date = $3::date WHERE id = $1", [h.route.MR1_TODAY, tomorrow, routeWeekStart(tomorrow)]);
      }
      routeDate = (await owner<{ d: string }>("SELECT plan_date::text AS d FROM public.route_plans WHERE id = $1", [h.route.MR1_TODAY]))[0]!.d;
      plannedMr1 = await num(
        `SELECT count(*) AS n FROM public.route_stop_targets AS t JOIN public.route_plan_stops AS s ON s.id = t.route_plan_stop_id
         WHERE s.route_plan_id = $1 AND s.origin = 'ASM_PLANNED'`,
        [h.route.MR1_TODAY],
      );

      plannedAll = await num(
        `SELECT count(*) AS n FROM public.route_stop_targets AS t JOIN public.route_plan_stops AS s ON s.id = t.route_plan_stop_id
         JOIN public.route_plans AS p ON p.id = s.route_plan_id WHERE s.origin = 'ASM_PLANNED' AND p.status = 'PUBLISHED'`,
      );

      const items = [
        visitItem(await h.targetOf("MR1_TODAY", "Qz0"), { answers: answersFor("D", 1, 0), general_note: "=1+1" }),
        visitItem(await h.targetOf("MR1_TODAY", "Qz3"), { answers: answersFor("D", 1, 3), general_note: "note 3" }),
        visitItem(await h.targetOf("MR1_TODAY", "Chon"), { answers: answersFor("C", 1, 0), stock_checks: [{ product_id: h.ids.P2, quantity: 3 }] }),
        visitItem(await h.targetOf("MR1_TODAY", "Gdnm45"), {
          status: "DID_NOT_MEET",
          met: false,
          did_not_meet_reason: "Doctor in surgery",
          sniper_fix: sniperFix(PIN, 30, 45),
          watermark_fix: watermarkFix(PIN),
        }),
        closingItem("MR_DIVERTED", await h.targetOf("MR1_TODAY", "Sdiv")),
        visitItem(adok, { answers: answersFor("D", 1, 0) }),
        visitItem(adrej, { answers: answersFor("C", 1, 0), stock_checks: [{ product_id: h.ids.P1, quantity: 4 }] }),
        visitItem(adlate, { answers: answersFor("D", 1, 0) }),
      ];
      (await h.sync("MR1", items)).forEach(accepted);

      const visitIdOf = async (item: Json) => (await owner<{ id: string }>("SELECT id FROM public.visits WHERE client_uuid = $1", [item.client_uuid]))[0]!.id;
      ok(await call("ASM1", "POST", `/api/visits/${await visitIdOf(items[5]!)}/ad-hoc-decision`, { decision: "APPROVED" }));
      ok(await call("ASM1", "POST", `/api/visits/${await visitIdOf(items[6]!)}/ad-hoc-decision`, { decision: "REJECTED" }));
      // The ASM converts a visited chemist NEW -> EXISTING (the server stamps converted_to_existing_at).
      ok(await call("ASM1", "PATCH", `/api/chemists/${h.ent.Chon}`, { customer_status: "EXISTING" }));

      // MR3's Joint Visit Day: Dj1 creates a card, ASM2 stamps it with a coaching note (hidden from every report / export).
      (await h.sync("MR3", [visitItem(await h.targetOf("MR3_TODAY", "Dj1"))])).forEach(accepted);
      const [card] = await owner<{ id: string }>("SELECT id FROM public.joint_visit_cards WHERE doctor_id = $1", [h.ent.Dj1]);
      ok(
        await call("ASM2", "POST", `/api/joint-visits/${card!.id}/respond`, {
          client_uuid: randomUUID(),
          answered_at: iso(0),
          answer: "YES",
          coaching_note: COACHING_NOTE,
          snapshot: { latitude: PIN.lat, longitude: PIN.lon, accuracy_meters: 10, captured_at: iso(-30) },
        }),
      );
      assert.equal(await num("SELECT count(*) AS n FROM public.joint_visit_cards WHERE coaching_note = $1", [COACHING_NOTE]), 1);
    });
  });

  /* ------------------------------------------------------------------------ */
  /* 1. GET /api/me, POST /api/users/push-token                                */
  /* ------------------------------------------------------------------------ */

  describe("GET /api/me and POST /api/users/push-token", () => {
    it("returns the caller's profile, territory summary and consent status for every role", async () => {
      const mr1 = ok(await call("MR1", "GET", "/api/me"));
      assert.deepEqual(mr1.user, { id: h.uid("MR1"), employee_code: mr1.user.employee_code, full_name: "MR1", role: "MR", status: "ACTIVE" });
      assert.equal(mr1.territory.scope, "AREAS");
      assert.equal(mr1.territory.assigned_area_count, 1);
      assert.equal(mr1.territory.is_benched, false);
      assert.deepEqual(mr1.territory.areas.map((a: Json) => a.code), ["BLR-JAY-01"]);
      assert.equal(mr1.consent.latest, null);
      assert.equal(typeof mr1.unread_notification_count, "number");
      for (const secret of ["push_token", "password_hash", "email", "phone", "manager_id"]) {
        assert.equal(secret in mr1.user, false, secret);
      }

      // A benched MR (no assigned Area) is cleanly detectable.
      const mr4 = ok(await call("MR4", "GET", "/api/me"));
      assert.equal(mr4.territory.assigned_area_count, 0);
      assert.equal(mr4.territory.is_benched, true);
      assert.deepEqual(mr4.territory.areas, []);

      const scopes: Record<string, string> = { ASM1: "ZONES", RBM1: "REGIONS", SM: "STATES", CEO: "COMPANY" };
      for (const [who, scope] of Object.entries(scopes)) {
        const body = ok(await call(who, "GET", "/api/me"));
        assert.equal(body.territory.scope, scope, who);
        assert.equal(body.territory.is_benched, false, who);
        assert.deepEqual(body.territory.areas, [], who);
      }
      assert.equal(ok(await call("ASM1", "GET", "/api/me")).territory.zone_count, 1);
      assert.equal(ok(await call("RBM1", "GET", "/api/me")).territory.region_count, 2);
      assert.equal(ok(await call("SM", "GET", "/api/me")).territory.state_count, 1);
      // An ASM / RBM with no territory of their own is never "benched" (only MRs can be).
      assert.equal(ok(await call("RBM2", "GET", "/api/me")).territory.is_benched, false);
    });

    it("reports the latest DPDP consent the caller captured, per type", async () => {
      const base = (type: string, granted: boolean, at: string) =>
        owner(
          `INSERT INTO public.consent_records (client_uuid, target_type, doctor_id, consent_type, granted, notice_version, captured_by, occurred_at)
           VALUES ($1, 'DOCTOR', $2, $3::public.consent_type, $4, 'v1', $5, $6::timestamptz)`,
          [randomUUID(), h.ent.Gon20, type, granted, h.uid("MR1"), at],
        );
      await base("DATA_PROCESSING", false, iso(-3600));
      await base("DATA_PROCESSING", true, iso(-1800));
      await base("WHATSAPP_MEDICAL_UPDATES", false, iso(-60));

      const me = ok(await call("MR1", "GET", "/api/me"));
      assert.equal(me.consent.by_type.DATA_PROCESSING.granted, true, "the newest DATA_PROCESSING capture wins");
      assert.equal(me.consent.by_type.WHATSAPP_MEDICAL_UPDATES.granted, false);
      assert.equal(me.consent.latest.consent_type, "WHATSAPP_MEDICAL_UPDATES");
      // Another user's captures are never visible here.
      assert.equal(ok(await call("MR2", "GET", "/api/me")).consent.latest, null);
    });

    it("is unauthenticated-safe, rejects unknown query keys and re-verifies ACTIVE status on every call", async () => {
      assert.equal((await call(null, "GET", "/api/me")).status, 401);
      fails(await call("MR1", "GET", "/api/me?role=CEO"), 400, "VALIDATION_ERROR");

      await h.setStatus("MR2", "SUSPENDED");
      try {
        fails(await call("MR2", "GET", "/api/me"), 401, "USER_SUSPENDED");
        fails(await call("MR2", "POST", "/api/users/push-token", { push_token: "ExponentPushToken[suspendedtoken01]", device_platform: "ANDROID" }), 401, "USER_SUSPENDED");
      } finally {
        await h.setStatus("MR2", "ACTIVE");
      }
      ok(await call("MR2", "GET", "/api/me"));
    });

    it("registers the caller's own Expo push token, and hands a shared handset's token to one user only", async () => {
      const token = "ExponentPushToken[abcdefghij1234567890]";
      const stored = (who: string) => owner<{ push_token: string | null; device_platform: string | null }>("SELECT push_token, device_platform::text AS device_platform FROM public.users WHERE id = $1", [h.uid(who)]).then((r) => r[0]!);

      const first = ok(await call("MR1", "POST", "/api/users/push-token", { push_token: token, device_platform: "ANDROID" }));
      assert.equal(first.registered, true);
      assert.equal(first.device_platform, "ANDROID");
      assert.deepEqual(await stored("MR1"), { push_token: token, device_platform: "ANDROID" });
      // Idempotent re-registration; a new token replaces the old one.
      ok(await call("MR1", "POST", "/api/users/push-token", { push_token: token, device_platform: "ANDROID" }));
      ok(await call("MR1", "POST", "/api/users/push-token", { push_token: "ExpoPushToken[legacyformat-0001]", device_platform: "IOS" }));
      assert.deepEqual(await stored("MR1"), { push_token: "ExpoPushToken[legacyformat-0001]", device_platform: "IOS" });

      // The same handset signs in as ASM1: the token moves, and MR1 stops receiving ASM1's pushes.
      ok(await call("MR1", "POST", "/api/users/push-token", { push_token: token, device_platform: "ANDROID" }));
      ok(await call("ASM1", "POST", "/api/users/push-token", { push_token: token, device_platform: "ANDROID" }));
      assert.equal((await stored("ASM1")).push_token, token);
      assert.equal((await stored("MR1")).push_token, null);

      // Only the caller's own row can change; nothing in the body can aim at another user or protected columns.
      for (const body of [
        { push_token: token, device_platform: "ANDROID", user_id: h.uid("MR2") },
        { push_token: token, device_platform: "ANDROID", role: "CEO" },
        { push_token: "not-a-token", device_platform: "ANDROID" },
        { push_token: "ExponentPushToken[short]", device_platform: "ANDROID" },
        { push_token: token, device_platform: "WINDOWS" },
        { device_platform: "ANDROID" },
      ]) {
        fails(await call("MR2", "POST", "/api/users/push-token", body), 400, "VALIDATION_ERROR");
      }
      assert.equal((await stored("MR2")).push_token, null);
      assert.equal((await call(null, "POST", "/api/users/push-token", { push_token: token, device_platform: "ANDROID" })).status, 401);

      // The token is a device credential: it never comes back from /api/me.
      assert.equal(JSON.stringify(ok(await call("ASM1", "GET", "/api/me"))).includes(token), false);
    });
  });

  /* ------------------------------------------------------------------------ */
  /* 2. Notification inbox                                                     */
  /* ------------------------------------------------------------------------ */

  describe("GET /api/notifications and PATCH /api/notifications/:id/read", () => {
    const idsOf = async (who: string) => (await owner<{ id: string }>("SELECT id FROM public.notifications WHERE user_id = $1", [h.uid(who)])).map((r) => r.id);

    before(async () => {
      for (const [who, count] of [["MR1", 5], ["ASM1", 1], ["CEO", 1]] as const) {
        for (let n = 1; n <= count; n += 1) {
          await owner(
            "INSERT INTO public.notifications (user_id, type, title, body, created_at) VALUES ($1, 'TEST_INBOX', $2, 'body', now() + ($3 || ' seconds')::interval)",
            [h.uid(who), `${who} inbox ${n}`, String(n)],
          );
        }
      }
    });

    it("is cursor-paginated newest-first and strictly the caller's own", async () => {
      const mine = await idsOf("MR1");
      assert.ok(mine.length >= 5);

      const seen: string[] = [];
      let cursor: string | null = null;
      let pages = 0;
      do {
        const body: Json = ok(await call("MR1", "GET", `/api/notifications?limit=2${cursor ? `&cursor=${cursor}` : ""}`));
        assert.ok(body.items.length <= 2);
        seen.push(...body.items.map((n: Json) => n.id));
        cursor = body.next_cursor;
        pages += 1;
        assert.ok(pages < 20, "the cursor must terminate");
      } while (cursor);
      assert.deepEqual([...seen].sort(), [...mine].sort());
      assert.equal(new Set(seen).size, seen.length, "no duplicates across pages");
      assert.ok(pages >= 3);

      const first = ok(await call("MR1", "GET", "/api/notifications?limit=1")).items[0] as Json;
      assert.equal(first.title, "MR1 inbox 5", "newest first");
      assert.equal("user_id" in first, false, "recipient id never leaves the database");

      // Nobody else's inbox leaks into mine, from any role.
      for (const who of ["ASM1", "RBM1", "SM", "CEO", "MR2"]) {
        const items = ok(await call(who, "GET", "/api/notifications?limit=100")).items as Json[];
        assert.ok(items.every((n) => !mine.includes(n.id)), who);
      }
      assert.deepEqual(
        (ok(await call("CEO", "GET", "/api/notifications?limit=100")).items as Json[]).map((n) => n.id).sort(),
        (await idsOf("CEO")).sort(),
      );
      fails(await call("MR1", "GET", "/api/notifications?limit=101"), 400, "VALIDATION_ERROR");
      fails(await call("MR1", "GET", "/api/notifications?cursor=not-a-uuid"), 400, "VALIDATION_ERROR");
      assert.equal((await call(null, "GET", "/api/notifications")).status, 401);

      // RLS alone, without the route's own filter: the database never returns another user's row to MR1.
      assert.equal(Number((await h.as("MR1", (c) => c.query<{ n: number }>("SELECT count(*)::int AS n FROM public.notifications WHERE user_id <> $1", [h.uid("MR1")]))).rows[0]!.n), 0);
    });

    it("marks only the caller's own notification read (idempotently); anyone else's id is a 404", async () => {
      const target = (await owner<{ id: string }>("SELECT id FROM public.notifications WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1", [h.uid("MR1")]))[0]!.id;
      const readAt = () => owner<{ read_at: Date | null }>("SELECT read_at FROM public.notifications WHERE id = $1", [target]).then((r) => r[0]!.read_at);

      for (const who of ["ASM1", "RBM1", "SM", "CEO", "MR2"]) {
        fails(await call(who, "PATCH", `/api/notifications/${target}/read`, {}), 404, "NOTIFICATION_NOT_FOUND");
      }
      assert.equal(await readAt(), null, "another user can never mark it read");
      fails(await call("MR1", "PATCH", `/api/notifications/${randomUUID()}/read`, {}), 404, "NOTIFICATION_NOT_FOUND");
      fails(await call("MR1", "PATCH", "/api/notifications/nope/read", {}), 400, "VALIDATION_ERROR");
      fails(await call("MR1", "PATCH", `/api/notifications/${target}/read`, { user_id: h.uid("MR2") }), 400, "VALIDATION_ERROR");
      assert.equal((await call(null, "PATCH", `/api/notifications/${target}/read`, {})).status, 401);

      const unreadBefore = ok(await call("MR1", "GET", "/api/notifications?limit=1")).unread_count as number;
      const marked = ok(await call("MR1", "PATCH", `/api/notifications/${target}/read`, {})).notification as Json;
      assert.ok(marked.read_at);
      const firstRead = await readAt();
      ok(await call("MR1", "PATCH", `/api/notifications/${target}/read`, {}));
      assert.equal((await readAt())!.getTime(), firstRead!.getTime(), "a second PATCH keeps the original read time");

      const body = ok(await call("MR1", "GET", "/api/notifications?limit=100"));
      assert.equal(body.unread_count, unreadBefore - 1);
      const unreadOnly = ok(await call("MR1", "GET", "/api/notifications?limit=100&unread=true")).items as Json[];
      assert.ok(unreadOnly.every((n) => n.read_at === null) && !unreadOnly.some((n) => n.id === target));
      assert.equal(ok(await call("MR1", "GET", "/api/me")).unread_notification_count, unreadBefore - 1);
    });
  });

  /* ------------------------------------------------------------------------ */
  /* 3. Private calendar                                                       */
  /* ------------------------------------------------------------------------ */

  describe("/api/calendar-events (My Planner)", () => {
    const start = new Date(Date.now() + DAY_MS).toISOString();
    const end = new Date(Date.now() + DAY_MS + 3_600_000).toISOString();
    const window = `from=${new Date(Date.now()).toISOString()}&to=${new Date(Date.now() + 3 * DAY_MS).toISOString()}`;
    let mr1Event = "";

    it("creates events for the caller only and refuses unknown / protected fields", async () => {
      const created = ok(await call("MR1", "POST", "/api/calendar-events", { title: CALENDAR_SECRET, notes: "dentist", starts_at: start, ends_at: end }), 201).event as Json;
      mr1Event = created.id;
      assert.equal(created.title, CALENDAR_SECRET);
      assert.equal(created.is_all_day, false);
      assert.equal("user_id" in created, false);
      ok(await call("ASM1", "POST", "/api/calendar-events", { title: "ASM1 planning", starts_at: start, ends_at: end }), 201);
      ok(await call("CEO", "POST", "/api/calendar-events", { title: CEO_CALENDAR_SECRET, starts_at: start, ends_at: end }), 201);

      fails(await call("MR1", "POST", "/api/calendar-events", { title: "x", starts_at: start, ends_at: end, user_id: h.uid("MR2") }), 400, "VALIDATION_ERROR");
      fails(await call("MR1", "POST", "/api/calendar-events", { title: "", starts_at: start, ends_at: end }), 400, "VALIDATION_ERROR");
      fails(await call("MR1", "POST", "/api/calendar-events", { title: "backwards", starts_at: end, ends_at: start }), 400, "VALIDATION_ERROR");
      assert.equal((await call(null, "POST", "/api/calendar-events", { title: "x", starts_at: start, ends_at: end })).status, 401);
      assert.equal(await num("SELECT count(*) AS n FROM public.user_calendar_events WHERE user_id = $1 AND title = 'x'", [h.uid("MR2")]), 0);
    });

    it("lists a bounded ?from=&to= window and only ever the caller's events (no manager or CEO read path)", async () => {
      fails(await call("MR1", "GET", "/api/calendar-events"), 400, "VALIDATION_ERROR");
      fails(await call("MR1", "GET", `/api/calendar-events?from=${new Date().toISOString()}`), 400, "VALIDATION_ERROR");

      const titles = async (who: string, query = window) => ((ok(await call(who, "GET", `/api/calendar-events?${query}`)).items as Json[]) ?? []).map((e) => e.title);
      assert.deepEqual(await titles("MR1"), [CALENDAR_SECRET]);
      assert.deepEqual(await titles("ASM1"), ["ASM1 planning"]);
      assert.deepEqual(await titles("CEO"), [CEO_CALENDAR_SECRET]);
      for (const who of ["RBM1", "SM", "MR2"]) assert.deepEqual(await titles(who), [], who);

      // A window that misses the event returns nothing; the backward-compatible alias behaves the same way.
      const past = `from=${new Date(Date.now() - 10 * DAY_MS).toISOString()}&to=${new Date(Date.now() - 5 * DAY_MS).toISOString()}`;
      assert.deepEqual(await titles("MR1", past), []);
      const alias = ok(await call("MR1", "GET", `/api/my-planner?${window}`)).items as Json[];
      assert.deepEqual(alias.map((e) => e.title), [CALENDAR_SECRET]);

      // RLS alone: even raw SQL as the CEO / ASM sees only their own rows.
      assert.equal(Number((await h.as("CEO", (c) => c.query<{ n: number }>("SELECT count(*)::int AS n FROM public.user_calendar_events"))).rows[0]!.n), 1);
      assert.equal(Number((await h.as("ASM1", (c) => c.query<{ n: number }>("SELECT count(*)::int AS n FROM public.user_calendar_events WHERE user_id <> $1", [h.uid("ASM1")]))).rows[0]!.n), 0);
    });

    it("reads, edits and deletes only the owner's event; everyone else gets a 404 and nothing changes", async () => {
      for (const who of ["ASM1", "RBM1", "SM", "CEO", "MR2"]) {
        fails(await call(who, "GET", `/api/calendar-events/${mr1Event}`), 404, "EVENT_NOT_FOUND");
        fails(await call(who, "PATCH", `/api/calendar-events/${mr1Event}`, { title: "hijacked" }), 404, "EVENT_NOT_FOUND");
        fails(await call(who, "DELETE", `/api/calendar-events/${mr1Event}`), 404, "EVENT_NOT_FOUND");
      }
      const [row] = await owner<{ title: string }>("SELECT title FROM public.user_calendar_events WHERE id = $1", [mr1Event]);
      assert.equal(row!.title, CALENDAR_SECRET);

      const patched = ok(await call("MR1", "PATCH", `/api/calendar-events/${mr1Event}`, { notes: "moved", is_all_day: true })).event as Json;
      assert.equal(patched.notes, "moved");
      assert.equal(patched.is_all_day, true);
      assert.equal(patched.title, CALENDAR_SECRET);
      fails(await call("MR1", "PATCH", `/api/calendar-events/${mr1Event}`, { user_id: h.uid("MR2") }), 400, "VALIDATION_ERROR");
      fails(await call("MR1", "PATCH", `/api/calendar-events/${mr1Event}`, { ends_at: new Date(Date.parse(start) - 1000).toISOString() }), 400, "INVALID_TIME_RANGE");

      const scratch = ok(await call("MR1", "POST", "/api/calendar-events", { title: "scratch", starts_at: start, ends_at: end }), 201).event as Json;
      assert.equal((await call("MR1", "DELETE", `/api/calendar-events/${scratch.id}`)).status, 204);
      fails(await call("MR1", "GET", `/api/calendar-events/${scratch.id}`), 404, "EVENT_NOT_FOUND");
      // The private diary entry stays in place for the export-exclusion checks below.
      assert.equal(await num("SELECT count(*) AS n FROM public.user_calendar_events WHERE id = $1", [mr1Event]), 1);
    });
  });

  /* ------------------------------------------------------------------------ */
  /* 4. KPI reports                                                            */
  /* ------------------------------------------------------------------------ */

  describe("GET /api/reports/mr-summary and /api/reports/team-summary", () => {
    const mr1Totals = () => ({
      planned: plannedMr1,
      completed: 3,
      did_not_meet: 1,
      mr_diverted: 1,
      left_without_submit: 0,
      eod_auto_divert: 0,
      still_planned: plannedMr1 - 5,
      ad_hoc_approved: 1,
      ad_hoc_pending: 1,
      ad_hoc_rejected: 1,
      unanswered_warnings: 1,
    });

    it("mr-summary: planned vs. completed, outcomes, ad-hoc decisions and >= 3/5 unanswered warnings for one MR", async () => {
      const own = ok(await call("MR1", "GET", `/api/reports/mr-summary?from=${routeDate}&to=${routeDate}`));
      assert.equal(own.mr, null);
      assert.equal(own.mr_count, 1);
      assert.deepEqual(own.totals, mr1Totals());
      assert.equal(own.days.length, 1);
      assert.deepEqual({ ...own.days[0], date: undefined }, { ...mr1Totals(), date: undefined });

      // The same numbers for every manager above MR1, addressed by mrId.
      for (const who of ["MR1", "ASM1", "RBM1", "SM", "CEO"]) {
        const body = ok(await call(who, "GET", `/api/reports/mr-summary?mrId=${h.uid("MR1")}&from=${routeDate}&to=${routeDate}`));
        assert.equal(body.mr.id, h.uid("MR1"), who);
        assert.deepEqual(body.totals, mr1Totals(), who);
      }
      // Outside the subtree, an MR id is indistinguishable from a missing one.
      for (const who of ["MR2", "ASM2", "RBM2"]) {
        fails(await call(who, "GET", `/api/reports/mr-summary?mrId=${h.uid("MR1")}&from=${routeDate}&to=${routeDate}`), 404, "MR_NOT_FOUND");
      }
      fails(await call("CEO", "GET", `/api/reports/mr-summary?mrId=${h.uid("ASM1")}`), 404, "MR_NOT_FOUND");
    });

    it("mr-summary: a manager without ?mrId aggregates exactly their subtree; day rows cover the whole range", async () => {
      const q = range();
      const asm1 = ok(await call("ASM1", "GET", `/api/reports/mr-summary?${q}`));
      assert.equal(asm1.mr_count, 3, "MR1, MR2, MR4");
      assert.equal(asm1.totals.completed, 3);
      assert.equal(asm1.days.length, 3);

      const asm2 = ok(await call("ASM2", "GET", `/api/reports/mr-summary?${q}`));
      assert.equal(asm2.mr_count, 1);
      assert.equal(asm2.totals.completed, 1, "MR3's Joint Visit Day visit");
      for (const who of ["CEO", "SM", "RBM1"]) {
        const body = ok(await call(who, "GET", `/api/reports/mr-summary?${q}`));
        assert.equal(body.mr_count, 4, who);
        assert.equal(body.totals.completed, 4, who);
        assert.equal(body.totals.planned, plannedAll, who);
      }
      const rbm2 = ok(await call("RBM2", "GET", `/api/reports/mr-summary?${q}`));
      assert.equal(rbm2.mr_count, 0);
      assert.equal(rbm2.totals.planned, 0);

      // Omitting the range means today; far-off days are zero.
      assert.equal(ok(await call("MR1", "GET", "/api/reports/mr-summary")).days.length, 1);
      assert.equal(ok(await call("MR1", "GET", "/api/reports/mr-summary?from=2020-01-01&to=2020-01-03")).totals.planned, 0);
    });

    it("mr-summary: validates its query", async () => {
      fails(await call("MR1", "GET", `/api/reports/mr-summary?from=${routeDate}&to=2020-01-01`), 400, "VALIDATION_ERROR");
      fails(await call("MR1", "GET", "/api/reports/mr-summary?from=2020-01-01&to=2022-01-01"), 400, "VALIDATION_ERROR");
      fails(await call("MR1", "GET", "/api/reports/mr-summary?mrId=nope"), 400, "VALIDATION_ERROR");
      fails(await call("MR1", "GET", "/api/reports/mr-summary?role=CEO"), 400, "VALIDATION_ERROR");
      assert.equal((await call(null, "GET", "/api/reports/mr-summary")).status, 401);
    });

    it("team-summary: per-MR and per-ASM rollups plus NEW vs. EXISTING chemists and NEW -> EXISTING conversions", async () => {
      assert.equal((await call("MR1", "GET", "/api/reports/team-summary")).status, 403);

      const asm1 = ok(await call("ASM1", "GET", `/api/reports/team-summary?${range()}`));
      assert.deepEqual(asm1.asms.map((a: Json) => a.asm.full_name), ["ASM1"]);
      assert.deepEqual(asm1.mrs.map((m: Json) => m.mr.full_name), ["MR1", "MR2", "MR4"]);
      const mr1Row = asm1.mrs[0] as Json;
      assert.deepEqual(mr1Row.kpi, mr1Totals());
      assert.equal(mr1Row.assigned_area_count, 1);
      assert.equal(asm1.mrs[2].assigned_area_count, 0, "MR4 is benched");
      assert.deepEqual(asm1.totals.kpi, asm1.asms[0].kpi);

      // Chemists in MR1's Area: Chon was visited (NEW -> EXISTING); the rest are still NEW.
      const chemists = mr1Row.chemists as Json;
      const inArea = await num(
        `SELECT count(*) AS n FROM public.chemists AS c JOIN public.micro_areas AS m ON m.id = c.micro_area_id WHERE m.area_id = $1 AND c.status::text IN ('ACTIVE', 'INACTIVE')`,
        [h.ids.BLR_A1],
      );
      assert.equal(chemists.new_chemists + chemists.existing_chemists, inArea);
      assert.equal(chemists.existing_chemists, 1);
      assert.equal(chemists.converted_in_period, 1);
      assert.equal(asm1.asms[0].chemists.converted_in_period, 1);

      const cursorless = ok(await call("CEO", "GET", `/api/reports/team-summary?${range()}`));
      assert.deepEqual(cursorless.asms.map((a: Json) => a.asm.full_name), ["ASM1", "ASM2"]);
      assert.equal(cursorless.mrs.length, 4);
      assert.equal(cursorless.totals.kpi.completed, 4);
      assert.equal(cursorless.totals.chemists.converted_in_period, 1);

      // Outside the period nothing converted, but the lifecycle snapshot is unchanged.
      const old = ok(await call("CEO", "GET", "/api/reports/team-summary?from=2020-01-01&to=2020-01-02"));
      assert.equal(old.totals.kpi.planned, 0);
      assert.equal(old.totals.chemists.converted_in_period, 0);
      assert.equal(old.totals.chemists.existing_chemists, cursorless.totals.chemists.existing_chemists);
    });

    it("team-summary: keyset-paginates per-MR rows and keeps the ASM block / totals whole-scope", async () => {
      const names: string[] = [];
      let cursor: string | null = null;
      let pages = 0;
      do {
        const body: Json = ok(await call("CEO", "GET", `/api/reports/team-summary?${range()}&limit=1${cursor ? `&cursor=${cursor}` : ""}`));
        assert.equal(body.mrs.length, 1);
        assert.equal(body.asms.length, 2, "ASM rollups never shrink to the page");
        assert.equal(body.totals.kpi.completed, 4);
        names.push(body.mrs[0].mr.full_name);
        cursor = body.next_cursor;
        pages += 1;
        assert.ok(pages <= 4);
      } while (cursor);
      assert.deepEqual(names, ["MR1", "MR2", "MR3", "MR4"]);
    });

    it("team-summary: ?asmId= is limited to the caller's subtree", async () => {
      const own = ok(await call("RBM1", "GET", `/api/reports/team-summary?asmId=${h.uid("ASM2")}&${range()}`));
      assert.deepEqual(own.mrs.map((m: Json) => m.mr.full_name), ["MR3"]);
      fails(await call("ASM2", "GET", `/api/reports/team-summary?asmId=${h.uid("ASM1")}`), 404, "ASM_NOT_FOUND");
      fails(await call("RBM2", "GET", `/api/reports/team-summary?asmId=${h.uid("ASM1")}`), 404, "ASM_NOT_FOUND");
      fails(await call("CEO", "GET", `/api/reports/team-summary?asmId=${h.uid("MR1")}`), 404, "ASM_NOT_FOUND");
      fails(await call("ASM1", "GET", "/api/reports/team-summary?limit=101"), 400, "VALIDATION_ERROR");
    });
  });

  /* ------------------------------------------------------------------------ */
  /* 5. CEO bulk exports                                                       */
  /* ------------------------------------------------------------------------ */

  describe("GET /api/exports/* (CEO-only streamed CSV)", () => {
    const EXPORTS = [
      { name: "entities", path: "/api/exports/entities", resource: "export:entities", ranged: false },
      { name: "visits", path: "/api/exports/visits", resource: "export:visits", ranged: true },
      { name: "stock-checks", path: "/api/exports/stock-checks", resource: "export:stock-checks", ranged: true },
      { name: "team-performance", path: "/api/exports/team-performance", resource: "export:team-performance", ranged: true },
    ] as const;
    const urlOf = (e: (typeof EXPORTS)[number], extra = "") => `${e.path}${e.ranged ? `?${range()}` : "?"}${extra}`;
    const auditCount = () => num("SELECT count(*) AS n FROM public.pii_access_audit WHERE action = 'BULK_EXPORT'");
    const FORBIDDEN_HEADERS = /coach|joint|gps|asm_lat|asm_lon|calendar|phone|email|address|password|token|latitude|longitude|licen/i;
    let exported: Record<string, Csv> = {};

    it("403 for every non-CEO role on all four endpoints (and 401 without a token); a refused call writes no audit row", async () => {
      const before = await auditCount();
      for (const e of EXPORTS) {
        for (const who of ["MR1", "ASM1", "RBM1", "SM"]) {
          const res = await raw(h, who, urlOf(e));
          assert.equal(res.status, 403, `${who} ${e.name}`);
          assert.equal(JSON.parse(res.text).error.code, "FORBIDDEN");
          assert.equal(res.text.includes("Dr. Field"), false);
        }
        assert.equal((await raw(h, null, urlOf(e))).status, 401, e.name);
      }
      assert.equal(await auditCount(), before);
    });

    it("validates ranges: required, ordered and at most 365 days; unknown query keys are refused", async () => {
      for (const e of EXPORTS.filter((x) => x.ranged)) {
        assert.equal((await raw(h, "CEO", e.path)).status, 400, `${e.name} needs from/to`);
        assert.equal((await raw(h, "CEO", `${e.path}?from=2026-01-01`)).status, 400, e.name);
        assert.equal((await raw(h, "CEO", `${e.path}?from=2026-02-01&to=2026-01-01`)).status, 400, e.name);
        assert.equal((await raw(h, "CEO", `${e.path}?from=2025-01-01&to=2026-01-01`)).status, 400, `${e.name}: 366 days`);
        assert.equal((await raw(h, "CEO", `${e.path}?from=2025-01-01&to=2025-12-31`)).status, 200, `${e.name}: exactly 365 days`);
        assert.equal((await raw(h, "CEO", `${e.path}?${range()}&role=CEO`)).status, 400, e.name);
      }
      assert.equal((await raw(h, "CEO", "/api/exports/entities?search=x")).status, 400);
    });

    it("streams a UTF-8 CSV attachment with a BOM and no PII contact columns", async () => {
      exported = {};
      for (const e of EXPORTS) {
        const res = await raw(h, "CEO", urlOf(e));
        assert.equal(res.status, 200, e.name);
        assert.equal(res.headers.get("content-type"), "text/csv; charset=utf-8");
        assert.match(res.headers.get("content-disposition") ?? "", /^attachment; filename="dravya-.+\.csv"$/);
        assert.equal(res.headers.get("cache-control"), "no-store");
        assert.ok(res.text.startsWith("\uFEFF"), "UTF-8 BOM for spreadsheet tools");
        const table = tableOf(res.text);
        for (const name of table.header) assert.doesNotMatch(name, FORBIDDEN_HEADERS, `${e.name}.${name}`);
        // Every row has exactly as many cells as the header (quoting / commas are handled).
        for (const row of parseCsv(res.text).slice(1)) assert.equal(row.length, table.header.length, e.name);
        exported[e.name] = table;
      }
    });

    it("entities: every Doctor and Chemist with lifecycle, links, territory path, approval status and visit count", async () => {
      const t = exported.entities!;
      const doctors = await num("SELECT count(*) AS n FROM public.doctors");
      const chemists = await num("SELECT count(*) AS n FROM public.chemists");
      assert.equal(t.rows.length, doctors + chemists);
      assert.equal(t.rows.filter((r) => r.entity_type === "DOCTOR").length, doctors);

      const gon20 = t.rows.find((r) => r.name === "Dr. Field Gon20")!;
      assert.equal(gon20.entity_type, "DOCTOR");
      assert.equal(gon20.approval_status, "ACTIVE");
      assert.equal(gon20.total_visit_count, "0");
      assert.equal(gon20.territory_path, "Karnataka > Bengaluru > ZONE 1 > Bengaluru JAY > Block 1");
      assert.deepEqual([gon20.state, gon20.region, gon20.zone, gon20.area, gon20.micro_area], ["Karnataka", "Bengaluru", "ZONE 1", "Bengaluru JAY", "Block 1"]);
      assert.equal(t.rows.find((r) => r.name === "Dr. Field Dpend")!.approval_status, "PENDING_APPROVAL");
      assert.equal(t.rows.find((r) => r.name === "Dr. Field Qz0")!.total_visit_count, "1");

      const chon = t.rows.find((r) => r.name === "Pharmacy Chon")!;
      assert.equal(chon.entity_type, "CHEMIST");
      assert.equal(chon.customer_status, "EXISTING", "a visited NEW chemist converted");
      assert.ok(Date.parse(chon.converted_to_existing_at) > 0);
      assert.equal(chon.total_visit_count, "1");
      const clnk = t.rows.find((r) => r.name === "Pharmacy Clnk")!;
      assert.equal(clnk.customer_status, "NEW");
      assert.equal(clnk.converted_to_existing_at, "");
      assert.equal(clnk.linked_names, "Dr. Field Dlinked", "a chemist lists its linked doctor");
      assert.equal(t.rows.find((r) => r.name === "Dr. Field Dlinked")!.linked_names, "Pharmacy Clnk", "a doctor lists its linked chemists");
      assert.equal(chon.linked_names, "");
    });

    it("visits: MR, reporting chain, status, Met / reason, questionnaire, unanswered_count, note; formulas are neutralised", async () => {
      const t = exported.visits!;
      assert.equal(t.rows.length, await num("SELECT count(*) AS n FROM public.visits"));
      const byName = (name: string) => t.rows.find((r) => r.entity_name === name)!;

      const qz3 = byName("Dr. Field Qz3");
      assert.deepEqual(
        [qz3.mr_name, qz3.asm_name, qz3.rbm_name, qz3.senior_manager_name, qz3.target_type, qz3.status, qz3.met],
        ["MR1", "ASM1", "RBM1", "SM", "DOCTOR", "ON_SITE", "true"],
      );
      assert.equal(qz3.unanswered_count, "3");
      assert.equal(qz3.general_note, "note 3");
      assert.equal((qz3.responses.match(/Did not get answer/g) ?? []).length, 3);
      assert.match(qz3.responses, /DOCTOR visit 1 question 1: Did not get answer/);
      assert.match(qz3.responses, /question 5: Yes/);
      assert.equal(qz3.ad_hoc_status, "");

      assert.equal(byName("Dr. Field Qz0").unanswered_count, "0");
      assert.equal(byName("Dr. Field Qz0").general_note, "'=1+1", "CSV / formula injection is defused with a leading apostrophe");
      const dnm = byName("Dr. Field Gdnm45");
      assert.deepEqual([dnm.status, dnm.met, dnm.did_not_meet_reason], ["DID_NOT_MEET", "false", "Doctor in surgery"]);
      const div = byName("Dr. Field Sdiv");
      assert.deepEqual([div.status, div.divert_reason], ["MR_DIVERTED", "Doctor on leave"]);
      assert.equal(byName("Pharmacy Chon").target_type, "CHEMIST");

      assert.equal(byName("Dr. Field Adok").ad_hoc_status, "APPROVED");
      assert.equal(byName("Dr. Field Adlate").ad_hoc_status, "UNAPPROVED_DEVIATION");
      const rejected = byName("Pharmacy Adrej");
      assert.equal(rejected.ad_hoc_status, "REJECTED");
      assert.equal(rejected.responses, "", "an INVALIDATED form's answers are not exported");
      assert.equal(rejected.general_note, "");
      assert.equal(byName("Dr. Field Dj1").asm_name, "ASM2");

      // Another reporting chain, and a range with no visits returns just the header.
      assert.equal(byName("Dr. Field Dj1").mr_name, "MR3");
      const empty = tableOf((await raw(h, "CEO", "/api/exports/visits?from=2020-01-01&to=2020-01-31")).text);
      assert.equal(empty.rows.length, 0);
      assert.deepEqual(empty.header, t.header);
    });

    it("stock-checks: date, MR, party, product + packaging, quantity and visit status; REJECTED ad-hoc rows are excluded", async () => {
      const t = exported["stock-checks"]!;
      assert.equal(await num("SELECT count(*) AS n FROM public.visit_stock_checks"), 2, "the DB holds Chon's and the rejected Adrej row");
      assert.equal(t.rows.length, 1);
      const row = t.rows[0]!;
      assert.deepEqual(
        [row.mr_name, row.party_type, row.party_name, row.product_name, row.packaging, row.quantity, row.visit_status],
        ["MR1", "CHEMIST", "Pharmacy Chon", "Cough Syrup", "Bottle 100 ml", "3", "ON_SITE"],
      );
      assert.match(row.check_date, /^\d{4}-\d{2}-\d{2}$/);
      assert.equal(t.text.includes("Pharmacy Adrej"), false);
      assert.equal(t.text.includes("Paracetamol"), false, "the rejected visit's product line is excluded");
    });

    it("team-performance: company users with chain, territories, KPI rollups, alerts and chemist conversions", async () => {
      const t = exported["team-performance"]!;
      assert.deepEqual(
        t.rows.map((r) => r.full_name).sort(),
        ["ASM1", "ASM2", "MR1", "MR2", "MR3", "MR4", "RBM1", "RBM2", "SM"],
        "every MR / ASM / RBM / Senior Manager; the CEO is not a team member",
      );
      const by = (name: string) => t.rows.find((r) => r.full_name === name)!;

      const mr1 = by("MR1");
      assert.deepEqual([mr1.role, mr1.manager_name, mr1.reporting_chain, mr1.assigned_territories, mr1.assigned_area_count], ["MR", "ASM1", "CEO > SM > RBM1 > ASM1", "BLR-JAY-01", "1"]);
      assert.deepEqual(
        [mr1.planned, mr1.completed, mr1.did_not_meet, mr1.mr_diverted, mr1.still_planned, mr1.ad_hoc_approved, mr1.ad_hoc_pending, mr1.ad_hoc_rejected, mr1.unanswered_warnings],
        [String(plannedMr1), "3", "1", "1", String(plannedMr1 - 5), "1", "1", "1", "1"],
      );
      assert.deepEqual([mr1.red_alerts, mr1.yellow_alerts, mr1.dlp_incidents], ["0", "0", "0"]);
      assert.equal(by("MR4").assigned_area_count, "0");
      assert.equal(by("MR4").assigned_territories, "");

      const asm1 = by("ASM1");
      assert.deepEqual([asm1.manager_name, asm1.assigned_territories, asm1.completed, asm1.mr_diverted], ["RBM1", "Bengaluru / ZONE 1", "3", "1"]);
      assert.equal(by("RBM1").assigned_territories, "Bengaluru; Mysore");
      assert.equal(by("SM").assigned_territories, "Karnataka");
      assert.equal(by("SM").completed, "4");
      assert.equal(by("RBM2").planned, "0");

      // Conversions agree with the live report.
      assert.equal(by("ASM1").new_to_existing_conversions, "1");
      assert.equal(by("MR1").new_to_existing_conversions, "1");
      assert.equal(by("MR3").new_to_existing_conversions, "0");
      const report = ok(await call("CEO", "GET", `/api/reports/team-summary?${range()}`));
      const mr1Report = (report.mrs as Json[]).find((m) => m.mr.full_name === "MR1")!;
      assert.equal(mr1.new_chemists, String(mr1Report.chemists.new_chemists));
      assert.equal(mr1.existing_chemists, String(mr1Report.chemists.existing_chemists));
    });

    it("excludes Joint Visit status, ASM GPS proof, coaching notes and every personal calendar entry from all four files", async () => {
      for (const [name, table] of Object.entries(exported)) {
        for (const secret of [COACHING_NOTE, CALENDAR_SECRET, CEO_CALENDAR_SECRET, "JOINT_VISIT", "dentist"]) {
          assert.equal(table.text.includes(secret), false, `${name} leaked ${secret}`);
        }
      }
      assert.equal(await num("SELECT count(*) AS n FROM public.joint_visit_cards WHERE coaching_note = $1", [COACHING_NOTE]), 1, "the note really is in the database");
    });

    it("each export is keyset-paginated: paging with a tiny page size reproduces the full, ordered, duplicate-free result", async () => {
      type AnySpec = ExportSpec<Record<string, unknown>, unknown>;
      const drain = async (spec: AnySpec, size: number) => {
        const out: Array<Record<string, unknown>> = [];
        let afterKey: unknown = null;
        for (;;) {
          const cursor = afterKey;
          const page = await h.as("CEO", (c) => spec.fetchPage(c, cursor, size));
          out.push(...page);
          if (page.length < size) return out;
          afterKey = spec.cursorOf(page.at(-1)!);
        }
      };
      const specs: Array<[string, AnySpec, string[]]> = [
        ["entities", exportSpecs.entities(h.today) as AnySpec, ["entity_type", "id"]],
        ["visits", exportSpecs.visits(addDays(h.today, -1), addDays(h.today, 1)) as AnySpec, ["visit_id"]],
        ["stock-checks", exportSpecs.stockChecks(addDays(h.today, -1), addDays(h.today, 1)) as AnySpec, ["stock_check_id"]],
        ["team-performance", exportSpecs.teamPerformance(addDays(h.today, -1), addDays(h.today, 1)) as AnySpec, ["id"]],
      ];
      for (const [name, spec, keys] of specs) {
        const whole = await drain(spec, 500);
        const paged = await drain(spec, 3);
        const key = (row: Record<string, unknown>) => keys.map((k) => String(row[k])).join("|");
        assert.ok(whole.length >= 1, name);
        assert.deepEqual(paged.map(key), whole.map(key), `${name}: tiny pages == one page`);
        assert.equal(new Set(paged.map(key)).size, paged.length, `${name}: no duplicates`);
      }
    });

    it("logs every download to pii_access_audit: a STARTED and a FINISHED row per export, with the final row count", async () => {
      const rows = await owner<{ resource_type: string; row_count: number | null; actor_role: string; request_filters: Json; request_id: string | null }>(
        `SELECT resource_type, row_count, actor_role::text AS actor_role, request_filters, request_id
         FROM public.pii_access_audit WHERE action = 'BULK_EXPORT' AND actor_user_id = $1 ORDER BY created_at, id`,
        [h.uid("CEO")],
      );
      for (const e of EXPORTS) {
        const mine = rows.filter((r) => r.resource_type === e.resource);
        const started = mine.filter((r) => r.request_filters.phase === "STARTED");
        const finished = mine.filter((r) => r.request_filters.phase === "FINISHED");
        assert.equal(started.length, finished.length, `${e.name}: every STARTED has a FINISHED`);
        assert.ok(finished.length >= 1, e.name);
        const full = finished.find((r) => r.row_count === exported[e.name]!.rows.length && r.request_filters.outcome === "COMPLETED");
        assert.ok(full, `${e.name}: a COMPLETED row records ${exported[e.name]!.rows.length} rows`);
        assert.ok(full.request_id, `${e.name}: correlated with the request id`);
        assert.equal(full.actor_role, "CEO");
      }
      // Filters are recorded without any row data.
      const visits = rows.filter((r) => r.resource_type === "export:visits" && r.request_filters.phase === "STARTED");
      assert.ok(visits.some((r) => r.request_filters.from === addDays(h.today, -1)));
      assert.equal(JSON.stringify(rows).includes("Dr. Field"), false);
    });

    it("a suspended CEO is refused before any data leaves (re-verified on every page)", async () => {
      const before = await auditCount();
      await h.setStatus("CEO", "SUSPENDED");
      try {
        const res = await raw(h, "CEO", urlOf(EXPORTS[0]));
        assert.equal(res.status, 401);
        assert.equal(JSON.parse(res.text).error.code, "USER_SUSPENDED");
        assert.equal(res.text.includes("Dr. Field"), false);
      } finally {
        await h.setStatus("CEO", "ACTIVE");
      }
      assert.equal(await auditCount(), before);
    });
  });
});

/* -------------------------------------------------------------------------- */
/* Export limits: 3 / 15 min per user and one export server-wide              */
/* -------------------------------------------------------------------------- */

describe("CEO export limits: single concurrent export and 3 requests / 15 minutes", () => {
  let h: Harness;
  const gate = createExportGate();
  const get = async (who: string, path: string) => {
    const res = await fetch(`http://127.0.0.1:${h.port}${path}`, { headers: { authorization: `Bearer ${h.tokenOf(who)}` } });
    return { status: res.status, headers: res.headers, text: await res.text() };
  };
  const auditRows = () => h.owner<{ n: number }>("SELECT count(*)::int AS n FROM public.pii_access_audit WHERE action = 'BULK_EXPORT'").then((r) => r[0]!.n);

  before(async () => {
    h = await createFieldHarness({ exportLimit: { limit: 3, windowMs: 15 * 60_000 }, exportGate: gate });
  });
  after(async () => {
    await h.close();
  });

  it("refused non-CEO calls never spend the CEO budget; a busy server answers 503 EXPORT_BUSY + Retry-After and writes nothing", async () => {
    for (let i = 0; i < 5; i += 1) assert.equal((await get("MR1", "/api/exports/entities")).status, 403);
    assert.equal(await auditRows(), 0);

    const release = gate.tryAcquire()!;
    assert.ok(gate.active);
    const busy = await get("CEO", "/api/exports/entities"); // budget 1 of 3
    assert.equal(busy.status, 503);
    assert.equal(JSON.parse(busy.text).error.code, "EXPORT_BUSY");
    assert.equal(busy.headers.get("retry-after"), "30");
    assert.equal(await auditRows(), 0, "a refused export is not a download");
    release();
    assert.equal(gate.active, false);
  });

  it("allows 3 per 15 minutes per user across all four endpoints (the gate is released after each stream), then 429", async () => {
    assert.equal((await get("CEO", "/api/exports/entities")).status, 200); // 2 of 3
    assert.equal(gate.active, false);
    const range = `from=${h.today}&to=${h.today}`;
    assert.equal((await get("CEO", `/api/exports/visits?${range}`)).status, 200); // 3 of 3
    const limited = await get("CEO", `/api/exports/stock-checks?${range}`);
    assert.equal(limited.status, 429);
    assert.equal(JSON.parse(limited.text).error.code, "RATE_LIMITED");
    assert.equal((await get("CEO", `/api/exports/team-performance?${range}`)).status, 429, "one shared budget, not one per file");
  });
});

/* -------------------------------------------------------------------------- */
/* The streaming engine itself, with a fake database                          */
/* -------------------------------------------------------------------------- */

describe("streamCsvExport engine (500-row keyset pages, backpressure, fail-closed audit)", () => {
  type Item = { n: number; name: string };
  const ROWS = 1203;
  const dataset = (total: number): Item[] => Array.from({ length: total }, (_, i) => ({ n: i + 1, name: i === 6 ? "=SUM(A1)" : `row, "${i + 1}"` }));

  const harness = async (options: { total?: number; failOnPage?: number; failFirstAudit?: boolean }) => {
    const items = dataset(options.total ?? ROWS);
    const audits: Array<{ phase: string; rowCount: number | null; outcome?: string; resource: string }> = [];
    const statements: string[] = [];
    const afters: Array<number | null> = [];
    const limits: number[] = [];
    let pageNo = 0;
    const client = {
      query: async (text: string, params: unknown[] = []) => {
        if (text.includes("pii_access_audit")) {
          const filters = JSON.parse(params[4] as string) as { phase: string; outcome?: string };
          if (options.failFirstAudit && filters.phase === "STARTED") throw new Error("audit table unavailable");
          audits.push({ phase: filters.phase, rowCount: params[3] as number | null, outcome: filters.outcome, resource: params[2] as string });
        } else statements.push(text.includes("set_config") ? `${text} :: ${String(params[0])}` : text);
        return { rows: [], rowCount: 0 };
      },
    } as unknown as DbClient;
    const sessions = { withSession: async (_u: string, _r: string, fn: (c: DbClient) => Promise<unknown>) => fn(client) } as unknown as Sessions;
    const spec: ExportSpec<Item, number> = {
      resource: "export:test",
      filename: "test.csv",
      columns: ["n", "name"],
      filters: { export: "test" },
      async fetchPage(_client, after, limit) {
        pageNo += 1;
        afters.push(after);
        limits.push(limit);
        if (options.failOnPage === pageNo) throw new Error("page exploded");
        return items.filter((item) => item.n > (after ?? 0)).slice(0, limit);
      },
      cursorOf: (item) => item.n,
      cells: (item) => [item.n, item.name],
    };
    const gate = createExportGate();
    const app = express();
    app.use((req, _res, next) => {
      Object.assign(req, { log: { error() {} }, id: "req-test" });
      next();
    });
    app.get("/x", async (req, res, next) => {
      try {
        await streamCsvExport({ req, res, sessions, actor: { userId: "11111111-1111-4111-8111-111111111111", role: "CEO" }, gate, spec });
      } catch (err) {
        next(err);
      }
    });
    app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      if (err instanceof HttpError) res.status(err.status).json({ error: { code: err.code } });
      else res.status(500).json({ error: { code: "INTERNAL_ERROR" } });
    });
    const server: Server = app.listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/x`;
    const waitForFinish = async () => {
      for (let i = 0; i < 100 && !audits.some((a) => a.phase === "FINISHED"); i += 1) await sleep(20);
    };
    return { url, audits, statements, afters, limits, gate, waitForFinish, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
  };

  it("pages by keyset 500 rows at a time with a 60s statement timeout per page, and audits STARTED + FINISHED", async () => {
    const t = await harness({});
    try {
      const res = await fetch(t.url);
      const text = Buffer.from(await res.arrayBuffer()).toString("utf8");
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("content-type"), "text/csv; charset=utf-8");
      assert.ok(text.startsWith("\uFEFFn,name\r\n"));

      const rows = parseCsv(text);
      assert.equal(rows.length, 1 + ROWS);
      assert.deepEqual(rows.at(-1), [String(ROWS), `row, "${ROWS}"`], "commas and quotes round-trip");
      assert.equal(rows[7]![1], "'=SUM(A1)", "formula cells are neutralised mid-stream too");
      assert.deepEqual(t.afters, [null, 500, 1000], "keyset: each page starts after the previous page's last key");
      assert.deepEqual(t.limits, [500, 500, 500]);
      assert.equal(t.statements.filter((s) => s === "SELECT set_config('statement_timeout', $1, true) :: 60s").length, 3, "once per page transaction, bound as a parameter");

      await t.waitForFinish();
      assert.deepEqual(t.audits.map((a) => [a.phase, a.rowCount, a.outcome]), [["STARTED", null, undefined], ["FINISHED", ROWS, "COMPLETED"]]);
      assert.equal(t.gate.active, false);
    } finally {
      await t.close();
    }
  });

  it("L5: drained() resolves true on drain/close and false once the stall deadline passes, leaving no listeners", async () => {
    const make = () => new EventEmitter() as unknown as Parameters<typeof drained>[0] & EventEmitter;

    const drain = make();
    const onDrain = drained(drain, 1_000);
    drain.emit("drain");
    assert.equal(await onDrain, true);

    const closing = make();
    const onClose = drained(closing, 1_000);
    closing.emit("close");
    assert.equal(await onClose, true);

    const stalled = make();
    assert.equal(await drained(stalled, 20), false);
    for (const event of ["drain", "close"]) assert.equal(stalled.listenerCount(event), 0, `${event} listener released`);
  });

  it("an exact multiple of 500 ends cleanly (no phantom empty page row)", async () => {
    const t = await harness({ total: 1000 });
    try {
      const rows = parseCsv(await (await fetch(t.url)).text());
      assert.equal(rows.length, 1001);
      await t.waitForFinish();
      assert.equal(t.audits.at(-1)!.rowCount, 1000);
    } finally {
      await t.close();
    }
  });

  it("a failure before the first byte is a normal error response and is audited as FAILED", async () => {
    const t = await harness({ failOnPage: 1 });
    try {
      const res = await fetch(t.url);
      assert.equal(res.status, 500);
      assert.deepEqual(await res.json(), { error: { code: "INTERNAL_ERROR" } });
      assert.deepEqual(t.audits.map((a) => [a.phase, a.rowCount, a.outcome]), [["STARTED", null, undefined], ["FINISHED", 0, "FAILED"]]);
      assert.equal(t.gate.active, false, "the export slot is always released");
    } finally {
      await t.close();
    }
  });

  it("a failure mid-stream destroys the connection, so a truncated file can never look complete", async () => {
    const t = await harness({ failOnPage: 2 });
    try {
      await assert.rejects(async () => (await fetch(t.url)).text());
      await t.waitForFinish();
      assert.deepEqual(t.audits.map((a) => [a.phase, a.rowCount, a.outcome]), [["STARTED", null, undefined], ["FINISHED", 500, "FAILED"]]);
      assert.equal(t.gate.active, false);
    } finally {
      await t.close();
    }
  });

  it("fails closed: if the STARTED audit row cannot be written, no data is sent", async () => {
    const t = await harness({ failFirstAudit: true });
    try {
      const res = await fetch(t.url);
      assert.equal(res.status, 500);
      assert.equal((await res.text()).includes("row,"), false);
      assert.deepEqual(t.afters, [], "the data query never ran");
      assert.equal(t.gate.active, false);
    } finally {
      await t.close();
    }
  });

  it("csvCell escapes quotes / newlines and defuses =, +, -, @, tab and CR leads (but keeps real numbers)", () => {
    assert.equal(csvCell(null), "");
    assert.equal(csvCell(undefined), "");
    assert.equal(csvCell(-5), "-5");
    assert.equal(csvCell(true), "true");
    assert.equal(csvCell('say "hi", ok'), '"say ""hi"", ok"');
    assert.equal(csvCell("two\nlines"), '"two\nlines"');
    for (const lead of ["=1+1", "+1", "-1", "@SUM(A1)", "\tcmd", "\rcmd"]) assert.ok(csvCell(lead).replace(/^"/, "").startsWith("'"), JSON.stringify(lead));
    assert.equal(csvCell(new Date("2026-01-02T03:04:05.000Z")), "2026-01-02T03:04:05.000Z");
    assert.equal(csvCell({ a: 1 }), '"{""a"":1}"');
  });
});
