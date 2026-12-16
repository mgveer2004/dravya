import "./support/quiet.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import {
  LiveMapResponseSchema,
  MrTrailResponseSchema,
  ProductSchema,
  WS_CLOSE_CODES,
  WsServerMessageSchema,
  type Role,
} from "@dravya/shared";
import { DRAVYA_PRODUCT_CATALOG, LEGACY_DEV_PRODUCT_NAMES } from "../src/db/dravya-product-catalog.ts";
import { WebSocket } from "ws";
import {
  closingItem,
  createFieldHarness,
  iso,
  northOf,
  PIN,
  pingItem,
  sleep,
  visitItem,
  WEB_ORIGIN,
  type Harness,
  type Json,
} from "./support/field-harness.ts";

const DAY_MS = 86_400_000;
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

type Sock = {
  ws: WebSocket;
  closed: Promise<{ code: number; reason: string }>;
  send: (message: unknown) => void;
  /** Removes and returns the first unconsumed message of this type (and matching the predicate). */
  take: (type: string, match?: (m: Json) => boolean, timeoutMs?: number) => Promise<Json>;
  /** Unconsumed messages of this type. */
  seen: (type: string) => Json[];
  auth: (who: string) => Promise<void>;
};

/**
 * Step 3D Part 4 (2/2): live map (team dots + unpaginated trails), alerts / DLP isolation, products, tracking
 * settings and the `/ws` realtime hub, over real Express + a real `ws` server against in-memory PGlite with forced
 * RLS. Nothing here can reach Supabase.
 */
describe("live map, alerts, products, tracking settings and /ws (HTTP + WebSocket + PGlite)", () => {
  let h: Harness;
  const sockets: Sock[] = [];
  const call: Harness["call"] = (...args) => h.call(...args);
  const ok = (...args: Parameters<Harness["ok"]>) => h.ok(...args);
  const fails = (...args: Parameters<Harness["fails"]>) => h.fails(...args);
  const as: Harness["as"] = (who, fn) => h.as(who, fn);
  const sync: Harness["sync"] = (who, items) => h.sync(who, items);
  const owner = <T = Json>(text: string, params: unknown[] = []) => h.owner<T>(text, params);
  const targetOf: Harness["targetOf"] = (routeKey, entityKey) => h.targetOf(routeKey, entityKey);
  const num = async (text: string, params: unknown[] = []) => Number((await owner<{ n: string | number }>(text, params))[0]!.n);
  const accepted = (r: Json) => assert.equal(r.status, "ACCEPTED", JSON.stringify(r));

  before(async () => {
    h = await createFieldHarness({ websocket: true });
    ok(await call("MR1", "POST", `/api/routes/${h.route.MR1_TODAY}/start`, {}));
    ok(await call("MR3", "POST", `/api/routes/${h.route.MR3_TODAY}/start`, {}));
  });
  after(async () => {
    for (const sock of sockets) sock.ws.terminate();
    await h.close();
  });

  /* ------------------------------------------------------------------------ */
  /* WebSocket helpers                                                         */
  /* ------------------------------------------------------------------------ */

  const openSocket = async (options: { origin?: string | null; path?: string } = {}): Promise<Sock> => {
    const origin = options.origin === undefined ? WEB_ORIGIN : options.origin;
    const ws = new WebSocket(`ws://127.0.0.1:${h.port}${options.path ?? "/ws"}`, origin === null ? {} : { origin });
    const inbox: Json[] = [];
    ws.on("message", (data) => {
      try {
        inbox.push(WsServerMessageSchema.parse(JSON.parse(data.toString())));
      } catch (err) {
        inbox.push({ type: "INVALID", error: String(err) });
      }
    });
    const closed = new Promise<{ code: number; reason: string }>((resolve) =>
      ws.on("close", (code, reason) => resolve({ code, reason: reason.toString() })),
    );
    ws.on("error", () => undefined);
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });

    const take: Sock["take"] = async (type, match, timeoutMs = 5000) => {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        const index = inbox.findIndex((m) => m.type === type && (!match || match(m)));
        if (index >= 0) return inbox.splice(index, 1)[0]!;
        if (Date.now() > deadline) throw new Error(`timed out waiting for ${type}; inbox: ${JSON.stringify(inbox)}`);
        await sleep(15);
      }
    };
    const sock: Sock = {
      ws,
      closed,
      send: (message) => ws.send(typeof message === "string" ? message : JSON.stringify(message)),
      take,
      seen: (type) => inbox.filter((m) => m.type === type),
      auth: async (who) => {
        sock.send({ type: "auth", token: h.tokenOf(who) });
        const ready = await take("ready");
        assert.equal(ready.user_id, h.uid(who));
        await take("snapshot");
      },
    };
    sockets.push(sock);
    return sock;
  };

  const authed = async (who: string) => {
    const sock = await openSocket();
    await sock.auth(who);
    return sock;
  };

  /** The HTTP status of a refused upgrade (the socket never opens). */
  const upgradeStatus = (path: string, origin: string | null): Promise<number> =>
    new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${h.port}${path}`, origin === null ? {} : { origin });
      ws.on("unexpected-response", (_req, res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
        ws.terminate();
      });
      ws.on("open", () => {
        ws.terminate();
        reject(new Error("upgrade must have been refused"));
      });
      ws.on("error", () => undefined);
    });

  const settle = () => sleep(500);

  const waitForConnections = async (expected: number) => {
    const deadline = Date.now() + 5000;
    while (h.realtime!.connectionCount() !== expected) {
      assert.ok(Date.now() < deadline, `connectionCount is ${h.realtime!.connectionCount()}, expected ${expected}`);
      await sleep(20);
    }
  };

  /** Opens authenticated viewers, runs the scenario, and closes every viewer again. */
  const withViewers = async (who: string[], fn: (viewers: Record<string, Sock>) => Promise<void>) => {
    const viewers: Record<string, Sock> = {};
    for (const key of who) viewers[key] = await authed(key);
    try {
      await fn(viewers);
    } finally {
      for (const sock of Object.values(viewers)) sock.ws.close();
      await Promise.all(Object.values(viewers).map((s) => s.closed));
      await waitForConnections(0);
    }
  };

  /* ------------------------------------------------------------------------ */
  /* 1. Live map: team dots and unpaginated trails                            */
  /* ------------------------------------------------------------------------ */

  describe("live map", () => {
    const TRAIL_PINGS = 130;
    const TRAIL_LAST_INDEX = TRAIL_PINGS - 1;

    it("MR1 syncs 130 pings in two batches: replay-safe, exactly one is_latest, nothing paginated", async () => {
      const pings = Array.from({ length: TRAIL_PINGS }, (_, i) => pingItem(-400 + i * 2, { latitude: northOf(PIN.lat, i * 25) }));
      (await sync("MR1", pings.slice(0, 65))).forEach(accepted);
      (await sync("MR1", pings.slice(65))).forEach(accepted);
      (await sync("MR1", pings.slice(60, 70))).forEach(accepted); // overlapping replay
      assert.equal(await num("SELECT count(*) AS n FROM public.location_pings WHERE mr_user_id = $1", [h.uid("MR1")]), TRAIL_PINGS);
      assert.equal(await num("SELECT count(*) AS n FROM public.location_pings WHERE mr_user_id = $1 AND is_latest", [h.uid("MR1")]), 1);

      (await sync("MR3", [pingItem(-100)])).forEach(accepted);
    });

    it("GET /api/live-map/mr/:mrId/trail returns every ping of the day (130 > 100 > 50), ordered, with the route and its stops", async () => {
      const mr1 = h.uid("MR1");
      const body = ok(await call("ASM1", "GET", `/api/live-map/mr/${mr1}/trail?date=${h.today}`));
      MrTrailResponseSchema.parse(body);
      assert.equal(body.mr_user_id, mr1);
      assert.equal(body.items.length, TRAIL_PINGS, "no 50-row (or 100-row) cap on a trail");
      const times = body.items.map((p: Json) => Date.parse(p.occurred_at));
      assert.deepEqual([...times].sort((a, b) => a - b), times, "occurred_at ASC");
      assert.equal(body.items.filter((p: Json) => p.is_latest).length, 1);
      assert.equal(body.items.at(-1).is_latest, true, "the newest ping is the live marker");
      assert.ok(body.route.route_started_at);
      assert.equal(body.route.route_ended_at, null);
      assert.equal(body.route.id, h.route.MR1_TODAY);
      assert.equal(body.stops.length, await num("SELECT count(*) AS n FROM public.route_plan_stops WHERE route_plan_id = $1", [h.route.MR1_TODAY]));
      assert.ok(body.stops[0].targets.length >= 1);
      assert.deepEqual(
        body.stops.map((s: Json) => s.sequence),
        [...body.stops.map((s: Json) => s.sequence)].sort((a: number, b: number) => a - b),
      );
      // Internal columns are never projected.
      for (const forbidden of ["recorded_at", "sync_lag_seconds", "client_uuid", "mr_user_id", "platform"]) {
        assert.equal(forbidden in body.items[0], false, forbidden);
      }

      for (const who of ["RBM1", "SM", "CEO"]) {
        assert.equal(ok(await call(who, "GET", `/api/live-map/mr/${mr1}/trail?date=${h.today}`)).items.length, TRAIL_PINGS, who);
      }
      // A day without data: no route, no pings.
      const empty = ok(await call("ASM1", "GET", `/api/live-map/mr/${mr1}/trail?date=${addDays(h.today, -30)}`));
      assert.equal(empty.items.length, 0);
      assert.equal(empty.route, null);
      assert.deepEqual(empty.stops, []);
      // MR3 started the route and pinged once.
      const mr3 = ok(await call("ASM2", "GET", `/api/live-map/mr/${h.uid("MR3")}/trail?date=${h.today}`));
      assert.equal(mr3.items.length, 1);
      assert.ok(mr3.route.route_started_at);
    });

    it("trail enforces subtree isolation (404 on an outside / unknown / non-MR id), roles and strict input", async () => {
      const mr1 = h.uid("MR1");
      fails(await call("ASM2", "GET", `/api/live-map/mr/${mr1}/trail?date=${h.today}`), 404, "MR_NOT_FOUND");
      fails(await call("RBM2", "GET", `/api/live-map/mr/${mr1}/trail?date=${h.today}`), 404, "MR_NOT_FOUND");
      fails(await call("ASM1", "GET", `/api/live-map/mr/${h.uid("MR3")}/trail?date=${h.today}`), 404, "MR_NOT_FOUND");
      fails(await call("ASM1", "GET", `/api/live-map/mr/${randomUUID()}/trail?date=${h.today}`), 404, "MR_NOT_FOUND");
      fails(await call("CEO", "GET", `/api/live-map/mr/${h.uid("ASM1")}/trail?date=${h.today}`), 404, "MR_NOT_FOUND");

      for (const who of ["MR1", "MR2"]) assert.equal((await call(who, "GET", `/api/live-map/mr/${mr1}/trail?date=${h.today}`)).status, 403, who);
      assert.equal((await call(null, "GET", `/api/live-map/mr/${mr1}/trail?date=${h.today}`)).status, 401);

      fails(await call("ASM1", "GET", `/api/live-map/mr/${mr1}/trail`), 400, "VALIDATION_ERROR");
      fails(await call("ASM1", "GET", `/api/live-map/mr/${mr1}/trail?date=yesterday`), 400, "VALIDATION_ERROR");
      fails(await call("ASM1", "GET", `/api/live-map/mr/${mr1}/trail?date=${h.today}&limit=50`), 400, "VALIDATION_ERROR");
      fails(await call("ASM1", "GET", `/api/live-map/mr/not-a-uuid/trail?date=${h.today}`), 400, "VALIDATION_ERROR");
    });

    it("GET /api/live-map/team returns one pin per visible MR, scoped to the subtree", async () => {
      const team = async (who: string, query = "") => {
        const body = ok(await call(who, "GET", `/api/live-map/team${query}`));
        LiveMapResponseSchema.parse(body);
        return body.items as Json[];
      };
      const ids = (items: Json[]) => items.map((p) => p.mr_user_id).sort();

      const asm1 = await team("ASM1");
      assert.deepEqual(ids(asm1), [h.uid("MR1")]);
      const pin = asm1[0]!;
      assert.equal(pin.mr_name, "MR1");
      assert.equal(pin.asm_user_id, h.uid("ASM1"));
      assert.equal(pin.route_plan_id, h.route.MR1_TODAY);
      assert.ok(["MOVING", "IDLE", "AT_STOP", "STALE", "ROUTE_ENDED"].includes(pin.status));
      assert.equal(pin.status, "MOVING", "the last two fixes are 25 m apart on a fresh route");
      assert.equal(Math.abs(pin.latitude - northOf(PIN.lat, TRAIL_LAST_INDEX * 25)) < 1e-9, true, "the newest fix is the dot");

      assert.deepEqual(ids(await team("ASM2")), [h.uid("MR3")]);
      assert.deepEqual(ids(await team("RBM1")), [h.uid("MR1"), h.uid("MR3")].sort());
      assert.deepEqual(ids(await team("SM")), [h.uid("MR1"), h.uid("MR3")].sort());
      assert.deepEqual(ids(await team("CEO")), [h.uid("MR1"), h.uid("MR3")].sort());
      assert.deepEqual(await team("RBM2"), []);
      assert.deepEqual(ids(await team("CEO", `?asmId=${h.uid("ASM2")}`)), [h.uid("MR3")]);
      assert.deepEqual(ids(await team("RBM1", `?asmId=${h.uid("ASM1")}`)), [h.uid("MR1")]);
      assert.deepEqual(await team("ASM1", `?asmId=${h.uid("ASM2")}`), [], "another ASM's team is outside the subtree");

      for (const who of ["MR1", "MR3"]) assert.equal((await call(who, "GET", "/api/live-map/team")).status, 403, who);
      assert.equal((await call(null, "GET", "/api/live-map/team")).status, 401);
      fails(await call("CEO", "GET", "/api/live-map/team?asmId=nope"), 400, "VALIDATION_ERROR");
      fails(await call("CEO", "GET", "/api/live-map/team?limit=10"), 400, "VALIDATION_ERROR");
    });

    it("RLS on location_pings: managers read their subtree only, an MR cannot UPDATE a ping", async () => {
      const visible = (who: string) =>
        as(who, async (c) => Number((await c.query<{ n: string }>("SELECT count(*) AS n FROM public.location_pings")).rows[0]!.n));
      assert.equal(await visible("ASM1"), TRAIL_PINGS);
      assert.equal(await visible("ASM2"), 1);
      assert.equal(await visible("RBM2"), 0);
      assert.equal(await visible("CEO"), TRAIL_PINGS + 1);
      await as("MR1", (c) => c.query("UPDATE public.location_pings SET latitude = 0 WHERE mr_user_id = $1", [h.uid("MR1")])).catch(() => undefined);
      assert.equal(await num("SELECT count(*) AS n FROM public.location_pings WHERE mr_user_id = $1 AND latitude = 0", [h.uid("MR1")]), 0);
    });
  });

  /* ------------------------------------------------------------------------ */
  /* 2. Alerts and DLP isolation                                              */
  /* ------------------------------------------------------------------------ */

  describe("GET /api/alerts", () => {
    let yellowId = "";
    let redId = "";
    let dlpId = "";

    before(async () => {
      const yellow = closingItem("YELLOW_ALERT", await targetOf("MR1_TODAY", "Yel1"), { gray_zone_started_at: iso(-1900), distance_meters: 120 });
      const left = closingItem("LEFT_WITHOUT_SUBMIT", await targetOf("MR1_TODAY", "Lws1"), { arrived_at: iso(-1200), distance_meters: 400 });
      (await sync("MR1", [yellow, left])).forEach(accepted);
      yellowId = (await owner<{ id: string }>("SELECT id FROM public.field_alerts WHERE client_uuid = $1", [yellow.client_uuid]))[0]!.id;
      redId = (await owner<{ id: string }>("SELECT id FROM public.field_alerts WHERE client_uuid = $1", [left.client_uuid]))[0]!.id;
      dlpId = (
        await owner<{ id: string }>(
          `INSERT INTO public.field_alerts (client_uuid, alert_type, subject_user_id, occurred_at)
           VALUES ($1, 'DLP_INCIDENT', $2, now()) RETURNING id`,
          [randomUUID(), h.uid("MR1")],
        )
      )[0]!.id;
    });

    const list = async (who: string, query = "") => ok(await call(who, "GET", `/api/alerts${query}`)) as { items: Json[]; nextCursor: string | null };

    it("ASM / RBM never see DLP_INCIDENT; Senior Manager and CEO do; subtree isolation holds", async () => {
      for (const who of ["ASM1", "RBM1"]) {
        const items = (await list(who)).items;
        assert.deepEqual(items.map((a) => a.id).sort(), [yellowId, redId].sort(), who);
        assert.equal(items.some((a) => a.alert_type === "DLP_INCIDENT"), false, who);
      }
      for (const who of ["SM", "CEO"]) {
        const items = (await list(who)).items;
        assert.deepEqual(items.map((a) => a.id).sort(), [yellowId, redId, dlpId].sort(), who);
      }
      assert.deepEqual((await list("ASM2")).items, []);
      assert.deepEqual((await list("RBM2")).items, []);

      for (const who of ["ASM1", "RBM1", "ASM2", "RBM2"]) fails(await call(who, "GET", "/api/alerts?type=DLP_INCIDENT"), 403, "FORBIDDEN");
      for (const who of ["SM", "CEO"]) assert.deepEqual((await list(who, "?type=DLP_INCIDENT")).items.map((a) => a.id), [dlpId], who);

      for (const who of ["MR1", "MR3"]) assert.equal((await call(who, "GET", "/api/alerts")).status, 403, who);
      assert.equal((await call(null, "GET", "/api/alerts")).status, 401);

      // The database says the same thing: the policy hides the row from an ASM, whatever the API does.
      const dlpRows = (who: string) =>
        as(who, async (c) => Number((await c.query<{ n: string }>("SELECT count(*) AS n FROM public.field_alerts WHERE alert_type = 'DLP_INCIDENT'")).rows[0]!.n));
      assert.equal(await dlpRows("ASM1"), 0);
      assert.equal(await dlpRows("RBM1"), 0);
      assert.equal(await dlpRows("SM"), 1);
      assert.equal(await dlpRows("CEO"), 1);
    });

    it("projects explicit fields and filters by type / MR / ASM / date / search", async () => {
      const red = (await list("ASM1", "?type=RED_ALERT")).items;
      assert.equal(red.length, 1);
      assert.equal(red[0]!.id, redId);
      assert.equal(red[0]!.subject_name, "MR1");
      assert.equal(red[0]!.target_type, "DOCTOR");
      assert.equal(red[0]!.doctor_id, h.ent.Lws1);
      assert.equal(red[0]!.target_name, "Dr. Field Lws1");
      assert.equal(red[0]!.distance_meters, 400);
      for (const forbidden of ["client_uuid", "details"]) assert.equal(forbidden in red[0]!, false, forbidden);

      assert.deepEqual((await list("CEO", "?type=YELLOW_ALERT")).items.map((a) => a.id), [yellowId]);
      assert.equal((await list("CEO", `?mrId=${h.uid("MR1")}`)).items.length, 3);
      assert.equal((await list("CEO", `?mrId=${h.uid("MR3")}`)).items.length, 0);
      assert.equal((await list("CEO", `?asmId=${h.uid("ASM1")}`)).items.length, 3);
      assert.equal((await list("CEO", `?asmId=${h.uid("ASM2")}`)).items.length, 0);
      assert.equal((await list("RBM1", `?asmId=${h.uid("ASM1")}`)).items.length, 2);
      assert.equal((await list("ASM1", `?from=${h.today}&to=${h.today}`)).items.length, 2);
      assert.equal((await list("ASM1", `?from=${addDays(h.today, 1)}`)).items.length, 0);
      assert.equal((await list("ASM1", `?to=${addDays(h.today, -1)}`)).items.length, 0);
      assert.equal((await list("ASM1", "?search=Yel1")).items.length, 1);
      assert.equal((await list("ASM1", "?search=nobody-matches")).items.length, 0);
      assert.equal((await list("ASM1", "?search=MR1")).items.length, 2);
    });

    it("keyset pagination: limit default 50 / max 100, cursor walks every alert exactly once", async () => {
      const seen: string[] = [];
      let cursor: string | null = null;
      for (let page = 0; page < 5; page += 1) {
        const body: { items: Json[]; nextCursor: string | null } = await list("CEO", `?limit=1${cursor ? `&cursor=${cursor}` : ""}`);
        seen.push(...body.items.map((a) => a.id));
        cursor = body.nextCursor;
        if (!cursor) break;
      }
      assert.deepEqual([...seen].sort(), [yellowId, redId, dlpId].sort());
      assert.equal(new Set(seen).size, 3);

      fails(await call("CEO", "GET", "/api/alerts?limit=101"), 400, "VALIDATION_ERROR");
      fails(await call("CEO", "GET", "/api/alerts?limit=0"), 400, "VALIDATION_ERROR");
      fails(await call("CEO", "GET", "/api/alerts?type=BOGUS"), 400, "VALIDATION_ERROR");
      fails(await call("CEO", "GET", "/api/alerts?cursor=nope"), 400, "VALIDATION_ERROR");
      fails(await call("CEO", "GET", `/api/alerts?from=${h.today}&to=${addDays(h.today, -1)}`), 400, "VALIDATION_ERROR");
      fails(await call("CEO", "GET", "/api/alerts?unknown=1"), 400, "VALIDATION_ERROR");
    });
  });

  /* ------------------------------------------------------------------------ */
  /* 3. Products (shelf stock catalog)                                        */
  /* ------------------------------------------------------------------------ */

  describe("/api/products", () => {
    const names = (body: Json) => (body.items as Json[]).map((p) => p.name);
    const catalogNames = DRAVYA_PRODUCT_CATALOG.map((product) => product.name);
    const activeNames = [...catalogNames, "Cough Syrup", "Paracetamol 650"];

    it("every role reads the ACTIVE catalog, ordered and keyset-paginated; search is server side", async () => {
      for (const who of ["MR1", "ASM1", "RBM1", "SM", "CEO"]) {
        assert.deepEqual(names(ok(await call(who, "GET", "/api/products"))), activeNames, who);
      }
      assert.equal((await call(null, "GET", "/api/products")).status, 401);
      const first = ok(await call("MR1", "GET", "/api/products?limit=1"));
      assert.deepEqual(names(first), [catalogNames[0]]);
      assert.ok(first.nextCursor);
      const second = ok(await call("MR1", "GET", `/api/products?limit=1&cursor=${first.nextCursor}`));
      assert.deepEqual(names(second), [catalogNames[1]]);
      assert.ok(second.nextCursor);
      assert.deepEqual(names(ok(await call("MR1", "GET", "/api/products?search=cough"))), ["Cough Syrup"]);
      assert.deepEqual(names(ok(await call("MR1", "GET", "/api/products?search=strip"))), ["Paracetamol 650"]);
      fails(await call("MR1", "GET", "/api/products?limit=101"), 400, "VALIDATION_ERROR");
      const item = (ok(await call("MR1", "GET", "/api/products")).items as Json[])[0]!;
      assert.deepEqual(Object.keys(item).sort(), [
        "composition",
        "created_at",
        "display_order",
        "dosage_form",
        "highlights",
        "id",
        "image_url",
        "indications",
        "is_active",
        "name",
        "packaging",
        "product_code",
        "secondary_therapy_areas",
        "specialty_pitches",
        "tagline",
        "therapy_area",
        "updated_at",
        "usage_directions",
      ]);
    });

    it("returns clinical fields for the 14 Dravya brands and omits the retired placeholders", async () => {
      const items = ok(await call("MR1", "GET", "/api/products?limit=100")).items as Json[];
      for (const item of items) ProductSchema.parse(item);
      const exa = items.find((item) => item.product_code === "EXAP");
      const spec = DRAVYA_PRODUCT_CATALOG.find((product) => product.productCode === "EXAP");
      assert.ok(exa && spec);
      assert.equal(exa.composition, spec.composition);
      assert.equal(exa.dosage_form, spec.dosageForm);
      assert.equal(exa.therapy_area, spec.therapyArea);
      assert.equal(exa.tagline, spec.tagline);
      assert.equal(exa.usage_directions, spec.usageDirections);
      assert.equal(exa.image_url, null);
      assert.equal(exa.display_order, spec.displayOrder);
      assert.equal(exa.is_active, true);
      assert.deepEqual(exa.secondary_therapy_areas, [...spec.secondaryTherapyAreas]);
      assert.deepEqual(exa.highlights, [...spec.highlights]);
      assert.deepEqual(exa.indications, [...spec.indications]);
      assert.deepEqual(
        exa.specialty_pitches,
        spec.specialtyPitches.map((pitch) => ({ specialty: pitch.specialty, title: pitch.title, points: [...pitch.points] })),
      );
      const listed = items.map((item) => item.name as string);
      for (const legacy of LEGACY_DEV_PRODUCT_NAMES) assert.equal(listed.includes(legacy), false, legacy);
      assert.deepEqual(names(ok(await call("MR1", "GET", "/api/products?search=PFOR"))), ["PneumaFor"]);
      assert.deepEqual(names(ok(await call("MR1", "GET", "/api/products?search=Montelukast"))), ["Dramont-LC", "Dramont LC Kid"]);
    });

    it("only the CEO writes: create, duplicate 409, strict bodies, rename, retire", async () => {
      const body = { name: "Vitamin C 500", packaging: "Strip of 10" };
      for (const who of ["MR1", "ASM1", "RBM1", "SM"]) assert.equal((await call(who, "POST", "/api/products", body)).status, 403, who);
      assert.equal((await call(null, "POST", "/api/products", body)).status, 401);

      const created = ok(await call("CEO", "POST", "/api/products", body), 201).product as Json;
      assert.equal(created.name, body.name);
      assert.equal(created.is_active, true);
      fails(await call("CEO", "POST", "/api/products", body), 409, "PRODUCT_ALREADY_EXISTS");
      fails(await call("CEO", "POST", "/api/products", { ...body, is_active: false }), 400, "VALIDATION_ERROR");
      fails(await call("CEO", "POST", "/api/products", { ...body, id: randomUUID() }), 400, "VALIDATION_ERROR");
      fails(await call("CEO", "POST", "/api/products", { name: "", packaging: "x" }), 400, "VALIDATION_ERROR");
      fails(await call("CEO", "POST", "/api/products", { name: "No packaging" }), 400, "VALIDATION_ERROR");

      for (const who of ["ASM1", "SM"]) assert.equal((await call(who, "PATCH", `/api/products/${created.id}`, { name: "Hacked" })).status, 403, who);
      const renamed = ok(await call("CEO", "PATCH", `/api/products/${created.id}`, { name: "Vitamin C 1000" })).product as Json;
      assert.equal(renamed.name, "Vitamin C 1000");
      assert.equal(renamed.packaging, "Strip of 10", "untouched columns stay");
      fails(await call("CEO", "PATCH", `/api/products/${created.id}`, { name: "Cough Syrup", packaging: "Bottle 100 ml" }), 409, "PRODUCT_ALREADY_EXISTS");
      fails(await call("CEO", "PATCH", `/api/products/${created.id}`, {}), 400, "VALIDATION_ERROR");
      fails(await call("CEO", "PATCH", `/api/products/${created.id}`, { id: randomUUID() }), 400, "VALIDATION_ERROR");
      fails(await call("CEO", "PATCH", `/api/products/${randomUUID()}`, { name: "Ghost" }), 404, "PRODUCT_NOT_FOUND");
      fails(await call("CEO", "PATCH", "/api/products/not-a-uuid", { name: "Ghost" }), 400, "VALIDATION_ERROR");

      // Retiring hides it from everybody but the CEO's includeInactive view.
      const retired = ok(await call("CEO", "PATCH", `/api/products/${created.id}`, { is_active: false })).product as Json;
      assert.equal(retired.is_active, false);
      assert.equal(names(ok(await call("MR1", "GET", "/api/products"))).includes("Vitamin C 1000"), false);
      assert.equal(names(ok(await call("CEO", "GET", "/api/products"))).includes("Vitamin C 1000"), false);
      assert.equal(names(ok(await call("CEO", "GET", "/api/products?includeInactive=true"))).includes("Vitamin C 1000"), true);
      for (const who of ["MR1", "ASM1", "SM"]) fails(await call(who, "GET", "/api/products?includeInactive=true"), 403, "FORBIDDEN");
    });

    it("app_request holds no write grant on products (the database says no, not just the API)", async () => {
      await h.dbRejects(as("ASM1", (c) => c.query("INSERT INTO public.products (name, packaging) VALUES ('Rogue', 'x')")), "42501", /permission denied/);
      await h.dbRejects(as("CEO", (c) => c.query("UPDATE public.products SET is_active = false")), "42501", /permission denied/);
      assert.equal(await num("SELECT count(*) AS n FROM public.products WHERE name = 'Rogue'"), 0);
    });
  });

  /* ------------------------------------------------------------------------ */
  /* 4. Tracking settings                                                     */
  /* ------------------------------------------------------------------------ */

  describe("GET /api/tracking-settings", () => {
    before(async () => {
      for (const [key, value, description] of [
        ["stale_android_min", 15, "Android stale threshold (min)."],
        ["joint_visit_radius_m", 250, "Joint stamp radius (m)."],
        ["gps_accuracy_max_m", 20, "Max accepted GPS accuracy (m)."],
      ] as const) {
        await owner("INSERT INTO public.system_settings (key, value, description) VALUES ($1, $2::jsonb, $3)", [key, JSON.stringify(value), description]);
      }
    });

    it("every signed-in role reads the small unpaginated reference list; nothing internal is projected", async () => {
      for (const who of ["MR1", "ASM1", "RBM1", "SM", "CEO"]) {
        const body = ok(await call(who, "GET", "/api/tracking-settings"));
        assert.deepEqual((body.items as Json[]).map((s) => s.key), ["gps_accuracy_max_m", "joint_visit_radius_m", "stale_android_min"], who);
        assert.deepEqual(Object.keys(body.items[0]).sort(), ["description", "key", "updated_at", "value"], who);
      }
      const radius = (ok(await call("MR1", "GET", "/api/tracking-settings")).items as Json[]).find((s) => s.key === "joint_visit_radius_m")!;
      assert.equal(radius.value, 250);
      assert.equal((await call(null, "GET", "/api/tracking-settings")).status, 401);
      fails(await call("MR1", "GET", "/api/tracking-settings?limit=1"), 400, "VALIDATION_ERROR");
    });

    it("settings are read-only for app_request (an ASM / CEO session cannot change a threshold)", async () => {
      for (const who of ["ASM1", "CEO"]) {
        await as(who, (c) => c.query("UPDATE public.system_settings SET value = '1'::jsonb WHERE key = 'gps_accuracy_max_m'")).catch(() => undefined);
      }
      const [row] = await owner<{ value: number }>("SELECT value FROM public.system_settings WHERE key = 'gps_accuracy_max_m'");
      assert.equal(row!.value, 20);
    });
  });

  /* ------------------------------------------------------------------------ */
  /* 5. WebSocket /ws                                                         */
  /* ------------------------------------------------------------------------ */

  describe("/ws", () => {
    it("refuses the upgrade for a query string (token in URL), a foreign / missing Origin and an unknown path", async () => {
      assert.equal(await upgradeStatus("/ws?token=abc", WEB_ORIGIN), 400);
      assert.equal(await upgradeStatus(`/ws?access_token=${h.tokenOf("CEO")}`, WEB_ORIGIN), 400);
      assert.equal(await upgradeStatus("/ws", "https://evil.example"), 403);
      assert.equal(await upgradeStatus("/ws", null), 403);
      assert.equal(await upgradeStatus("/socket", WEB_ORIGIN), 404);
      assert.equal(h.realtime!.connectionCount(), 0);
    });

    it("an MR is closed with 4403, a bad token with 4401, and a non-auth first frame with 1008", async () => {
      const mr = await openSocket();
      mr.send({ type: "auth", token: h.tokenOf("MR1") });
      assert.equal((await mr.closed).code, WS_CLOSE_CODES.FORBIDDEN);

      const bad = await openSocket();
      bad.send({ type: "auth", token: "not-a-jwt" });
      assert.equal((await bad.closed).code, WS_CLOSE_CODES.UNAUTHORIZED);

      const wrong = await openSocket();
      wrong.send({ type: "hello" });
      const wrongClose = await wrong.closed;
      assert.equal(wrongClose.code, WS_CLOSE_CODES.POLICY_VIOLATION);
      assert.equal(wrongClose.reason, "BAD_MESSAGE");

      const garbage = await openSocket();
      garbage.send("{not json");
      assert.equal((await garbage.closed).code, WS_CLOSE_CODES.POLICY_VIOLATION);

      const binary = await openSocket();
      binary.ws.send(Buffer.from([1, 2, 3]));
      assert.equal((await binary.closed).code, WS_CLOSE_CODES.UNSUPPORTED_DATA);

      const huge = await openSocket();
      huge.ws.send("x".repeat(5000)); // maxPayload is 4096
      assert.equal((await huge.closed).code, 1009);
      await waitForConnections(0);
    });

    it("an unauthenticated socket is closed after the 5 s auth timeout", async () => {
      const idle = await openSocket();
      const started = Date.now();
      const closed = await idle.closed;
      const waited = Date.now() - started;
      assert.equal(closed.code, WS_CLOSE_CODES.POLICY_VIOLATION);
      assert.equal(closed.reason, "AUTH_TIMEOUT");
      assert.ok(waited >= 4500 && waited < 8000, `closed after ${waited} ms`);
    });

    it("a valid manager gets ready + a snapshot of its subtree; a later auth frame only swaps the token for the same user", async () => {
      const asm1 = await openSocket();
      asm1.send({ type: "auth", token: h.tokenOf("ASM1") });
      const ready = await asm1.take("ready");
      assert.equal(ready.role, "ASM");
      assert.equal(ready.user_id, h.uid("ASM1"));
      const snapshot = await asm1.take("snapshot");
      assert.deepEqual(snapshot.items.map((p: Json) => p.mr_user_id), [h.uid("MR1")], "only MR1 (MR2 never pinged, MR3 is another ASM's)");

      asm1.send({ type: "auth", token: h.tokenOf("ASM1") }); // token refresh for the same identity
      await settle();
      assert.equal(asm1.ws.readyState, WebSocket.OPEN);
      asm1.send({ type: "auth", token: h.tokenOf("CEO") }); // a different identity on the same socket
      const mismatch = await asm1.closed;
      assert.equal(mismatch.code, WS_CLOSE_CODES.UNAUTHORIZED);
      assert.equal(mismatch.reason, "ROLE_MISMATCH");
      await waitForConnections(0);
    });

    it("streams mr_position to exactly the MR's chain (ASM, RBM, Senior Manager, CEO), never to other subtrees", async () => {
      await withViewers(["ASM1", "ASM2", "RBM1", "RBM2", "SM", "CEO"], async (v) => {
        (await sync("MR1", [pingItem(-20, { latitude: northOf(PIN.lat, 5_000), battery_percent: 77 })])).forEach(accepted);
        for (const who of ["ASM1", "RBM1", "SM", "CEO"]) {
          const message = await v[who]!.take("mr_position", (m) => m.pin.mr_user_id === h.uid("MR1"));
          assert.equal(message.pin.mr_name, "MR1", who);
          assert.equal(message.pin.battery_percent, 77, who);
        }
        await settle();
        for (const who of ["ASM2", "RBM2"]) assert.equal(v[who]!.seen("mr_position").length, 0, `${who} must not see MR1`);
      });
    });

    it("streams alert_yellow / alert_red to the chain and nothing to other subtrees", async () => {
      await withViewers(["ASM1", "ASM2", "RBM1", "RBM2", "SM", "CEO"], async (v) => {
        const yellow = closingItem("YELLOW_ALERT", await targetOf("MR1_TODAY", "Yel1"), { gray_zone_started_at: iso(-1900), distance_meters: 90 });
        const left = closingItem("LEFT_WITHOUT_SUBMIT", await targetOf("MR1_TODAY", "Eod2"), { arrived_at: iso(-1200), distance_meters: 300 });
        (await sync("MR1", [yellow, left])).forEach(accepted);

        for (const who of ["ASM1", "RBM1", "SM", "CEO"]) {
          const y = await v[who]!.take("alert_yellow");
          assert.equal(y.alert.alert_type, "YELLOW_ALERT", who);
          assert.equal(y.alert.subject_user_id, h.uid("MR1"), who);
          assert.equal(y.alert.doctor_id, h.ent.Yel1, who);
          const r = await v[who]!.take("alert_red");
          assert.equal(r.alert.alert_type, "RED_ALERT", who);
          assert.equal(r.alert.doctor_id, h.ent.Eod2, who);
        }
        await settle();
        for (const who of ["ASM2", "RBM2"]) {
          assert.equal(v[who]!.seen("alert_yellow").length + v[who]!.seen("alert_red").length, 0, who);
        }
      });
    });

    it("a rolled-back sync item never reaches the socket, a replay is not re-pushed", async () => {
      await withViewers(["ASM1"], async (v) => {
        const invalid = closingItem("YELLOW_ALERT", await targetOf("MR2_TODAY", "Do2")); // MR1 does not own this target
        const results = await sync("MR1", [invalid]);
        assert.equal(results[0]!.status, "REJECTED");
        await settle();
        assert.equal(v.ASM1!.seen("alert_yellow").length, 0);
      });
    });

    it("streams bell_card_created to the ASM / RBM / Senior Manager subtree, never to the CEO", async () => {
      await withViewers(["ASM1", "ASM2", "RBM1", "RBM2", "SM", "CEO"], async (v) => {
        const dj1 = visitItem(await targetOf("MR3_TODAY", "Dj1"));
        (await sync("MR3", [dj1])).forEach(accepted);
        const card = (await owner("SELECT * FROM public.joint_visit_cards WHERE doctor_id = $1", [h.ent.Dj1]))[0]!;

        for (const who of ["ASM2", "RBM1", "SM"]) {
          const message = await v[who]!.take("bell_card_created");
          assert.equal(message.card.id, card.id, who);
          assert.equal(message.card.mr_user_id, h.uid("MR3"), who);
          assert.equal(message.card.asm_user_id, h.uid("ASM2"), who);
          assert.equal(message.card.doctor_id, h.ent.Dj1, who);
          // Id-only pointer: no coaching note, no pin, no status leaks over the wire.
          assert.deepEqual(Object.keys(message.card).sort(), ["asm_user_id", "chemist_id", "doctor_id", "id", "mr_user_id", "route_plan_id", "route_plan_stop_id", "target_type"], who);
        }
        await settle();
        for (const who of ["CEO", "ASM1", "RBM2"]) assert.equal(v[who]!.seen("bell_card_created").length, 0, `${who} must never receive a bell card`);
        // The CEO still follows the MR's dot.
        await v.CEO!.take("mr_position", (m) => m.pin.mr_user_id === h.uid("MR3"));
      });
    });

    it("allows at most 3 concurrent sockets per user (the 4th is closed with 4429)", async () => {
      const first = [await authed("RBM2"), await authed("RBM2"), await authed("RBM2")];
      assert.equal(h.realtime!.connectionCount(), 3);
      const fourth = await openSocket();
      fourth.send({ type: "auth", token: h.tokenOf("RBM2") });
      const closed = await fourth.closed;
      assert.equal(closed.code, WS_CLOSE_CODES.TOO_MANY_CONNECTIONS);
      assert.equal(h.realtime!.connectionCount(), 3);
      for (const sock of first) sock.ws.close();
      await Promise.all(first.map((s) => s.closed));
      await waitForConnections(0);
    });

    it("kill-switch: a suspended user cannot authenticate and an open socket is closed on the very next event", async () => {
      const open = await authed("RBM2");
      const bystander = await authed("CEO");
      await h.setStatus("RBM2", "SUSPENDED");
      try {
        // Next live event (any MR anywhere) re-verifies every viewer through app.begin_session.
        (await sync("MR1", [pingItem(-10)])).forEach(accepted);
        const closed = await open.closed;
        assert.equal(closed.code, WS_CLOSE_CODES.UNAUTHORIZED);
        assert.equal(closed.reason, "USER_SUSPENDED");
        await bystander.take("mr_position", (m) => m.pin.mr_user_id === h.uid("MR1"));
        assert.equal(bystander.ws.readyState, WebSocket.OPEN, "other viewers are unaffected");

        const retry = await openSocket();
        retry.send({ type: "auth", token: h.tokenOf("RBM2") });
        const refused = await retry.closed;
        assert.equal(refused.code, WS_CLOSE_CODES.UNAUTHORIZED);
        assert.equal(refused.reason, "USER_SUSPENDED");

        // REST agrees: a suspended manager gets 401 USER_SUSPENDED.
        fails(await call("RBM2", "GET", "/api/alerts"), 401, "USER_SUSPENDED");
      } finally {
        await h.setStatus("RBM2", "ACTIVE");
      }
      bystander.ws.close();
      await bystander.closed;
      await waitForConnections(0);
    });

    it("a manager whose role no longer matches the token is closed with ROLE_MISMATCH", async () => {
      const asm1 = await authed("ASM1");
      const claims = h.jwt.sign({ userId: h.uid("ASM1"), role: "RBM" as Role }).token;
      const stale = await openSocket();
      stale.send({ type: "auth", token: claims });
      const closed = await stale.closed;
      assert.equal(closed.code, WS_CLOSE_CODES.UNAUTHORIZED);
      assert.equal(closed.reason, "ROLE_MISMATCH");
      asm1.ws.close();
      await asm1.closed;
      await waitForConnections(0);
    });
  });
});
